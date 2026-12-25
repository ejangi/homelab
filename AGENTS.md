# Agent instructions

## Project skills

Project-specific Codex skills are stored under `.agents/skills/`. When a task
matches one of these skills, read its `SKILL.md` before acting and follow its
instructions. Skills can also be invoked explicitly with `$skill-name`.

## n8n API access

When an agent needs to use the n8n API, load the local credentials from
`.env.agents`. It defines:

- `N8N_API_URL` — the n8n API base URL
- `N8N_API_KEY` — the API key

Do not print, log, paste, or commit `N8N_API_KEY`. Keep it in request headers
only. For shell commands, load the file without displaying it, for example:

```sh
set -a
. ./.env.agents
set +a
```

Use the API only when the task calls for changing or inspecting the n8n
instance. Never place the key in workflow JSON, source files, or command
arguments.

## Workflow deduplication

When a workflow needs to distinguish newly discovered items from items it has
already processed, use an n8n data table to persist the stable item identifier
and relevant delivery metadata. Check the table before delivery and record the
item only after the downstream action succeeds, so retries remain safe.

## Operator time zone

The operator is in the `Australia/Brisbane` time zone. When Matrix messages
include a date or time, format it in `Australia/Brisbane` unless the task
specifies another time zone.

## Router log triage

When reviewing Orbi logs, correlate `excessive missing ACKs` events for the same
client chronologically across both RBR20 and RBS20, including associations,
completed WPA handshakes, interface changes, and disconnections around the event.
Use device timestamps in Australia/Brisbane and distinguish repeated log entries
from distinct disconnects. See [Orbi syslog receiver](docs/orbi-syslog.md) for log access.

The operator's iPhone 16 Pro Max uses MAC `d2:86:ea:9b:8e:fe` and frequently moves
between rooms. A successful connection/handshake on another AP followed by the
old AP's missing-ACK cleanup is consistent with normal roaming; classify these
events as routine with no follow-up needed. Highlight missing-ACK events when
the combined timeline does not show successful roaming or shows failed recovery.
If logs are incomplete, report the uncertainty rather than assuming roaming.

## Matrix notifications

When changing the Matrix Service or the Matrix Sender Workflow, read
the [Matrix notifications service and workflow specification](docs/specs/matrix-notifications.md).
The Rust service lives in `src/matrix/`, uses Postgres for Matrix/client state,
and is called by n8n at `MATRIX_SERVICE_URL` with `MATRIX_SERVICE_API_KEY`.

Matrix secrets (`MATRIX_PASSWORD`, `MATRIX_STORE_ENCRYPTION_KEY`, and
`MATRIX_SERVICE_API_KEY`) belong only in the local `.env`; keep them out of
source files, workflow JSON, command arguments, and logs. Run Matrix Service
migrations through Docker Compose, not manually against the database.

The reusable Matrix Sender Workflow accepts `message`, optional `room_id`,
`format`, `encrypted`, and `request_id`; it also accepts optional public Shopify
CDN `image_url` and `image_alt` inputs for a 256 × 256-or-smaller product-image
attachment. See `docs/specs/matrix-notifications.md` for the complete contract.

## Matrix workflow previews

After creating or changing an n8n workflow that delivers Matrix notifications,
send one representative message through that workflow at the end of development.
The operator uses this preview to check the delivered message format.

## DONKI CME alerts

`src/donki/` contains the checked-in workflow definition for DONKI
Earth-directed CME alerts. The workflow polls DONKI, deduplicates delivered
reports with the `DONKI CME Reports` n8n data table, and calls the Matrix Sender
Workflow for notifications. Keep its Matrix delivery inputs secret-free and
update the checked-in JSON whenever the imported n8n workflow changes.

## Broadsheet (`/news/`)

Broadsheet is the self-hosted AI editorial RSS reader and Playwright site-shim
platform under `src/broadsheet/` (`api/`, `extractor/`, `web/`), served at
`https://${N8N_HOST}/news/` via `caddy/Caddyfile`. See [Broadsheet](docs/broadsheet.md).

- **Database isolation:** All Broadsheet tables, enum types, indexes, and its
  `broadsheet_schema_migrations` table are prefixed with `broadsheet_` inside
  the shared `${POSTGRES_DB}` (`postgres:17.12-alpine` + `pgvector 0.8.0` built
  from `src/postgres/Dockerfile`). Never use `_sqlx_migrations` for Broadsheet.
- **Secrets:** `BROADSHEET_SESSION_SECRET` (and optional LM Studio / mobile
  WebAuthn settings) belong only in the local `.env`.
- **Host LM Studio (`llmster`):** Stage 2 AI classification calls the host LM
  Studio server at `http://host.docker.internal:1234/v1`. On reinstall, install
  LM Studio's headless `llmster` daemon (not just the desktop AppImage, which
  fails on headless boot without a display), enable `loginctl enable-linger`,
  and link/enable `systemd/lmstudio-server.service`. See
  [Broadsheet](docs/broadsheet.md#host-lm-studio-setup-headless-daemon--boot-service).
- **Rate-limiting & multi-user sharing:** Feeds are shared across users via
  `broadsheet_feeds` + `broadsheet_user_subscriptions` so each feed is polled
  once. Article extraction runs through the horizontal per-domain queue
  (`broadsheet_domain_rate_limits`), pulling at most 1 article per distinct
  domain at a time with cooldowns and per-domain backoff.
- **Probe diagnostics:** `broadsheet-extractor` logs structured `probe_result`
  JSON entries (`docker logs n8n_broadsheet_extractor | grep probe_result`).
- **Playwright shim development workflow (no website hammering):**
  When building or modifying a `SiteShim` in `src/broadsheet/extractor/src/shims/`:
  1. Capture a **single** rendered HTML snapshot of the target page into the
     gitignored `src/broadsheet/extractor/fixtures/<shim-id>/` directory using
     the shim dev harness (`snapshot`).
  2. Develop and iterate selectors/parsers **strictly offline** against the
     saved snapshot via Playwright `page.route()` (`test-local`).
  3. Run **one** final live validation pass (`validate-live`) against the public
     website only after local snapshot tests pass.
  4. Re-run `node scripts/test-broadsheet-e2e.mjs` after rebuilding containers.

# Docker Compose

Use `<root>/compose.yml` environment for all services (don't create new docker compose environments unless absolutely necessary). You can also reuse the postgres database where needed as well. We are looking to reuse services as much as possible. Similarly, can we keep environment variables in the `<root>/.env` file where possible?

This service already has a backup solution for the postgres database. 

The <root>/compose.yml file also hasa a `caddy/Caddyfile` setup that assists with redirects, proxying and tailscale certificates. Reuse that where possible please.

Keep your reusable scripts in the `scripts/` directory and documentation in the `docs/` directory please. Again, try to reuse existing documents unless you feel they will get needlessly long - then create a new doc and link it from existing docs and/or the README.md file please.
