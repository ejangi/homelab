use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use rand::Rng;
use serde::Deserialize;
use sqlx::{PgPool, Row};
use tokio::task::JoinSet;
use tracing::{info, warn};
use url::Url;
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{AppError, AppResult},
    media::{normalize_and_save_logo, normalize_svg_markup, process_feature_image_candidates},
    models::{
        CreateFeedRequest, FeedSubscriptionDto, LogoCandidate, ProbeRequest, ProbeResponse,
        UpdateFeedRequest,
    },
    state::AppState,
};

#[derive(Debug, Deserialize)]
struct ExtractorExtractResponse {
    title: String,
    author: Option<String>,
    published_at: Option<String>,
    content_html: String,
    content_text: String,
    word_count: i32,
    is_paywalled: bool,
    image_candidates: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ExtractorShimItemsResponse {
    items: Vec<ExtractorShimItem>,
}

#[derive(Debug, Deserialize)]
struct ExtractorShimItem {
    guid: String,
    canonical_url: String,
    title: String,
    author: Option<String>,
    published_at: String,
    summary_raw: Option<String>,
    source_image_url: Option<String>,
}

pub fn media_url_from_path(path: Option<String>) -> Option<String> {
    path.map(|p| format!("/news/media/{}", p.trim_start_matches('/')))
}

#[utoipa::path(
    post,
    path = "/api/v1/feeds/probe",
    request_body = ProbeRequest,
    responses((status = 200, body = ProbeResponse))
)]
pub async fn probe_feed(
    State(state): State<AppState>,
    _auth: AuthUser,
    Json(req): Json<ProbeRequest>,
) -> AppResult<Json<ProbeResponse>> {
    let url = format!("{}/probe", state.config.extractor_url.trim_end_matches('/'));
    let resp = state
        .http
        .post(&url)
        .json(&serde_json::json!({ "url": req.url }))
        .send()
        .await
        .map_err(|e| AppError::Upstream(format!("Extractor probe failed: {}", e)))?;

    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(AppError::Upstream(format!("Extractor returned error: {}", body)));
    }

    let parsed: ProbeResponse = resp
        .json()
        .await
        .map_err(|e| AppError::Upstream(format!("Invalid extractor response: {}", e)))?;
    Ok(Json(parsed))
}

#[utoipa::path(
    get,
    path = "/api/v1/feeds",
    responses((status = 200, body = Vec<FeedSubscriptionDto>))
)]
pub async fn list_feeds(
    State(state): State<AppState>,
    auth: AuthUser,
) -> AppResult<Json<Vec<FeedSubscriptionDto>>> {
    let subs = fetch_user_subscriptions(&state.pool, auth.user.id, None).await?;
    Ok(Json(subs))
}

