<?php
declare(strict_types=1);

// Repair iOS-uploaded photo mtimes and re-exported QuickTime video creation
// metadata directly under a user's Nextcloud Photos folder (non-recursive).
// Defaults to dry-run; set TIMESTAMP_FIX_APPLY=1 to apply changes.
require '/var/www/html/lib/base.php';

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\IDBConnection;
use OCP\IUserManager;
use OCP\IUserSession;
use OCP\Server;

function emit(array $event): void {
    echo json_encode($event, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
    flush();
}

function runCommand(array $argv): array {
    $descriptors = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];
    $proc = proc_open($argv, $descriptors, $pipes);
    if (!is_resource($proc)) {
        return ['code' => 1, 'stdout' => '', 'stderr' => 'proc_open failed'];
    }
    fclose($pipes[0]);
    $stdout = stream_get_contents($pipes[1]) ?: '';
    $stderr = stream_get_contents($pipes[2]) ?: '';
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    return ['code' => $code, 'stdout' => trim($stdout), 'stderr' => trim($stderr)];
}

function validateCaptureTime(string $name, int $creationTime, DateTimeZone $tz): ?string {
    $now = time();
    if ($creationTime < 631152000 || $creationTime > $now + 86400) {
        return 'creation_time out of plausible range';
    }
    if (preg_match('/^(\d{2})-(\d{2})-(\d{2}) (\d{2})-(\d{2})-(\d{2})\b/', $name, $m) === 1) {
        $year = 2000 + (int)$m[1];
        $parsed = DateTimeImmutable::createFromFormat(
            '!Y-m-d H:i:s',
            sprintf('%04d-%s-%s %s:%s:%s', $year, $m[2], $m[3], $m[4], $m[5], $m[6]),
            $tz
        );
        if ($parsed !== false && abs($creationTime - $parsed->getTimestamp()) > 86400) {
            return 'creation_time disagrees with filename date by more than 24h';
        }
    }
    return null;
}

$user = getenv('TIMESTAMP_FIX_USER') ?: 'ejangi';
$folder = trim(getenv('TIMESTAMP_FIX_FOLDER') ?: 'Photos', '/');
$apply = getenv('TIMESTAMP_FIX_APPLY') === '1';
$tzName = getenv('TZ') ?: 'Australia/Brisbane';
$tz = new DateTimeZone($tzName);
$utc = new DateTimeZone('UTC');

if ($folder === '' || str_contains($folder, '..')) {
    fwrite(STDERR, "Invalid folder\n");
    exit(1);
}

$account = Server::get(IUserManager::class)->get($user);
if ($account === null) {
    fwrite(STDERR, "Unknown user: {$user}\n");
    exit(1);
}

Server::get(IUserSession::class)->setUser($account);
OC_Util::setupFS($user);

$userFolder = Server::get(IRootFolder::class)->getUserFolder($user);
if (!$userFolder->nodeExists($folder)) {
    fwrite(STDERR, "Folder not found: {$folder}\n");
    exit(1);
}
$targetFolder = $userFolder->get($folder);
if (!$targetFolder instanceof Folder) {
    fwrite(STDERR, "Path is not a folder: {$folder}\n");
    exit(1);
}

$db = Server::get(IDBConnection::class);
$storageId = 'home::' . $user;

$qb = $db->getQueryBuilder();
$storageNumericId = $qb->select('numeric_id')
    ->from('storages')
    ->where($qb->expr()->eq('id', $qb->createNamedParameter($storageId)))
    ->executeQuery()
    ->fetchOne();
if ($storageNumericId === false) {
    fwrite(STDERR, "Storage not found: {$storageId}\n");
    exit(1);
}
$storageNumericId = (int)$storageNumericId;

$pathPrefix = 'files/' . $folder . '/';
$subDirLike = $pathPrefix . '%/%';

// Snapshot direct media children in target folder (non-recursive).
$qb = $db->getQueryBuilder();
$qb->select('f.fileid', 'f.path', 'f.name', 'f.mtime', 'e.creation_time', 'mt.mimetype', 'm.epoch AS mem_epoch', 'm.datetaken AS mem_datetaken')
    ->from('filecache', 'f')
    ->innerJoin('f', 'mimetypes', 'mt', $qb->expr()->eq('mt.id', 'f.mimetype'))
    ->innerJoin('f', 'filecache_extended', 'e', $qb->expr()->eq('e.fileid', 'f.fileid'))
    ->leftJoin('f', 'memories', 'm', $qb->expr()->eq('m.fileid', 'f.fileid'))
    ->where($qb->expr()->eq('f.storage', $qb->createNamedParameter($storageNumericId, IQueryBuilder::PARAM_INT)))
    ->andWhere($qb->expr()->like('f.path', $qb->createNamedParameter($pathPrefix . '%')))
    ->andWhere($qb->expr()->notLike('f.path', $qb->createNamedParameter($subDirLike)))
    ->andWhere($qb->expr()->orX(
        $qb->expr()->like('mt.mimetype', $qb->createNamedParameter('image/%')),
        $qb->expr()->like('mt.mimetype', $qb->createNamedParameter('video/%'))
    ))
    ->orderBy('f.fileid', 'ASC');

