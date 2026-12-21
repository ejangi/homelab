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
    /// 1 to 2 normalized editorial topic tags. Strongly prefer canonical topics: "Artificial Intelligence", "Cybersecurity", "Software & Cloud", "Consumer Tech", "Science & Space", "Energy & Climate", "Motoring & EVs", "Music & Audio", "Gaming", "Film, TV & Culture", "Business & Economy", "Australia & Local", "World News", "Motorsport", "Football & Soccer", "Basketball", "Cycling & Outdoors", "Health & Wellness".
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
    ("Film, TV & Culture", "search_query: movies film review cinema television series streaming Netflix Marvel Avengers actors pop culture"),
    ("Business & Economy", "search_query: business management leadership stock markets finance economy startups investing corporate strategy"),
    ("Australia & Local", "search_query: Australia Brisbane Queensland Sydney Melbourne Australian government NBN infrastructure"),
    ("World News", "search_query: international geopolitics foreign policy diplomacy elections war government parliament"),
    ("Motorsport", "search_query: Formula 1 Formula E McLaren Supercars grand prix motorsport racing championship"),
    ("Football & Soccer", "search_query: football soccer Premier League Arsenal PSG FIFA World Cup Socceroos A-League"),
    ("Basketball", "search_query: basketball NBA Golden State Warriors NBL Brisbane Bullets playoffs"),
    ("Cycling & Outdoors", "search_query: mountain biking cycling trails bicycles outdoor gear hiking adventure"),
    ("Health & Wellness", "search_query: health medicine cancer research medical breakthroughs clinical trials fitness nutrition"),
];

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

        let mut user_content = vec![serde_json::json!({
            "type": "text",
            "text": prompt_text
        })];

        if hero_image_eligible {
            if let Some(ref rel) = local_image_path {
                let full_path = state.config.media_dir.join(rel);
                if let Ok(bytes) = tokio::fs::read(&full_path).await {
                    // Convert WebP to compact JPEG for broad LM Studio multimodal vision compatibility
                    let jpeg_b64 = tokio::task::spawn_blocking(move || -> Option<String> {
                        let img = image::load_from_memory(&bytes).ok()?;
                        let small = img.thumbnail(768, 768);
                        let mut cur = std::io::Cursor::new(Vec::new());
                        small.write_to(&mut cur, image::ImageFormat::Jpeg).ok()?;
                        Some(STANDARD.encode(cur.into_inner()))
                    })
                    .await
                    .ok()
                    .flatten();

                    if let Some(b64) = jpeg_b64 {
                        user_content.push(serde_json::json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!("data:image/jpeg;base64,{}", b64)
                            }
                        }));
                    }
                }
            }
        }

        let payload = serde_json::json!({
            "model": state.config.lm_studio_model,
            "ttl": state.config.lm_studio_ttl_seconds,
            "temperature": 0.0,
            "messages": [
                {
                    "role": "system",
                    "content": "You are a sharp, no-nonsense editorial news curator. Output strict JSON matching the schema.\n\
- editorial_blurb: Neutral, informative 18-25 word summary for magazine cards.\n\
- importance_score: Integer 1 (trivial) to 10 (major breaking/landmark); typical solid news is 5-7.\n\
- topics: Pick 1-2 broad canonical topics from: Artificial Intelligence, Cybersecurity, Software & Cloud, Consumer Tech, Science & Space, Energy & Climate, Motoring & EVs, Music & Audio, Gaming, Film, TV & Culture, Business & Economy, Australia & Local, World News, Motorsport, Football & Soccer, Basketball, Cycling & Outdoors, Health & Wellness.\n\
- brass_tacks: 1 to 6 crisp, self-contained bullet points capturing what actually matters to a busy human reader (use 1-2 for short briefs, 3-4 for standard articles, up to 6 only for long deep dives — never pad with filler). Focus on concrete facts: what happened, key numbers/prices/specs/dates, who is affected, and real-world impact or takeaways. STRICT RULES: Write direct factual statements; NEVER start with 'This article...', 'The author...', 'The report...', or 'In summary...'; NEVER repeat the headline verbatim; NEVER include teasing cliffhangers or markdown bullets."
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
            let hero_approved = hero_image_eligible && cls.hero_visual_approved;
            let topics: Vec<String> = cls
                .topics
                .iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .take(3)
                .collect();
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
