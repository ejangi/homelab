#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
set -a
. ./.env
set +a
: "${PHOTO_VARIANTS_SAMPLE_DIR:?Set PHOTO_VARIANTS_SAMPLE_DIR to a private directory containing two sample pairs}"
export PHOTO_VARIANTS_SAMPLE_DIR
docker compose exec -T -e PHOTO_VARIANTS_APP_ROOT=/var/www/html/custom_apps/photo_variants nextcloud php \
  < src/nextcloud-photo-variants/tests/matcher.test.php
docker compose cp src/nextcloud-photo-variants/tests/fixtures/ios-media-search.xml nextcloud:/tmp/pv-ios-media-search.xml
docker compose exec -T -e PHOTO_VARIANTS_APP_ROOT=/var/www/html/custom_apps/photo_variants \
  -e PHOTO_VARIANTS_MEDIA_FIXTURE=/tmp/pv-ios-media-search.xml nextcloud php \
  < src/nextcloud-photo-variants/tests/media-query.test.php
node src/nextcloud-photo-variants/tests/integration.mjs
node src/nextcloud-photo-variants/tests/mobile-integration.mjs