pub async fn fetch_user_subscriptions(
    pool: &PgPool,
    user_id: Uuid,
    since: Option<DateTime<Utc>>,
) -> Result<Vec<FeedSubscriptionDto>, sqlx::Error> {
    let rows = sqlx::query(
        r#"
        SELECT
            f.id AS feed_id,
            f.site_url,
            f.feed_url,
            f.title,
            us.custom_title,
            f.description,
            us.folder,
            us.is_muted,
            f.poll_interval_minutes,
            f.status::text AS status,
            f.shim_id,
            f.logo_path,
            f.logo_format,
            f.brand_color_hex,
            f.last_polled_at,
            f.last_error,
            us.updated_at,
            (
                SELECT COUNT(*)
                FROM broadsheet_articles a
                LEFT JOIN broadsheet_user_article_states uas
                    ON uas.article_id = a.id AND uas.user_id = us.user_id
                WHERE a.feed_id = f.id AND uas.read_at IS NULL
            ) AS unread_count
        FROM broadsheet_user_subscriptions us
        JOIN broadsheet_feeds f ON f.id = us.feed_id
        WHERE us.user_id = $1
          AND ($2::timestamptz IS NULL OR us.updated_at >= $2 OR f.created_at >= $2)
        ORDER BY COALESCE(us.custom_title, f.title) ASC
        "#,
    )
    .bind(user_id)
    .bind(since)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| FeedSubscriptionDto {
            feed_id: r.get("feed_id"),
            site_url: r.get("site_url"),
            feed_url: r.get("feed_url"),
            title: r.get("title"),
            custom_title: r.get("custom_title"),
            description: r.get("description"),
            folder: r.get("folder"),
            is_muted: r.get("is_muted"),
            poll_interval_minutes: r.get("poll_interval_minutes"),
            status: r.get("status"),
            shim_id: r.get("shim_id"),
            logo_url: media_url_from_path(r.get("logo_path")),
            logo_format: r.get("logo_format"),
            brand_color_hex: r.get("brand_color_hex"),
            last_polled_at: r.get("last_polled_at"),
            last_error: r.get("last_error"),
            unread_count: r.get("unread_count"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

fn normalize_url_for_dedupe(raw: &str) -> String {
    let trimmed = raw.trim();
    match Url::parse(trimmed) {
        Ok(mut u) => {
            u.set_fragment(None);
            let mut s = u.to_string();
            if u.path() == "/" && u.query().is_none() && s.ends_with('/') {
                s.pop();
            }
            s
        }
        Err(_) => trimmed.trim_end_matches('/').to_string(),
    }
}

#[utoipa::path(
    post,
    path = "/api/v1/feeds",
    request_body = CreateFeedRequest,
    responses((status = 200, body = FeedSubscriptionDto))
)]
pub async fn create_feed(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CreateFeedRequest>,
) -> AppResult<Json<FeedSubscriptionDto>> {
    let status = req
        .status
        .as_deref()
        .filter(|s| matches!(*s, "ready" | "paywalled_link_only" | "needs_shim" | "error"))
        .unwrap_or(if req.shim_id.is_some() && req.feed_url.is_none() {
            "needs_shim"
        } else {
            "ready"
        });

    let norm_site_url = normalize_url_for_dedupe(&req.site_url);
    let norm_feed_url = req
        .feed_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_url_for_dedupe);
    let norm_shim_id = req
        .shim_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if norm_feed_url.is_none() && norm_shim_id.is_none() {
        return Err(AppError::BadRequest(
            "Cannot subscribe: no valid feed URL or registered shim_id was provided".to_string(),
        ));
    }

    let existing: Option<(Uuid,)> = if let Some(ref feed_url) = norm_feed_url {
        sqlx::query_as("SELECT id FROM broadsheet_feeds WHERE feed_url = $1")
            .bind(feed_url)
            .fetch_optional(&state.pool)
            .await?
    } else {
        sqlx::query_as(
            "SELECT id FROM broadsheet_feeds WHERE site_url = $1 AND shim_id IS NOT DISTINCT FROM $2",
        )
        .bind(&norm_site_url)
        .bind(&norm_shim_id)
        .fetch_optional(&state.pool)
        .await?
    };

    let (feed_id, is_new_feed) = if let Some((id,)) = existing {
        (id, false)
    } else {
        let brand_color = req
            .brand_color_hex
            .clone()
            .unwrap_or_else(|| "#1E293B".to_string());
        let row = sqlx::query(
            r#"
            INSERT INTO broadsheet_feeds (site_url, feed_url, title, description, status, shim_id, brand_color_hex)
            VALUES ($1, $2, $3, $4, $5::broadsheet_feed_status, $6, $7)
            RETURNING id
            "#,
        )
        .bind(&norm_site_url)
        .bind(&norm_feed_url)
        .bind(&req.title)
        .bind(&req.description)
        .bind(status)
        .bind(&norm_shim_id)
        .bind(&brand_color)
        .fetch_one(&state.pool)
        .await?;
        (row.get("id"), true)
    };

    sqlx::query(
        r#"
        INSERT INTO broadsheet_user_subscriptions (user_id, feed_id, custom_title, folder)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (user_id, feed_id)
        DO UPDATE SET
            custom_title = COALESCE(EXCLUDED.custom_title, broadsheet_user_subscriptions.custom_title),
            folder = COALESCE(EXCLUDED.folder, broadsheet_user_subscriptions.folder),
            updated_at = now()
        "#,
    )
    .bind(auth.user.id)
    .bind(feed_id)
    .bind(&req.custom_title)
    .bind(&req.folder)
    .execute(&state.pool)
    .await?;

    // Background logo normalization & initial poll
    if is_new_feed {
        let state_bg = state.clone();
        let logo_cand = req.logo_candidate.clone();
        let site_url = req.site_url.clone();
        tokio::spawn(async move {
            let candidate = match logo_cand {
                Some(c) => Some(c),
                None => fetch_logo_candidate_from_extractor(&state_bg, &site_url).await,
            };
            if let Some(cand) = candidate {
                let (logo_path, logo_format) = normalize_and_save_logo(
                    &state_bg.http,
                    &state_bg.config.media_dir,
                    feed_id,
                    &cand,
                )
                .await;
                let _ = sqlx::query(
                    "UPDATE broadsheet_feeds SET logo_path = $1, logo_format = $2 WHERE id = $3",
                )
                .bind(&logo_path)
                .bind(&logo_format)
                .bind(feed_id)
                .execute(&state_bg.pool)
                .await;
            }
            if let Err(e) = poll_single_feed(&state_bg, feed_id).await {
                warn!(feed_id = %feed_id, error = %e, "Initial feed poll failed");
            }
        });
    }

    let subs = fetch_user_subscriptions(&state.pool, auth.user.id, None).await?;
    let sub = subs
        .into_iter()
        .find(|s| s.feed_id == feed_id)
        .ok_or_else(|| AppError::NotFound("Subscription not found".to_string()))?;

    Ok(Json(sub))
}

#[utoipa::path(
    patch,
    path = "/api/v1/feeds/{feed_id}",
    params(("feed_id" = Uuid, Path, description = "Feed ID")),
    request_body = UpdateFeedRequest,
    responses((status = 200, body = FeedSubscriptionDto))
)]
pub async fn update_feed(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(feed_id): Path<Uuid>,
    Json(req): Json<UpdateFeedRequest>,
) -> AppResult<Json<FeedSubscriptionDto>> {
    let updated = sqlx::query(
        r#"
        UPDATE broadsheet_user_subscriptions
        SET custom_title = COALESCE($3, custom_title),
            folder = COALESCE($4, folder),
            is_muted = COALESCE($5, is_muted),
            updated_at = now()
        WHERE user_id = $1 AND feed_id = $2
        "#,
    )
    .bind(auth.user.id)
    .bind(feed_id)
    .bind(&req.custom_title)
    .bind(&req.folder)
    .bind(req.is_muted)
    .execute(&state.pool)
    .await?;

    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound("Feed subscription not found".to_string()));
    }

    if let Some(mins) = req.poll_interval_minutes {
        let clamped = mins.clamp(5, 1440);
        sqlx::query("UPDATE broadsheet_feeds SET poll_interval_minutes = $1 WHERE id = $2")
            .bind(clamped)
            .bind(feed_id)
            .execute(&state.pool)
            .await?;
    }

    if let Some(ref color) = req.brand_color_hex {
        sqlx::query("UPDATE broadsheet_feeds SET brand_color_hex = $1 WHERE id = $2")
            .bind(color)
            .bind(feed_id)
            .execute(&state.pool)
            .await?;
    }

    if let Some(ref svg) = req.logo_svg_override {
        let clean = normalize_svg_markup(svg)
            .map_err(|e| AppError::BadRequest(format!("Invalid SVG logo: {}", e)))?;
        let rel = format!("logos/{}.svg", feed_id);
        let full = state.config.media_dir.join(&rel);
        if let Some(parent) = full.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        tokio::fs::write(&full, clean.as_bytes())
            .await
            .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
        sqlx::query(
            "UPDATE broadsheet_feeds SET logo_path = $1, logo_format = 'svg_current_color' WHERE id = $2",
        )
        .bind(&rel)
        .bind(feed_id)
        .execute(&state.pool)
        .await?;
    }

    let subs = fetch_user_subscriptions(&state.pool, auth.user.id, None).await?;
    let sub = subs
        .into_iter()
        .find(|s| s.feed_id == feed_id)
        .ok_or_else(|| AppError::NotFound("Feed subscription not found".to_string()))?;
    Ok(Json(sub))
}