$rows = $qb->executeQuery()->fetchAllAssociative();

$stats = [
    'mode' => $apply ? 'apply' : 'dry-run',
    'user' => $user,
    'folder' => $folder,
    'timezone' => $tzName,
    'scanned' => count($rows),
    'mtime_candidates' => 0,
    'mtime_updated' => 0,
    'mtime_skipped' => 0,
    'mov_candidates' => 0,
    'mov_updated' => 0,
    'mov_skipped' => 0,
    'errors' => 0,
];

// Phase 1: Align file mtime to creation_time.
foreach ($rows as $row) {
    $fileId = (int)$row['fileid'];
    $name = (string)$row['name'];
    $path = (string)$row['path'];
    $mtime = (int)$row['mtime'];
    $creationTime = (int)$row['creation_time'];

    if ($creationTime <= 0 || $mtime === $creationTime) {
        continue;
    }

    $stats['mtime_candidates']++;
    $reason = validateCaptureTime($name, $creationTime, $tz);
    if ($reason !== null) {
        $stats['mtime_skipped']++;
        emit([
            'event' => 'skip_mtime',
            'fileid' => $fileId,
            'path' => $path,
            'mtime' => $mtime,
            'creation_time' => $creationTime,
            'reason' => $reason,
        ]);
        continue;
    }

    if (!$apply) {
        emit([
            'event' => 'would_touch',
            'fileid' => $fileId,
            'path' => $path,
            'old_mtime' => $mtime,
            'new_mtime' => $creationTime,
        ]);
        continue;
    }

    try {
        if (!$targetFolder->nodeExists($name)) {
            $stats['mtime_skipped']++;
            emit(['event' => 'skip_mtime', 'fileid' => $fileId, 'path' => $path, 'reason' => 'node disappeared']);
            continue;
        }
        $node = $targetFolder->get($name);
        if (!$node instanceof File || $node->getId() !== $fileId) {
            $stats['mtime_skipped']++;
            emit(['event' => 'skip_mtime', 'fileid' => $fileId, 'path' => $path, 'reason' => 'node id changed']);
            continue;
        }
        $node->touch($creationTime);
        $after = $node->getMTime();
        if ($after !== $creationTime) {
            $stats['errors']++;
            emit([
                'event' => 'error_mtime',
                'fileid' => $fileId,
                'path' => $path,
                'expected' => $creationTime,
                'actual' => $after,
            ]);
            continue;
        }
        $stats['mtime_updated']++;
        emit([
            'event' => 'touched',
            'fileid' => $fileId,
            'path' => $path,
            'old_mtime' => $mtime,
            'new_mtime' => $creationTime,
        ]);
    } catch (Throwable $e) {
        $stats['errors']++;
        emit([
            'event' => 'error_mtime',
            'fileid' => $fileId,
            'path' => $path,
            'error' => $e->getMessage(),
        ]);
    }
}

