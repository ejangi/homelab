use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UserInfo {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub is_admin: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AuthSuccessResponse {
    pub session_token: String,
    pub expires_at: DateTime<Utc>,
    pub user: UserInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LogoCandidate {
    pub kind: String,
    pub svg_markup: Option<String>,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProbeRequest {
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProbeResponse {
    pub status: String,
    pub site_url: String,
    pub feed_url: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub suggested_shim_id: Option<String>,
    pub logo_candidate: Option<LogoCandidate>,
    pub diagnostics: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateFeedRequest {
    pub site_url: String,
    pub feed_url: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub status: Option<String>,
    pub shim_id: Option<String>,
    pub custom_title: Option<String>,
    pub folder: Option<String>,
    pub brand_color_hex: Option<String>,
    pub logo_candidate: Option<LogoCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateFeedRequest {
    pub custom_title: Option<String>,
    pub folder: Option<String>,
    pub is_muted: Option<bool>,
    pub poll_interval_minutes: Option<i32>,
    pub brand_color_hex: Option<String>,
    pub logo_svg_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct FeedSubscriptionDto {
    pub feed_id: Uuid,
    pub site_url: String,
    pub feed_url: Option<String>,
    pub title: String,
    pub custom_title: Option<String>,
    pub description: Option<String>,
    pub folder: Option<String>,
    pub is_muted: bool,
    pub poll_interval_minutes: i32,
    pub status: String,
    pub shim_id: Option<String>,
    pub logo_url: Option<String>,
    pub logo_format: Option<String>,
    pub brand_color_hex: Option<String>,
    pub last_polled_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub unread_count: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ClusterSiblingDto {
    pub article_id: Uuid,
    pub feed_id: Uuid,
    pub feed_title: String,
    pub title: String,
    pub canonical_url: String,
    pub published_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ArticleSummaryDto {
    pub id: Uuid,
    pub feed_id: Uuid,
    pub feed_title: String,
    pub feed_logo_url: Option<String>,
    pub feed_logo_format: Option<String>,
    pub feed_brand_color_hex: Option<String>,
    pub canonical_url: String,
    pub title: String,
    pub author: Option<String>,
    pub published_at: DateTime<Utc>,
    pub summary_raw: Option<String>,
    pub editorial_blurb: Option<String>,
    pub word_count: i32,
    pub expected_read_seconds: i32,
    pub is_paywalled: bool,
    pub image_url: Option<String>,
    pub image_width: Option<i32>,
    pub image_height: Option<i32>,
    pub hero_image_eligible: bool,
    pub hero_visual_approved: bool,
    pub importance_score: i16,
    pub story_type: String,
    pub topics: Vec<String>,
    pub cluster_id: Option<Uuid>,
    pub cluster_siblings: Vec<ClusterSiblingDto>,
    pub reason_badge: Option<String>,
    pub read_at: Option<DateTime<Utc>>,
    pub bookmarked_at: Option<DateTime<Utc>>,
    pub explicit_feedback: i16,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ArticleDetailDto {
    #[serde(flatten)]
    pub summary: ArticleSummaryDto,
    pub content_html: Option<String>,
    pub content_text: Option<String>,
    pub ai_status: String,
    pub ai_metadata: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MagazineBlockDto {
    /// One of: "hero_full" | "grid_pair" | "compact_list" | "editorial_highlight"
    pub block_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_topic: Option<String>,
    pub articles: Vec<ArticleSummaryDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TodayFeedResponse {
    pub generated_at: DateTime<Utc>,
    pub reranked_by_llm: bool,
    pub blocks: Vec<MagazineBlockDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PaginatedArticlesResponse {
    pub articles: Vec<ArticleSummaryDto>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SyncEventInput {
    pub event_id: Uuid,
    pub article_id: Uuid,
    pub occurred_at: DateTime<Utc>,
    /// One of: read_progress | mark_read | mark_unread | bookmark | unbookmark | impression | explicit_feedback | share | cluster_expand
    #[serde(rename = "type")]
    pub event_type: String,
    pub dwell_seconds_delta: Option<i32>,
    pub max_scroll_depth: Option<f32>,
    pub feedback_value: Option<i16>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SyncEventsRequest {
    pub events: Vec<SyncEventInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SyncEventsResponse {
    pub accepted: usize,
    pub duplicates_skipped: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UserArticleStateDto {
    pub article_id: Uuid,
    pub first_seen_at: Option<DateTime<Utc>>,
    pub read_at: Option<DateTime<Utc>>,
    pub bookmarked_at: Option<DateTime<Utc>>,
    pub dwell_seconds: i32,
    pub max_scroll_depth: f32,
    pub impression_count: i32,
    pub explicit_feedback: i16,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SyncArticleDto {
    pub id: Uuid,
    pub feed_id: Uuid,
    pub guid: String,
    pub canonical_url: String,
    pub title: String,
    pub author: Option<String>,
    pub published_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub summary_raw: Option<String>,
    pub content_html: Option<String>,
    pub content_text: Option<String>,
    pub word_count: i32,
    pub expected_read_seconds: i32,
    pub is_paywalled: bool,
    pub image_url: Option<String>,
    pub hero_image_eligible: bool,
    pub hero_visual_approved: bool,
    pub importance_score: i16,
    pub story_type: String,
    pub editorial_blurb: Option<String>,
    pub topics: Vec<String>,
    pub cluster_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DeltaSyncResponse {
    pub next_cursor: String,
    pub has_more: bool,
    pub server_time: DateTime<Utc>,
    pub subscriptions: Vec<FeedSubscriptionDto>,
    pub articles: Vec<SyncArticleDto>,
    pub states: Vec<UserArticleStateDto>,
    pub deleted_article_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AffinityDto {
    pub entity_type: String,
    pub entity_value: String,
    pub display_label: String,
    pub score: f32,
    pub last_updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct NotificationPrefsDto {
    pub enabled: bool,
    pub locations: Vec<String>,
    pub watch_topics: Vec<String>,
    pub muted_topics: Vec<String>,
    pub include_interesting: bool,
    pub min_breaking_importance: i16,
    pub min_local_importance: i16,
    pub min_interesting_importance: i16,
    pub webhook_configured: bool,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateNotificationPrefsRequest {
    pub enabled: bool,
    #[serde(default)]
    pub locations: Vec<String>,
    #[serde(default)]
    pub watch_topics: Vec<String>,
    #[serde(default)]
    pub muted_topics: Vec<String>,
    #[serde(default = "default_true")]
    pub include_interesting: bool,
    pub min_breaking_importance: Option<i16>,
    pub min_local_importance: Option<i16>,
    pub min_interesting_importance: Option<i16>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AlertDeliveryDto {
    pub id: Uuid,
    pub article_id: Uuid,
    pub article_title: String,
    pub feed_title: String,
    pub tier: String,
    pub reason: String,
    pub status: String,
    pub attempts: i32,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub sent_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct TasteDossier {
    #[serde(default)]
    pub core_interests: Vec<String>,
    #[serde(default)]
    pub preferred_angles: Vec<String>,
    #[serde(default)]
    pub turn_offs: Vec<String>,
    #[serde(default)]
    pub editorial_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ProfileMemoryResponse {
    pub affinities: Vec<AffinityDto>,
    pub dossier: serde_json::Value,
    pub events_since_refresh: i32,
    pub dossier_updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct UpdateDossierRequest {
    pub dossier: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TopicSummaryDto {
    pub topic: String,
    pub article_count: i64,
    pub unread_count: i64,
}