#[utoipa::path(
    delete,
    path = "/api/v1/feeds/{feed_id}",
    params(("feed_id" = Uuid, Path, description = "Feed ID")),
    responses((status = 200))
)]
pub async fn delete_feed(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(feed_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let deleted = sqlx::query(
        "DELETE FROM broadsheet_user_subscriptions WHERE user_id = $1 AND feed_id = $2",
    )
    .bind(auth.user.id)
    .bind(feed_id)
    .execute(&state.pool)
    .await?;

    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound("Feed subscription not found".to_string()));
    }

    // Purge feed + logo only when zero subscribers remain
    let remaining: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM broadsheet_user_subscriptions WHERE feed_id = $1",
    )
    .bind(feed_id)
    .fetch_one(&state.pool)
    .await?;

    if remaining.0 == 0 {
        let logo_row: Option<(Option<String>,)> =
            sqlx::query_as("SELECT logo_path FROM broadsheet_feeds WHERE id = $1")
                .bind(feed_id)
                .fetch_optional(&state.pool)
                .await?;
        if let Some((Some(logo_path),)) = logo_row {
            let _ = tokio::fs::remove_file(state.config.media_dir.join(logo_path)).await;
        }
        sqlx::query("DELETE FROM broadsheet_feeds WHERE id = $1")
            .bind(feed_id)
            .execute(&state.pool)
            .await?;
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

#[utoipa::path(
    post,
    path = "/api/v1/feeds/{feed_id}/poll",
    params(("feed_id" = Uuid, Path, description = "Feed ID")),
    responses((status = 200))
)]
pub async fn trigger_feed_poll(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(feed_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let exists: Option<(Uuid,)> = sqlx::query_as(
        "SELECT feed_id FROM broadsheet_user_subscriptions WHERE user_id = $1 AND feed_id = $2",
    )
    .bind(auth.user.id)
    .bind(feed_id)
    .fetch_optional(&state.pool)
    .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Feed subscription not found".to_string()));
    }

    let inserted = poll_single_feed(&state, feed_id)
        .await
        .map_err(|e| AppError::Upstream(format!("Feed poll failed: {}", e)))?;
    Ok(Json(serde_json::json!({ "ingested": inserted })))
}

