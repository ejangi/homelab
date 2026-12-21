CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. USERS, PASSKEYS & SESSIONS
-- ============================================================================

CREATE TABLE IF NOT EXISTS broadsheet_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadsheet_invite_tokens (
    token_hash BYTEA PRIMARY KEY,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS broadsheet_user_passkeys (
    credential_id BYTEA PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT 'Passkey',
    passkey_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS broadsheet_user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE,
    device_name TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. FEEDS, SHIMS & SUBSCRIPTIONS
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'broadsheet_feed_status') THEN
        CREATE TYPE broadsheet_feed_status AS ENUM (
            'ready',
            'paywalled_link_only',
            'needs_shim',
            'error'
        );
    END IF;
END$$;

CREATE TABLE IF NOT EXISTS broadsheet_feeds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    site_url TEXT NOT NULL,
    feed_url TEXT UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    status broadsheet_feed_status NOT NULL DEFAULT 'ready',
    shim_id TEXT,
    logo_path TEXT,
    logo_format TEXT,
    brand_color_hex TEXT,
    etag TEXT,
    last_modified TEXT,
    poll_interval_minutes INT NOT NULL DEFAULT 30,
    last_polled_at TIMESTAMPTZ,
    consecutive_failures INT NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadsheet_user_subscriptions (
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    feed_id UUID NOT NULL REFERENCES broadsheet_feeds(id) ON DELETE CASCADE,
    custom_title TEXT,
    folder TEXT,
    is_muted BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, feed_id)
);

-- ============================================================================
-- 3. STORY CLUSTERS & ARTICLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS broadsheet_story_clusters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    headline TEXT NOT NULL,
    primary_topic TEXT,
    lead_article_id UUID,
    centroid VECTOR(768) NOT NULL,
    article_count INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'broadsheet_ai_processing_status') THEN
        CREATE TYPE broadsheet_ai_processing_status AS ENUM (
            'pending',
            'embedded',
            'completed',
            'failed'
        );
    END IF;
END$$;

CREATE TABLE IF NOT EXISTS broadsheet_articles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    feed_id UUID NOT NULL REFERENCES broadsheet_feeds(id) ON DELETE CASCADE,
    guid TEXT NOT NULL,
    canonical_url TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT,
    published_at TIMESTAMPTZ NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Extracted content & horizontal per-domain extraction queue
    summary_raw TEXT,
    content_html TEXT,
    content_text TEXT,
    word_count INT NOT NULL DEFAULT 0,
    expected_read_seconds INT NOT NULL DEFAULT 60,
    is_paywalled BOOLEAN NOT NULL DEFAULT FALSE,
    extraction_status TEXT NOT NULL DEFAULT 'completed',
    extract_domain TEXT,
    extract_attempts INT NOT NULL DEFAULT 0,
    extract_next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    feed_image_candidates TEXT[] NOT NULL DEFAULT '{}',

    -- Feature image & quality gate metadata
    source_image_url TEXT,
    local_image_path TEXT,
    image_width INT,
    image_height INT,
    image_aspect_ratio REAL,
    image_phash BIGINT,
    hero_image_eligible BOOLEAN NOT NULL DEFAULT FALSE,
    hero_visual_approved BOOLEAN NOT NULL DEFAULT FALSE,

    -- AI & vector intelligence
    embedding VECTOR(768),
    ai_status broadsheet_ai_processing_status NOT NULL DEFAULT 'pending',
    ai_attempts INT NOT NULL DEFAULT 0,
    ai_next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ai_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    importance_score SMALLINT NOT NULL DEFAULT 5,
    story_type TEXT NOT NULL DEFAULT 'brief',
    editorial_blurb TEXT,
    topics TEXT[] NOT NULL DEFAULT '{}',

    cluster_id UUID REFERENCES broadsheet_story_clusters(id) ON DELETE SET NULL,

    search_tsv TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(editorial_blurb, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(content_text, '')), 'C')
    ) STORED,

    UNIQUE (feed_id, guid)
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_broadsheet_cluster_lead_article'
    ) THEN
        ALTER TABLE broadsheet_story_clusters
            ADD CONSTRAINT fk_broadsheet_cluster_lead_article
            FOREIGN KEY (lead_article_id) REFERENCES broadsheet_articles(id) ON DELETE SET NULL;
    END IF;
END$$;

CREATE TABLE IF NOT EXISTS broadsheet_feed_image_hashes (
    feed_id UUID NOT NULL REFERENCES broadsheet_feeds(id) ON DELETE CASCADE,
    image_phash BIGINT NOT NULL,
    occurrence_count INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (feed_id, image_phash)
);

-- Per-domain polite crawl/extraction rate limits & backoff state
CREATE TABLE IF NOT EXISTS broadsheet_domain_rate_limits (
    domain TEXT PRIMARY KEY,
    next_allowed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    min_delay_ms INT NOT NULL DEFAULT 3000,
    consecutive_rate_limits INT NOT NULL DEFAULT 0,
    last_status INT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 4. PER-USER INTERACTION STATE & 3-TIER PREFERENCE MEMORY
-- ============================================================================

CREATE TABLE IF NOT EXISTS broadsheet_user_article_states (
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    article_id UUID NOT NULL REFERENCES broadsheet_articles(id) ON DELETE CASCADE,
    first_seen_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    bookmarked_at TIMESTAMPTZ,
    dwell_seconds INT NOT NULL DEFAULT 0,
    max_scroll_depth REAL NOT NULL DEFAULT 0.0,
    impression_count INT NOT NULL DEFAULT 0,
    explicit_feedback SMALLINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, article_id)
);

CREATE TABLE IF NOT EXISTS broadsheet_processed_sync_events (
    event_id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadsheet_user_taste_clusters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    polarity SMALLINT NOT NULL CHECK (polarity IN (1, -1)),
    centroid VECTOR(768) NOT NULL,
    weight REAL NOT NULL DEFAULT 1.0,
    sample_count INT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadsheet_user_affinities (
    user_id UUID NOT NULL REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('feed', 'topic', 'author', 'story_type')),
    entity_value TEXT NOT NULL,
    score REAL NOT NULL DEFAULT 0.0,
    last_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, entity_type, entity_value)
);

CREATE TABLE IF NOT EXISTS broadsheet_user_taste_dossiers (
    user_id UUID PRIMARY KEY REFERENCES broadsheet_users(id) ON DELETE CASCADE,
    dossier_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    events_since_refresh INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 5. INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_extract_queue
    ON broadsheet_articles (extract_domain, extract_next_retry_at, published_at DESC)
    WHERE extraction_status = 'pending';

CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_ai_queue
    ON broadsheet_articles (ai_next_retry_at, fetched_at)
    WHERE ai_status IN ('pending', 'embedded');

CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_feed_published
    ON broadsheet_articles (feed_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_published
    ON broadsheet_articles (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_updated
    ON broadsheet_articles (updated_at);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_topics
    ON broadsheet_articles USING GIN (topics);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_ai_metadata
    ON broadsheet_articles USING GIN (ai_metadata);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_search
    ON broadsheet_articles USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_broadsheet_articles_embedding_hnsw
    ON broadsheet_articles USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_broadsheet_user_article_states_sync
    ON broadsheet_user_article_states (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_broadsheet_user_article_states_gc
    ON broadsheet_user_article_states (article_id, first_seen_at)
    WHERE bookmarked_at IS NOT NULL;
