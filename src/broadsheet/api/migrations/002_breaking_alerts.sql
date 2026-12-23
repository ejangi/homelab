-- Breaking & high-interest alert support: article geo/urgency metadata,
-- per-user notification preferences, and webhook delivery outbox/dedupe.

ALTER TABLE broadsheet_articles
    ADD COLUMN IF NOT EXISTS locations TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS urgency TEXT NOT NULL DEFAULT 'today';

CREATE TABLE IF NOT EXISTS broadsheet_user_notification_prefs (
    user_id UUID PRIMARY KEY REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    locations TEXT[] NOT NULL DEFAULT '{}',
    watch_topics TEXT[] NOT NULL DEFAULT '{}',
    muted_topics TEXT[] NOT NULL DEFAULT '{}',
    include_interesting BOOLEAN NOT NULL DEFAULT TRUE,
    min_breaking_importance SMALLINT NOT NULL DEFAULT 8,
    min_local_importance SMALLINT NOT NULL DEFAULT 7,
    min_interesting_importance SMALLINT NOT NULL DEFAULT 8,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadsheet_alert_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    article_id UUID NOT NULL REFERENCES broadsheet_articles(id) ON DELETE CASCADE,
    cluster_id UUID REFERENCES broadsheet_story_clusters(id) ON DELETE SET NULL,
    dedupe_key TEXT NOT NULL,
    tier TEXT NOT NULL,
    reason TEXT NOT NULL,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INT NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_broadsheet_alert_deliveries_pending
    ON broadsheet_alert_deliveries (next_retry_at ASC)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_broadsheet_alert_deliveries_user_recent
    ON broadsheet_alert_deliveries (user_id, created_at DESC);