async fn fetch_logo_candidate_from_extractor(
    state: &AppState,
    site_url: &str,
) -> Option<LogoCandidate> {
    let url = format!("{}/extract-logo", state.config.extractor_url.trim_end_matches('/'));
    let resp = state
        .http
        .post(&url)
        .json(&serde_json::json!({ "site_url": site_url }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().await.ok()?;
    serde_json::from_value(val.get("logo_candidate")?.clone()).ok()
}

struct NormalizedFeedEntry {
    guid: String,
    canonical_url: String,
    title: String,
    author: Option<String>,
    published_at: DateTime<Utc>,
    summary_raw: Option<String>,
    feed_image_candidates: Vec<String>,
}

pub async fn poll_due_feeds(state: &AppState) -> anyhow::Result<()> {
    let rows = sqlx::query(
        r#"
        SELECT id
        FROM broadsheet_feeds
        WHERE last_polled_at IS NULL
           OR last_polled_at < now() - make_interval(mins => poll_interval_minutes)
        ORDER BY last_polled_at ASC NULLS FIRST
        LIMIT 10
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    for row in rows {
        let feed_id: Uuid = row.get("id");
        if let Err(e) = poll_single_feed(state, feed_id).await {
            warn!(feed_id = %feed_id, error = %e, "Scheduled feed poll failed");
        }
    }
    Ok(())
}

pub async fn poll_single_feed(state: &AppState, feed_id: Uuid) -> anyhow::Result<usize> {
    let feed_row = sqlx::query(
        r#"
        SELECT id, site_url, feed_url, status::text AS status, shim_id, etag, last_modified
        FROM broadsheet_feeds
        WHERE id = $1
        "#,
    )
    .bind(feed_id)
    .fetch_one(&state.pool)
    .await?;

    let site_url: String = feed_row.get("site_url");
    let feed_url: Option<String> = feed_row.get("feed_url");
    let status: String = feed_row.get("status");
    let shim_id: Option<String> = feed_row.get("shim_id");
    let etag: Option<String> = feed_row.get("etag");
    let last_modified: Option<String> = feed_row.get("last_modified");

    let entries: Vec<NormalizedFeedEntry> = if let Some(ref sid) = shim_id {
        let url = format!("{}/shim/items", state.config.extractor_url.trim_end_matches('/'));
        let resp = state
            .http
            .post(&url)
            .json(&serde_json::json!({ "shim_id": sid, "site_url": site_url }))
            .send()
            .await?;
        if !resp.status().is_success() {
            let err_msg = resp.text().await.unwrap_or_default();
            mark_feed_error(&state.pool, feed_id, &err_msg).await;
            return Err(anyhow::anyhow!("Shim poll failed: {}", err_msg));
        }
        let parsed: ExtractorShimItemsResponse = resp.json().await?;
        parsed
            .items
            .into_iter()
            .map(|item| {
                let now = Utc::now();
                let published_at = DateTime::parse_from_rfc3339(&item.published_at)
                    .map(|d| d.with_timezone(&Utc))
                    .unwrap_or(now)
                    .min(now);
                NormalizedFeedEntry {
                    guid: item.guid,
                    canonical_url: item.canonical_url,
                    title: item.title,
                    author: item.author,
                    published_at,
                    summary_raw: item.summary_raw,
                    feed_image_candidates: item.source_image_url.into_iter().collect(),
                }
            })
            .collect()
    } else if let Some(ref f_url) = feed_url {
        let mut req = state.http.get(f_url).header(
            reqwest::header::ACCEPT,
            "application/atom+xml, application/rss+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
        );
        if let Some(ref e) = etag {
            req = req.header("If-None-Match", e);
        }
        if let Some(ref lm) = last_modified {
            req = req.header("If-Modified-Since", lm);
        }
        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                mark_feed_error(&state.pool, feed_id, &e.to_string()).await;
                return Err(e.into());
            }
        };
        if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
            sqlx::query(
                "UPDATE broadsheet_feeds SET last_polled_at = now(), consecutive_failures = 0, last_error = NULL WHERE id = $1",
            )
            .bind(feed_id)
            .execute(&state.pool)
            .await?;
            return Ok(0);
        }
        if !resp.status().is_success() {
            let status = resp.status();
            let version = resp.version();
            let server = resp.headers().get("server").and_then(|v| v.to_str().ok()).unwrap_or("");
            let cf_mitigated = resp.headers().get("cf-mitigated").and_then(|v| v.to_str().ok()).unwrap_or("");
            let retry_after = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).unwrap_or("");
            let cf_ray = resp.headers().get("cf-ray").and_then(|v| v.to_str().ok()).unwrap_or("");
            warn!(
                feed_id = %feed_id,
                url = %f_url,
                %status,
                ?version,
                server,
                cf_mitigated,
                retry_after,
                cf_ray,
                "Non-2xx response polling feed"
            );
            let err_msg = format!("HTTP {} polling {}", status, f_url);
            mark_feed_error(&state.pool, feed_id, &err_msg).await;
            return Err(anyhow::anyhow!(err_msg));
        }
        let new_etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let new_lm = resp
            .headers()
            .get("last-modified")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body = resp.bytes().await?;
        let entries = match parse_feed_entries(&body, f_url, &site_url) {
            Ok(e) => e,
            Err(e) => {
                let err_msg = format!("Feed parse failed: {}", e);
                mark_feed_error(&state.pool, feed_id, &err_msg).await;
                return Err(anyhow::anyhow!(err_msg));
            }
        };

        sqlx::query(
            "UPDATE broadsheet_feeds SET etag = COALESCE($1, etag), last_modified = COALESCE($2, last_modified) WHERE id = $3",
        )
        .bind(&new_etag)
        .bind(&new_lm)
        .bind(feed_id)
        .execute(&state.pool)
        .await?;

        entries
    } else {
        return Ok(0);
    };

    let mut ingested = 0usize;
    let is_paywalled_feed = status == "paywalled_link_only";
    for entry in entries {
        let already: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM broadsheet_articles WHERE feed_id = $1 AND guid = $2",
        )
        .bind(feed_id)
        .bind(&entry.guid)
        .fetch_optional(&state.pool)
        .await?;

        if already.is_some() {
            continue;
        }

        let extract_domain = domain_of(&entry.canonical_url);
        let word_count = entry
            .summary_raw
            .as_deref()
            .map(|s| s.split_whitespace().count() as i32)
            .unwrap_or(0);
        let expected_read_seconds = (((word_count as f64) / 230.0) * 60.0).round().max(20.0) as i32;
        let extraction_status = if is_paywalled_feed { "paywalled" } else { "pending" };

        let article_id = Uuid::new_v4();
        let res = sqlx::query(
            r#"
            INSERT INTO broadsheet_articles (
                id, feed_id, guid, canonical_url, title, author, published_at,
                summary_raw, word_count, expected_read_seconds, is_paywalled,
                extraction_status, extract_domain, feed_image_candidates
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11,
                $12, $13, $14
            )
            ON CONFLICT (feed_id, guid) DO NOTHING
            "#,
        )
        .bind(article_id)
        .bind(feed_id)
        .bind(&entry.guid)
        .bind(&entry.canonical_url)
        .bind(&entry.title)
        .bind(&entry.author)
        .bind(entry.published_at)
        .bind(&entry.summary_raw)
        .bind(word_count)
        .bind(expected_read_seconds)
        .bind(is_paywalled_feed)
        .bind(extraction_status)
        .bind(&extract_domain)
        .bind(&entry.feed_image_candidates)
        .execute(&state.pool)
        .await?;

        if res.rows_affected() > 0 {
            ingested += 1;
        }
    }

    sqlx::query(
        "UPDATE broadsheet_feeds SET last_polled_at = now(), consecutive_failures = 0, last_error = NULL WHERE id = $1",
    )
    .bind(feed_id)
    .execute(&state.pool)
    .await?;

    if ingested > 0 {
        info!(feed_id = %feed_id, ingested = ingested, "Polled feed and queued new articles for horizontal extraction");
    }
    Ok(ingested)
}

