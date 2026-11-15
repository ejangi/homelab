#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
docker compose exec -T -u www-data nextcloud php <<'PHP'
<?php
require 'lib/base.php';
if (!in_array('HEIC', Imagick::queryFormats('HEI*'), true)) {
    throw new RuntimeException('The container ImageMagick installation cannot decode HEIC.');
}
$config = \OCP\Server::get(\OCP\IConfig::class);
$defaults = ['OC\\Preview\\MarkDown', 'OC\\Preview\\TXT', 'OC\\Preview\\OpenDocument',
    'OC\\Preview\\PNG', 'OC\\Preview\\JPEG', 'OC\\Preview\\GIF', 'OC\\Preview\\BMP',
    'OC\\Preview\\XBitmap', 'OC\\Preview\\Krita', 'OC\\Preview\\WebP'];
$providers = $config->getSystemValue('enabledPreviewProviders', $defaults);
if (!is_array($providers)) {
    throw new RuntimeException('enabledPreviewProviders must be an array.');
}
if (!in_array('OC\\Preview\\HEIC', $providers, true)) {
    $providers[] = 'OC\\Preview\\HEIC';
    $config->setSystemValue('enabledPreviewProviders', $providers);
}
echo 'HEIC previews enabled; existing providers preserved.', PHP_EOL;
PHP
