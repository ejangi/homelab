use std::{sync::Arc, time::Instant};

use axum::{
    extract::{FromRequestParts, State},
    http::{header, request::Parts, HeaderMap, HeaderValue},
    response::IntoResponse,
    Json,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use url::Url;
use utoipa::ToSchema;
use uuid::Uuid;
use webauthn_rs::prelude::{
    CreationChallengeResponse, Passkey, PublicKeyCredential, RegisterPublicKeyCredential,
    RequestChallengeResponse, Webauthn, WebauthnBuilder,
};

use crate::{
    config::Config,
    error::{AppError, AppResult},
    models::{AuthSuccessResponse, UserInfo},
    state::{AppState, PendingLogin, PendingRegistration},
};

pub const SESSION_COOKIE_NAME: &str = "broadsheet_session";
const SESSION_TTL_DAYS: i64 = 90;

pub fn build_webauthn(config: &Config) -> anyhow::Result<Arc<Webauthn>> {
    let rp_origin = Url::parse(&config.webauthn_rp_origin)?;
    let mut builder = WebauthnBuilder::new(&config.webauthn_rp_id, &rp_origin)?
        .rp_name("Broadsheet News");

    if let Some(apk_hash) = &config.android_apk_key_hash {
        let android_origin = Url::parse(&format!("android:apk-key-hash:{}", apk_hash))?;
        builder = builder.append_allowed_origin(&android_origin);
    }

    Ok(Arc::new(builder.build()?))
}

pub fn sha256_bytes(input: &[u8]) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hasher.finalize().to_vec()
}

