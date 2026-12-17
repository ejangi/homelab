# Container update, 1 November 2026

Pre-update recovery files are in `backups/pre-upgrade-20261101/` (private, local,
not committed). `database-final.dump` is the stopped-writer PostgreSQL dump;
`volumes.tar.gz` contains n8n files, Matrix device state, Grafana, Loki, Alloy,
and Caddy data. `config.tar.gz` includes secrets and must remain private.
Router logs are in `router-logs.tar.gz`. SHA256SUMS verifies archive integrity.
The database dump was restored into a temporary database and its n8n workflow
and credential counts matched production (16 workflows, 1 credential).

All existing named volumes and bind paths are retained. PostgreSQL stays on
major version 15. Never use `docker compose down -v` during updates.
SFTPGo metadata lives in PostgreSQL; SFTPGo and Samba share the existing host
`iCloud Drive` directory (307 GB). That directory was not duplicated locally
because available disk space is insufficient; its bind mount remains unchanged.
Browserless and GNOME notifier have no durable application state.

Both daily backup services previously had restart disabled and were stopped.
Their restart policy is now `unless-stopped`.

For rollback, stop writers first. Restore PostgreSQL and volume snapshots as a
matched set before starting old application images: migrations may prevent
simply reverting image tags. Matrix device state also requires the original
store encryption key from the private environment backup. Restore through the
existing Compose restore scripts where applicable. Preserve file ownership.

Local builds refresh Debian/Alpine packages without changing application
sources or Rust dependency locks. This update is not a comprehensive dependency
vulnerability scan.

Deployment completed with n8n 2.45.7, PostgreSQL 15.19, Caddy 2.11.7,
Browserless 2.58.1 and SFTPGo 2.7.6. n8n readiness, Grafana database health,
Loki readiness, Matrix and GNOME health checks passed. Samba's SMB3 share
listing succeeded. Daily PostgreSQL and Matrix backup jobs produced backups.
Post-update n8n workflow and credential counts remain 16 and 1.

## Nextcloud 35.0.3 — 2026-11-14

Upgraded server and cron images from 35.0.2 to 35.0.3, pinning the custom
Dockerfile to `nextcloud:35.0.3-apache`. The automatic upgrade completed and
code integrity passed. Both `occ status` and the HTTPS `/cloud/status.php`
report 35.0.3, maintenance disabled, and no database upgrade pending.

Recovery files: `backups/n8n_backup_20261114_064157.dump` and
`backups/pre-nextcloud-35.0.3/nextcloud-data.tar.gz` (archive verified).
The upgrade reports an unexpected index
`uniq_734621b62ae63fdb4185a14495a838f` on `oc_sharing_share_recipients`;
confirmed with `occ db:schema:check -v`, left intact pending investigation.

## Stack update & data-table limit increase — 2026-11-22

Raised `N8N_DATA_TABLES_MAX_SIZE_BYTES` default in `compose.yml` from 1 GiB
(`1073741824`) to 5 GiB (`5368709120`) after seven days of AdGuard DNS query
logs reached ~920 MB.

Pre-upgrade backups: `backups/n8n_backup_20261121_224752.dump` and
`backups/matrix_store_backup_20261121_224818.tar.gz`.

Updated pinned container versions:
- `n8nio/n8n`: `2.45.7` → `2.48.7` (latest stable 2.x; kept off `2.49.3` `next` and one-way `3.x`)
- `ghcr.io/browserless/chromium`: `v2.58.1` → `v2.64.2`
- `caddy`: `2.11.7` → `2.11.9`
- `postgres` & `postgres_backup`: `15.19-alpine` → `15.20-alpine` (kept on PostgreSQL 15)
- `grafana/grafana`: `13.3.0` → `13.3.1`
- `grafana/loki`: `3.7.9` → `3.7.10`
- `grafana/alloy`: `v1.21.3` → `v1.22.0`
- `redis`: `8.2-alpine` → `8.10-alpine`
- `rclone/rclone` (`src/icloud-photos-download/Dockerfile`): `1.75.0` → `1.76.0`
- Local builds (`nextcloud` 35.0.3-apache, `matrix`, `matrix_store_backup`, `gnome-notifier`, `syslog-ng`) rebuilt with `--pull` to refresh upstream base layers.

Post-upgrade verification confirmed all services up/healthy, n8n workflow/credential/data-table counts unchanged (19 / 1 / 16), and Nextcloud 35.0.3 reporting maintenance disabled with no DB upgrade pending.

## PostgreSQL 15.20 → 17.12 upgrade — 2026-12-04

Upgraded `postgres` and `postgres_backup` in `compose.yml` from `postgres:15.20-alpine` to `postgres:17.12-alpine` to satisfy `n8n:2.48.7` (which requires PostgreSQL 17+, with 16 on compatibility support) while staying within Nextcloud 35.0.3's supported range (PostgreSQL 14–18) and keeping the existing `/var/lib/postgresql/data` volume path.

Stopped all database writers (`n8n`, `matrix`, `nextcloud`, `nextcloud-cron`, `nextcloud-variants`, `postgres_backup`), took a quiescent backup with PostgreSQL 17's `pg_dumpall --globals-only` and `pg_dump -Fc` to `backups/pre-upgrade-postgres-17-20261204/` (private, local, not committed, with `SHA256SUMS`), initialized PostgreSQL 17.12 in the existing `postgres_data` volume, restored roles (`n8n` and `oc_admin`), database grants, and the full dump preserving table ownership, and ran `ANALYZE`.

