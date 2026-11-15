#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
app_root="$root/src/nextcloud-photo-variants"
cd "$root"
npm --prefix "$app_root" ci
npm --prefix "$app_root" run build
npm --prefix "$app_root" test
archive=$(bash "$app_root/scripts/package.sh")
docker compose exec -T nextcloud sh -c '
  set -e
  staging=$(mktemp -d /tmp/photo-variants-install.XXXXXX)
  trap '\''rm -rf "$staging"'\'' EXIT
  tar -xzf - -C "$staging"
  find "$staging/photo_variants/lib" -name "*.php" | while IFS= read -r file; do
    php -l "$file"
  done
  mkdir -p /var/www/html/custom_apps/photo_variants
  cp -a "$staging/photo_variants/." /var/www/html/custom_apps/photo_variants/
' < "$archive"
docker compose exec -T -u www-data nextcloud php occ upgrade
docker compose exec -T -u www-data nextcloud php occ app:enable photo_variants
# The image caches PHP code for 60 seconds; avoid serving mixed app versions.
docker compose restart nextcloud
docker compose exec -T -u www-data nextcloud-cron php occ status