pub fn random_token_32() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub async fn create_invite(
    pool: &PgPool,
    username: &str,
    display_name: &str,
    is_admin: bool,
    rp_origin: &str,
) -> anyhow::Result<String> {
    let raw_token = random_token_32();
    let token_hash = sha256_bytes(raw_token.as_bytes());
    let expires_at = Utc::now() + Duration::hours(24);

    sqlx::query(
        r#"
        INSERT INTO broadsheet_invite_tokens (token_hash, username, display_name, is_admin, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(&token_hash)
    .bind(username)
    .bind(display_name)
    .bind(is_admin)
    .bind(expires_at)
    .execute(pool)
    .await?;

    let origin = rp_origin.trim_end_matches('/');
    Ok(format!("{}/news/register?token={}", origin, raw_token))
}

pub async fn create_session_for_user(
    pool: &PgPool,
    user_id: Uuid,
    device_name: &str,
) -> anyhow::Result<(String, DateTime<Utc>)> {
    let raw_token = random_token_32();
    let token_hash = sha256_bytes(raw_token.as_bytes());
    let expires_at = Utc::now() + Duration::days(SESSION_TTL_DAYS);

    sqlx::query(
        r#"
        INSERT INTO broadsheet_user_sessions (user_id, token_hash, device_name, expires_at)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(user_id)
    .bind(&token_hash)
    .bind(device_name)
    .bind(expires_at)
    .execute(pool)
    .await?;

    Ok((raw_token, expires_at))
}

pub async fn ensure_user_and_session(
    pool: &PgPool,
    username: &str,
    display_name: &str,
    is_admin: bool,
    device_name: &str,
) -> anyhow::Result<(UserInfo, String, DateTime<Utc>)> {
    let row = sqlx::query(
        r#"
        INSERT INTO broadsheet_users (username, display_name, is_admin)
        VALUES ($1, $2, $3)
        ON CONFLICT (username) DO UPDATE SET display_name = EXCLUDED.display_name
        RETURNING id, username, display_name, is_admin, created_at
        "#,
    )
    .bind(username)
    .bind(display_name)
    .bind(is_admin)
    .fetch_one(pool)
    .await?;

    let user = UserInfo {
        id: row.get("id"),
        username: row.get("username"),
        display_name: row.get("display_name"),
        is_admin: row.get("is_admin"),
        created_at: row.get("created_at"),
    };

    let (token, expires_at) = create_session_for_user(pool, user.id, device_name).await?;
    Ok((user, token, expires_at))
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user: UserInfo,
    pub session_id: Uuid,
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let bearer = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(|s| s.trim().to_string());

        let token = if let Some(tok) = bearer {
            tok
        } else {
            let jar = CookieJar::from_headers(&parts.headers);
            jar.get(SESSION_COOKIE_NAME)
                .map(|c| c.value().to_string())
                .ok_or_else(|| AppError::Unauthorized("Missing authentication".to_string()))?
        };

        let token_hash = sha256_bytes(token.as_bytes());
        let row = sqlx::query(
            r#"
            SELECT s.id AS session_id, u.id, u.username, u.display_name, u.is_admin, u.created_at
            FROM broadsheet_user_sessions s
            JOIN broadsheet_users u ON u.id = s.user_id
            WHERE s.token_hash = $1 AND s.expires_at > now()
            "#,
        )
        .bind(&token_hash)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::Unauthorized("Invalid or expired session".to_string()))?;

        let session_id: Uuid = row.get("session_id");
        let new_expiry = Utc::now() + Duration::days(SESSION_TTL_DAYS);
        let _ = sqlx::query(
            "UPDATE broadsheet_user_sessions SET last_seen_at = now(), expires_at = $1 WHERE id = $2",
        )
        .bind(new_expiry)
        .bind(session_id)
        .execute(&state.pool)
        .await;

        Ok(AuthUser {
            session_id,
            user: UserInfo {
                id: row.get("id"),
                username: row.get("username"),
                display_name: row.get("display_name"),
                is_admin: row.get("is_admin"),
                created_at: row.get("created_at"),
            },
        })
    }
}

fn build_session_cookie(token: String, secure: bool) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, token))
        .path("/news")
        .http_only(true)
        .secure(secure)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(SESSION_TTL_DAYS))
        .build()
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterStartRequest {
    pub invite_token: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RegisterStartResponse {
    pub challenge_id: Uuid,
    #[schema(value_type = Object)]
    pub public_key: CreationChallengeResponse,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterFinishRequest {
    pub challenge_id: Uuid,
    pub device_name: Option<String>,
    #[schema(value_type = Object)]
    pub credential: RegisterPublicKeyCredential,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LoginStartResponse {
    pub challenge_id: Uuid,
    #[schema(value_type = Object)]
    pub public_key: RequestChallengeResponse,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LoginFinishRequest {
    pub challenge_id: Uuid,
    pub device_name: Option<String>,
    #[schema(value_type = Object)]
    pub credential: PublicKeyCredential,
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/passkey/register/start",
    request_body = RegisterStartRequest,
    responses((status = 200, body = RegisterStartResponse))
)]
pub async fn register_start(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<RegisterStartRequest>,
) -> AppResult<Json<RegisterStartResponse>> {
    // Cleanup stale challenges (>5 min)
    {
        let mut map = state.pending_registrations.write().await;
        map.retain(|_, v| v.created_at.elapsed().as_secs() < 300);
    }

    let (user_unique_id, existing_user_id, invite_token_hash, username, display_name, is_admin, exclude_creds) =
        if let Some(raw_invite) = req.invite_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let hash = sha256_bytes(raw_invite.as_bytes());
            let invite = sqlx::query(
                r#"
                SELECT username, display_name, is_admin
                FROM broadsheet_invite_tokens
                WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
                "#,
            )
            .bind(&hash)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::Unauthorized("Invalid or expired invite token".to_string()))?;

            let username: String = invite.get("username");
            let display_name: String = invite.get("display_name");
            let is_admin: bool = invite.get("is_admin");
            (Uuid::new_v4(), None, Some(hash), username, display_name, is_admin, None)
        } else {
            // Adding a 2nd passkey for an authenticated user
            let bearer = headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::to_string)
                .or_else(|| {
                    CookieJar::from_headers(&headers)
                        .get(SESSION_COOKIE_NAME)
                        .map(|c| c.value().to_string())
                })
                .ok_or_else(|| {
                    AppError::Unauthorized("Provide invite_token or valid session".to_string())
                })?;

            let hash = sha256_bytes(bearer.as_bytes());
            let row = sqlx::query(
                r#"
                SELECT u.id, u.username, u.display_name, u.is_admin
                FROM broadsheet_user_sessions s
                JOIN broadsheet_users u ON u.id = s.user_id
                WHERE s.token_hash = $1 AND s.expires_at > now()
                "#,
            )
            .bind(&hash)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::Unauthorized("Invalid session".to_string()))?;

            let uid: Uuid = row.get("id");
            let rows = sqlx::query(
                "SELECT passkey_json FROM broadsheet_user_passkeys WHERE user_id = $1",
            )
            .bind(uid)
            .fetch_all(&state.pool)
            .await?;

            let mut cred_ids = Vec::new();
            for r in rows {
                let val: serde_json::Value = r.get("passkey_json");
                if let Ok(pk) = serde_json::from_value::<Passkey>(val) {
                    cred_ids.push(pk.cred_id().clone());
                }
            }

            (
                uid,
                Some(uid),
                None,
                row.get("username"),
                row.get("display_name"),
                row.get("is_admin"),
                if cred_ids.is_empty() { None } else { Some(cred_ids) },
            )
        };

    let scoped_display_name = format!("{} (News)", display_name);
    let (ccr, reg_state) = state
        .webauthn
        .start_passkey_registration(
            user_unique_id,
            &username,
            &scoped_display_name,
            exclude_creds,
        )
        .map_err(|e| AppError::BadRequest(format!("WebAuthn start failed: {}", e)))?;

    let challenge_id = Uuid::new_v4();
    state.pending_registrations.write().await.insert(
        challenge_id,
        PendingRegistration {
            state: reg_state,
            invite_token_hash,
            existing_user_id,
            username,
            display_name,
            is_admin,
            label: req.label.unwrap_or_else(|| "Passkey".to_string()),
            created_at: Instant::now(),
        },
    );

    Ok(Json(RegisterStartResponse {
        challenge_id,
        public_key: ccr,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/passkey/register/finish",
    request_body = RegisterFinishRequest,
    responses((status = 200, body = AuthSuccessResponse))
)]
pub async fn register_finish(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<RegisterFinishRequest>,
) -> AppResult<impl IntoResponse> {
    let pending = state
        .pending_registrations
        .write()
        .await
        .remove(&req.challenge_id)
        .ok_or_else(|| AppError::BadRequest("Invalid or expired registration challenge".to_string()))?;

    let passkey = state
        .webauthn
        .finish_passkey_registration(&req.credential, &pending.state)
        .map_err(|e| AppError::Unauthorized(format!("Passkey verification failed: {}", e)))?;

    let mut tx = state.pool.begin().await?;

    let user = if let Some(uid) = pending.existing_user_id {
        let row = sqlx::query(
            "SELECT id, username, display_name, is_admin, created_at FROM broadsheet_users WHERE id = $1",
        )
        .bind(uid)
        .fetch_one(&mut *tx)
        .await?;
        UserInfo {
            id: row.get("id"),
            username: row.get("username"),
            display_name: row.get("display_name"),
            is_admin: row.get("is_admin"),
            created_at: row.get("created_at"),
        }
    } else {
        if let Some(ref inv_hash) = pending.invite_token_hash {
            let updated = sqlx::query(
                "UPDATE broadsheet_invite_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL",
            )
            .bind(inv_hash)
            .execute(&mut *tx)
            .await?;
            if updated.rows_affected() == 0 {
                return Err(AppError::Conflict("Invite token already used".to_string()));
            }
        }

        let row = sqlx::query(
            r#"
            INSERT INTO broadsheet_users (username, display_name, is_admin)
            VALUES ($1, $2, $3)
            ON CONFLICT (username) DO UPDATE SET display_name = EXCLUDED.display_name
            RETURNING id, username, display_name, is_admin, created_at
            "#,
        )
        .bind(&pending.username)
        .bind(&pending.display_name)
        .bind(pending.is_admin)
        .fetch_one(&mut *tx)
        .await?;

        UserInfo {
            id: row.get("id"),
            username: row.get("username"),
            display_name: row.get("display_name"),
            is_admin: row.get("is_admin"),
            created_at: row.get("created_at"),
        }
    };

    let cred_id_bytes: Vec<u8> = passkey.cred_id().as_slice().to_vec();
    let passkey_json = serde_json::to_value(&passkey)
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;

    sqlx::query(
        r#"
        INSERT INTO broadsheet_user_passkeys (credential_id, user_id, label, passkey_json)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(&cred_id_bytes)
    .bind(user.id)
    .bind(&pending.label)
    .bind(&passkey_json)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let device_name = req.device_name.unwrap_or_else(|| "Web Browser".to_string());
    let (session_token, expires_at) =
        create_session_for_user(&state.pool, user.id, &device_name).await?;

    let cookie = build_session_cookie(session_token.clone(), state.config.secure_cookies);
    Ok((
        jar.add(cookie),
        Json(AuthSuccessResponse {
            session_token,
            expires_at,
            user,
        }),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/passkey/login/start",
    responses((status = 200, body = LoginStartResponse))
)]
pub async fn login_start(State(state): State<AppState>) -> AppResult<Json<LoginStartResponse>> {
    {
        let mut map = state.pending_logins.write().await;
        map.retain(|_, v| v.created_at.elapsed().as_secs() < 300);
    }

    let (rcr, auth_state) = state
        .webauthn
        .start_discoverable_authentication()
        .map_err(|e| AppError::BadRequest(format!("WebAuthn login start failed: {}", e)))?;

    let challenge_id = Uuid::new_v4();
    state.pending_logins.write().await.insert(
        challenge_id,
        PendingLogin {
            state: auth_state,
            created_at: Instant::now(),
        },
    );

    Ok(Json(LoginStartResponse {
        challenge_id,
        public_key: rcr,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/passkey/login/finish",
    request_body = LoginFinishRequest,
    responses((status = 200, body = AuthSuccessResponse))
)]
pub async fn login_finish(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<LoginFinishRequest>,
) -> AppResult<impl IntoResponse> {
    let pending = state
        .pending_logins
        .write()
        .await
        .remove(&req.challenge_id)
        .ok_or_else(|| AppError::BadRequest("Invalid or expired login challenge".to_string()))?;

    let (_user_unique_id, cred_id) = state
        .webauthn
        .identify_discoverable_authentication(&req.credential)
        .map_err(|e| AppError::Unauthorized(format!("Unable to identify passkey: {}", e)))?;

    let row = sqlx::query(
        r#"
        SELECT p.passkey_json, u.id, u.username, u.display_name, u.is_admin, u.created_at
        FROM broadsheet_user_passkeys p
        JOIN broadsheet_users u ON u.id = p.user_id
        WHERE p.credential_id = $1
        "#,
    )
    .bind(cred_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::Unauthorized("Unknown passkey credential".to_string()))?;

    let mut passkey: Passkey = serde_json::from_value(row.get("passkey_json"))
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;

    let auth_result = state
        .webauthn
        .finish_discoverable_authentication(
            &req.credential,
            pending.state,
            &[passkey.clone().into()],
        )
        .map_err(|e| AppError::Unauthorized(format!("Passkey assertion failed: {}", e)))?;

    passkey.update_credential(&auth_result);
    let updated_json = serde_json::to_value(&passkey)
        .map_err(|e| AppError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query(
        "UPDATE broadsheet_user_passkeys SET passkey_json = $1, last_used_at = now() WHERE credential_id = $2",
    )
    .bind(&updated_json)
    .bind(cred_id)
    .execute(&state.pool)
    .await?;

    let user = UserInfo {
        id: row.get("id"),
        username: row.get("username"),
        display_name: row.get("display_name"),
        is_admin: row.get("is_admin"),
        created_at: row.get("created_at"),
    };

    let device_name = req.device_name.unwrap_or_else(|| "Web Browser".to_string());
    let (session_token, expires_at) =
        create_session_for_user(&state.pool, user.id, &device_name).await?;

    let cookie = build_session_cookie(session_token.clone(), state.config.secure_cookies);
    Ok((
        jar.add(cookie),
        Json(AuthSuccessResponse {
            session_token,
            expires_at,
            user,
        }),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/logout",
    responses((status = 200))
)]
pub async fn logout(
    State(state): State<AppState>,
    auth: AuthUser,
    jar: CookieJar,
) -> AppResult<impl IntoResponse> {
    sqlx::query("DELETE FROM broadsheet_user_sessions WHERE id = $1")
        .bind(auth.session_id)
        .execute(&state.pool)
        .await?;

    let removal = Cookie::build((SESSION_COOKIE_NAME, ""))
        .path("/news")
        .max_age(time::Duration::ZERO)
        .build();

    Ok((jar.add(removal), Json(serde_json::json!({ "ok": true }))))
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/me",
    responses((status = 200, body = UserInfo))
)]
pub async fn me(auth: AuthUser) -> AppResult<Json<UserInfo>> {
    Ok(Json(auth.user))
}

pub async fn apple_app_site_association(State(state): State<AppState>) -> impl IntoResponse {
    let apps: Vec<String> = state
        .config
        .ios_app_id
        .iter()
        .cloned()
        .collect();
    let body = serde_json::json!({
        "webcredentials": {
            "apps": apps
        }
    });
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    (headers, Json(body))
}

pub async fn android_assetlinks(State(state): State<AppState>) -> impl IntoResponse {
    let payload = if let (Some(pkg), Some(fp)) = (
        &state.config.android_package_name,
        &state.config.android_sha256_cert_fingerprint,
    ) {
        serde_json::json!([
            {
                "relation": ["delegate_permission/common.get_login_creds"],
                "target": {
                    "namespace": "android_app",
                    "package_name": pkg,
                    "sha256_cert_fingerprints": [fp]
                }
            }
        ])
    } else {
        serde_json::json!([])
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    (headers, Json(payload))
}
