mod admin;
mod ai;
mod alerts;
mod articles;
mod auth;
mod composer;
mod config;
mod db;
mod error;
mod feeds;
mod media;
mod memory;
mod models;
mod openapi;
mod state;
mod sync;

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    http::{header, HeaderValue},
    routing::{get, patch, post, put},
    Json, Router,
};
use clap::{Parser, Subcommand};
use tokio::sync::{Mutex, RwLock};
use tower_http::{
    services::ServeDir,
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use tracing::{error, info, warn};
use utoipa::OpenApi;

use crate::{config::Config, state::AppState};

#[derive(Parser)]
#[command(name = "broadsheet-api", about = "Broadsheet AI Editorial RSS Backend")]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the HTTP API server and background workers
    Serve,
    /// User onboarding invite management
    Invite {
        #[command(subcommand)]
        action: InviteAction,
    },
    /// Create a user session token directly (admin/automation)
    Session {
        #[command(subcommand)]
        action: SessionAction,
    },
    /// Run background workers once and exit
    Worker {
        #[command(subcommand)]
        action: WorkerAction,
    },
}

#[derive(Subcommand)]
enum InviteAction {
    /// Create a 24-hour single-use passkey registration invite
    Create {
        #[arg(long)]
        username: String,
        #[arg(long)]
        display_name: String,
        #[arg(long, default_value_t = false)]
        admin: bool,
    },
}

#[derive(Subcommand)]
enum SessionAction {
    /// Ensure a user exists and mint a 90-day bearer session token (JSON output)
    Create {
        #[arg(long)]
        username: String,
        #[arg(long)]
        display_name: String,
        #[arg(long, default_value_t = false)]
        admin: bool,
        #[arg(long, default_value = "CLI Session")]
        device: String,
    },
}

#[derive(Subcommand)]
enum WorkerAction {
    /// Run one cycle of Stage 1 embeddings, Stage 2 LLM classification, and image GC
    RunOnce,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "broadsheet_api=info,tower_http=info".into()),
        )
        .init();

    let cli = Cli::parse();
    let config = Arc::new(Config::from_env()?);
    let pool = db::connect_and_migrate(&config.database_url).await?;

    match cli.command.unwrap_or(Commands::Serve) {
        Commands::Invite { action } => match action {
            InviteAction::Create {
                username,
                display_name,
                admin,
            } => {
                let url = auth::create_invite(
                    &pool,
                    &username,
                    &display_name,
                    admin,
                    &config.webauthn_rp_origin,
                )
                .await?;
                println!("{}", url);
                Ok(())
            }
        },
        Commands::Session { action } => match action {
            SessionAction::Create {
                username,
                display_name,
                admin,
                device,
            } => {
                let (user, token, expires_at) = auth::ensure_user_and_session(
                    &pool,
                    &username,
                    &display_name,
                    admin,
                    &device,
                )
                .await?;
                println!(
                    "{}",
                    serde_json::to_string(&serde_json::json!({
                        "session_token": token,
                        "expires_at": expires_at,
                        "user": user
                    }))?
                );
                Ok(())
            }
        },
        Commands::Worker { action } => match action {
            WorkerAction::RunOnce => {
                let state = build_state(config, pool)?;
                let mut extracted = 0usize;
                for _ in 0..10 {
                    let n = feeds::process_horizontal_extraction_batch(&state).await?;
                    extracted += n;
                    if n == 0 {
                        break;
                    }
                }
                let s1 = ai::process_stage1_embeddings_batch(&state).await?;
                let s2 = ai::process_stage2_llm_batch(&state).await?;
                let gc = media::run_image_gc(&state.pool, &state.config.media_dir).await?;
                println!(
                    "{}",
                    serde_json::to_string(&serde_json::json!({
                        "extracted": extracted,
                        "stage1_embedded": s1,
                        "stage2_classified": s2,
                        "gc_deleted": gc
                    }))?
                );
                Ok(())
            }
        },
        Commands::Serve => {
            tokio::fs::create_dir_all(config.media_dir.join("logos")).await?;
            tokio::fs::create_dir_all(config.media_dir.join("thumbnails")).await?;
            tokio::fs::create_dir_all(config.media_dir.join("proxy")).await?;
            tokio::fs::create_dir_all(&config.fastembed_cache_dir).await?;

            let state = build_state(config.clone(), pool)?;
            if config.enable_background_workers {
                spawn_background_workers(state.clone());
            }

            let media_service = ServeDir::new(&config.media_dir);
            let media_router = Router::new()
                .nest_service("/media", media_service)
                .layer(SetResponseHeaderLayer::overriding(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=31536000, immutable"),
                ));

            let api_v1 = Router::new()
                .route("/healthz", get(healthz))
                .route("/openapi.json", get(openapi_json))
                .route("/auth/passkey/register/start", post(auth::register_start))
                .route("/auth/passkey/register/finish", post(auth::register_finish))
                .route("/auth/passkey/login/start", post(auth::login_start))
                .route("/auth/passkey/login/finish", post(auth::login_finish))
                .route("/auth/logout", post(auth::logout))
                .route("/auth/me", get(auth::me))
                .route("/feeds/probe", post(feeds::probe_feed))
                .route("/feeds", get(feeds::list_feeds).post(feeds::create_feed))
                .route(
                    "/feeds/{feed_id}",
                    patch(feeds::update_feed).delete(feeds::delete_feed),
                )
                .route("/feeds/{feed_id}/poll", post(feeds::trigger_feed_poll))
                .route("/feed/today", get(composer::feed_today))
                .route("/feed/chronological", get(articles::feed_chronological))
                .route("/feed/channels/{feed_id}", get(articles::feed_channel))
                .route("/feed/topics", get(articles::list_topics))
                .route("/feed/topics/{topic}", get(articles::feed_topic))
                .route("/articles/{article_id}", get(articles::get_article))
                .route("/media/proxy", get(media::proxy_inline_image))
                .route("/search", get(articles::search_articles))
                .route("/sync", get(sync::delta_sync))
                .route("/sync/events", post(sync::ingest_sync_events))
                .route("/profile/memory", get(memory::get_profile_memory))
                .route("/profile/memory/dossier", patch(memory::update_profile_dossier))
                .route(
                    "/profile/memory/affinity",
                    post(memory::adjust_affinity).delete(memory::delete_affinity),
                )
                .route(
                    "/profile/notifications",
                    get(alerts::get_notification_prefs).put(alerts::update_notification_prefs),
                )
                .route(
                    "/profile/notifications/history",
                    get(alerts::list_alert_history),
                )
                .route(
                    "/profile/notifications/test",
                    post(alerts::send_test_alert),
                )
                .route("/admin/overview", get(admin::get_overview))
                .route("/admin/invites", post(admin::create_user_invite))
                .route("/admin/actions/poll-due", post(admin::trigger_poll_due))
                .route("/admin/actions/reset-backoffs", post(admin::reset_backoffs))
                .route("/admin/actions/run-gc", post(admin::trigger_image_gc));

            let app = Router::new()
                .route("/healthz", get(healthz))
                .route(
                    "/.well-known/apple-app-site-association",
                    get(auth::apple_app_site_association),
                )
                .route("/.well-known/assetlinks.json", get(auth::android_assetlinks))
                .nest("/api/v1", api_v1)
                .merge(media_router)
                .layer(TraceLayer::new_for_http())
                .with_state(state);

            let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
            info!(bind_addr = %config.bind_addr, "broadsheet-api listening");
            axum::serve(listener, app).await?;
            Ok(())
        }
    }
}

