use std::{collections::HashMap, sync::Arc, time::Instant};

use sqlx::PgPool;
use tokio::sync::RwLock;
use uuid::Uuid;
use webauthn_rs::prelude::{DiscoverableAuthentication, PasskeyRegistration, Webauthn};

use crate::config::Config;

#[derive(Clone)]
pub struct PendingRegistration {
    pub state: PasskeyRegistration,
    pub invite_token_hash: Option<Vec<u8>>,
    pub existing_user_id: Option<Uuid>,
    pub username: String,
    pub display_name: String,
    pub is_admin: bool,
    pub label: String,
    pub created_at: Instant,
}

#[derive(Clone)]
pub struct PendingLogin {
    pub state: DiscoverableAuthentication,
    pub created_at: Instant,
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub pool: PgPool,
    pub http: reqwest::Client,
    pub webauthn: Arc<Webauthn>,
    pub pending_registrations: Arc<RwLock<HashMap<Uuid, PendingRegistration>>>,
    pub pending_logins: Arc<RwLock<HashMap<Uuid, PendingLogin>>>,
    pub embedder: Arc<tokio::sync::Mutex<Option<fastembed::TextEmbedding>>>,
    pub lm_studio_backoff_until: Arc<RwLock<Option<Instant>>>,
}
