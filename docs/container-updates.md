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
