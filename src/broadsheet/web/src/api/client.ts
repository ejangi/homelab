export const API_BASE = import.meta.env.VITE_API_BASE_URL || "/news/api/v1";

export interface UserInfo {
  id: string;
  username: string;
  display_name: string;
  is_admin: boolean;
  created_at: string;
}

export interface AuthSuccessResponse {
  session_token: string;
  expires_at: string;
  user: UserInfo;
}

export interface LogoCandidate {
  kind: string;
  svg_markup: string | null;
  image_url: string | null;
}

export interface ProbeResponse {
  status: "ready" | "paywalled_link_only" | "needs_shim" | "error";
  site_url: string;
  feed_url: string | null;
  title: string;
  description: string | null;
  suggested_shim_id: string | null;
  logo_candidate: LogoCandidate | null;
  diagnostics: string;
}

export interface FeedSubscriptionDto {
  feed_id: string;
  site_url: string;
  feed_url: string | null;
  title: string;
  custom_title: string | null;
  description: string | null;
  folder: string | null;
  is_muted: boolean;
  poll_interval_minutes: number;
  status: string;
  shim_id: string | null;
  logo_url: string | null;
  logo_format: string | null;
  brand_color_hex: string | null;
  last_polled_at: string | null;
  last_error: string | null;
  unread_count: number;
  updated_at: string;
}

export interface ClusterSiblingDto {
  article_id: string;
  feed_id: string;
  feed_title: string;
  title: string;
  canonical_url: string;
  published_at: string;
}

export interface ArticleSummaryDto {
  id: string;
  feed_id: string;
  feed_title: string;
  feed_logo_url: string | null;
  feed_logo_format: string | null;
  feed_brand_color_hex: string | null;
  canonical_url: string;
  title: string;
  author: string | null;
  published_at: string;
  summary_raw: string | null;
  editorial_blurb: string | null;
  word_count: number;
  expected_read_seconds: number;
  is_paywalled: boolean;
  image_url: string | null;
  image_width: number | null;
  image_height: number | null;
  hero_image_eligible: boolean;
  hero_visual_approved: boolean;
  importance_score: number;
  story_type: string;
  topics: string[];
  cluster_id: string | null;
  cluster_siblings: ClusterSiblingDto[];
  reason_badge: string | null;
  read_at: string | null;
  bookmarked_at: string | null;
  explicit_feedback: number;
}

export interface ArticleDetailDto extends ArticleSummaryDto {
  content_html: string | null;
  content_text: string | null;
  ai_status: string;
  ai_metadata: Record<string, unknown>;
}

export interface MagazineBlockDto {
  block_type: "hero_full" | "grid_pair" | "compact_list" | "editorial_highlight";
  section_title?: string | null;
  section_topic?: string | null;
  articles: ArticleSummaryDto[];
}

export interface TodayFeedResponse {
  generated_at: string;
  reranked_by_llm: boolean;
  blocks: MagazineBlockDto[];
}

