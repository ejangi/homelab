use axum::{
    extract::{Query, State},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::AppResult,
    feeds::{fetch_user_subscriptions, media_url_from_path},
    memory::record_preference_signal,
    models::{
        DeltaSyncResponse, SyncArticleDto, SyncEventsRequest, SyncEventsResponse,
        UserArticleStateDto,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct SyncQuery {
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
struct SyncCursor {
    ts: DateTime<Utc>,
    id: Uuid,
}

fn encode_sync_cursor(ts: DateTime<Utc>, id: Uuid) -> String {
    let raw = serde_json::to_vec(&SyncCursor { ts, id }).unwrap_or_default();
    URL_SAFE_NO_PAD.encode(raw)
}

fn decode_sync_cursor(cursor: &str) -> Option<SyncCursor> {
    let bytes = URL_SAFE_NO_PAD.decode(cursor).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[utoipa::path(
    get,
    path = "/api/v1/sync",
    responses((status = 200, body = DeltaSyncResponse))
)]
pub async fn delta_sync(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<SyncQuery>,
) -> AppResult<Json<DeltaSyncResponse>> {
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let server_time = Utc::now();
    let parsed_cursor = q.cursor.as_deref().and_then(decode_sync_cursor);

    let subscriptions =
        fetch_user_subscriptions(&state.pool, auth.user.id, parsed_cursor.as_ref().map(|c| c.ts))
            .await?;

    let article_rows = if let Some(ref c) = parsed_cursor {
        sqlx::query(
            r#"
            SELECT a.id, a.feed_id, a.guid, a.canonical_url, a.title, a.author,
                   a.published_at, a.updated_at, a.summary_raw, a.content_html, a.content_text,
                   a.word_count, a.expected_read_seconds, a.is_paywalled, a.local_image_path,
                   a.hero_image_eligible, a.hero_visual_approved, a.importance_score,
                   a.story_type, a.editorial_blurb, a.topics, a.cluster_id
            FROM broadsheet_articles a
            JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
            WHERE (a.updated_at, a.id) > ($2, $3)
            ORDER BY a.updated_at ASC, a.id ASC
            LIMIT $4
            "#,
        )
        .bind(auth.user.id)
        .bind(c.ts)
        .bind(c.id)
        .bind(limit + 1)
        .fetch_all(&state.pool)
        .await?
    } else {
        // Initial sync: all bookmarked articles + last 7 days of articles
        let seven_days_ago = server_time - Duration::days(7);
        sqlx::query(
            r#"
            SELECT a.id, a.feed_id, a.guid, a.canonical_url, a.title, a.author,
                   a.published_at, a.updated_at, a.summary_raw, a.content_html, a.content_text,
                   a.word_count, a.expected_read_seconds, a.is_paywalled, a.local_image_path,
                   a.hero_image_eligible, a.hero_visual_approved, a.importance_score,
                   a.story_type, a.editorial_blurb, a.topics, a.cluster_id
            FROM broadsheet_articles a
            JOIN broadsheet_user_subscriptions us ON us.feed_id = a.feed_id AND us.user_id = $1
            LEFT JOIN broadsheet_user_article_states uas ON uas.article_id = a.id AND uas.user_id = $1
            WHERE a.published_at >= $2 OR uas.bookmarked_at IS NOT NULL
            ORDER BY a.updated_at ASC, a.id ASC
            LIMIT $3
            "#,
        )
        .bind(auth.user.id)
        .bind(seven_days_ago)
        .bind(limit + 1)
        .fetch_all(&state.pool)
        .await?
    };

    let has_more = article_rows.len() as i64 > limit;
    let articles: Vec<SyncArticleDto> = article_rows
        .iter()
        .take(limit as usize)
        .map(|r| SyncArticleDto {
            id: r.get("id"),
            feed_id: r.get("feed_id"),
            guid: r.get("guid"),
            canonical_url: r.get("canonical_url"),
            title: r.get("title"),
            author: r.get("author"),
            published_at: r.get("published_at"),
            updated_at: r.get("updated_at"),
            summary_raw: r.get("summary_raw"),
            content_html: r.get("content_html"),
            content_text: r.get("content_text"),
            word_count: r.get("word_count"),
            expected_read_seconds: r.get("expected_read_seconds"),
            is_paywalled: r.get("is_paywalled"),
            image_url: media_url_from_path(r.get("local_image_path")),
            hero_image_eligible: r.get("hero_image_eligible"),
            hero_visual_approved: r.get("hero_visual_approved"),
            importance_score: r.get("importance_score"),
            story_type: r.get("story_type"),
            editorial_blurb: r.get("editorial_blurb"),
            topics: r.get("topics"),
            cluster_id: r.get("cluster_id"),
        })
        .collect();

    let state_rows = sqlx::query(
        r#"
        SELECT article_id, first_seen_at, read_at, bookmarked_at, dwell_seconds,
               max_scroll_depth, impression_count, explicit_feedback, updated_at
        FROM broadsheet_user_article_states
        WHERE user_id = $1
          AND ($2::timestamptz IS NULL OR updated_at >= $2)
        ORDER BY updated_at ASC
        LIMIT 1000
        "#,
    )
    .bind(auth.user.id)
    .bind(parsed_cursor.as_ref().map(|c| c.ts))
    .fetch_all(&state.pool)
    .await?;

    let states: Vec<UserArticleStateDto> = state_rows
        .into_iter()
        .map(|r| UserArticleStateDto {
            article_id: r.get("article_id"),
            first_seen_at: r.get("first_seen_at"),
            read_at: r.get("read_at"),
            bookmarked_at: r.get("bookmarked_at"),
            dwell_seconds: r.get("dwell_seconds"),
            max_scroll_depth: r.get("max_scroll_depth"),
            impression_count: r.get("impression_count"),
            explicit_feedback: r.get("explicit_feedback"),
            updated_at: r.get("updated_at"),
        })
        .collect();

    let next_cursor = if let Some(last) = articles.last() {
        encode_sync_cursor(last.updated_at, last.id)
    } else {
        encode_sync_cursor(server_time, Uuid::nil())
    };

    Ok(Json(DeltaSyncResponse {
        next_cursor,
        has_more,
        server_time,
        subscriptions,
        articles,
        states,
        deleted_article_ids: Vec::new(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/sync/events",
    request_body = SyncEventsRequest,
    responses((status = 200, body = SyncEventsResponse))
)]
pub async fn ingest_sync_events(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<SyncEventsRequest>,
) -> AppResult<Json<SyncEventsResponse>> {
    let mut accepted = 0usize;
    let mut duplicates_skipped = 0usize;

    for ev in req.events {
        // Idempotency gate via broadsheet_processed_sync_events
        let inserted = sqlx::query(
            r#"
            INSERT INTO broadsheet_processed_sync_events (event_id, user_id)
            VALUES ($1, $2)
            ON CONFLICT (event_id) DO NOTHING
            "#,
        )
        .bind(ev.event_id)
        .bind(auth.user.id)
        .execute(&state.pool)
        .await?;

        if inserted.rows_affected() == 0 {
            duplicates_skipped += 1;
            continue;
        }

        // Ensure article exists
        let art_exists: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM broadsheet_articles WHERE id = $1",
        )
        .bind(ev.article_id)
        .fetch_optional(&state.pool)
        .await?;

        if art_exists.is_none() {
            continue;
        }

        // Ensure state row exists
        sqlx::query(
            r#"
            INSERT INTO broadsheet_user_article_states (user_id, article_id, first_seen_at, updated_at)
            VALUES ($1, $2, $3, now())
            ON CONFLICT (user_id, article_id) DO NOTHING
            "#,
        )
        .bind(auth.user.id)
        .bind(ev.article_id)
        .bind(ev.occurred_at)
        .execute(&state.pool)
        .await?;

        let mut signal_weight: f32 = 0.0;

        match ev.event_type.as_str() {
            "read_progress" => {
                let delta = ev.dwell_seconds_delta.unwrap_or(0).max(0);
                let scroll = ev.max_scroll_depth.unwrap_or(0.0).clamp(0.0, 1.0);
                let updated = sqlx::query(
                    r#"
                    UPDATE broadsheet_user_article_states
                    SET dwell_seconds = dwell_seconds + $3,
                        max_scroll_depth = GREATEST(max_scroll_depth, $4),
                        first_seen_at = COALESCE(first_seen_at, $5),
                        read_at = CASE WHEN $4 >= 0.50 OR (dwell_seconds + $3) >= 4 THEN COALESCE(read_at, $5) ELSE read_at END,
                        updated_at = now()
                    WHERE user_id = $1 AND article_id = $2
                    RETURNING dwell_seconds, max_scroll_depth
                    "#,
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .bind(delta)
                .bind(scroll)
                .bind(ev.occurred_at)
                .fetch_one(&state.pool)
                .await?;

                let total_dwell: i32 = updated.get("dwell_seconds");
                let total_scroll: f32 = updated.get("max_scroll_depth");
                // Standard Brass Tacks read (dwell >= 4s) gives +0.4;
                // scrolling past 50% of the article with dwell >= 4s earns bonus points (+1.0).
                // Quick closes have no bounce penalty.
                if total_scroll >= 0.50 && total_dwell >= 4 {
                    signal_weight = 1.0;
                } else if total_dwell >= 4 || total_scroll >= 0.50 {
                    signal_weight = 0.4;
                }
            }
            "mark_read" => {
                sqlx::query(
                    "UPDATE broadsheet_user_article_states SET read_at = COALESCE(read_at, $3), updated_at = now() WHERE user_id = $1 AND article_id = $2",
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .bind(ev.occurred_at)
                .execute(&state.pool)
                .await?;
            }
            "mark_unread" => {
                sqlx::query(
                    "UPDATE broadsheet_user_article_states SET read_at = NULL, updated_at = now() WHERE user_id = $1 AND article_id = $2",
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .execute(&state.pool)
                .await?;
            }
            "bookmark" => {
                sqlx::query(
                    "UPDATE broadsheet_user_article_states SET bookmarked_at = COALESCE(bookmarked_at, $3), updated_at = now() WHERE user_id = $1 AND article_id = $2",
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .bind(ev.occurred_at)
                .execute(&state.pool)
                .await?;
                signal_weight = 1.5;
            }
            "unbookmark" => {
                sqlx::query(
                    "UPDATE broadsheet_user_article_states SET bookmarked_at = NULL, updated_at = now() WHERE user_id = $1 AND article_id = $2",
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .execute(&state.pool)
                .await?;
            }
            "impression" => {
                let row = sqlx::query(
                    r#"
                    UPDATE broadsheet_user_article_states
                    SET impression_count = impression_count + 1,
                        first_seen_at = COALESCE(first_seen_at, $3),
                        updated_at = now()
                    WHERE user_id = $1 AND article_id = $2
                    RETURNING impression_count, read_at
                    "#,
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .bind(ev.occurred_at)
                .fetch_one(&state.pool)
                .await?;
                let imp: i32 = row.get("impression_count");
                let read_at: Option<DateTime<Utc>> = row.get("read_at");
                if imp >= 2 && read_at.is_none() {
                    signal_weight = -0.2;
                }
            }
            "explicit_feedback" => {
                let val = ev.feedback_value.unwrap_or(0).clamp(-2, 2);
                sqlx::query(
                    "UPDATE broadsheet_user_article_states SET explicit_feedback = $3, updated_at = now() WHERE user_id = $1 AND article_id = $2",
                )
                .bind(auth.user.id)
                .bind(ev.article_id)
                .bind(val)
                .execute(&state.pool)
                .await?;
                signal_weight = val as f32;
            }
            "share" => {
                signal_weight = 1.5;
            }
            "cluster_expand" => {
                signal_weight = 1.0;
            }
            _ => {}
        }

        if signal_weight.abs() >= 0.2 {
            let _ = record_preference_signal(&state.pool, auth.user.id, ev.article_id, signal_weight)
                .await;
        }
        accepted += 1;
    }

    Ok(Json(SyncEventsResponse {
        accepted,
        duplicates_skipped,
    }))
}
