<?php
declare(strict_types=1);
// Read-only deployment helper. JSON output is private, consumed by the observer.
require '/var/www/html/lib/base.php';
use OCP\Server;
use OCP\DB\QueryBuilder\IQueryBuilder;
try {
    $uid = getenv('UPLOAD_TEST_USER') ?: 'ejangi';
    $user = Server::get(OCP\IUserManager::class)->get($uid);
    if ($user === null) throw new RuntimeException('Unknown test account');
    Server::get(OCP\IUserSession::class)->setUser($user);
    OC_Util::setupFS($uid);
    $folder = Server::get(OCP\Files\IRootFolder::class)->getUserFolder($uid);
    if ((getenv('UPLOAD_TEST_MODE') ?: 'snapshot') === 'hash') {
        $ids = json_decode(getenv('UPLOAD_TEST_IDS') ?: '[]', true, flags: JSON_THROW_ON_ERROR);
        $rows = [];
        foreach ($ids as $id) {
            $node = $folder->getFirstNodeById((int)$id);
            if (!$node instanceof OCP\Files\File || !$node->isReadable() || $node->getOwner()?->getUID() !== $uid) {
                $rows[] = ['file_id' => (int)$id, 'unavailable' => true]; continue;
            }
            $before = $node->getEtag();
            $hash = $node->hash('sha256');
            $rows[] = ['file_id' => (int)$id, 'sha256' => $hash, 'etag' => $before,
                'stable' => is_string($hash) && $before === $node->getEtag()];
        }
        echo json_encode($rows, JSON_THROW_ON_ERROR); exit;
    }
    $storage = (int)$folder->getStorage()->getCache()->getNumericStorageId();
    $db = Server::get(OCP\IDBConnection::class); $q = $db->getQueryBuilder();
    $rows = $q->select('f.fileid', 'f.path', 'f.size', 'f.mtime', 'f.etag', 't.mimetype')
        ->from('filecache', 'f')->innerJoin('f', 'mimetypes', 't', $q->expr()->eq('t.id', 'f.mimetype'))
        ->where($q->expr()->eq('f.storage', $q->createNamedParameter($storage, IQueryBuilder::PARAM_INT)))
        ->andWhere($q->expr()->like('f.path', $q->createNamedParameter('files/%')))
        ->andWhere($q->expr()->neq('t.mimetype', $q->createNamedParameter('httpd/unix-directory')))
        ->orderBy('f.fileid')->executeQuery()->fetchAllAssociative();
    foreach ($rows as &$row) {
        foreach (['fileid', 'size', 'mtime'] as $key) $row[$key] = (int)$row[$key];
        $row['path'] = substr($row['path'], strlen('files/'));
    } unset($row);
    echo json_encode(['user' => $uid, 'storage_id' => $storage, 'files' => $rows], JSON_THROW_ON_ERROR);
} catch (Throwable $e) {
    // Do not emit credentials, filesystem paths, or a full exception trace.
    fwrite(STDERR, 'Upload observer query failed: ' . $e::class . "\n"); exit(1);
}
