use base64::{engine::general_purpose::STANDARD, Engine};
use fastembed::{EmbeddingModel, InitOptions, TextEmbedding};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tracing::{info, warn};
use uuid::Uuid;

use crate::state::AppState;

pub fn vec_to_pgvector(v: &[f32]) -> String {
    let mut s = String::with_capacity(v.len() * 10 + 2);
    s.push('[');
    for (i, x) in v.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&x.to_string());
    }
    s.push(']');
    s
}

pub fn parse_pgvector(s: &str) -> Vec<f32> {
    s.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .filter_map(|p| p.trim().parse::<f32>().ok())
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ArticleClassification {
    /// 1 to 2 broad top-level editorial topic tags in Title Case (1-3 words, no commas). Strongly prefer picking verbatim from the provided Existing Topics list; only create a new topic for a major recurring beat not covered by any existing topic. Never use brand names, person names, or narrow sub-topics.
    pub topics: Vec<String>,
    /// Editorial significance from 1 (trivial/clickbait) to 10 (major breaking event or landmark deep dive)
    pub importance_score: u8,
    /// One of: "breaking", "deep_dive", "opinion", "brief", "clickbait"
    pub story_type: String,
    /// True if headline relies on sensationalism, withheld context, or listicle bait
    pub clickbait_penalty: bool,
    /// Neutral, informative 18-to-25-word editorial summary for magazine cards
    pub editorial_blurb: String,
    /// 1 to 6 concise, concrete key takeaway bullets ("Brass Tacks") capturing the most important facts, numbers, decisions, or outcomes for a busy human reader. Never use meta-phrasing like "This article discusses..." or repeat the headline.
    pub brass_tacks: Vec<String>,
    /// Only evaluated when an image is attached: true if the image is a clean editorial photo/illustration without baked-in headline text, watermarks, or generic social-card banners
    pub hero_visual_approved: bool,
}

async fn embed_texts(state: &AppState, inputs: Vec<String>) -> anyhow::Result<Vec<Vec<f32>>> {
    let cache_dir = state.config.fastembed_cache_dir.clone();
    let mut guard = state.embedder.lock().await;
    if guard.is_none() {
        let _ = std::fs::create_dir_all(&cache_dir);
        let init_cache = cache_dir.clone();
        let model = tokio::task::spawn_blocking(move || {
            TextEmbedding::try_new(
                InitOptions::new(EmbeddingModel::NomicEmbedTextV15)
                    .with_cache_dir(init_cache)
                    .with_show_download_progress(false),
            )
        })
        .await??;
        *guard = Some(model);
    }

    let model = guard.take().expect("embedder initialized");
    drop(guard);

    let res = tokio::task::spawn_blocking(move || {
        let out = model.embed(inputs, None);
        (model, out)
    })
    .await?;

    let mut guard = state.embedder.lock().await;
    *guard = Some(res.0);
    res.1.map_err(|e| anyhow::anyhow!("Embedding error: {}", e))
}

pub async fn embed_query_text(state: &AppState, query: &str) -> anyhow::Result<Vec<f32>> {
    let mut vecs = embed_texts(state, vec![format!("search_query: {}", query)]).await?;
    vecs.pop().ok_or_else(|| anyhow::anyhow!("No embedding returned"))
}

fn normalize_vec(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-6 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn first_n_words(text: &str, n: usize) -> String {
    text.split_whitespace().take(n).collect::<Vec<_>>().join(" ")
}

const TOPIC_PROTOTYPES: &[(&str, &str)] = &[
    ("Artificial Intelligence", "search_query: artificial intelligence machine learning large language models neural networks OpenAI Claude Gemini"),
    ("Cybersecurity", "search_query: cybersecurity hacking ransomware vulnerability data breach malware encryption privacy surveillance"),
    ("Software & Cloud", "search_query: software engineering programming Linux Ubuntu Docker GitHub AWS Azure Google Cloud databases"),
    ("Consumer Tech", "search_query: smartphones laptops hardware gadgets chips AMD Apple Android electronics product review"),
    ("Science & Space", "search_query: space exploration NASA SpaceX rockets astronomy physics biology CRISPR scientific discovery"),
    ("Energy & Climate", "search_query: renewable energy solar wind batteries sustainability climate change power grid emissions"),
    ("Motoring & EVs", "search_query: new car review electric vehicle SUV sedan hatchback dealership automotive test drive"),
    ("Music & Audio", "search_query: guitar pedalboard audio production Logic Pro synthesizers studio recording music gear amplifiers"),
    ("Gaming", "search_query: video games gaming consoles PlayStation Xbox Nintendo PC games Star Citizen esports"),
    ("Film & TV", "search_query: movies film review cinema television series streaming Netflix Marvel Avengers actors pop culture"),
    ("Business & Economy", "search_query: business management leadership stock markets finance economy startups investing corporate strategy"),
    ("Australia & Local", "search_query: Australia Brisbane Queensland Sydney Melbourne Australian government NBN infrastructure"),
    ("World News", "search_query: international geopolitics foreign policy diplomacy elections war international affairs"),
    ("Politics", "search_query: politics parliament elections policy lawmakers prime minister president congress senate"),
    ("Law & Safety", "search_query: crime police courts legal investigation public safety emergency rescue law enforcement"),
    ("Motorsport", "search_query: Formula 1 Formula E McLaren Supercars grand prix motorsport racing championship"),
    ("Football & Soccer", "search_query: football soccer Premier League Arsenal PSG FIFA World Cup Socceroos A-League"),
    ("Basketball", "search_query: basketball NBA Golden State Warriors NBL Brisbane Bullets playoffs"),
    ("Cricket", "search_query: cricket Test match Ashes BBL T20 ODI bowling batting wicket"),
    ("Cycling & Outdoors", "search_query: mountain biking cycling trails bicycles outdoor gear hiking adventure"),
    ("Health & Wellness", "search_query: health medicine cancer research medical breakthroughs clinical trials fitness nutrition"),
];

fn to_title_case_topic(raw: &str) -> String {
    const MINOR: &[&str] = &["and", "or", "of", "in", "on", "for", "the", "to", "a", "an", "&"];
    let cleaned = raw
        .trim()
        .trim_matches(|c: char| c == '"' || c == '\'' || c == '#' || c == ',' || c == '.')
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    cleaned
        .split(' ')
        .enumerate()
        .map(|(i, w)| {
            if w.chars().all(|c| c.is_uppercase() || !c.is_alphabetic()) && w.len() <= 4 {
                return w.to_string(); // preserve acronyms like AI, EVs, TV, F1, NBA
            }
            let lower = w.to_lowercase();
            if i > 0 && MINOR.contains(&lower.as_str()) {
                return lower;
            }
            let mut chars = lower.chars();
            match chars.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn canonical_topic_alias(lower: &str) -> Option<&'static str> {
    match lower {
        "ai" | "machine learning" | "llm" | "llms" | "generative ai" => Some("Artificial Intelligence"),
        "security" | "infosec" | "data privacy" | "privacy" | "digital safety" | "surveillance capitalism" => Some("Cybersecurity"),
        "software" | "cloud" | "cloud computing" | "programming" | "devops" | "open source" => Some("Software & Cloud"),
        "tech" | "technology" | "gadgets" | "hardware" | "smartphones" | "digital content" => Some("Consumer Tech"),
        "science" | "space" | "astronomy" | "physics" | "biology" | "marine biology" => Some("Science & Space"),
        "climate" | "climate change" | "environment" | "conservation" | "renewable energy" | "energy" | "energy efficiency" => Some("Energy & Climate"),
        "automotive" | "cars" | "evs" | "electric vehicles" | "vehicle reviews" | "vehicle recalls" | "automotive media" | "motoring" => Some("Motoring & EVs"),
        "music" | "audio" | "guitar" | "guitars" | "music gear" | "music history" | "guitar sales" | "music production" => Some("Music & Audio"),
        "video games" | "games" | "esports" => Some("Gaming"),
        "film, tv & culture" | "tv & culture" | "film" | "movies" | "tv" | "television" | "entertainment" | "pop culture" | "streaming" | "streaming services" | "science fiction" => Some("Film & TV"),
        "business" | "economy" | "finance" | "markets" | "stock market" | "banking" | "retail" | "housing" | "cost of living" | "supply chain" | "manufacturing" | "global economy" | "market trends" | "corporate restructuring" | "digital economy" | "wall street" | "asx" => Some("Business & Economy"),
        "australia" | "local news" | "bushfires" | "weather" | "community" | "social issues" | "aged care" | "immigration" | "public policy" | "government administration" => Some("Australia & Local"),
        "international relations" | "geopolitics" | "diplomacy" | "foreign policy" | "global affairs" | "humanitarian crisis" | "military strategy" | "european security" | "war economy" => Some("World News"),
        "international politics" | "arctic politics" | "government" => Some("Politics"),
        "crime" | "public safety" | "law enforcement" | "criminal investigation" | "legal" | "legal affairs" | "legal developments" | "domestic violence" | "missing persons" | "rescue operations" => Some("Law & Safety"),
        "f1" | "formula 1" | "formula e" | "supercars" | "racing" => Some("Motorsport"),
        "football" | "soccer" | "premier league" | "world cup" => Some("Football & Soccer"),
        "nba" | "nbl" | "fiba" => Some("Basketball"),
        "mountain biking" | "cycling" | "cycling technology" | "electric bikes" | "electric mountain bikes" | "outdoors" => Some("Cycling & Outdoors"),
        "health" | "wellness" | "healthcare" | "mental health" | "medicine" => Some("Health & Wellness"),
        _ => None,
    }
}

async fn load_existing_topics(state: &AppState) -> Vec<String> {
    let mut topics: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Ok(rows) = sqlx::query(
        r#"
        SELECT t AS topic
        FROM broadsheet_articles, unnest(topics) AS t
        GROUP BY t
        HAVING count(*) >= 2
        ORDER BY count(*) DESC, t ASC
        LIMIT 45
        "#,
    )
    .fetch_all(&state.pool)
    .await
    {
        for r in rows {
            let t: String = r.get("topic");
            let key = t.to_lowercase();
            if seen.insert(key) {
                topics.push(t);
            }
        }
    }

    for (name, _) in TOPIC_PROTOTYPES {
        let key = name.to_lowercase();
        if seen.insert(key) {
            topics.push((*name).to_string());
        }
    }
    topics
}

async fn consolidate_llm_topics(
    state: &AppState,
    raw_topics: &[String],
    existing_topics: &[String],
    existing_vecs: &[(String, Vec<f32>)],
) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    for raw in raw_topics {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_lowercase();

        // 1) Exact case-insensitive match against existing topics
        let mut resolved = existing_topics
            .iter()
            .find(|e| e.to_lowercase() == lower)
            .cloned();

        // 2) Alias table match
        if resolved.is_none() {
            if let Some(alias) = canonical_topic_alias(&lower) {
                resolved = Some(alias.to_string());
            }
        }

        // 3) Semantic similarity snap against existing topics via fastembed (>= 0.80 cosine)
        if resolved.is_none() && !existing_vecs.is_empty() {
            if let Ok(mut vecs) =
                embed_texts(state, vec![format!("search_query: {}", trimmed)]).await
            {
                if let Some(mut cand) = vecs.pop() {
                    normalize_vec(&mut cand);
                    let best = existing_vecs
                        .iter()
                        .map(|(name, ev)| {
                            let dot: f32 = cand.iter().zip(ev.iter()).map(|(a, b)| a * b).sum();
                            (name, dot)
                        })
                        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
                    if let Some((best_name, score)) = best {
                        if score >= 0.80 {
                            resolved = Some(best_name.clone());
                        }
                    }
                }
            }
        }

        // 4) Genuine new top-level topic: enforce Title Case and concise length
        let final_topic = resolved.unwrap_or_else(|| to_title_case_topic(trimmed));
        let word_count = final_topic.split_whitespace().count();
        if final_topic.is_empty() || word_count > 4 || final_topic.len() > 36 {
            continue;
        }
        if seen.insert(final_topic.to_lowercase()) {
            result.push(final_topic);
            if result.len() >= 2 {
                break;
            }
        }
    }

    result
}

async fn get_topic_prototype_vectors(state: &AppState) -> anyhow::Result<Vec<(&'static str, Vec<f32>)>> {
    let inputs: Vec<String> = TOPIC_PROTOTYPES.iter().map(|(_, q)| (*q).to_string()).collect();
    let mut vecs = embed_texts(state, inputs).await?;
    for v in &mut vecs {
        normalize_vec(v);
    }
    Ok(TOPIC_PROTOTYPES
        .iter()
        .map(|(name, _)| *name)
        .zip(vecs.into_iter())
        .collect())
}

fn classify_topics_by_embedding(emb: &[f32], prototypes: &[(&'static str, Vec<f32>)]) -> Vec<String> {
    if prototypes.is_empty() {
        return Vec::new();
    }
    let mut scored: Vec<(&str, f32)> = prototypes
        .iter()
        .map(|(name, pv)| {
            let dot: f32 = emb.iter().zip(pv.iter()).map(|(a, b)| a * b).sum();
            (*name, dot)
        })
        .collect();
    let mean = scored.iter().map(|(_, s)| *s).sum::<f32>() / (scored.len() as f32);
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    // Require BOTH an absolute cosine floor (0.58) AND a clear peak above the per-article mean (+0.06)
    // so off-topic articles don't get forced into an unrelated gravity-well category.
    scored
        .iter()
        .take(2)
        .filter(|(_, score)| *score >= 0.58 && *score >= mean + 0.06)
        .map(|(name, _)| (*name).to_string())
        .collect()
}

/// One-time fast CPU backfill for already-embedded articles that have empty `topics`.
pub async fn backfill_missing_topics_from_embeddings(state: &AppState) -> anyhow::Result<usize> {
    let rows = sqlx::query(
        r#"
        SELECT id, embedding::text AS emb_text
        FROM broadsheet_articles
        WHERE embedding IS NOT NULL AND cardinality(topics) = 0
        LIMIT 500
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    if rows.is_empty() {
        return Ok(0);
    }

    let topic_protos = get_topic_prototype_vectors(state).await?;
    let mut updated = 0usize;
    for r in rows {
        let id: Uuid = r.get("id");
        let emb_text: String = r.get("emb_text");
        let emb = parse_pgvector(&emb_text);
        if emb.is_empty() {
            continue;
        }
        let topics = classify_topics_by_embedding(&emb, &topic_protos);
        if !topics.is_empty() {
            sqlx::query(
                "UPDATE broadsheet_articles SET topics = $2, updated_at = now() WHERE id = $1 AND cardinality(topics) = 0",
            )
            .bind(id)
            .bind(&topics)
            .execute(&state.pool)
            .await?;
            updated += 1;
        }
    }
    if updated > 0 {
        info!(updated = updated, "Backfilled CPU topics from existing article embeddings");
    }
    Ok(updated)
}

/// Stage 1: CPU Embeddings (`fastembed` NomicEmbedTextV15), zero-shot CPU topics & 24h `pgvector` Story Clustering.
pub async fn process_stage1_embeddings_batch(state: &AppState) -> anyhow::Result<usize> {
    let mut tx = state.pool.begin().await?;
    let rows = sqlx::query(
        r#"
        SELECT id, title, COALESCE(content_text, summary_raw, '') AS body,
               word_count, importance_score, hero_image_eligible
        FROM broadsheet_articles
        WHERE ai_status = 'pending'
          AND extraction_status IN ('completed', 'paywalled', 'failed')
        ORDER BY fetched_at ASC
        LIMIT 8
        FOR UPDATE SKIP LOCKED
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;

    if rows.is_empty() {
        tx.commit().await?;
        return Ok(0);
    }

    let mut inputs = Vec::with_capacity(rows.len());
    for r in &rows {
        let title: String = r.get("title");
        let body: String = r.get("body");
        inputs.push(format!("search_document: {}\n\n{}", title, first_n_words(&body, 400)));
    }

    let embeddings = embed_texts(state, inputs).await?;
    let topic_protos = get_topic_prototype_vectors(state).await.unwrap_or_default();
    let mut processed = 0usize;

    for (r, mut emb) in rows.into_iter().zip(embeddings.into_iter()) {
        normalize_vec(&mut emb);
        let fallback_topics = if !topic_protos.is_empty() {
            classify_topics_by_embedding(&emb, &topic_protos)
        } else {
            Vec::new()
        };
        let article_id: Uuid = r.get("id");
        let title: String = r.get("title");
        let word_count: i32 = r.get("word_count");
        let importance_score: i16 = r.get("importance_score");
        let hero_image_eligible: bool = r.get("hero_image_eligible");
        let vec_str = vec_to_pgvector(&emb);

        // Story clustering: match existing cluster updated within 24 hours where cosine distance < 0.22
        let matched = sqlx::query(
            r#"
            SELECT c.id, c.centroid::text AS centroid_text, c.article_count,
                   la.importance_score AS lead_importance,
                   la.hero_image_eligible AS lead_hero_eligible
            FROM broadsheet_story_clusters c
            LEFT JOIN broadsheet_articles la ON la.id = c.lead_article_id
            WHERE c.updated_at >= now() - interval '24 hours'
              AND (c.centroid <=> $1::vector) < 0.22
            ORDER BY (c.centroid <=> $1::vector) ASC
            LIMIT 1
            "#,
        )
        .bind(&vec_str)
        .fetch_optional(&mut *tx)
        .await?;

        let cluster_id: Option<Uuid> = if let Some(c) = matched {
            let cid: Uuid = c.get("id");
            let old_centroid_text: String = c.get("centroid_text");
            let old_centroid = parse_pgvector(&old_centroid_text);
            let count: i32 = c.get("article_count");
            let lead_imp: i16 = c.get::<Option<i16>, _>("lead_importance").unwrap_or(0);
            let lead_hero: bool = c.get::<Option<bool>, _>("lead_hero_eligible").unwrap_or(false);

            let mut new_c: Vec<f32> = old_centroid
                .iter()
                .zip(emb.iter())
                .map(|(old, new)| (*old * (count as f32) + *new) / ((count + 1) as f32))
                .collect();
            normalize_vec(&mut new_c);
            let new_c_str = vec_to_pgvector(&new_c);
            let promote = importance_score > lead_imp || (hero_image_eligible && !lead_hero);

            sqlx::query(
                r#"
                UPDATE broadsheet_story_clusters
                SET centroid = $2::vector,
                    article_count = article_count + 1,
                    lead_article_id = CASE WHEN $3 THEN $4 ELSE lead_article_id END,
                    updated_at = now()
                WHERE id = $1
                "#,
            )
            .bind(cid)
            .bind(&new_c_str)
            .bind(promote)
            .bind(article_id)
            .execute(&mut *tx)
            .await?;
            Some(cid)
        } else if word_count >= 150 {
            let row = sqlx::query(
                r#"
                INSERT INTO broadsheet_story_clusters (headline, lead_article_id, centroid, article_count)
                VALUES ($1, $2, $3::vector, 1)
                RETURNING id
                "#,
            )
            .bind(&title)
            .bind(article_id)
            .bind(&vec_str)
            .fetch_one(&mut *tx)
            .await?;
            Some(row.get("id"))
        } else {
            None
        };

        sqlx::query(
            r#"
            UPDATE broadsheet_articles
            SET embedding = $2::vector,
                cluster_id = $3,
                topics = CASE WHEN cardinality(topics) = 0 THEN $4 ELSE topics END,
                ai_status = 'embedded',
                updated_at = now()
            WHERE id = $1
            "#,
        )
        .bind(article_id)
        .bind(&vec_str)
        .bind(cluster_id)
        .bind(&fallback_topics)
        .execute(&mut *tx)
        .await?;

        processed += 1;
    }

    tx.commit().await?;
    if processed > 0 {
        info!(processed = processed, "Stage 1 embedded & clustered articles");
    }
    Ok(processed)
}

/// Stage 2: LM Studio Gemma 4 Classification (`SKIP LOCKED`) with multimodal hero check & offline backoff.
pub async fn process_stage2_llm_batch(state: &AppState) -> anyhow::Result<usize> {
    let rows = sqlx::query(
        r#"
        SELECT id, title, author, COALESCE(content_text, summary_raw, '') AS body,
               local_image_path, hero_image_eligible, ai_attempts, cluster_id
        FROM broadsheet_articles
        WHERE ai_status = 'embedded' AND ai_next_retry_at <= now()
        ORDER BY published_at DESC, ai_next_retry_at ASC
        LIMIT 5
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    if rows.is_empty() {
        return Ok(0);
    }

    let schema = schemars::schema_for!(ArticleClassification);
    let schema_json = serde_json::to_value(&schema)?;
    let endpoint = format!(
        "{}/chat/completions",
        state.config.lm_studio_url.trim_end_matches('/')
    );

    // Load live existing top-level topics from Postgres and pre-embed them once per batch
    // so Gemma 4 strongly prefers existing topics while still able to introduce new broad beats.
    let existing_topics = load_existing_topics(state).await;
    let existing_topics_csv = existing_topics.join(", ");
    let existing_topic_vecs: Vec<(String, Vec<f32>)> = if !existing_topics.is_empty() {
        let inputs: Vec<String> = existing_topics
            .iter()
            .map(|t| format!("search_query: {}", t))
            .collect();
        match embed_texts(state, inputs).await {
            Ok(mut vecs) => {
                for v in &mut vecs {
                    normalize_vec(v);
                }
                existing_topics.iter().cloned().zip(vecs.into_iter()).collect()
            }
            Err(_) => Vec::new(),
        }
    } else {
        Vec::new()
    };

    let system_prompt = format!(
        "You are a sharp, no-nonsense editorial news curator. Output strict JSON matching the schema.\n\
- editorial_blurb: Neutral, informative 18-25 word summary for magazine cards.\n\
- importance_score: Integer 1 (trivial) to 10 (major breaking/landmark); typical solid news is 5-7.\n\
- topics: Pick 1-2 broad, top-level topics. STRONGLY PREFER picking verbatim from this Existing Topics list: [{existing_topics_csv}]. Only invent a new topic if the article clearly belongs to a major, recurring top-level beat not covered by any existing topic (e.g. 'Tennis', 'Architecture'). NEVER use brand/company names (e.g. BYD, Volvo, Apple, SRAM), person names (e.g. Paul McCartney, Steve Smith), single cities/countries, or narrow sub-topics (e.g. Electric Mountain Bikes, Vehicle Recalls, Blues Guitar) — map those to the broader existing topic. Use concise Title Case (1-3 words, no commas).\n\
- brass_tacks: 1 to 6 crisp, self-contained bullet points capturing what actually matters to a busy human reader (use 1-2 for short briefs, 3-4 for standard articles, up to 6 only for long deep dives — never pad with filler). Focus on concrete facts: what happened, key numbers/prices/specs/dates, who is affected, and real-world impact or takeaways. STRICT RULES: Write direct factual statements; NEVER start with 'This article...', 'The author...', 'The report...', or 'In summary...'; NEVER repeat the headline verbatim; NEVER include teasing cliffhangers or markdown bullets."
    );

    let mut completed = 0usize;
    for r in rows {
        let article_id: Uuid = r.get("id");
        let title: String = r.get("title");
        let author: Option<String> = r.get("author");
        let body: String = r.get("body");
        let local_image_path: Option<String> = r.get("local_image_path");
        let hero_image_eligible: bool = r.get("hero_image_eligible");
        let ai_attempts: i32 = r.get("ai_attempts");
        let cluster_id: Option<Uuid> = r.get("cluster_id");

        let prompt_text = format!(
            "Classify the following news article and extract its Brass Tacks key takeaways.\n\nTitle: {}\nAuthor: {}\nContent:\n{}",
            title,
            author.as_deref().unwrap_or("Unknown"),
            first_n_words(&body, 750)
        );

        let mut image_attached = false;
        let user_content: serde_json::Value = if state.config.llm_vision_enabled && hero_image_eligible {
            let mut parts = vec![serde_json::json!({
                "type": "text",
                "text": prompt_text
            })];
            if let Some(ref rel) = local_image_path {
                let full_path = state.config.media_dir.join(rel);
                if let Ok(bytes) = tokio::fs::read(&full_path).await {
                    // Convert WebP to compact 512px JPEG for LM Studio multimodal vision compatibility
                    let jpeg_b64 = tokio::task::spawn_blocking(move || -> Option<String> {
                        let img = image::load_from_memory(&bytes).ok()?;
                        let small = img.thumbnail(512, 512);
                        let mut cur = std::io::Cursor::new(Vec::new());
                        small.write_to(&mut cur, image::ImageFormat::Jpeg).ok()?;
                        Some(STANDARD.encode(cur.into_inner()))
                    })
                    .await
                    .ok()
                    .flatten();

                    if let Some(b64) = jpeg_b64 {
                        image_attached = true;
                        parts.push(serde_json::json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!("data:image/jpeg;base64,{}", b64)
                            }
                        }));
                    }
                }
            }
            serde_json::Value::Array(parts)
        } else {
            serde_json::Value::String(prompt_text)
        };

        let payload = serde_json::json!({
            "model": state.config.lm_studio_model,
            "ttl": state.config.lm_studio_ttl_seconds,
            "temperature": 0.0,
            "messages": [
                {
                    "role": "system",
                    "content": system_prompt
                },
                {
                    "role": "user",
                    "content": user_content
                }
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "article_classification",
                    "strict": true,
                    "schema": schema_json
                }
            }
        });

        let resp = state
            .http
            .post(&endpoint)
            .bearer_auth(&state.config.lm_studio_api_key)
            .timeout(std::time::Duration::from_secs(60))
            .json(&payload)
            .send()
            .await;

        let parsed: Option<ArticleClassification> = match resp {
            Ok(res) if res.status().is_success() => {
                let val: serde_json::Value = res.json().await.unwrap_or_default();
                val.pointer("/choices/0/message/content")
                    .and_then(|c| c.as_str())
                    .and_then(|s| serde_json::from_str::<ArticleClassification>(s).ok())
            }
            Ok(res) => {
                warn!(status = %res.status(), article_id = %article_id, "LM Studio returned non-200");
                None
            }
            Err(e) => {
                warn!(error = %e, article_id = %article_id, "LM Studio unreachable; scheduling backoff");
                None
            }
        };

        if let Some(cls) = parsed {
            let story_type = match cls.story_type.as_str() {
                "breaking" | "deep_dive" | "opinion" | "brief" | "clickbait" => cls.story_type.clone(),
                _ => "brief".to_string(),
            };
            let importance = cls.importance_score.clamp(1, 10) as i16;
            let hero_approved = if image_attached {
                hero_image_eligible && cls.hero_visual_approved
            } else {
                hero_image_eligible
            };
            let topics = consolidate_llm_topics(
                state,
                &cls.topics,
                &existing_topics,
                &existing_topic_vecs,
            )
            .await;
            let brass_tacks: Vec<String> = cls
                .brass_tacks
                .iter()
                .map(|b| {
                    b.trim()
                        .trim_start_matches(['-', '•', '*', ' '])
                        .trim()
                        .to_string()
                })
                .filter(|b| b.len() >= 12)
                .take(6)
                .collect();
            let meta = serde_json::json!({
                "clickbait_penalty": cls.clickbait_penalty,
                "model": state.config.lm_studio_model,
                "brass_tacks": brass_tacks,
            });

            sqlx::query(
                r#"
                UPDATE broadsheet_articles
                SET ai_status = 'completed',
                    ai_metadata = $2,
                    importance_score = $3,
                    story_type = $4,
                    editorial_blurb = $5,
                    topics = $6,
                    hero_visual_approved = $7,
                    updated_at = now()
                WHERE id = $1
                "#,
            )
            .bind(article_id)
            .bind(&meta)
            .bind(importance)
            .bind(&story_type)
            .bind(&cls.editorial_blurb)
            .bind(&topics)
            .bind(hero_approved)
            .execute(&state.pool)
            .await?;

            if let (Some(cid), Some(primary_topic)) = (cluster_id, topics.first()) {
                let _ = sqlx::query(
                    "UPDATE broadsheet_story_clusters SET primary_topic = COALESCE(primary_topic, $2) WHERE id = $1",
                )
                .bind(cid)
                .bind(primary_topic)
                .execute(&state.pool)
                .await;
            }
            completed += 1;
        } else {
            let next_attempts = ai_attempts + 1;
            let backoff_secs = (30i64 * (1i64 << next_attempts.min(10))).min(1800);
            sqlx::query(
                r#"
                UPDATE broadsheet_articles
                SET ai_attempts = $2,
                    ai_next_retry_at = now() + make_interval(secs => $3::double precision)
                WHERE id = $1
                "#,
            )
            .bind(article_id)
            .bind(next_attempts)
            .bind(backoff_secs as f64)
            .execute(&state.pool)
            .await?;
            break;
        }
    }

    if completed > 0 {
        info!(completed = completed, "Stage 2 LLM classified articles");
    }
    Ok(completed)
}