fn parse_feed_entries(
    body: &[u8],
    feed_url: &str,
    site_url: &str,
) -> Result<Vec<NormalizedFeedEntry>, feed_rs::parser::ParseFeedError> {
    let parsed = feed_rs::parser::Builder::new()
        .base_uri(Some(feed_url))
        .build()
        .parse(body)?;

    let base_url = parsed
        .links
        .iter()
        .find(|l| {
            l.rel
                .as_deref()
                .map(|r| r.eq_ignore_ascii_case("alternate"))
                .unwrap_or(true)
        })
        .and_then(|l| Url::parse(l.href.trim()).ok())
        .or_else(|| Url::parse(site_url).ok())
        .or_else(|| Url::parse(feed_url).ok());

    let now = Utc::now();
    let entries = parsed
        .entries
        .into_iter()
        .take(30)
        .filter_map(|entry| normalize_feed_entry(entry, base_url.as_ref(), now))
        .collect();

    Ok(entries)
}

fn resolve_http_url(raw: &str, base: Option<&Url>) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = Url::parse(trimmed)
        .ok()
        .or_else(|| base.and_then(|b| b.join(trimmed).ok()))?;
    if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
        Some(parsed.to_string())
    } else {
        None
    }
}

fn is_media_mime(media_type: Option<&str>) -> bool {
    media_type
        .map(|m| {
            let lower = m.to_ascii_lowercase();
            lower.starts_with("image/")
                || lower.starts_with("audio/")
                || lower.starts_with("video/")
        })
        .unwrap_or(false)
}

fn is_html_mime(media_type: Option<&str>) -> bool {
    match media_type {
        None => true,
        Some(m) => {
            let lower = m.to_ascii_lowercase();
            lower.starts_with("text/html") || lower.starts_with("application/xhtml+xml")
        }
    }
}

fn select_entry_link(entry: &feed_rs::model::Entry, base: Option<&Url>) -> Option<String> {
    let is_alternate = |l: &feed_rs::model::Link| {
        l.rel
            .as_deref()
            .map(|r| r.trim().is_empty() || r.eq_ignore_ascii_case("alternate"))
            .unwrap_or(true)
    };

    // 1. Preferred Atom/RSS link: rel="alternate" (or omitted) with HTML or unspecified type
    if let Some(url) = entry
        .links
        .iter()
        .filter(|l| is_alternate(l) && is_html_mime(l.media_type.as_deref()))
        .find_map(|l| resolve_http_url(&l.href, base))
    {
        return Some(url);
    }

    // 2. Any rel="alternate" (or omitted) link that isn't a raw media file
    if let Some(url) = entry
        .links
        .iter()
        .filter(|l| is_alternate(l) && !is_media_mime(l.media_type.as_deref()))
        .find_map(|l| resolve_http_url(&l.href, base))
    {
        return Some(url);
    }

    // 3. Any non-auxiliary, non-media link
    if let Some(url) = entry
        .links
        .iter()
        .filter(|l| {
            let rel = l.rel.as_deref().unwrap_or("").to_ascii_lowercase();
            !matches!(
                rel.as_str(),
                "enclosure" | "replies" | "self" | "via" | "edit" | "hub"
            ) && !is_media_mime(l.media_type.as_deref())
        })
        .find_map(|l| resolve_http_url(&l.href, base))
    {
        return Some(url);
    }

    // 4. RSS 2.0 <guid> permalink fallback (only when entry.id is an absolute http(s) URL)
    if let Some(url) = resolve_http_url(&entry.id, None) {
        return Some(url);
    }

    // 5. Last resort: any non-media http(s) link on the entry
    entry
        .links
        .iter()
        .filter(|l| !is_media_mime(l.media_type.as_deref()))
        .find_map(|l| resolve_http_url(&l.href, base))
}

fn normalize_feed_entry(
    entry: feed_rs::model::Entry,
    base_url: Option<&Url>,
    now: DateTime<Utc>,
) -> Option<NormalizedFeedEntry> {
    let link = select_entry_link(&entry, base_url)?;
    let guid = if entry.id.trim().is_empty() {
        link.clone()
    } else {
        entry.id.trim().to_string()
    };
    let title = entry
        .title
        .as_ref()
        .map(|t| sanitize_summary_text(&t.content, 300))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| link.clone());
    let author = entry.authors.iter().find_map(|a| {
        let trimmed = a.name.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });
    let published_at = entry
        .published
        .or(entry.updated)
        .unwrap_or(now)
        .min(now);
    let summary_raw = entry
        .summary
        .as_ref()
        .map(|s| sanitize_summary_text(&s.content, 400))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            entry
                .content
                .as_ref()
                .and_then(|c| c.body.as_deref())
                .map(|raw| sanitize_summary_text(raw, 400))
                .filter(|s| !s.is_empty())
        });

    let mut imgs = Vec::new();
    let mut push_img = |raw: &str| {
        if let Some(u) = resolve_http_url(raw, base_url) {
            if !imgs.contains(&u) {
                imgs.push(u);
            }
        }
    };
    for media in &entry.media {
        let mut sized: Vec<(u32, String)> = media
            .content
            .iter()
            .filter_map(|c| {
                let is_image_or_unknown = c
                    .content_type
                    .as_ref()
                    .map(|m| m.to_string().to_ascii_lowercase().starts_with("image/"))
                    .unwrap_or(true);
                if !is_image_or_unknown {
                    return None;
                }
                let url = c.url.as_ref()?.to_string();
                let w = c.width.unwrap_or(0);
                Some((w, url))
            })
            .collect();
        sized.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, u) in sized {
            push_img(&u);
        }
        for thumb in &media.thumbnails {
            push_img(&thumb.image.uri);
        }
    }
    for l in &entry.links {
        if l.media_type
            .as_deref()
            .map(|m| m.to_ascii_lowercase().starts_with("image/"))
            .unwrap_or(false)
        {
            push_img(&l.href);
        }
    }

    Some(NormalizedFeedEntry {
        guid,
        canonical_url: link,
        title,
        author,
        published_at,
        summary_raw,
        feed_image_candidates: imgs,
    })
}

