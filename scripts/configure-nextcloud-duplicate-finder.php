<?php
declare(strict_types=1);
// Run through the existing Nextcloud container, as www-data. Never deletes files.
require '/var/www/html/lib/base.php';
set_exception_handler(function (Throwable $error): void {
    fwrite(STDERR, $error::class . ': ' . $error->getMessage() . PHP_EOL);
    exit(1);
});

use OCP\Server;
use OCA\DuplicateFinder\Service\ConfigService;
use OCA\DuplicateFinder\Service\OriginFolderService;

$uid = getenv('DUPLICATE_USER') ?: 'ejangi';
$user = Server::get(OCP\IUserManager::class)->get($uid);
if ($user === null) { throw new RuntimeException('Unknown account'); }
Server::get(OCP\IUserSession::class)->setUser($user);
OC_Util::setupFS($uid);
$folder = Server::get(OCP\Files\IRootFolder::class)->getUserFolder($uid);
$origins = Server::get(OriginFolderService::class);
$origins->setUserId($uid);
$existingOrigins = $origins->findAll();
$existing = array_map(fn($origin) => $origin->getFolderPath(), $existingOrigins);
// Protect visible AND hidden imports. Keep /Photos itself unprotected so incoming
// duplicate uploads can be reviewed and removed separately from the archive.
$protected = [];
foreach (['Photos/iCloud Photos', '.iCloud Photos Hidden'] as $path) {
    if (!$folder->nodeExists($path)) { continue; }
    // Match the user-relative, leading-slash paths used by the web UI and
    // FileService's resolved-node protection check (not /UID/files/... paths).
    $canonical = '/' . $path;
    if (!in_array($canonical, $existing, true)) { $origins->create($canonical); }
    if (!$origins->isPathProtected($canonical . '/protection-check')['isProtected']) {
        throw new RuntimeException('Origin folder protection was not applied');
    }
    foreach ($existingOrigins as $origin) {
        if ($origin->getFolderPath() === $path) { $origins->delete((int)$origin->getId()); }
    }
    $protected[] = $path;
}
if (!in_array('Photos/iCloud Photos', $protected, true)) {
    throw new RuntimeException('Expected visible iCloud import folder is missing');
}
$config = Server::get(ConfigService::class);
$config->setFilesytemEventsDisabled(false);
$config->setMountedFilesIgnored(true);
// Leave the app's default periodic intervals; do not start the paused global
// Nextcloud cron or iCloud workers merely to configure this app.
echo json_encode([
    'user' => $uid, 'protected_folders' => $protected,
    'upload_detection' => !$config->areFilesytemEventsDisabled(),
    'ignore_mounted_files' => $config->areMountedFilesIgnored(),
    'automatic_deletion' => false,
], JSON_THROW_ON_ERROR), PHP_EOL;
