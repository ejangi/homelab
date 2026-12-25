# Broadsheet — Self-Hosted AI Editorial RSS Platform

Broadsheet is a multi-user, offline-first, magazine-style RSS reader and custom Playwright site-shim platform hosted at `https://${N8N_HOST}/news/`.

## Architecture

All Broadsheet code lives under [src/broadsheet/](../src/broadsheet/) and runs inside the shared root [compose.yml](../compose.yml) on `n8n_backend`:

- **`broadsheet-api`** ([src/broadsheet/api/](../src/broadsheet/api/)): Rust / Axum backend serving `/news/api/v1/*`, `/news/media/*`, and domain-root `/.well-known/{apple-app-site-association,assetlinks.json}`.
- **`broadsheet-extractor`** ([src/broadsheet/extractor/](../src/broadsheet/extractor/)): Internal TypeScript / Fastify sidecar using Defuddle + Readability + Playwright Chromium for feed probing, paywall detection, 4-step logo extraction, and pluggable `SiteShim` scrapers.
- **`broadsheet-web`** ([src/broadsheet/web/](../src/broadsheet/web/)): Vite + React + TypeScript SPA served under `/news/`.
- **Shared Postgres (`n8n_postgres`)**: Built from [src/postgres/Dockerfile](../src/postgres/Dockerfile) (`postgres:17.12-alpine` + `pgvector 0.8.0`, preserving musl collation compatibility). All Broadsheet tables, enum types, indexes, and its `broadsheet_schema_migrations` table are prefixed with `broadsheet_` inside `${POSTGRES_DB}`, so they are automatically included in `n8n_postgres_backup`.
- **Host LM Studio**: Called at `http://host.docker.internal:1234/v1` with `gemma-4-26b-a4b-it` and `"ttl": 3600` for Stage 2 article classification, multimodal hero approval, Layer 3 taste dossier refresh, and optional Today top-15 re-ranking. When LM Studio is offline, Stage 1 CPU embeddings (`fastembed` `NomicEmbedTextV15`) and SQL ranking continue uninterrupted with exponential backoff on Stage 2.

## Polite Horizontal Per-Domain Extraction Queue

To avoid hammering any single website or triggering rate limits when polling dozens of feeds:

1. Feed polling (`feed-rs` or `SiteShim`) makes a single conditional HTTP request per feed (`ETag` / `If-Modified-Since`) and inserts newly discovered articles with `extraction_status = 'pending'`.
2. A dedicated horizontal extraction worker selects at most **1 pending article per distinct `extract_domain`** per tick (up to 4 different domains in parallel) whose `broadsheet_domain_rate_limits.next_allowed_at` cooldown has elapsed.
3. Each domain enforces a polite cooldown (`min_delay_ms = 3000ms` + random jitter) and independent exponential backoff (`30s` up to `30m`) on `429`/`503` responses without blocking other websites.

## Environment Variables (`.env`)

Required in `.env`:
- `BROADSHEET_SESSION_SECRET` — random secret for session handling.

Optional in `.env`:
- `BROADSHEET_LM_STUDIO_URL` (default `http://host.docker.internal:1234/v1`)
- `BROADSHEET_LM_STUDIO_API_KEY` (default `lm-studio`)
- `BROADSHEET_LM_STUDIO_MODEL` (default `gemma-4-26b-a4b-it`)
- `BROADSHEET_LM_STUDIO_TTL_SECONDS` (default `3600`)
- `BROADSHEET_ALERT_WEBHOOK_URL` (e.g. `http://n8n:5678/webhook/broadsheet-alerts` for breaking & high-interest alerts)
- `BROADSHEET_ALERT_WEBHOOK_SECRET` (shared secret sent in `X-Broadsheet-Webhook-Secret`)
- `BROADSHEET_IOS_APP_ID`
- `BROADSHEET_ANDROID_PACKAGE_NAME`
- `BROADSHEET_ANDROID_APK_KEY_HASH`
- `BROADSHEET_ANDROID_SHA256_CERT_FINGERPRINT`

## Host LM Studio Setup (Headless Daemon & Boot Service)

Broadsheet's Stage 2 AI pipeline calls the host LM Studio server at `http://host.docker.internal:1234/v1` (bound to `0.0.0.0:1234` so containers on `n8n_backend` can reach it).

To ensure the API server comes up automatically on reboot—even before a graphical desktop session starts—install LM Studio's official headless daemon (**`llmster`**) and enable the checked-in user systemd unit ([systemd/lmstudio-server.service](../systemd/lmstudio-server.service)). Without `llmster` (`~/.lmstudio/.internal/llmster-install-location.json`), `lms daemon up` falls back to launching the Electron desktop AppImage, which fails at boot when no X11/Wayland display is available.

1. **Ensure `libatomic1` is installed** (required by `llmster` on Debian):
   ```bash
   sudo apt-get update && sudo apt-get install -y libatomic1
   ```

