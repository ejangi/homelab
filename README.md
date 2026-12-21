# n8n Local Homelab

> Uses [n8n](https://github.com/n8n-io/n8n), serves using https via [caddy](https://github.com/caddyserver/caddy) and do 24 hour backups.

## Installation

Once you clone this repo, ensure you DON'T track the changes to your `.env` file:

```bash
git update-index --assume-unchanged .env
```

Then, edit the `.env` file with the credentials you intend to use.

## Matrix notifications

This Compose environment includes a `matrix` service that lets n8n workflows
send authenticated Matrix notifications, including end-to-end encrypted
messages. The reusable **Matrix Sender** sub-workflow calls it internally.

See the [Matrix notifications service and workflow specification](docs/specs/matrix-notifications.md)
for setup, configuration, caller inputs, encryption behaviour, and recovery
requirements.

## Nextcloud iCloud Drive

Open `https://${N8N_HOST}/cloud/` (using `N8N_HOST` from `.env`) with Tailscale connected.
Sign in as `admin` using `NEXTCLOUD_ADMIN_PASSWORD` in the local `.env`.
Caddy uses the existing Tailscale HTTPS certificate.

The existing `ICLOUD_DRIVE_DIR` (default `/home/ejangi/iCloud Drive`) is
mounted at `/mnt/icloud` as local external storage named **iCloud Drive**.
It is separate from Nextcloud's internal storage at `/mnt/storage/nextcloud`
(`NEXTCLOUD_STORAGE_DIR` in `.env`), bind-mounted at `/var/www/html` in both
Nextcloud containers. This directory is on the Kingston NVMe mounted at
`/mnt/storage`; ensure that filesystem is mounted before starting Nextcloud.
Never remove
that host directory when retiring containers. SFTPGo and Samba are retired;
their old database tables remain available for recovery.

Nextcloud uses `oc_` tables in the existing Postgres database, covered by the
existing nightly dump. Also back up `/mnt/storage/nextcloud` (configuration,
apps and internal files) and the external iCloud Drive directory; the database
dump alone cannot restore files. The cron service runs background jobs.

The previous `n8n_nextcloud_data` Docker volume is retained as a migration-time
rollback copy, not an ongoing backup. It contains maintenance mode enabled.
Rolling back after new writes also requires restoring matching database state
and files; do not simply switch to the stale volume.

The custom image maps www-data to host UID/GID 1000, preserving existing file
ownership. Rebuild both Nextcloud services together on upgrades. External file
changes are checked on access; a full rescan can be run when needed with
`docker compose exec -u www-data nextcloud php occ files:scan --all`.

The private [Photo Variants prototype](docs/nextcloud-photo-variants.md) prefers
verified edited renditions in web Photos and scoped iOS Media search responses
while preserving originals. The iPhone's shared Files/Media cache has a documented limitation.

[Memories and Recognize](docs/nextcloud-photo-apps.md) provide an alternative
photo timeline and local people recognition. That document covers the shared
cache, media tools, CPU settings, installation and current variant-filter limits.

The [resumable iCloud Photos download and import](docs/icloud-photos-download.md)
uses the `photo-import` Compose profile and preserves original capture dates.
Use `bash scripts/icloud-photos-download.sh status` to check progress.

## AdGuard DNS query logs

The **AdGuard DNS query log archive** workflow collects router query logs every
15 minutes into the **AdGuard DNS Query Logs** n8n data table and keeps a rolling
seven days. See [setup and maintenance](docs/adguard-query-log-archive.md).

## DONKI CME alerts

The [src/donki/](src/donki/) directory contains the n8n workflow definition for
hourly alerts about Earth-directed coronal mass ejections (CMEs). It polls a
rolling two-day DONKI window, keeps delivered reports in the `DONKI CME Reports`
n8n data table, and sends human-readable notifications through Matrix Sender.

## Goodreads science-fiction alerts

The [src/goodreads/](src/goodreads/) workflow checks the local `goodreads-api`
service ([src/goodreads-api/](src/goodreads-api/), configured via
`GOODREADS_API_URL` in `.env` over `n8n_backend`) every day, records each
delivered book in the `Goodreads Science Fiction Books` n8n data table, and
sends newly listed books through Matrix Sender with their Goodreads cover image.

## BleepingComputer article alerts

The [src/bleepingcomputer/](src/bleepingcomputer/) workflow reads the
BleepingComputer RSS feed every hour, records each delivered article in the
`BleepingComputer Articles` n8n data table, and sends new articles through
Matrix Sender. Each message links the title to the article and includes its
categories and description.

## The Hacker News article alerts

The [src/thehackernews/](src/thehackernews/) workflow reads The Hacker News RSS
feed (`https://feeds.feedburner.com/TheHackersNews`) every hour, records each
delivered article in the `The Hacker News Articles` n8n data table, and sends
new articles through Matrix Sender. Each message links the title to the article
and includes its description (and categories when present).

## ABC News Cyber Crime & Security article alerts

The [src/abc-cyber-crime/](src/abc-cyber-crime/) workflow reads both the ABC News
Cyber Crime (`https://www.abc.net.au/news/feed/2472/rss.xml`) and Cyber Security
(`https://www.abc.net.au/news/feed/104475720/rss.xml`) topic RSS feeds every
hour, combines and deduplicates articles across both feeds, records each
delivered article in the `ABC News Cyber Crime Articles` n8n data table, and
sends new articles through Matrix Sender. Each message links the title to the
article and includes its categories and description.

## OpenWrt release alerts

The [src/openwrt/](src/openwrt/) workflow checks the official OpenWrt GitHub
Releases API (`https://api.github.com/repos/openwrt/openwrt/releases`) every
day at 7 AM (`Australia/Brisbane`), filters to stable releases, records each
delivered release in the `OpenWrt Releases` n8n data table, and sends new
releases through Matrix Sender with release notes and Firmware Selector links.

## Orbi syslog

See [Orbi syslog receiver](docs/orbi-syslog.md) for the LAN TCP endpoint,
UFW rules, retention, router verification commands, Grafana search at `/logs/`,
and the **Orbi WAN security alerts** n8n workflow (`src/orbi-wan-alerts/`).

## Penpot

Open `https://${N8N_HOST}/design/` (using `N8N_HOST` from `.env`) with Tailscale
connected. Penpot 2.20.0 runs natively under the `/design/` subpath via
`PENPOT_PUBLIC_URI`, with Caddy forwarding `/design/*` unchanged to
`penpot-frontend:8080`.

Penpot reuses the existing `postgres` container (`postgres:17.12-alpine`) via a
dedicated `penpot` role and `penpot` database (kept separate from `n8n` to avoid
table and migration collisions), paired with `penpot-valkey` for WebSocket
notifications and export jobs. Secrets (`PENPOT_SECRET_KEY` and
`PENPOT_DATABASE_PASSWORD`) live in the local `.env`.

`penpot_postgres_backup` writes daily `pg_dump -Fc` backups to
`backups/penpot_backup_*.dump` using `scripts/backup.sh` with 30-day retention.
Uploaded design assets are stored in the `penpot_assets` Docker volume (separate
from the database dump). Email verification and SMTP are disabled for private
Tailscale use, while password login, registration, secure session cookies,
admin-console, and MCP are enabled; switch `enable-registration` to
`disable-registration` in `compose.yml` after creating accounts if you want to
lock down sign-ups.

THE ICONIC adidas crossbody and messenger alerts: [setup and behavior](docs/iconic-adidas-bags.md).

- [OpenAI meeting news alerts](docs/openai-meeting-news.md) monitor the official OpenAI News feed for meeting, recording and transcription updates.

## Broadsheet (Editorial RSS & Playwright Shims)

Open `https://${N8N_HOST}/news/` with Tailscale connected. Broadsheet runs as
`broadsheet-api`, `broadsheet-extractor`, and `broadsheet-web` on `n8n_backend`,
storing all `broadsheet_*` tables in the shared `postgres:17.12-alpine` +
`pgvector` database (covered by `n8n_postgres_backup`). See
[docs/broadsheet.md](docs/broadsheet.md) for onboarding invites, custom
Playwright shims, and E2E verification.
