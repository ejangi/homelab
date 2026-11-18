#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
cores=${RECOGNIZE_CPU_CORES:-8}
[[ "$cores" =~ ^[1-9][0-9]*$ ]] || { echo 'RECOGNIZE_CPU_CORES must be a positive integer' >&2; exit 1; }
occ() { docker compose exec -T -u www-data nextcloud php occ "$@"; }

docker compose build nextcloud nextcloud-cron
docker compose up -d nextcloud-redis
for app in recognize memories; do
  version=$(occ config:app:get "$app" installed_version || true)
  if [[ -z "$version" ]]; then occ app:install "$app" --keep-disabled; fi
done

occ config:system:set redis host --value=nextcloud-redis
occ config:system:set redis port --value=6379 --type=integer
occ config:system:set memcache.distributed --value='\OC\Memcache\Redis'
occ config:system:set memcache.locking --value='\OC\Memcache\Redis'
occ config:system:set memories.index.mode --value=3 --type=string
occ config:system:set memories.index.path --value=/Photos --type=string
# Use Memories' matching ExifTool release with the image's Perl interpreter.
occ config:system:delete memories.exiftool
occ config:system:set memories.exiftool_no_local --value=true --type=boolean
occ config:system:set memories.vod.ffmpeg --value=/usr/local/bin/memories-ffmpeg
occ config:system:set memories.vod.ffprobe --value=/usr/bin/ffprobe
docker compose up -d --no-deps nextcloud nextcloud-cron
# FFmpeg alone does not enable Nextcloud's video thumbnail provider.
bash "$root/scripts/enable-nextcloud-video-previews.sh"
occ app:enable recognize
occ app:enable memories

if ! docker compose exec -T nextcloud test -f /var/www/html/custom_apps/recognize/models/efficientnetv2/model.json; then
  occ recognize:download-models
fi
# Use the app's settings service so enabling faces also schedules its crawler.
docker compose exec -T -u www-data -e "RECOGNIZE_CPU_CORES=$cores" nextcloud php <<'PHP'
<?php
require '/var/www/html/lib/base.php';
$settings = \OCP\Server::get(\OCA\Recognize\Service\SettingsService::class);
$settings->setSetting('tensorflow.cores', getenv('RECOGNIZE_CPU_CORES'));
$settings->setSetting('tensorflow.gpu', 'false');
$settings->setSetting('nice_binary', '/usr/bin/nice');
$settings->setSetting('nice_value', '15');
$settings->setSetting('faces.enabled', 'true');
echo 'Face recognition configured for CPU processing at low priority.', PHP_EOL;
PHP
bash "$root/scripts/configure-nextcloud-photo-features.sh"
occ status
