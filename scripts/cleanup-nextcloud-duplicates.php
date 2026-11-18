<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
use OCP\Server;
use OCA\DuplicateFinder\Service\FileDuplicateService;
use OCA\DuplicateFinder\Service\FileService;
use OCA\DuplicateFinder\Service\OriginFolderService;

$uid = getenv('DUPLICATE_USER') ?: 'ejangi';
$apply = getenv('DUPLICATE_APPLY') === '1';
$user = Server::get(OCP\IUserManager::class)->get($uid);
if (!$user) { throw new RuntimeException('Unknown user'); }
Server::get(OCP\IUserSession::class)->setUser($user);
OC_Util::setupFS($uid);
$root = Server::get(OCP\Files\IRootFolder::class)->getUserFolder($uid);
$groups = Server::get(FileDuplicateService::class);
$groups->setCurrentUserId($uid);
$origins = Server::get(OriginFolderService::class);
$origins->setUserId($uid);
$service = Server::get(FileService::class);
function emit(array $row): void { echo json_encode($row, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), "\n"; flush(); }
function digest($node): string {
    $stream = $node->fopen('r');
    if (!is_resource($stream)) { throw new RuntimeException('Cannot open file'); }
    try { $ctx = hash_init('sha256'); hash_update_stream($ctx, $stream); return hash_final($ctx); }
    finally { fclose($stream); }
}
// Snapshot all groups before deletion so index changes cannot shift pagination.
$pending = []; $offset = 0;
do {
    $page = $groups->findAll('unacknowledged', $uid, 1, 100, true, null, 0, $offset);
    foreach ($page['entities'] as $group) {
        if ($group->getType() !== 'file_hash') { continue; }
        $pending[$group->getHash()] = $group;
    }
    $offset = $page['nextOffset'];
} while (!$page['isLastFetched']);
$counts = ['groups' => count($pending), 'eligible_files' => 0, 'bytes' => 0, 'deleted' => 0, 'skipped_groups' => 0, 'errors' => 0];
emit(['event' => 'start', 'user' => $uid, 'apply' => $apply, 'groups' => count($pending)]);
foreach ($pending as $hash => $group) {
    $protected = array_values(array_filter($group->getFiles(), fn($f) => $f->getIsInOriginFolder()));
    $targets = array_values(array_filter($group->getFiles(), fn($f) => !$f->getIsInOriginFolder()));
    if (!$protected || !$targets) { $counts['skipped_groups']++; continue; }
    foreach ($targets as $target) {
        try {
            // Resolve only inside this user's tree; exclude shares and external mounts.
            $targetPath = $root->getRelativePath($target->getPath());
            $keeperPath = $root->getRelativePath($protected[0]->getPath());
            if ($targetPath === null || $keeperPath === null) { throw new RuntimeException('Outside user tree'); }
            $node = $root->get($targetPath); $keeper = $root->get($keeperPath);
            foreach ([$node, $keeper] as $file) {
                if (!($file instanceof OCP\Files\File) || $file->getStorage()->isLocal() !== true || $file->getOwner()?->getUID() !== $uid) {
                    throw new RuntimeException('Not an owned local file');
                }
            }
            if ($node->getId() !== (int)$target->getNodeId() || $keeper->getId() !== (int)$protected[0]->getNodeId()
                || $node->getId() === $keeper->getId() || !$node->isDeletable()
                || $origins->isPathProtected($targetPath)['isProtected']
                || !$origins->isPathProtected($keeperPath)['isProtected']
                || $node->getSize() !== $keeper->getSize()
                || digest($node) !== $hash || digest($keeper) !== $hash) {
                throw new RuntimeException('Current identity, protection, size or SHA-256 check failed');
            }
            $row = ['hash' => $hash, 'target' => $targetPath, 'target_id' => $node->getId(), 'retained' => $keeperPath,
                'retained_id' => $keeper->getId(), 'bytes' => $node->getSize()];
            $counts['eligible_files']++; $counts['bytes'] += $row['bytes'];
            emit(['event' => $apply ? 'delete_intent' : 'eligible'] + $row);
            if ($apply) {
                $service->deleteFile($uid, $targetPath, $node->getId(), $hash);
                $counts['deleted']++;
                emit(['event' => 'deleted'] + $row);
            }
        } catch (Throwable $e) {
            $counts['errors']++;
            emit(['event' => 'skipped', 'hash' => $hash, 'path' => $target->getPath(), 'reason' => $e->getMessage()]);
        }
    }
}
emit(['event' => 'summary'] + $counts);
exit($counts['errors'] ? 2 : 0);