export interface PaginatedArticlesResponse {
  articles: ArticleSummaryDto[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface TopicSummaryDto {
  topic: string;
  article_count: number;
  unread_count: number;
}

export interface AffinityDto {
  entity_type: string;
  entity_value: string;
  display_label: string;
  score: number;
  last_updated_at: string;
}

export interface NotificationPrefsDto {
  enabled: boolean;
  locations: string[];
  watch_topics: string[];
  muted_topics: string[];
  include_interesting: boolean;
  min_breaking_importance: number;
  min_local_importance: number;
  min_interesting_importance: number;
  webhook_configured: boolean;
  updated_at: string | null;
}

export interface AlertDeliveryDto {
  id: string;
  article_id: string;
  article_title: string;
  feed_title: string;
  tier: string;
  reason: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface ProfileMemoryResponse {
  affinities: AffinityDto[];
  dossier: {
    core_interests?: string[];
    preferred_angles?: string[];
    turn_offs?: string[];
    editorial_note?: string;
    [k: string]: unknown;
  };
  events_since_refresh: number;
  dossier_updated_at: string | null;
}

export interface AdminQueueSummary {
  feed_total: number;
  feed_due_now: number;
  feed_failing: number;
  next_feed_poll_due_at: string | null;
  extract_pending: number;
  extract_completed: number;
  extract_paywalled: number;
  extract_failed: number;
  next_extract_due_at: string | null;
  stage1_pending: number;
  stage2_pending: number;
  stage2_completed: number;
  brass_tacks_count: number;
  next_stage2_due_at: string | null;
}

export interface DomainRateLimitRow {
  domain: string;
  next_allowed_at: string;
  min_delay_ms: number;
  consecutive_rate_limits: number;
  last_status: number | null;
}

export interface AdminFeedRow {
  id: string;
  title: string;
  status: string;
  shim_id: string | null;
  poll_interval_minutes: number;
  last_polled_at: string | null;
  next_poll_due_at: string | null;
  consecutive_failures: number;
  last_error: string | null;
  article_count: number;
}

export interface AdminOverviewResponse {
  server_time: string;
  users_count: number;
  active_sessions_count: number;
  articles_count: number;
  clusters_count: number;
  lm_studio_model: string;
  lm_studio_reachable: boolean;
  extractor_reachable: boolean;
  queues: AdminQueueSummary;
  rate_limits: DomainRateLimitRow[];
  feeds: AdminFeedRow[];
}

export interface SyncEventInput {
  event_id: string;
  article_id: string;
  occurred_at: string;
  type:
    | "read_progress"
    | "mark_read"
    | "mark_unread"
    | "bookmark"
    | "unbookmark"
    | "impression"
    | "explicit_feedback"
    | "share"
    | "cluster_expand";
  dwell_seconds_delta?: number;
  max_scroll_depth?: number;
  feedback_value?: number;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export function newEventId(): string {
  return crypto.randomUUID();
}

export const api = {
  me: () => apiFetch<UserInfo>("/auth/me"),
  logout: () => apiFetch<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  registerStart: (invite_token?: string, label?: string) =>
    apiFetch<{ challenge_id: string; public_key: { publicKey: unknown } }>(
      "/auth/passkey/register/start",
      {
        method: "POST",
        body: JSON.stringify({ invite_token, label }),
      }
    ),
  registerFinish: (challenge_id: string, credential: unknown, device_name?: string) =>
    apiFetch<AuthSuccessResponse>("/auth/passkey/register/finish", {
      method: "POST",
      body: JSON.stringify({ challenge_id, credential, device_name }),
    }),
  loginStart: () =>
    apiFetch<{ challenge_id: string; public_key: { publicKey: unknown } }>(
      "/auth/passkey/login/start",
      { method: "POST" }
    ),
  loginFinish: (challenge_id: string, credential: unknown, device_name?: string) =>
    apiFetch<AuthSuccessResponse>("/auth/passkey/login/finish", {
      method: "POST",
      body: JSON.stringify({ challenge_id, credential, device_name }),
    }),

  probeFeed: (url: string) =>
    apiFetch<ProbeResponse>("/feeds/probe", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  listFeeds: () => apiFetch<FeedSubscriptionDto[]>("/feeds"),
  createFeed: (payload: {
    site_url: string;
    feed_url: string | null;
    title: string;
    description: string | null;
    status: string;
    shim_id: string | null;
    folder?: string;
    logo_candidate?: LogoCandidate | null;
  }) =>
    apiFetch<FeedSubscriptionDto>("/feeds", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateFeed: (
    feedId: string,
    payload: {
      custom_title?: string;
      folder?: string;
      is_muted?: boolean;
      poll_interval_minutes?: number;
      brand_color_hex?: string;
      logo_svg_override?: string;
    }
  ) =>
    apiFetch<FeedSubscriptionDto>(`/feeds/${feedId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteFeed: (feedId: string) =>
    apiFetch<{ ok: boolean }>(`/feeds/${feedId}`, { method: "DELETE" }),
  pollFeed: (feedId: string) =>
    apiFetch<{ ingested: number }>(`/feeds/${feedId}/poll`, { method: "POST" }),

  feedToday: () => apiFetch<TodayFeedResponse>("/feed/today"),
  feedChronological: (unreadOnly = false, cursor?: string) => {
    const params = new URLSearchParams();
    if (unreadOnly) params.set("unread_only", "true");
    if (cursor) params.set("cursor", cursor);
    return apiFetch<PaginatedArticlesResponse>(`/feed/chronological?${params}`);
  },
  feedChannel: (feedId: string, unreadOnly = false, cursor?: string) => {
    const params = new URLSearchParams();
    if (unreadOnly) params.set("unread_only", "true");
    if (cursor) params.set("cursor", cursor);
    return apiFetch<PaginatedArticlesResponse>(
      `/feed/channels/${feedId}?${params}`
    );
  },
  listTopics: () => apiFetch<TopicSummaryDto[]>("/feed/topics"),
  feedTopic: (topic: string, unreadOnly = false, cursor?: string) => {
    const params = new URLSearchParams();
    if (unreadOnly) params.set("unread_only", "true");
    if (cursor) params.set("cursor", cursor);
    return apiFetch<PaginatedArticlesResponse>(
      `/feed/topics/${encodeURIComponent(topic)}?${params}`
    );
  },
  getArticle: (articleId: string) =>
    apiFetch<ArticleDetailDto>(`/articles/${articleId}`),
  search: (q: string) =>
    apiFetch<PaginatedArticlesResponse>(`/search?q=${encodeURIComponent(q)}`),
  sendEvents: (events: SyncEventInput[]) =>
    apiFetch<{ accepted: number; duplicates_skipped: number }>("/sync/events", {
      method: "POST",
      body: JSON.stringify({ events }),
    }),
  getMemory: () => apiFetch<ProfileMemoryResponse>("/profile/memory"),
  updateDossier: (dossier: Record<string, unknown>) =>
    apiFetch<ProfileMemoryResponse>("/profile/memory/dossier", {
      method: "PATCH",
      body: JSON.stringify({ dossier }),
    }),
  adjustAffinity: (entity_type: "feed" | "topic" | "author" | "story_type", entity_value: string, delta: number) =>
    apiFetch<AffinityDto>("/profile/memory/affinity", {
      method: "POST",
      body: JSON.stringify({ entity_type, entity_value, delta }),
    }),
  deleteAffinity: (entity_type: string, entity_value: string) =>
    apiFetch<{ ok: boolean }>("/profile/memory/affinity", {
      method: "DELETE",
      body: JSON.stringify({ entity_type, entity_value }),
    }),
  getNotificationPrefs: () =>
    apiFetch<NotificationPrefsDto>("/profile/notifications"),
  updateNotificationPrefs: (payload: {
    enabled: boolean;
    locations: string[];
    watch_topics: string[];
    muted_topics: string[];
    include_interesting: boolean;
    min_breaking_importance?: number;
    min_local_importance?: number;
    min_interesting_importance?: number;
  }) =>
    apiFetch<NotificationPrefsDto>("/profile/notifications", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  getAlertHistory: () =>
    apiFetch<AlertDeliveryDto[]>("/profile/notifications/history"),
  sendTestAlert: () =>
    apiFetch<{ ok: boolean; alert_id: string }>("/profile/notifications/test", {
      method: "POST",
    }),
  adminOverview: () => apiFetch<AdminOverviewResponse>("/admin/overview"),
  adminCreateInvite: (payload: { username: string; display_name: string; is_admin: boolean }) =>
    apiFetch<{ invite_url: string }>("/admin/invites", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  adminPollDue: () =>
    apiFetch<{ ok: boolean; message: string }>("/admin/actions/poll-due", { method: "POST" }),
  adminResetBackoffs: () =>
    apiFetch<{ ok: boolean; message: string }>("/admin/actions/reset-backoffs", { method: "POST" }),
  adminRunGc: () =>
    apiFetch<{ ok: boolean; deleted: number }>("/admin/actions/run-gc", { method: "POST" }),
};

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Brisbane",
    day: "numeric",
    month: "short",
  }).format(new Date(iso));
}
