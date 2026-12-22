use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::{
    ai::{embed_query_text, vec_to_pgvector},
    auth::AuthUser,
    error::{AppError, AppResult},
    feeds::media_url_from_path,
    models::{
        ArticleDetailDto, ArticleSummaryDto, ClusterSiblingDto, PaginatedArticlesResponse,
        TopicSummaryDto,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ChronologicalQuery {
    pub cursor: Option<String>,
    pub limit: Option<i64>,
    pub unread_only: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PageCursor {
    ts: DateTime<Utc>,
    id: Uuid,
}

fn encode_cursor(ts: DateTime<Utc>, id: Uuid) -> String {
    let json = serde_json::to_vec(&PageCursor { ts, id }).unwrap_or_default();
    URL_SAFE_NO_PAD.encode(json)
}

fn decode_cursor(raw: &str) -> Option<PageCursor> {
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub async fn load_cluster_siblings_map(
    pool: &PgPool,
    cluster_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<ClusterSiblingDto>>, sqlx::Error> {
    if cluster_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(
        r#"
        SELECT a.id AS article_id, a.cluster_id, a.feed_id, f.title AS feed_title,
               a.title, a.canonical_url, a.published_at
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        WHERE a.cluster_id = ANY($1)
        ORDER BY a.importance_score DESC, a.published_at DESC
        "#,
    )
    .bind(cluster_ids)
    .fetch_all(pool)
    .await?;

    let mut map: HashMap<Uuid, Vec<ClusterSiblingDto>> = HashMap::new();
    for r in rows {
        let cid: Uuid = r.get("cluster_id");
        map.entry(cid).or_default().push(ClusterSiblingDto {
            article_id: r.get("article_id"),
            feed_id: r.get("feed_id"),
            feed_title: r.get("feed_title"),
            title: r.get("title"),
            canonical_url: r.get("canonical_url"),
            published_at: r.get("published_at"),
        });
    }
    Ok(map)
}

pub fn attach_cluster_siblings(
    articles: &mut [ArticleSummaryDto],
    map: &HashMap<Uuid, Vec<ClusterSiblingDto>>,
) {
    for art in articles.iter_mut() {
        if let Some(cid) = art.cluster_id {
            if let Some(all) = map.get(&cid) {
                art.cluster_siblings = all
                    .iter()
                    .filter(|s| s.article_id != art.id)
                    .take(3)
                    .cloned()
                    .collect();
            }
        }
    }
}

pub fn row_to_article_summary(r: &sqlx::postgres::PgRow) -> ArticleSummaryDto {
    ArticleSummaryDto {
        id: r.get("id"),
        feed_id: r.get("feed_id"),
        feed_title: r.get("feed_title"),
        feed_logo_url: media_url_from_path(r.get("feed_logo_path")),
        feed_logo_format: r.get("feed_logo_format"),
        feed_brand_color_hex: r.get("feed_brand_color_hex"),
        canonical_url: r.get("canonical_url"),
        title: r.get("title"),
        author: r.get("author"),
        published_at: r.get("published_at"),
        summary_raw: r.get("summary_raw"),
        editorial_blurb: r.get("editorial_blurb"),
        word_count: r.get("word_count"),
        expected_read_seconds: r.get("expected_read_seconds"),
        is_paywalled: r.get("is_paywalled"),
        image_url: media_url_from_path(r.get("local_image_path")),
        image_width: r.get("image_width"),
        image_height: r.get("image_height"),
        hero_image_eligible: r.get("hero_image_eligible"),
        hero_visual_approved: r.get("hero_visual_approved"),
        importance_score: r.get("importance_score"),
        story_type: r.get("story_type"),
        topics: r.get("topics"),
        cluster_id: r.get("cluster_id"),
        cluster_siblings: Vec::new(),
        reason_badge: None,
        read_at: r.get("read_at"),
        bookmarked_at: r.get("bookmarked_at"),
        explicit_feedback: r.get::<Option<i16>, _>("explicit_feedback").unwrap_or(0),
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/feed/chronological",
    responses((status = 200, body = PaginatedArticlesResponse))
)]
pub async fn feed_chronological(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<ChronologicalQuery>,
) -> AppResult<Json<PaginatedArticlesResponse>> {
    let limit = q.limit.unwrap_or(30).clamp(1, 100);
    let unread_only = q.unread_only.unwrap_or(false);
    let cursor = q.cursor.as_deref().and_then(decode_cursor);

    let rows = sqlx::query(
        r#"
        SELECT
            a.id, a.feed_id, COALESCE(us.custom_title, f.title) AS feed_title,
            f.logo_path AS feed_logo_path, f.logo_format AS feed_logo_format,
            f.brand_color_hex AS feed_brand_color_hex,
            a.canonical_url, a.title, a.author, a.published_at, a.summary_raw,
            a.editorial_blurb, a.word_count, a.expected_read_seconds, a.is_paywalled,
            a.local_image_path, a.image_width, a.image_height,
            a.hero_image_eligible, a.hero_visual_approved,
            a.importance_score, a.story_type, a.topics, a.cluster_id,
            uas.read_at, uas.bookmarked_at, uas.explicit_feedback
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        WHERE us.is_muted = FALSE
          AND ($2 = FALSE OR uas.read_at IS NULL)
          AND ($3::timestamptz IS NULL OR (a.published_at, a.id) < ($3, $4))
        ORDER BY a.published_at DESC, a.id DESC
        LIMIT $5
        "#,
    )
    .bind(auth.user.id)
    .bind(unread_only)
    .bind(cursor.as_ref().map(|c| c.ts))
    .bind(cursor.as_ref().map(|c| c.id).unwrap_or(Uuid::nil()))
    .bind(limit + 1)
    .fetch_all(&state.pool)
    .await?;

    let has_more = rows.len() as i64 > limit;
    let mut articles: Vec<ArticleSummaryDto> = rows
        .iter()
        .take(limit as usize)
        .map(row_to_article_summary)
        .collect();

    let cids: Vec<Uuid> = articles.iter().filter_map(|a| a.cluster_id).collect();
    let cmap = load_cluster_siblings_map(&state.pool, &cids).await?;
    attach_cluster_siblings(&mut articles, &cmap);

    let next_cursor = if has_more {
        articles.last().map(|a| encode_cursor(a.published_at, a.id))
    } else {
        None
    };

    Ok(Json(PaginatedArticlesResponse {
        articles,
        next_cursor,
        has_more,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/feed/channels/{feed_id}",
    params(("feed_id" = Uuid, Path, description = "Feed ID")),
    responses((status = 200, body = PaginatedArticlesResponse))
)]
pub async fn feed_channel(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(feed_id): Path<Uuid>,
    Query(q): Query<ChronologicalQuery>,
) -> AppResult<Json<PaginatedArticlesResponse>> {
    let limit = q.limit.unwrap_or(30).clamp(1, 100);
    let unread_only = q.unread_only.unwrap_or(false);
    let cursor = q.cursor.as_deref().and_then(decode_cursor);

    let rows = sqlx::query(
        r#"
        SELECT
            a.id, a.feed_id, COALESCE(us.custom_title, f.title) AS feed_title,
            f.logo_path AS feed_logo_path, f.logo_format AS feed_logo_format,
            f.brand_color_hex AS feed_brand_color_hex,
            a.canonical_url, a.title, a.author, a.published_at, a.summary_raw,
            a.editorial_blurb, a.word_count, a.expected_read_seconds, a.is_paywalled,
            a.local_image_path, a.image_width, a.image_height,
            a.hero_image_eligible, a.hero_visual_approved,
            a.importance_score, a.story_type, a.topics, a.cluster_id,
            uas.read_at, uas.bookmarked_at, uas.explicit_feedback
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        WHERE a.feed_id = $2
          AND ($3 = FALSE OR uas.read_at IS NULL)
          AND ($4::timestamptz IS NULL OR (a.published_at, a.id) < ($4, $5))
        ORDER BY a.published_at DESC, a.id DESC
        LIMIT $6
        "#,
    )
    .bind(auth.user.id)
    .bind(feed_id)
    .bind(unread_only)
    .bind(cursor.as_ref().map(|c| c.ts))
    .bind(cursor.as_ref().map(|c| c.id).unwrap_or(Uuid::nil()))
    .bind(limit + 1)
    .fetch_all(&state.pool)
    .await?;

    let has_more = rows.len() as i64 > limit;
    let mut articles: Vec<ArticleSummaryDto> = rows
        .iter()
        .take(limit as usize)
        .map(row_to_article_summary)
        .collect();
    let cids: Vec<Uuid> = articles.iter().filter_map(|a| a.cluster_id).collect();
    let cmap = load_cluster_siblings_map(&state.pool, &cids).await?;
    attach_cluster_siblings(&mut articles, &cmap);

    let next_cursor = if has_more {
        articles.last().map(|a| encode_cursor(a.published_at, a.id))
    } else {
        None
    };

    Ok(Json(PaginatedArticlesResponse {
        articles,
        next_cursor,
        has_more,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/feed/topics",
    responses((status = 200, body = Vec<TopicSummaryDto>))
)]
pub async fn list_topics(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<Vec<TopicSummaryDto>>> {
    let rows = sqlx::query(
        r#"
        SELECT t.topic,
               COUNT(*) AS article_count,
               COUNT(*) FILTER (WHERE uas.read_at IS NULL) AS unread_count
        FROM broadsheet_articles a
        JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        CROSS JOIN LATERAL unnest(a.topics) AS t(topic)
        WHERE us.is_muted = FALSE
        GROUP BY t.topic
        ORDER BY unread_count DESC, article_count DESC, t.topic ASC
        LIMIT 50
        "#,
    )
    .bind(auth.user.id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(
        rows.into_iter()
            .map(|r| TopicSummaryDto {
                topic: r.get("topic"),
                article_count: r.get("article_count"),
                unread_count: r.get("unread_count"),
            })
            .collect(),
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/feed/topics/{topic}",
    params(("topic" = String, Path, description = "Topic tag")),
    responses((status = 200, body = PaginatedArticlesResponse))
)]
pub async fn feed_topic(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(topic): Path<String>,
    Query(q): Query<ChronologicalQuery>,
) -> AppResult<Json<PaginatedArticlesResponse>> {
    let limit = q.limit.unwrap_or(30).clamp(1, 100);
    let unread_only = q.unread_only.unwrap_or(false);
    let cursor = q.cursor.as_deref().and_then(decode_cursor);

    let rows = sqlx::query(
        r#"
        SELECT
            a.id, a.feed_id, COALESCE(us.custom_title, f.title) AS feed_title,
            f.logo_path AS feed_logo_path, f.logo_format AS feed_logo_format,
            f.brand_color_hex AS feed_brand_color_hex,
            a.canonical_url, a.title, a.author, a.published_at, a.summary_raw,
            a.editorial_blurb, a.word_count, a.expected_read_seconds, a.is_paywalled,
            a.local_image_path, a.image_width, a.image_height,
            a.hero_image_eligible, a.hero_visual_approved,
            a.importance_score, a.story_type, a.topics, a.cluster_id,
            uas.read_at, uas.bookmarked_at, uas.explicit_feedback
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        WHERE us.is_muted = FALSE
          AND $2 = ANY(a.topics)
          AND ($3 = FALSE OR uas.read_at IS NULL)
          AND ($4::timestamptz IS NULL OR (a.published_at, a.id) < ($4, $5))
        ORDER BY a.published_at DESC, a.id DESC
        LIMIT $6
        "#,
    )
    .bind(auth.user.id)
    .bind(&topic)
    .bind(unread_only)
    .bind(cursor.as_ref().map(|c| c.ts))
    .bind(cursor.as_ref().map(|c| c.id).unwrap_or(Uuid::nil()))
    .bind(limit + 1)
    .fetch_all(&state.pool)
    .await?;

    let has_more = rows.len() as i64 > limit;
    let mut articles: Vec<ArticleSummaryDto> = rows
        .iter()
        .take(limit as usize)
        .map(row_to_article_summary)
        .collect();
    let cids: Vec<Uuid> = articles.iter().filter_map(|a| a.cluster_id).collect();
    let cmap = load_cluster_siblings_map(&state.pool, &cids).await?;
    attach_cluster_siblings(&mut articles, &cmap);

    let next_cursor = if has_more {
        articles.last().map(|a| encode_cursor(a.published_at, a.id))
    } else {
        None
    };

    Ok(Json(PaginatedArticlesResponse {
        articles,
        next_cursor,
        has_more,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/articles/{article_id}",
    params(("article_id" = Uuid, Path, description = "Article ID")),
    responses((status = 200, body = ArticleDetailDto))
)]
pub async fn get_article(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(article_id): Path<Uuid>,
) -> AppResult<Json<ArticleDetailDto>> {
    let row = sqlx::query(
        r#"
        SELECT
            a.id, a.feed_id, COALESCE(us.custom_title, f.title) AS feed_title,
            f.logo_path AS feed_logo_path, f.logo_format AS feed_logo_format,
            f.brand_color_hex AS feed_brand_color_hex,
            a.canonical_url, a.title, a.author, a.published_at, a.summary_raw,
            a.editorial_blurb, a.word_count, a.expected_read_seconds, a.is_paywalled,
            a.local_image_path, a.image_width, a.image_height,
            a.hero_image_eligible, a.hero_visual_approved,
            a.importance_score, a.story_type, a.topics, a.cluster_id,
            a.content_html, a.content_text, a.ai_status::text AS ai_status, a.ai_metadata,
            uas.read_at, uas.bookmarked_at, uas.explicit_feedback
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        LEFT JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        WHERE a.id = $2
        "#,
    )
    .bind(auth.user.id)
    .bind(article_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound("Article not found".to_string()))?;

    let mut summary = row_to_article_summary(&row);
    if let Some(cid) = summary.cluster_id {
        let cmap = load_cluster_siblings_map(&state.pool, &[cid]).await?;
        attach_cluster_siblings(std::slice::from_mut(&mut summary), &cmap);
    }

    let raw_html: Option<String> = row.get("content_html");
    let proxied_html = raw_html
        .map(|h| crate::media::rewrite_inline_images_to_proxy(&h, &state.config.session_secret));

    Ok(Json(ArticleDetailDto {
        summary,
        content_html: proxied_html,
        content_text: row.get("content_text"),
        ai_status: row.get("ai_status"),
        ai_metadata: row.get("ai_metadata"),
    }))
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q: String,
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/search",
    responses((status = 200, body = PaginatedArticlesResponse))
)]
pub async fn search_articles(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PaginatedArticlesResponse>> {
    let query_text = q.q.trim();
    if query_text.is_empty() {
        return Ok(Json(PaginatedArticlesResponse {
            articles: Vec::new(),
            next_cursor: None,
            has_more: false,
        }));
    }
    let limit = q.limit.unwrap_or(25).clamp(1, 50);
    let query_vec: Option<String> = embed_query_text(&state, query_text)
        .await
        .ok()
        .map(|v| vec_to_pgvector(&v));

    let rows = sqlx::query(
        r#"
        SELECT
            a.id, a.feed_id, COALESCE(us.custom_title, f.title) AS feed_title,
            f.logo_path AS feed_logo_path, f.logo_format AS feed_logo_format,
            f.brand_color_hex AS feed_brand_color_hex,
            a.canonical_url, a.title, a.author, a.published_at, a.summary_raw,
            a.editorial_blurb, a.word_count, a.expected_read_seconds, a.is_paywalled,
            a.local_image_path, a.image_width, a.image_height,
            a.hero_image_eligible, a.hero_visual_approved,
            a.importance_score, a.story_type, a.topics, a.cluster_id,
            uas.read_at, uas.bookmarked_at, uas.explicit_feedback,
            (
                COALESCE(ts_rank_cd(a.search_tsv, websearch_to_tsquery('english', $2)), 0.0) * 2.0
                + CASE
                    WHEN $3::text IS NOT NULL AND a.embedding IS NOT NULL
                    THEN GREATEST(0.0, 1.0 - (a.embedding <=> $3::vector))
                    ELSE 0.0
                  END
            ) AS hybrid_score
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
        LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
        WHERE a.search_tsv @@ websearch_to_tsquery('english', $2)
           OR ($3::text IS NOT NULL AND a.embedding IS NOT NULL AND (a.embedding <=> $3::vector) < 0.45)
        ORDER BY hybrid_score DESC, a.published_at DESC
        LIMIT $4
        "#,
    )
    .bind(auth.user.id)
    .bind(query_text)
    .bind(query_vec)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    let mut articles: Vec<ArticleSummaryDto> = rows.iter().map(row_to_article_summary).collect();
    let cids: Vec<Uuid> = articles.iter().filter_map(|a| a.cluster_id).collect();
    let cmap = load_cluster_siblings_map(&state.pool, &cids).await?;
    attach_cluster_siblings(&mut articles, &cmap);

    Ok(Json(PaginatedArticlesResponse {
        articles,
        next_cursor: None,
        has_more: false,
    }))
}