fn build_state(config: Arc<Config>, pool: sqlx::PgPool) -> anyhow::Result<AppState> {
    let user_agent = std::env::var("USER_AGENT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Broadsheet/1.0 (Feed Reader)".to_string());
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(user_agent)
        .build()?;
    let webauthn = auth::build_webauthn(&config)?;

    Ok(AppState {
        config,
        pool,
        http,
        webauthn,
        pending_registrations: Arc::new(RwLock::new(HashMap::new())),
        pending_logins: Arc::new(RwLock::new(HashMap::new())),
        embedder: Arc::new(Mutex::new(None)),
        lm_studio_backoff_until: Arc::new(RwLock::new(None)),
    })
}

fn spawn_background_workers(state: AppState) {
    // Feed poller loop (every 60s checks due feeds)
    let st_poll = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        loop {
            interval.tick().await;
            if let Err(e) = feeds::poll_due_feeds(&st_poll).await {
                warn!(error = %e, "Feed poller tick error");
            }
        }
    });

    // Horizontal per-domain rate-limited article extractor (every 2s, max 1 in-flight per domain)
    let st_ext = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(2));
        loop {
            interval.tick().await;
            if let Err(e) = feeds::process_horizontal_extraction_batch(&st_ext).await {
                warn!(error = %e, "Horizontal extraction worker error");
            }
        }
    });

    // Stage 1: CPU Embeddings & Story Clustering (every 5s)
    let st_emb = state.clone();
    tokio::spawn(async move {
        if let Err(e) = ai::backfill_missing_topics_from_embeddings(&st_emb).await {
            warn!(error = %e, "Topic backfill error");
        }
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        loop {
            interval.tick().await;
            if let Err(e) = ai::process_stage1_embeddings_batch(&st_emb).await {
                warn!(error = %e, "Stage 1 embedding worker error");
                tokio::time::sleep(Duration::from_secs(15)).await;
            }
        }
    });

    // Stage 2: LM Studio Gemma 4 Classification (every 15s)
    let st_llm = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            interval.tick().await;
            if let Err(e) = ai::process_stage2_llm_batch(&st_llm).await {
                warn!(error = %e, "Stage 2 LLM worker error");
            }
        }
    });

    // Layer 3: Editorial Taste Dossier Refresh (every 10 minutes)
    let st_dos = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(600));
        loop {
            interval.tick().await;
            if let Err(e) = memory::refresh_due_dossiers(&st_dos).await {
                warn!(error = %e, "Dossier refresh worker error");
            }
        }
    });

    // Alert Outbox Webhook Dispatcher (every 10s)
    let st_alerts = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(10));
        loop {
            interval.tick().await;
            if let Err(e) = alerts::dispatch_pending_alerts(&st_alerts).await {
                warn!(error = %e, "Alert outbox dispatcher error");
            }
        }
    });

    // Daily Image Garbage Collector (every 24h)
    let st_gc = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(86_400));
        loop {
            interval.tick().await;
            if let Err(e) = media::run_image_gc(&st_gc.pool, &st_gc.config.media_dir).await {
                error!(error = %e, "Daily image GC failed");
            }
        }
    });
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok", "service": "broadsheet-api" }))
}

async fn openapi_json() -> Json<utoipa::openapi::OpenApi> {
    Json(openapi::ApiDoc::openapi())
}
