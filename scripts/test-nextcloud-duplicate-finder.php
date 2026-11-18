<?php
declare(strict_types=1);
// Integration checks against installed Nextcloud. Only synthetic files created
// here are deleted. Optional expectations contain the private upload test report.
require '/var/www/html/lib/base.php';
set_exception_handler(function (Throwable $error): void {
    fwrite(STDERR, $error::class . ': ' . $error->getMessage() . PHP_EOL);
    exit(1);
});

use OCP\Server;
use OCA\DuplicateFinder\Service\FileInfoService;
use OCA\DuplicateFinder\Service\FileDuplicateService;
use OCA\DuplicateFinder\Service\FileService;
use OCA\DuplicateFinder\Service\OriginFolderService;
use OCA\DuplicateFinder\Exception\OriginFolderProtectionException;

function check(bool $ok, string $message): void {
    if (!$ok) { throw new RuntimeException($message); }
}
$uid = getenv('DUPLICATE_USER') ?: 'ejangi';
$user = Server::get(OCP\IUserManager::class)->get($uid);
check($user !== null, 'Unknown account');
Server::get(OCP\IUserSession::class)->setUser($user);
OC_Util::setupFS($uid);
$folder = Server::get(OCP\Files\IRootFolder::class)->getUserFolder($uid);
$info = Server::get(FileInfoService::class);
$duplicates = Server::get(FileDuplicateService::class);
$duplicates->setCurrentUserId($uid);
$origins = Server::get(OriginFolderService::class);
$origins->setUserId($uid);
$files = Server::get(FileService::class);
$groupForHash = function (string $hash) use ($info, $duplicates, $uid) {
    $group = $duplicates->find($hash);
    $group->setFiles(array_filter($info->findByHash($hash), fn($item) =>
        $info->hasAccessRight($item, $uid)));
    return $duplicates->enrich($group);
};
$counts = ['known_exact_uploads_detected' => 0, 'known_unmatched_uploads_checked' => 0];

foreach (json_decode(getenv('DUPLICATE_EXPECTATIONS') ?: '[]', true, flags: JSON_THROW_ON_ERROR) as $expected) {
    $node = $folder->get($expected['path']);
    check($node->getId() === $expected['fileid'], 'A test upload changed identity');
    $record = $info->find($node->getPath(), $uid);
    if ($expected['classification'] === 'exact-imported-copy') {
        check($record->getFileHash() === $expected['sha256'], 'Expected upload hash not indexed');
        $group = $groupForHash($expected['sha256']);
        $ids = array_map(fn($item) => (int)$item->getNodeId(), $group->getFiles());
        check(in_array($node->getId(), $ids, true), 'Upload missing from duplicate group');
        $importIds = array_column($expected['import_matches'], 'file_id');
        check(count(array_intersect($ids, $importIds)) > 0, 'Imported copy missing from duplicate group');
        $protected = array_filter($group->getFiles(), fn($item) =>
            in_array($item->getNodeId(), $importIds, true) && $item->getIsInOriginFolder());
        check(count($protected) > 0, 'Imported copy is not protected in the review UI');
        $counts['known_exact_uploads_detected']++;
    } else {
        // A missing hash is expected for unique file sizes: this app hashes only
        // size-collision candidates. Never interpret it as proof of a new photo.
        check(!$record->getFileHash() || $record->getFileHash() === $expected['sha256'], 'Unexpected hash');
        $counts['known_unmatched_uploads_checked']++;
    }
}

$testFolder = null;
$origin = null;
try {
    $testFolder = $folder->newFolder('.Duplicate Finder Test-' . bin2hex(random_bytes(8)));
    $payload = random_bytes(8191);
    $first = $testFolder->newFile('source.bin', $payload);
    $copy = $testFolder->newFile('renamed-copy.bin', $payload);
    $different = $testFolder->newFile('different-same-size.bin', random_bytes(strlen($payload)));
    $hash = hash('sha256', $payload);
    // No scan/save call: these must have been detected by the normal write events.
    check($info->find($first->getPath(), $uid)->getFileHash() === $hash, 'Source event not indexed');
    check($info->find($copy->getPath(), $uid)->getFileHash() === $hash, 'Copy event not indexed');
    check($info->find($different->getPath(), $uid)->getFileHash() !== $hash, 'Same-size false positive');
    $group = $groupForHash($hash);
    check(count($group->getFiles()) === 2, 'Expected exactly two synthetic duplicate copies');
    $counts['new_upload_detection'] = true;
    $counts['same_size_false_positive_rejected'] = true;

    $relative = $folder->getRelativePath($testFolder->getPath());
    $origin = $origins->create($relative);
    $blocked = 0;
    // Exercise both path forms accepted by the API, plus mismatched input path
    // resolved via node ID. Only disposable fixtures are deletion targets.
    foreach ([$relative . '/source.bin', ltrim($relative, '/') . '/source.bin', '/different-name.bin'] as $path) {
        try { $files->deleteFile($uid, $path, $first->getId(), $hash); }
        catch (OriginFolderProtectionException $e) { $blocked++; }
    }
    check($blocked === 3 && $testFolder->nodeExists('source.bin'), 'Origin deletion protection failed');
    $counts['protected_deletion_attempts_blocked'] = $blocked;
    $origins->delete((int)$origin->getId());
    $origin = null;
    $files->deleteFile($uid, $folder->getRelativePath($copy->getPath()), $copy->getId(), $hash);
    check(!$testFolder->nodeExists('renamed-copy.bin') && $testFolder->nodeExists('source.bin'),
        'Synthetic duplicate removal did not retain source');
    $counts['synthetic_duplicate_removal'] = true;
} finally {
    if ($origin !== null) { $origins->delete((int)$origin->getId()); }
    if ($testFolder !== null) { $testFolder->delete(); }
}
echo json_encode($counts, JSON_THROW_ON_ERROR), PHP_EOL;
