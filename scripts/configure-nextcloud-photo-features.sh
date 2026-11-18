#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
occ() { docker compose exec -T -u www-data nextcloud php occ "$@"; }
if [[ -z $(occ config:app:get camerarawpreviews installed_version || true) ]]; then
  occ app:install camerarawpreviews
fi
occ app:enable camerarawpreviews
docker compose exec -T -u www-data nextcloud php <<'PHP'
<?php
require 'lib/base.php';
use OCP\Server;
$config=Server::get(OCP\IConfig::class);
if (!is_executable('/usr/local/bin/memories-ffmpeg')) {
    throw new RuntimeException('Build and recreate the existing Nextcloud images first.');
}
$settings=Server::get(OCA\Recognize\Service\SettingsService::class);
$settings->setSetting('imagenet.enabled','true'); // schedules a crawl on first enable
$config->setSystemValue('memories.vod.ffmpeg','/usr/local/bin/memories-ffmpeg');
$config->setSystemValue('memories.vod.ffprobe','/usr/bin/ffprobe');
$config->setSystemValue('memories.vod.cachedir','/var/www/html/data/.memories-video-cache');
// Caddy removes /cloud before proxying; direct Apache callbacks use its root.
$config->setSystemValue('memories.vod.nc_url','http://localhost');
$config->setSystemValue('memories.vod.vaapi',false);
$config->setSystemValue('memories.vod.nvenc',false);
$config->setSystemValue('memories.vod.external',false);
$config->setSystemValue('memories.vod.bridge.max_workers',2);
$config->setSystemValue('memories.vod.disable',false);
$places=Server::get(OCA\Memories\Service\Places::class);
echo 'Object tagging and bounded software video transcoding configured.',PHP_EOL;
if ($places->geomCount()===0) {
    $places->downloadImportPlanet();
    $places->recalculateAll();
} else {
    echo 'Existing Places dataset preserved.',PHP_EOL;
}
PHP