fn decode_numeric_entities(input: &str) -> String {
    let re = regex::Regex::new(r"&#(x[0-9a-fA-F]+|[0-9]+);").unwrap();
    re.replace_all(input, |caps: &regex::Captures| {
        let raw = &caps[1];
        let code = if let Some(hex) = raw.strip_prefix('x').or_else(|| raw.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok()
        } else {
            raw.parse::<u32>().ok()
        };
        code.and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_else(|| caps[0].to_string())
    })
    .into_owned()
}

fn sanitize_summary_text(raw: &str, max_chars: usize) -> String {
    let re_blocks = regex::Regex::new(r"(?is)<(script|style|iframe)\b[^>]*>.*?</(script|style|iframe)>").unwrap();
    let re_tags = regex::Regex::new(r"(?s)<[^>]+>").unwrap();
    let no_blocks = re_blocks.replace_all(raw, " ");
    let no_tags = re_tags.replace_all(&no_blocks, " ");
    let decoded = decode_numeric_entities(&no_tags)
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&rsquo;", "’")
        .replace("&lsquo;", "‘")
        .replace("&rdquo;", "”")
        .replace("&ldquo;", "“");
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let mut s: String = collapsed.chars().take(max_chars).collect();
        if let Some(idx) = s.rfind(' ') {
            s.truncate(idx);
        }
        s.push('…');
        s
    }
}

fn domain_of(raw_url: &str) -> String {
    Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
        .unwrap_or_else(|| "unknown".to_string())
}

fn is_local_domain(domain: &str) -> bool {
    domain == "localhost"
        || domain == "127.0.0.1"
        || domain == "host.docker.internal"
        || domain.ends_with(".local")
}

struct QueuedArticle {
    id: Uuid,
    feed_id: Uuid,
    canonical_url: String,
    title: String,
    author: Option<String>,
    summary_raw: Option<String>,
    shim_id: Option<String>,
    feed_image_candidates: Vec<String>,
    extract_domain: String,
    extract_attempts: i32,
}