Post-upgrade verification confirmed:
- Exact pre/post row and object parity (20 workflows, 1 credential, 16 data tables, 7,763 executions, 548,619 AdGuard rows, 179,440 `oc_filecache` rows, 4 Matrix migrations; 274 `n8n`-owned and 181 `oc_admin`-owned tables). Database size compacted from 3,204 MB to 1,620 MB.
- `n8n` started without the unsupported Postgres 15 warning and serves all 20 workflows via API.
- `matrix` passed `/matrix/healthz`; `nextcloud` 35.0.3 passed `occ status`, `/cloud/status.php`, and `occ setupchecks` (`Database version: 17.12`); `nextcloud-cron` and `nextcloud-variants` ran cleanly.
- `postgres_backup` completed its first PostgreSQL 17 dump (`backups/n8n_backup_20261204_072111.dump`).

## Stack update & `icloud-photos-download` removal — 2026-12-17

Removed the `icloud-photos-download` service from `compose.yml` along with `src/icloud-photos-download/Dockerfile` and its stopped container now that the one-way iCloud photo archive download is complete.

Pre-upgrade backups: `backups/n8n_backup_20261217_005210.dump`, `backups/penpot_backup_20261217_005243.dump`, and `backups/matrix_store_backup_20261217_005243.tar.gz`.

Updated pinned container versions and base images:
- `n8nio/n8n`: `2.48.7` → `2.50.14` (latest 2.x; fixes CVE-2026-154447, CVE-2026-154448, CVE-2026-154440, GHSA-w6f8-8qh4-h3j4, and 5 medium GHSAs; kept off one-way `3.x`)
- `ghcr.io/browserless/chromium`: `v2.64.2` → `v2.66.0`
- `grafana/grafana`: `13.3.1` → `13.4.0` (fixes CVE-2026-107561, CVE-2026-88965, CVE-2026-88960, CVE-2026-111006)
- `grafana/loki`: `3.7.10` → `3.7.11` (containerd v2.2.10 security bump)
- `grafana/alloy`: `v1.22.0` → `v1.23.0` (`x/crypto` v0.59.0 and `otel/sdk/log` v1.47.0 security bumps)
- `redis`: `8.10-alpine` (`8.10.3`) → `8.12-alpine` (`8.12.2`, includes Dec 2026 ACL security fix)
- `nextcloud` (`src/nextcloud/Dockerfile`): `35.0.3-apache` → `35.0.4-apache`
- `matrix_store_backup` & `matrix_store_restore` (`src/matrix-backup/Dockerfile`): `alpine:3.21` (EOL) → `alpine:3.25` (`3.25.1`, SQLite `3.54.1`)
- `matrix` (`src/matrix/Dockerfile`, `src/matrix/Cargo.lock`): `rust:1.93-bookworm` → `rust:1.99-bookworm`, ran `cargo update` (10/10 unit tests passing), rebuilt with `--pull`
- `gnome-notifier` (`src/gnome-notifier/Dockerfile`): `python:3.13-slim-bookworm` → `python:3.14-slim-trixie` (`3.14.11`, Debian `13.8`)
- `syslog-ng` (`src/syslog-ng/Dockerfile`): rebuilt with `--pull` on `debian:bookworm-slim`
- `postgres` / `postgres_backup` / `penpot_postgres_backup` (`postgres:17.12-alpine`, Alpine `3.25.1`) and `caddy` (`caddy:2.11.9`): re-pulled refreshed Docker Hub digests and recreated containers. `penpot-valkey` (`8.1.13`) and `penpotapp/*` (`2.20.0`) were already at latest digests.

## n8n 2.50.14 → 3.6.5 upgrade & external task runners — 2026-12-17

Stopped `n8n` and took a quiescent pre-v3 PostgreSQL backup (`backups/n8n_backup_20261217_012632.dump`) before performing the one-way 3.x database migration.

Updated `compose.yml`:
- Upgraded `n8nio/n8n`: `2.50.14` → `3.6.5`.
- Added the `n8n-runners` sidecar (`n8nio/runners:3.6.5`) in external task-runner mode (`N8N_RUNNERS_MODE=external`, `N8N_RUNNERS_BROKER_LISTEN_ADDRESS=0.0.0.0`, `N8N_RUNNERS_TASK_BROKER_URI=http://n8n:5679`, `N8N_RUNNERS_AUTH_TOKEN` in `.env`, and `N8N_RUNNERS_TASK_TIMEOUT=300` on both containers).
- Replaced deprecated `WEBHOOK_URL` with `N8N_WEBHOOK_URL=${WEBHOOK_URL}`, added `N8N_PROXY_HOPS=1` for Caddy, and removed obsolete `N8N_BASIC_AUTH_*` variables.

Post-upgrade verification confirmed all migrations succeeded with zero deprecation or proxy warnings, both external runners (`launcher-javascript` and `launcher-python`) registered with the broker, `/healthz` returned `{"status":"ok"}`, and all 21 workflows (20 active) remained intact.
