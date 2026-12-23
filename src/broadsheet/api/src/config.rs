use std::env;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: String,
    pub database_url: String,
    pub extractor_url: String,
    pub lm_studio_url: String,
    pub lm_studio_api_key: String,
    pub lm_studio_model: String,
    pub lm_studio_ttl_seconds: u64,
    pub llm_vision_enabled: bool,
    pub media_dir: PathBuf,
    pub fastembed_cache_dir: PathBuf,
    pub webauthn_rp_id: String,
    pub webauthn_rp_origin: String,
    pub android_apk_key_hash: Option<String>,
    pub ios_app_id: Option<String>,
    pub android_package_name: Option<String>,
    pub android_sha256_cert_fingerprint: Option<String>,
    pub session_secret: String,
    pub secure_cookies: bool,
    pub enable_background_workers: bool,
    pub alert_webhook_url: Option<String>,
    pub alert_webhook_secret: Option<String>,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let env_opt = |key: &str| -> Option<String> {
            env::var(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
        };

        Ok(Self {
            bind_addr: env_opt("BIND_ADDR").unwrap_or_else(|| "0.0.0.0:8080".to_string()),
            database_url: env_opt("DATABASE_URL")
                .ok_or_else(|| anyhow::anyhow!("DATABASE_URL must be set"))?,
            extractor_url: env_opt("EXTRACTOR_URL")
                .unwrap_or_else(|| "http://broadsheet-extractor:3000".to_string()),
            lm_studio_url: env_opt("LM_STUDIO_URL")
                .unwrap_or_else(|| "http://host.docker.internal:1234/v1".to_string()),
            lm_studio_api_key: env_opt("LM_STUDIO_API_KEY")
                .unwrap_or_else(|| "lm-studio".to_string()),
            lm_studio_model: env_opt("LM_STUDIO_MODEL")
                .unwrap_or_else(|| "gemma-4-26b-a4b-it".to_string()),
            lm_studio_ttl_seconds: env_opt("LM_STUDIO_TTL_SECONDS")
                .and_then(|v| v.parse().ok())
                .unwrap_or(3600),
            llm_vision_enabled: env_opt("LM_STUDIO_VISION_ENABLED")
                .map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes"))
                .unwrap_or(false),
            media_dir: PathBuf::from(
                env_opt("MEDIA_DIR").unwrap_or_else(|| "/data/media".to_string()),
            ),
            fastembed_cache_dir: PathBuf::from(
                env_opt("FASTEMBED_CACHE_DIR")
                    .unwrap_or_else(|| "/data/fastembed_cache".to_string()),
            ),
            webauthn_rp_id: env_opt("WEBAUTHN_RP_ID")
                .unwrap_or_else(|| "ejangi-nix.bobtail-morpho.ts.net".to_string()),
            webauthn_rp_origin: env_opt("WEBAUTHN_RP_ORIGIN")
                .unwrap_or_else(|| "https://ejangi-nix.bobtail-morpho.ts.net".to_string()),
            android_apk_key_hash: env_opt("ANDROID_APK_KEY_HASH"),
            ios_app_id: env_opt("IOS_APP_ID"),
            android_package_name: env_opt("ANDROID_PACKAGE_NAME"),
            android_sha256_cert_fingerprint: env_opt("ANDROID_SHA256_CERT_FINGERPRINT"),
            session_secret: env_opt("SESSION_SECRET")
                .unwrap_or_else(|| "broadsheet-dev-session-secret".to_string()),
            secure_cookies: env_opt("SECURE_COOKIES")
                .map(|v| v != "false" && v != "0")
                .unwrap_or(true),
            enable_background_workers: env_opt("ENABLE_BACKGROUND_WORKERS")
                .map(|v| v != "false" && v != "0")
                .unwrap_or(true),
            alert_webhook_url: env_opt("ALERT_WEBHOOK_URL"),
            alert_webhook_secret: env_opt("ALERT_WEBHOOK_SECRET"),
        })
    }
}