2. **Install `llmster` (headless daemon)** — prepend `/usr/sbin:/sbin` to `PATH` on Debian so the installer can find `ldconfig`:
   ```bash
   curl -fsSL https://lmstudio.ai/install.sh | PATH="/usr/sbin:/sbin:$PATH" LMS_NO_MODIFY_PATH=1 sh
   ```

3. **Download the configured model** (matches `BROADSHEET_LM_STUDIO_MODEL`, default `gemma-4-26b-a4b-it`):
   ```bash
   ~/.lmstudio/bin/lms get gemma-4-26b-a4b-it
   ```

4. **Install and enable the systemd user service with lingering** (update `HOME` / user paths in [systemd/lmstudio-server.service](../systemd/lmstudio-server.service) if reinstalling under a different username):
   ```bash
   mkdir -p ~/.config/systemd/user
   ln -sf "$(pwd)/systemd/lmstudio-server.service" ~/.config/systemd/user/lmstudio-server.service
   loginctl enable-linger "$USER"
   systemctl --user daemon-reload
   systemctl --user enable --now lmstudio-server.service
   ```

5. **Verify host status and container connectivity:**
   ```bash
   ~/.lmstudio/bin/lms status
   docker exec n8n_broadsheet_api curl -fsS http://host.docker.internal:1234/v1/models
   ```

## Breaking & High-Interest Alerts (n8n → Matrix)

Broadsheet can push breaking news, local alerts (e.g., Brisbane / Queensland), and standout high-interest picks directly to n8n and Matrix:

1. **Stage 2 Gemma classification** extracts `locations` and `urgency` (`immediate` | `today` | `evergreen`) alongside `importance_score`, `story_type`, and `brass_tacks`.
2. **Per-user alert preferences** (`broadsheet_user_notification_prefs`, configured in **Profile → Breaking & Interest Alerts**) store home locations, semantic + literal watch topics, muted alert topics, and whether to include high-interest picks.
3. **Gemma Alert Gatekeeper & Outbox:** Freshly classified articles (`<= 6h` old, non-clickbait) that match a user's candidate lanes are vetted by a dedicated Gemma gatekeeper call, deduplicated per user by `cluster_id` (or `article_id`), and persisted in `broadsheet_alert_deliveries`.
4. **Direct internal webhook:** `broadsheet-api` POSTs pending deliveries to `BROADSHEET_ALERT_WEBHOOK_URL` (`http://n8n:5678/webhook/broadsheet-alerts`) with `X-Broadsheet-Webhook-Secret`. The checked-in n8n workflow ([n8n-broadsheet-alerts-workflow.json](../src/broadsheet/n8n-broadsheet-alerts-workflow.json)) validates the secret, formats Markdown with `Australia/Brisbane` timestamps and `brass_tacks` bullets, and calls the reusable **Matrix Sender** workflow with a deterministic `request_id`.
5. **Channel Polling Priority:** Channels expose `poll_interval_minutes` (`5m` High Priority / `30m` Standard / `120m` Relaxed) so breaking-news feeds can be polled frequently using conditional `ETag`/`If-Modified-Since` requests.

## Onboarding & Passkey Registration

Create a 24-hour single-use passkey registration invite via the `broadsheet-api` CLI:

```bash
docker compose exec broadsheet-api broadsheet-api invite create \
  --username ejangi \
  --display-name "Ejangi" \
  --admin
```

Open the printed `https://${N8N_HOST}/news/register?token=...` URL in your browser to register a passkey.

## Adding Custom Playwright Shims

Drop a new `SiteShim` module into [src/broadsheet/extractor/src/shims/](../src/broadsheet/extractor/src/shims/) and register it in [registry.ts](../src/broadsheet/extractor/src/shims/registry.ts). Included shims:

- `puma-mclaren`: PUMA AU catalogue (`au.puma.com`) modeled on the PUMA McLaren Racing workflow.
- `theiconic-catalog`: THE ICONIC catalogue (`www.theiconic.com.au`) modeled on the Browserless adidas bags scraper.
- `nike-catalog`: Nike catalogue (`www.nike.com/*/w*`) supporting any category, regional storefront, search, or sort query (e.g. `?sortBy=newest`) plus optional `bs_*` filters (`bs_match`, `bs_exclude`, `bs_on_sale`, `bs_min_price`, `bs_max_price`, `bs_badge`, `bs_colorways`, `bs_pages`).
- `js-article-list`: Generic client-side rendered `<article>` / `[data-broadsheet-article]` Playwright reference shim.

Rebuild only the extractor when adding a shim:

```bash
docker compose up -d --build broadsheet-extractor
```

## Seeding Publications & Running E2E Tests

- **End-to-End test suite** (spins up local RSS, paywalled, and JS-only fixture servers and exercises Caddy, `.well-known`, WebAuthn start, probe, Playwright shim, media normalization, `fastembed` embeddings, idempotent sync events, preference memory, Today composer, and hybrid search):
  ```bash
  node scripts/test-broadsheet-e2e.mjs
  ```
- **Seed publications** (probes and subscribes your publication list):
  ```bash
  BROADSHEET_TOKEN="<session_token>" node scripts/broadsheet-seed-publications.mjs
  ```
