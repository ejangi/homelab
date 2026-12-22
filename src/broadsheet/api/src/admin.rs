use axum::{extract::State, Json};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::{
    auth::{create_invite, AuthUser},
    error::{AppError, AppResult},
    feeds, media,
    state::AppState,
};

fn require_admin(auth: &AuthUser) -> AppResult<()> {
    if !auth.user.is_admin {
        return Err(AppError::Forbidden("Admin privileges required".to_string()));
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct QueueSummary {
    pub feed_total: i64,
    pub feed_due_now: i64,
    pub feed_failing: i64,
    pub next_feed_poll_due_at: Option<DateTime<Utc>>,

    pub extract_pending: i64,
    pub extract_completed: i64,
    pub extract_paywalled: i64,
    pub extract_failed: i64,
    pub next_extract_due_at: Option<DateTime<Utc>>,

    pub stage1_pending: i64,
    pub stage2_pending: i64,
    pub stage2_completed: i64,
    pub brass_tacks_count: i64,
    pub next_stage2_due_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct DomainRateLimitRow {
    pub domain: String,
    pub next_allowed_at: DateTime<Utc>,
    pub min_delay_ms: i32,
    pub consecutive_rate_limits: i32,
    pub last_status: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct AdminFeedRow {
    pub id: Uuid,
    pub title: String,
    pub status: String,
    pub shim_id: Option<String>,
    pub poll_interval_minutes: i32,
    pub last_polled_at: Option<DateTime<Utc>>,
    pub next_poll_due_at: Option<DateTime<Utc>>,
    pub consecutive_failures: i32,
    pub last_error: Option<String>,
    pub article_count: i64,
}

#[derive(Debug, Serialize)]
pub struct AdminOverviewResponse {
    pub server_time: DateTime<Utc>,
    pub users_count: i64,
    pub active_sessions_count: i64,
    pub articles_count: i64,
    pub clusters_count: i64,
    pub lm_studio_model: String,
    pub lm_studio_reachable: bool,
    pub extractor_reachable: bool,
    pub queues: QueueSummary,
    pub rate_limits: Vec<DomainRateLimitRow>,
    pub feeds: Vec<AdminFeedRow>,
}

pub async fn get_overview(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<AdminOverviewResponse>> {
    require_admin(&auth)?;

    let counts = sqlx::query(
        r#"
        SELECT
            (SELECT COUNT(*) FROM broadsheet_users) AS users_count,
            (SELECT COUNT(*) FROM broadsheet_user_sessions WHERE expires_at > now()) AS active_sessions_count,
            (SELECT COUNT(*) FROM broadsheet_articles) AS articles_count,
            (SELECT COUNT(*) FROM broadsheet_story_clusters) AS clusters_count
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let feed_stats = sqlx::query(
        r#"
        SELECT
            COUNT(*) AS feed_total,
            COUNT(*) FILTER (
                WHERE last_polled_at IS NULL
                   OR last_polled_at <= now() - make_interval(mins => poll_interval_minutes)
            ) AS feed_due_now,
            COUNT(*) FILTER (WHERE consecutive_failures > 0 OR last_error IS NOT NULL) AS feed_failing,
            MIN(
                CASE
                    WHEN last_polled_at IS NULL THEN now()
                    ELSE last_polled_at + make_interval(mins => poll_interval_minutes)
                END
            ) AS next_feed_poll_due_at
        FROM broadsheet_feeds
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let art_stats = sqlx::query(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE extraction_status = 'pending') AS extract_pending,
            COUNT(*) FILTER (WHERE extraction_status = 'completed') AS extract_completed,
            COUNT(*) FILTER (WHERE extraction_status = 'paywalled') AS extract_paywalled,
            COUNT(*) FILTER (WHERE extraction_status = 'failed') AS extract_failed,
            MIN(extract_next_retry_at) FILTER (WHERE extraction_status = 'pending') AS next_extract_due_at,
            COUNT(*) FILTER (WHERE ai_status = 'pending' AND extraction_status != 'pending') AS stage1_pending,
            COUNT(*) FILTER (WHERE ai_status = 'embedded') AS stage2_pending,
            COUNT(*) FILTER (WHERE ai_status = 'completed') AS stage2_completed,
            COUNT(*) FILTER (
                WHERE ai_status = 'completed'
                  AND ai_metadata ? 'brass_tacks'
                  AND jsonb_array_length(ai_metadata->'brass_tacks') > 0
            ) AS brass_tacks_count,
            MIN(ai_next_retry_at) FILTER (WHERE ai_status = 'embedded') AS next_stage2_due_at
        FROM broadsheet_articles
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let rl_rows = sqlx::query(
        r#"
        SELECT domain, next_allowed_at, min_delay_ms, consecutive_rate_limits, last_status
        FROM broadsheet_domain_rate_limits
        WHERE consecutive_rate_limits > 0 OR next_allowed_at > now()
        ORDER BY consecutive_rate_limits DESC, next_allowed_at DESC
        LIMIT 20
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let rate_limits: Vec<DomainRateLimitRow> = rl_rows
        .into_iter()
        .map(|r| DomainRateLimitRow {
            domain: r.get("domain"),
            next_allowed_at: r.get("next_allowed_at"),
            min_delay_ms: r.get("min_delay_ms"),
            consecutive_rate_limits: r.get("consecutive_rate_limits"),
            last_status: r.get("last_status"),
        })
        .collect();

    let feed_rows = sqlx::query(
        r#"
        SELECT
            f.id, f.title, f.status::text AS status, f.shim_id,
            f.poll_interval_minutes, f.last_polled_at,
            CASE
                WHEN f.last_polled_at IS NULL THEN now()
                ELSE f.last_polled_at + make_interval(mins => f.poll_interval_minutes)
            END AS next_poll_due_at,
            f.consecutive_failures, f.last_error,
            (SELECT COUNT(*) FROM broadsheet_articles a WHERE a.feed_id = f.id) AS article_count
        FROM broadsheet_feeds f
        ORDER BY f.consecutive_failures DESC, next_poll_due_at ASC NULLS FIRST
        LIMIT 60
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let feeds_list: Vec<AdminFeedRow> = feed_rows
        .into_iter()
        .map(|r| AdminFeedRow {
            id: r.get("id"),
            title: r.get("title"),
            status: r.get("status"),
            shim_id: r.get("shim_id"),
            poll_interval_minutes: r.get("poll_interval_minutes"),
            last_polled_at: r.get("last_polled_at"),
            next_poll_due_at: r.get("next_poll_due_at"),
            consecutive_failures: r.get("consecutive_failures"),
            last_error: r.get("last_error"),
            article_count: r.get("article_count"),
        })
        .collect();

    // Quick non-blocking health probes (1.5s timeout each)
    let lm_url = format!("{}/models", state.config.lm_studio_url.trim_end_matches('/'));
    let ext_url = format!("{}/healthz", state.config.extractor_url.trim_end_matches('/'));
    let (lm_res, ext_res) = tokio::join!(
        state
            .http
            .get(&lm_url)
            .timeout(std::time::Duration::from_millis(1500))
            .send(),
        state
            .http
            .get(&ext_url)
            .timeout(std::time::Duration::from_millis(1500))
            .send(),
    );
    let lm_studio_reachable = matches!(lm_res, Ok(r) if r.status().is_success());
    let extractor_reachable = matches!(ext_res, Ok(r) if r.status().is_success());

    Ok(Json(AdminOverviewResponse {
        server_time: Utc::now(),
        users_count: counts.get("users_count"),
        active_sessions_count: counts.get("active_sessions_count"),
        articles_count: counts.get("articles_count"),
        clusters_count: counts.get("clusters_count"),
        lm_studio_model: state.config.lm_studio_model.clone(),
        lm_studio_reachable,
        extractor_reachable,
        queues: QueueSummary {
            feed_total: feed_stats.get("feed_total"),
            feed_due_now: feed_stats.get("feed_due_now"),
            feed_failing: feed_stats.get("feed_failing"),
            next_feed_poll_due_at: feed_stats.get("next_feed_poll_due_at"),
            extract_pending: art_stats.get("extract_pending"),
            extract_completed: art_stats.get("extract_completed"),
            extract_paywalled: art_stats.get("extract_paywalled"),
            extract_failed: art_stats.get("extract_failed"),
            next_extract_due_at: art_stats.get("next_extract_due_at"),
            stage1_pending: art_stats.get("stage1_pending"),
            stage2_pending: art_stats.get("stage2_pending"),
            stage2_completed: art_stats.get("stage2_completed"),
            brass_tacks_count: art_stats.get("brass_tacks_count"),
            next_stage2_due_at: art_stats.get("next_stage2_due_at"),
        },
        rate_limits,
        feeds: feeds_list,
    }))
}

#[derive(Debug, Deserialize)]
pub struct CreateInviteRequest {
    pub username: String,
    pub display_name: String,
    #[serde(default)]
    pub is_admin: bool,
}

#[derive(Debug, Serialize)]
pub struct CreateInviteResponse {
    pub invite_url: String,
}

pub async fn create_user_invite(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CreateInviteRequest>,
) -> AppResult<Json<CreateInviteResponse>> {
    require_admin(&auth)?;
    let username = req.username.trim();
    let display_name = req.display_name.trim();
    if username.is_empty() || display_name.is_empty() {
        return Err(AppError::BadRequest(
            "username and display_name are required".to_string(),
        ));
    }
    let invite_url = create_invite(
        &state.pool,
        username,
        display_name,
        req.is_admin,
        &state.config.webauthn_rp_origin,
    )
    .await?;
    Ok(Json(CreateInviteResponse { invite_url }))
}

pub async fn trigger_poll_due(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<serde_json::Value>> {
    require_admin(&auth)?;
    let st = state.clone();
    tokio::spawn(async move {
        let _ = feeds::poll_due_feeds(&st).await;
    });
    Ok(Json(serde_json::json!({ "ok": true, "message": "Triggered feed poll cycle in background" })))
}

pub async fn reset_backoffs(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<serde_json::Value>> {
    require_admin(&auth)?;
    sqlx::query(
        "UPDATE broadsheet_domain_rate_limits SET consecutive_rate_limits = 0, next_allowed_at = now()",
    )
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE broadsheet_articles SET ai_next_retry_at = now(), ai_attempts = 0 WHERE ai_status = 'embedded'",
    )
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "UPDATE broadsheet_articles SET extract_next_retry_at = now() WHERE extraction_status = 'pending'",
    )
    .execute(&state.pool)
    .await?;
    *state.lm_studio_backoff_until.write().await = None;
    Ok(Json(serde_json::json!({ "ok": true, "message": "Cleared domain & AI backoffs" })))
}

pub async fn trigger_image_gc(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<serde_json::Value>> {
    require_admin(&auth)?;
    let deleted = media::run_image_gc(&state.pool, &state.config.media_dir).await?;
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}