// Phase 2: Repair QuickTime creation tags on .mov files whose Memories epoch
// disagrees with creation_time by > 1 day, then rescan & re-index in Memories.
foreach ($rows as $row) {
    $fileId = (int)$row['fileid'];
    $name = (string)$row['name'];
    $path = (string)$row['path'];
    $mimetype = (string)$row['mimetype'];
    $creationTime = (int)$row['creation_time'];
    $memEpoch = $row['mem_epoch'] !== null ? (int)$row['mem_epoch'] : null;
    $memDateTaken = $row['mem_datetaken'] !== null ? (string)$row['mem_datetaken'] : null;

    if ($mimetype !== 'video/quicktime' || $creationTime <= 0 || $memEpoch === null) {
        continue;
    }
    if (abs($memEpoch - $creationTime) <= 86400) {
        continue;
    }

    $stats['mov_candidates']++;
    $reason = validateCaptureTime($name, $creationTime, $tz);
    if ($reason !== null) {
        $stats['mov_skipped']++;
        emit([
            'event' => 'skip_mov',
            'fileid' => $fileId,
            'path' => $path,
            'creation_time' => $creationTime,
            'mem_datetaken' => $memDateTaken,
            'reason' => $reason,
        ]);
        continue;
    }

    $dtUtc = (new DateTimeImmutable('@' . $creationTime))->setTimezone($utc);
    $dtLocal = (new DateTimeImmutable('@' . $creationTime))->setTimezone($tz);
    $utcStr = $dtUtc->format('Y:m:d H:i:s');
    $localStr = $dtLocal->format('Y:m:d H:i:sP');

    if (!$apply) {
        emit([
            'event' => 'would_fix_mov',
            'fileid' => $fileId,
            'path' => $path,
            'old_mem_datetaken' => $memDateTaken,
            'target_keys_creation_date' => $localStr,
            'target_quicktime_utc' => $utcStr,
        ]);
        continue;
    }

    try {
        if (!$targetFolder->nodeExists($name)) {
            $stats['mov_skipped']++;
            emit(['event' => 'skip_mov', 'fileid' => $fileId, 'path' => $path, 'reason' => 'node disappeared']);
            continue;
        }
        $node = $targetFolder->get($name);
        if (!$node instanceof File || $node->getId() !== $fileId) {
            $stats['mov_skipped']++;
            emit(['event' => 'skip_mov', 'fileid' => $fileId, 'path' => $path, 'reason' => 'node id changed']);
            continue;
        }

        $storage = $node->getStorage();
        $internalPath = $node->getInternalPath();
        $localFile = $storage->getLocalFile($internalPath);
        if (!is_string($localFile) || !is_file($localFile)) {
            throw new RuntimeException('Unable to resolve local file path');
        }

        $exifResult = runCommand([
            'exiftool',
            '-P',
            '-overwrite_original',
            '-Keys:CreationDate=' . $localStr,
            '-QuickTime:CreateDate=' . $utcStr,
            '-QuickTime:ModifyDate=' . $utcStr,
            '-QuickTime:TrackCreateDate=' . $utcStr,
            '-QuickTime:TrackModifyDate=' . $utcStr,
            '-QuickTime:MediaCreateDate=' . $utcStr,
            '-QuickTime:MediaModifyDate=' . $utcStr,
            $localFile,
        ]);
        if ($exifResult['code'] !== 0) {
            throw new RuntimeException('exiftool failed: ' . ($exifResult['stderr'] ?: $exifResult['stdout']));
        }

        if (!@touch($localFile, $creationTime)) {
            throw new RuntimeException('Failed to preserve mtime on disk after exiftool');
        }

        // Update Nextcloud filecache size/etag/mtime for this single file.
        $storage->getScanner()->scanFile($internalPath);

        // Ensure creation_time in filecache_extended remains exact.
        $uq = $db->getQueryBuilder();
        $uq->update('filecache_extended')
            ->set('creation_time', $uq->createNamedParameter($creationTime, IQueryBuilder::PARAM_INT))
            ->where($uq->expr()->eq('fileid', $uq->createNamedParameter($fileId, IQueryBuilder::PARAM_INT)))
            ->executeStatement();

        // Re-index this single file in Memories.
        $relUserPath = '/' . $folder . '/' . $name;
        $idxResult = runCommand([
            'php',
            '/var/www/html/occ',
            'memories:index',
            '--user=' . $user,
            '--path=' . $relUserPath,
            '--force',
            '--skip-cleanup',
        ]);
        if ($idxResult['code'] !== 0) {
            throw new RuntimeException('memories:index failed: ' . ($idxResult['stderr'] ?: $idxResult['stdout']));
        }

        // Verify Memories row now matches capture time.
        $vq = $db->getQueryBuilder();
        $afterMem = $vq->select('datetaken', 'epoch')
            ->from('memories')
            ->where($vq->expr()->eq('fileid', $vq->createNamedParameter($fileId, IQueryBuilder::PARAM_INT)))
            ->executeQuery()
            ->fetchAssociative();
        if (!$afterMem || abs((int)$afterMem['epoch'] - $creationTime) > 86400) {
            throw new RuntimeException('Memories epoch still mismatched after re-index: ' . json_encode($afterMem));
        }

        $stats['mov_updated']++;
        emit([
            'event' => 'fixed_mov',
            'fileid' => $fileId,
            'path' => $path,
            'old_mem_datetaken' => $memDateTaken,
            'new_mem_datetaken' => $afterMem['datetaken'],
            'new_mem_epoch' => (int)$afterMem['epoch'],
        ]);
    } catch (Throwable $e) {
        $stats['errors']++;
        emit([
            'event' => 'error_mov',
            'fileid' => $fileId,
            'path' => $path,
            'error' => $e->getMessage(),
        ]);
    }
}

emit(['event' => 'summary'] + $stats);
exit($stats['errors'] > 0 ? 2 : 0);