/// Horizontal per-domain rate-limited extraction worker.
/// Picks at most 1 pending article per distinct `extract_domain` whose cooldown has elapsed,
/// up to 4 different domains in parallel, so we pull across websites horizontally without
/// hammering any single host.
pub async fn process_horizontal_extraction_batch(state: &AppState) -> anyhow::Result<usize> {
    let mut tx = state.pool.begin().await?;
    let rows = sqlx::query(
        r#"
        SELECT DISTINCT ON (a.extract_domain)
            a.id, a.feed_id, a.canonical_url, a.title, a.author, a.summary_raw,
            f.shim_id, a.feed_image_candidates,
            COALESCE(a.extract_domain, 'unknown') AS extract_domain,
            a.extract_attempts
        FROM broadsheet_articles a
        JOIN broadsheet_feeds f ON f.id = a.feed_id
        LEFT JOIN broadsheet_domain_rate_limits rl ON rl.domain = a.extract_domain
        WHERE a.extraction_status = 'pending'
          AND a.extract_next_retry_at <= now()
          AND (rl.next_allowed_at IS NULL OR rl.next_allowed_at <= now())
        ORDER BY a.extract_domain, a.published_at DESC
        LIMIT 4
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;

    if rows.is_empty() {
        tx.commit().await?;
        return Ok(0);
    }

    let mut batch: Vec<QueuedArticle> = Vec::with_capacity(rows.len());
    for r in rows {
        let domain: String = r.get("extract_domain");
        let base_delay_ms: i64 = if is_local_domain(&domain) { 150 } else { 3000 };
        let jitter_ms: i64 = if is_local_domain(&domain) {
            50
        } else {
            rand::thread_rng().gen_range(0..=1500)
        };
        let total_delay_secs = (base_delay_ms + jitter_ms) as f64 / 1000.0;

        // Reserve this domain's cooldown slot immediately so no concurrent worker hits it
        sqlx::query(
            r#"
            INSERT INTO broadsheet_domain_rate_limits (domain, next_allowed_at, min_delay_ms, updated_at)
            VALUES ($1, now() + make_interval(secs => $2::double precision), $3, now())
            ON CONFLICT (domain)
            DO UPDATE SET
                next_allowed_at = GREATEST(
                    broadsheet_domain_rate_limits.next_allowed_at,
                    now() + make_interval(secs => $2::double precision)
                ),
                updated_at = now()
            "#,
        )
        .bind(&domain)
        .bind(total_delay_secs)
        .bind(base_delay_ms as i32)
        .execute(&mut *tx)
        .await?;

        batch.push(QueuedArticle {
            id: r.get("id"),
            feed_id: r.get("feed_id"),
            canonical_url: r.get("canonical_url"),
            title: r.get("title"),
            author: r.get("author"),
            summary_raw: r.get("summary_raw"),
            shim_id: r.get("shim_id"),
            feed_image_candidates: r.get("feed_image_candidates"),
            extract_domain: domain,
            extract_attempts: r.get("extract_attempts"),
        });
    }
    tx.commit().await?;

    // Extract across distinct domains concurrently (1 in-flight per domain)
    let mut join_set = JoinSet::new();
    for item in batch {
        let st = state.clone();
        join_set.spawn(async move { extract_single_queued_article(&st, item).await });
    }

    let mut processed = 0usize;
    while let Some(res) = join_set.join_next().await {
        if let Ok(Ok(true)) = res {
            processed += 1;
        }
    }
    Ok(processed)
}

async fn extract_single_queued_article(
    state: &AppState,
    item: QueuedArticle,
) -> anyhow::Result<bool> {
    let extract_url = format!("{}/extract", state.config.extractor_url.trim_end_matches('/'));
    let resp = state
        .http
        .post(&extract_url)
        .json(&serde_json::json!({
            "url": item.canonical_url,
            "shim_id": item.shim_id,
            "summary_hint": item.summary_raw,
        }))
        .send()
        .await;

    let ext: Option<ExtractorExtractResponse> = match resp {
        Ok(r) if r.status().is_success() => r.json().await.ok(),
        Ok(r) => {
            let status_code = r.status().as_u16() as i32;
            let body = r.text().await.unwrap_or_default();
            warn!(
                domain = %item.extract_domain,
                status = status_code,
                body = %body,
                "Extractor failed for queued article; applying per-domain backoff"
            );
            apply_domain_backoff(&state.pool, &item.extract_domain, status_code).await;
            None
        }
        Err(e) => {
            // Local sidecar restart/unreachable — do NOT penalize the remote website's rate limit
            warn!(domain = %item.extract_domain, error = %e, "Extractor sidecar temporarily unreachable; retrying shortly");
            let _ = sqlx::query(
                "UPDATE broadsheet_articles SET extract_next_retry_at = now() + interval '5 seconds' WHERE id = $1",
            )
            .bind(item.id)
            .execute(&state.pool)
            .await;
            return Ok(false);
        }
    };

    if let Some(ext) = ext {
        let mut title = item.title;
        let ext_title = ext.title.trim();
        let is_bad_title = ext_title.is_empty()
            || ext_title.starts_with("http://")
            || ext_title.starts_with("https://")
            || ext_title.to_lowercase().starts_with("just a moment")
            || ext_title.to_lowercase().starts_with("access denied")
            || ext_title.eq_ignore_ascii_case("403 forbidden");
        if !is_bad_title {
            title = ext_title.to_string();
        }
        let author = item.author.or(ext.author);
        let is_paywalled = ext.is_paywalled;
        let (content_html, content_text, word_count, extraction_status) = if is_paywalled {
            (None, None, ext.word_count, "paywalled")
        } else {
            (
                Some(ext.content_html),
                Some(ext.content_text),
                ext.word_count,
                "completed",
            )
        };
        let expected_read_seconds = (((word_count as f64) / 230.0) * 60.0).round().max(20.0) as i32;

        let mut all_candidates = ext.image_candidates;
        for img in item.feed_image_candidates {
            if !all_candidates.contains(&img) {
                all_candidates.push(img);
            }
        }

        let processed_img = process_feature_image_candidates(
            &state.http,
            &state.pool,
            &state.config.media_dir,
            item.feed_id,
            item.id,
            &item.canonical_url,
            &all_candidates,
        )
        .await;

        sqlx::query(
            r#"
            UPDATE broadsheet_articles
            SET title = $2,
                author = $3,
                content_html = $4,
                content_text = $5,
                word_count = $6,
                expected_read_seconds = $7,
                is_paywalled = $8,
                extraction_status = $9,
                source_image_url = COALESCE($10, source_image_url),
                local_image_path = COALESCE($11, local_image_path),
                image_width = COALESCE($12, image_width),
                image_height = COALESCE($13, image_height),
                image_aspect_ratio = COALESCE($14, image_aspect_ratio),
                image_phash = COALESCE($15, image_phash),
                hero_image_eligible = COALESCE($16, hero_image_eligible),
                updated_at = now()
            WHERE id = $1
            "#,
        )
        .bind(item.id)
        .bind(&title)
        .bind(&author)
        .bind(&content_html)
        .bind(&content_text)
        .bind(word_count)
        .bind(expected_read_seconds)
        .bind(is_paywalled)
        .bind(extraction_status)
        .bind(processed_img.as_ref().map(|i| i.source_url.as_str()))
        .bind(processed_img.as_ref().map(|i| i.local_path.as_str()))
        .bind(processed_img.as_ref().map(|i| i.width))
        .bind(processed_img.as_ref().map(|i| i.height))
        .bind(processed_img.as_ref().map(|i| i.aspect_ratio))
        .bind(processed_img.as_ref().map(|i| i.phash))
        .bind(processed_img.as_ref().map(|i| i.hero_image_eligible))
        .execute(&state.pool)
        .await?;

        // Reset consecutive rate-limit counter on success
        let _ = sqlx::query(
            "UPDATE broadsheet_domain_rate_limits SET consecutive_rate_limits = 0, last_status = 200, updated_at = now() WHERE domain = $1",
        )
        .bind(&item.extract_domain)
        .execute(&state.pool)
        .await;

        Ok(true)
    } else {
        let next_attempts = item.extract_attempts + 1;
        if next_attempts >= 5 {
            sqlx::query(
                "UPDATE broadsheet_articles SET extraction_status = 'failed', extract_attempts = $2, updated_at = now() WHERE id = $1",
            )
            .bind(item.id)
            .bind(next_attempts)
            .execute(&state.pool)
            .await?;
        } else {
            let backoff_secs = (30i64 * (1i64 << next_attempts.min(8))).min(1800) as f64;
            sqlx::query(
                "UPDATE broadsheet_articles SET extract_attempts = $2, extract_next_retry_at = now() + make_interval(secs => $3::double precision) WHERE id = $1",
            )
            .bind(item.id)
            .bind(next_attempts)
            .bind(backoff_secs)
            .execute(&state.pool)
            .await?;
        }
        Ok(false)
    }
}

async fn apply_domain_backoff(pool: &PgPool, domain: &str, status_code: i32) {
    let _ = sqlx::query(
        r#"
        INSERT INTO broadsheet_domain_rate_limits (domain, next_allowed_at, consecutive_rate_limits, last_status, updated_at)
        VALUES ($1, now() + interval '30 seconds', 1, $2, now())
        ON CONFLICT (domain)
        DO UPDATE SET
            consecutive_rate_limits = broadsheet_domain_rate_limits.consecutive_rate_limits + 1,
            last_status = $2,
            next_allowed_at = now() + make_interval(
                secs => LEAST(1800.0, 30.0 * power(2.0, LEAST(8, broadsheet_domain_rate_limits.consecutive_rate_limits + 1)))
            ),
            updated_at = now()
        "#,
    )
    .bind(domain)
    .bind(status_code)
    .execute(pool)
    .await;
}

async fn mark_feed_error(pool: &PgPool, feed_id: Uuid, err_msg: &str) {
    let _ = sqlx::query(
        r#"
        UPDATE broadsheet_feeds
        SET last_polled_at = now(),
            consecutive_failures = consecutive_failures + 1,
            last_error = $2
        WHERE id = $1
        "#,
    )
    .bind(feed_id)
    .bind(err_msg)
    .execute(pool)
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_uncrate_rss_guid_permalink_and_empty_description() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Uncrate</title>
    <link>https://uncrate.com/</link>
    <item>
      <title>Stanley Kubrick Director&apos;s Chair</title>
      <description></description>
      <content:encoded><![CDATA[<div><a href="https://uncrate.com/stanley-kubrick-directors-chair/"><img src="https://uncrate.com/img.jpg" /></a></div>Kubrick&#8217;s folding director&#8217;s chair.]]></content:encoded>
      <enclosure length="68424" type="image/jpg" url="https://uncrate.com/assets/chair.jpg" />
      <guid>https://uncrate.com/stanley-kubrick-directors-chair/</guid>
      <pubDate>Mon, 21 Dec 2026 18:00:00 -0500</pubDate>
    </item>
  </channel>
</rss>"#;

        let entries = parse_feed_entries(
            xml.as_bytes(),
            "https://feeds.feedburner.com/uncrate",
            "https://uncrate.com",
        )
        .expect("parse uncrate rss");
        assert_eq!(entries.len(), 1);
        let e = &entries[0];
        assert_eq!(
            e.canonical_url,
            "https://uncrate.com/stanley-kubrick-directors-chair/"
        );
        assert_eq!(e.guid, "https://uncrate.com/stanley-kubrick-directors-chair/");
        assert_eq!(e.title, "Stanley Kubrick Director's Chair");
        assert_eq!(
            e.summary_raw.as_deref(),
            Some("Kubrick’s folding director’s chair.")
        );
        assert_eq!(
            e.feed_image_candidates,
            vec!["https://uncrate.com/assets/chair.jpg".to_string()]
        );
    }

    #[test]
    fn skips_rss_item_with_non_url_guid_and_no_link() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Test</title>
    <link>https://example.com/</link>
    <item>
      <title>Orphan Item</title>
      <guid isPermaLink="false">urn:uuid:12345</guid>
      <description>No link anywhere</description>
    </item>
  </channel>
</rss>"#;

        let entries = parse_feed_entries(
            xml.as_bytes(),
            "https://example.com/rss.xml",
            "https://example.com",
        )
        .expect("parse rss");
        assert!(entries.is_empty());
    }

    #[test]
    fn prefers_atom_alternate_link_over_enclosure_and_resolves_relative_urls() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example Atom</title>
  <id>https://example.com/</id>
  <updated>2026-12-21T10:00:00Z</updated>
  <link rel="alternate" href="https://example.com/"/>
  <entry>
    <id>tag:example.com,2026:post-1</id>
    <title type="html">Hello &lt;em&gt;World&lt;/em&gt; &amp;amp; Friends</title>
    <updated>2026-12-21T10:00:00Z</updated>
    <author><name>   </name></author>
    <link rel="enclosure" type="image/jpeg" href="/images/hero.jpg"/>
    <link rel="enclosure" type="audio/mpeg" href="/audio/ep1.mp3"/>
    <link rel="replies" type="application/atom+xml" href="/posts/1/comments.atom"/>
    <link rel="alternate" type="text/html" href="/posts/1"/>
    <summary>   </summary>
    <content type="html">&lt;p&gt;Body text here&lt;/p&gt;</content>
  </entry>
</feed>"#;

        let entries = parse_feed_entries(
            xml.as_bytes(),
            "https://example.com/atom.xml",
            "https://example.com",
        )
        .expect("parse atom");
        assert_eq!(entries.len(), 1);
        let e = &entries[0];
        assert_eq!(e.canonical_url, "https://example.com/posts/1");
        assert_eq!(e.guid, "tag:example.com,2026:post-1");
        assert_eq!(e.title, "Hello World & Friends");
        assert_eq!(e.author, None);
        assert_eq!(e.summary_raw.as_deref(), Some("Body text here"));
        assert_eq!(
            e.feed_image_candidates,
            vec!["https://example.com/images/hero.jpg".to_string()]
        );
    }

    #[test]
    fn filters_out_audio_and_video_enclosures_from_rss_image_candidates() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Podcast</title>
    <link>https://example.com/</link>
    <item>
      <title>Episode 1</title>
      <link>https://example.com/ep1</link>
      <guid>ep1</guid>
      <enclosure url="https://example.com/ep1.mp3" length="12345" type="audio/mpeg"/>
      <enclosure url="https://example.com/ep1.png" length="54321" type="image/png"/>
    </item>
  </channel>
</rss>"#;

        let entries = parse_feed_entries(
            xml.as_bytes(),
            "https://example.com/podcast.xml",
            "https://example.com",
        )
        .expect("parse podcast rss");
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].feed_image_candidates,
            vec!["https://example.com/ep1.png".to_string()]
        );
    }
}
