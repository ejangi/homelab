#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
docker compose exec -T -u www-data nextcloud php <<'PHP'
<?php
require 'lib/base.php';
foreach (['ffmpeg', 'ffprobe'] as $binary) {
    if (!is_executable('/usr/bin/' . $binary)) {
        throw new RuntimeException($binary . ' is missing from the Nextcloud image.');
    }
}
$config = \OCP\Server::get(\OCP\IConfig::class);
$defaults = ['OC\\Preview\\MarkDown', 'OC\\Preview\\TXT', 'OC\\Preview\\OpenDocument',
    'OC\\Preview\\PNG', 'OC\\Preview\\JPEG', 'OC\\Preview\\GIF', 'OC\\Preview\\BMP',
    'OC\\Preview\\XBitmap', 'OC\\Preview\\Krita', 'OC\\Preview\\WebP'];
$providers = $config->getSystemValue('enabledPreviewProviders', $defaults);
if (!is_array($providers)) {
    throw new RuntimeException('enabledPreviewProviders must be an array.');
}
if (!in_array('OC\\Preview\\Movie', $providers, true)) {
    $providers[] = 'OC\\Preview\\Movie';
    $config->setSystemValue('enabledPreviewProviders', $providers);
}
$config->setSystemValue('preview_ffmpeg_path', '/usr/bin/ffmpeg');
$config->setSystemValue('preview_ffprobe_path', '/usr/bin/ffprobe');
echo 'Video previews enabled; existing image providers preserved.', PHP_EOL;
PHP
