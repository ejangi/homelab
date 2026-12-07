<?php
declare(strict_types=1);
/**
 * Audit (default) or remove iOS re-exported photo/video copies directly under /Photos
 * when a verified equal-or-higher-resolution counterpart exists in /Photos/iCloud Photos.
 *
 * Run via scripts/dedupe-nextcloud-ios-reexports.py inside the Nextcloud container as www-data.
 */
require '/var/www/html/lib/base.php';

set_exception_handler(function (Throwable $e): void {
    fwrite(STDERR, $e::class . ': ' . $e->getMessage() . PHP_EOL);
    exit(1);
});

use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\IDBConnection;
use OCP\IPreview;
use OCP\IUserManager;
use OCP\IUserSession;
use OCP\Server;

$uid = getenv('DEDUPE_USER') ?: 'ejangi';
$folder = trim(getenv('DEDUPE_FOLDER') ?: 'Photos', '/');
$archiveFolder = trim(getenv('DEDUPE_ARCHIVE') ?: 'Photos/iCloud Photos', '/');
$apply = getenv('DEDUPE_APPLY') === '1';
$includeTiersRaw = getenv('DEDUPE_TIERS') ?: 'exact_sha256,visual_verified_time,raw_preview_verified,visual_verified_num_relaxed_time,video_verified_time_dur,video_verified_frame_dhash,live_video_verified';
$enabledTiers = array_flip(array_filter(array_map('trim', explode(',', $includeTiersRaw))));

$user = Server::get(IUserManager::class)->get($uid);
if (!$user) {
    throw new RuntimeException("Unknown user: {$uid}");
}
Server::get(IUserSession::class)->setUser($user);
OC_Util::setupFS($uid);

$root = Server::get(IRootFolder::class)->getUserFolder($uid);
$previews = Server::get(IPreview::class);
$db = Server::get(IDBConnection::class);
$storageId = (int)$db->executeQuery('SELECT numeric_id FROM oc_storages WHERE id = ?', ['home::' . $uid])->fetchOne();
if ($storageId <= 0) {
    throw new RuntimeException("Home storage not found for user: {$uid}");
}
$dirMime = (int)$db->executeQuery("SELECT id FROM oc_mimetypes WHERE mimetype = 'httpd/unix-directory'")->fetchOne();

function emit(array $row): void {
    echo json_encode($row, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), "\n";
    flush();
}

function sha256Node(File $node): string {
    $stream = $node->fopen('r');
    if (!is_resource($stream)) {
        throw new RuntimeException('Cannot open file for hashing');
    }
    try {
        $ctx = hash_init('sha256');
        hash_update_stream($ctx, $stream);
        return hash_final($ctx);
    } finally {
        fclose($stream);
    }
}

function hamming(string $a, string $b): int {
    static $counts = [0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4];
    if (strlen($a) !== 16 || strlen($b) !== 16) {
        return 64;
    }
    $d = 0;
    for ($i = 0; $i < 16; $i++) {
        $d += $counts[hexdec($a[$i]) ^ hexdec($b[$i])];
    }
    return $d;
}

function popcount(string $h): int {
    static $counts = [0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4];
    $c = 0;
    for ($i = 0; $i < 16; $i++) {
        $c += $counts[hexdec($h[$i])];
    }
    return $c;
}

function extractDirectInfo(string $name): array {
    $tsFromName = null;
    $num = null;
    if (preg_match('/^(\d{2})-(\d{2})-(\d{2}) (\d{2})-(\d{2})-(\d{2}) (\d+)\.[^.]+$/', $name, $m)) {
        $year = (int)$m[1];
        $fullYear = $year >= 70 ? (1900 + $year) : (2000 + $year);
        $tsFromName = strtotime(sprintf('%04d-%s-%s %s:%s:%s UTC', $fullYear, $m[2], $m[3], $m[4], $m[5], $m[6]));
        $num = strlen($m[7]) >= 4 ? $m[7] : null;
    }
    return ['ts_name' => $tsFromName, 'num' => $num];
}

function extractArchiveCameraNum(string $name): ?string {
    // Match standard camera numbering like IMG_5214, DSC_0024, _MG_2385, P7180043
    if (preg_match('/^(?:IMG|DSC|_MG|MVI|VID)_(\d{4,})(?:[-_.].*)?\.[^.]+$/i', $name, $m)) {
        return $m[1];
    }
    if (preg_match('/^P(\d{7})(?:[-_.].*)?\.[^.]+$/i', $name, $m)) {
        return $m[1];
    }
    return null;
}

function dhashFromImageBytes(string $bytes): ?array {
    $img = @imagecreatefromstring($bytes);
    if ($img === false) {
        return null;
    }
    $w = imagesx($img);
    $h = imagesy($img);
    if ($w <= 0 || $h <= 0) {
        return null;
    }
    $aspect = $w / $h;
    $small = imagecreatetruecolor(9, 8);
    imagecopyresampled($small, $img, 0, 0, 0, 0, 9, 8, $w, $h);
    $bits = '';
    for ($y = 0; $y < 8; $y++) {
        for ($x = 0; $x < 8; $x++) {
            $v0 = imagecolorat($small, $x, $y);
            $v1 = imagecolorat($small, $x + 1, $y);
            $l0 = 299 * (($v0 >> 16) & 255) + 587 * (($v0 >> 8) & 255) + 114 * ($v0 & 255);
            $l1 = 299 * (($v1 >> 16) & 255) + 587 * (($v1 >> 8) & 255) + 114 * ($v1 & 255);
            $bits .= ($l1 > $l0) ? '1' : '0';
        }
    }
    $hash = '';
    foreach (str_split($bits, 4) as $nibble) {
        $hash .= dechex(bindec($nibble));
    }
    unset($small, $img);
    return ['fingerprint' => $hash, 'aspect' => $aspect];
}

function livePreviewDhash(Folder $root, IPreview $previews, string $relPath): ?array {
    try {
        $node = $root->get($relPath);
        if (!($node instanceof File)) {
            return null;
        }
        $preview = $previews->getPreview($node, 256, 256, false, IPreview::MODE_FILL);
        return dhashFromImageBytes($preview->getContent());
    } catch (Throwable $e) {
        return null;
    }
}

function videoFirstFrameDhash(string $localPath): ?array {
    if (!is_file($localPath)) {
        return null;
    }
    $cmd = ['ffmpeg', '-v', 'error', '-i', $localPath, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'];
    $proc = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($proc)) {
        return null;
    }
    $bytes = (string)stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    if ($code !== 0 || $bytes === '') {
        return null;
    }
    return dhashFromImageBytes($bytes);
}

function ffprobeDuration(string $localPath): ?float {
    if (!is_file($localPath)) {
        return null;
    }
    $cmd = ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', $localPath];
    $proc = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($proc)) {
        return null;
    }
    $out = trim((string)stream_get_contents($pipes[1]));
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    if ($code !== 0 || $out === '' || !is_numeric($out)) {
        return null;
    }
    return (float)$out;
}

// Protect any file involved in Photo Variants pairs
$variantIds = [];
foreach ($db->executeQuery('SELECT original_id, edited_id FROM oc_photo_variants_pairs WHERE user_id = ?', [$uid])->fetchAll() as $r) {
    $variantIds[(int)$r['original_id']] = true;
    $variantIds[(int)$r['edited_id']] = true;
}

$load = function (string $where, array $params) use ($db, $storageId, $dirMime, $uid): array {
    $sql = "
      SELECT fc.fileid, fc.name, fc.path, fc.size, fc.etag,
             m.datetaken, m.w, m.h, m.isvideo, m.video_duration,
             fp.fingerprint, fp.aspect AS fp_aspect, fp.etag AS fp_etag,
             fi.file_hash
      FROM oc_filecache fc
      LEFT JOIN oc_memories m ON m.fileid = fc.fileid
      LEFT JOIN oc_photo_variants_fprints fp ON fp.file_id = fc.fileid AND fp.user_id = ?
      LEFT JOIN oc_duplicatefinder_finfo fi ON fi.path = ? || fc.path
      WHERE fc.storage = ? AND fc.mimetype != ? AND ({$where})
      ORDER BY fc.path
    ";
    return $db->executeQuery($sql, array_merge([$uid, '/' . $uid . '/', $storageId, $dirMime], $params))->fetchAll();
};

$directPrefix = 'files/' . $folder . '/';
$archivePrefix = 'files/' . $archiveFolder . '/';

$direct = $load('fc.path LIKE ? AND fc.path NOT LIKE ?', [$directPrefix . '%', $directPrefix . '%/%']);
$archive = $load('fc.path LIKE ?', [$archivePrefix . '%']);

$bySize = [];
$byHash = [];
$byTs = [];
$byArchiveBaseNum = []; // For Live Photo companion MOV lookup
$maxArchiveDate = '';

foreach ($archive as $idx => $r) {
    $r['ext'] = strtolower(pathinfo($r['name'], PATHINFO_EXTENSION));
    $r['ts'] = $r['datetaken'] ? strtotime($r['datetaken'] . ' UTC') : null;
    $r['cam_num'] = extractArchiveCameraNum($r['name']);
    $r['pixels'] = ((int)$r['w'] > 0 && (int)$r['h'] > 0) ? ((int)$r['w'] * (int)$r['h']) : 0;
    $r['fp_fresh'] = !empty($r['fingerprint']) && strlen($r['fingerprint']) === 16 && ($r['fp_etag'] === $r['etag']);
    $archive[$idx] = $r;

    if ($r['datetaken'] && $r['datetaken'] > $maxArchiveDate) {
        $maxArchiveDate = $r['datetaken'];
    }
    $sz = (int)$r['size'];
    if ($sz > 0) {
        $bySize[$sz][] = $idx;
    }
    if (!empty($r['file_hash'])) {
        $byHash[$r['file_hash']][] = $idx;
    }
    if ($r['ts'] !== null) {
        $byTs[$r['ts']][] = $idx;
    }
    if ($r['cam_num'] !== null) {
        $byArchiveBaseNum[$r['cam_num']][] = $idx;
    }
}

$imageExts = ['jpg', 'jpeg', 'heic', 'heif', 'png', 'tif', 'tiff', 'gif', 'webp', 'cr2', 'nef', 'dng', 'psd'];
$videoExts = ['mov', 'mp4', 'avi', 'm4v'];
$rawExts = ['cr2', 'nef', 'dng'];
$tzOffsets = [0, 1800, -1800, 3600, -3600, 28800, -28800, 32400, -32400, 34200, -34200, 36000, -36000, 37800, -37800, 39600, -39600];

$counts = [
    'total_direct' => count($direct),
    'eligible' => 0,
    'eligible_bytes' => 0,
    'deleted' => 0,
    'deleted_bytes' => 0,
    'kept' => 0,
    'kept_bytes' => 0,
    'errors' => 0,
    'by_tier' => [],
    'by_tier_bytes' => [],
    'kept_by_reason' => [],
    'kept_by_reason_bytes' => [],
];

emit([
    'event' => 'start',
    'user' => $uid,
    'folder' => '/' . $folder,
    'archive' => '/' . $archiveFolder,
    'apply' => $apply,
    'total_direct' => count($direct),
    'total_archive' => count($archive),
    'max_archive_datetaken' => $maxArchiveDate,
]);

$recordKept = function (array $d, string $reason, array $extra = []) use (&$counts): void {
    $sz = (int)$d['size'];
    $counts['kept']++;
    $counts['kept_bytes'] += $sz;
    $counts['kept_by_reason'][$reason] = ($counts['kept_by_reason'][$reason] ?? 0) + 1;
    $counts['kept_by_reason_bytes'][$reason] = ($counts['kept_by_reason_bytes'][$reason] ?? 0) + $sz;
    emit(['event' => 'kept', 'reason' => $reason, 'target' => '/' . substr($d['path'], 6), 'bytes' => $sz, 'datetaken' => $d['datetaken']] + $extra);
};

foreach ($direct as $d) {
    $fileId = (int)$d['fileid'];
    $relTarget = substr($d['path'], 6); // strip leading "files/"
    $ext = strtolower(pathinfo($d['name'], PATHINFO_EXTENSION));
    $size = (int)$d['size'];
    $isImage = in_array($ext, $imageExts, true);
    $isVideo = !empty($d['isvideo']) || in_array($ext, $videoExts, true);

    if (!$isImage && !$isVideo) {
        $recordKept($d, 'non_media');
        continue;
    }
    if (isset($variantIds[$fileId])) {
        $recordKept($d, 'in_photo_variants_pair');
        continue;
    }
    if ($size <= 0) {
        $recordKept($d, 'zero_byte');
        continue;
    }
    if ($d['datetaken'] && $maxArchiveDate !== '' && $d['datetaken'] > $maxArchiveDate) {
        $recordKept($d, 'after_snapshot');
        continue;
    }

    $dInfo = extractDirectInfo($d['name']);
    $dNum = $dInfo['num'];
    $ts = $d['datetaken'] ? strtotime($d['datetaken'] . ' UTC') : null;
    $dPixels = ((int)$d['w'] > 0 && (int)$d['h'] > 0) ? ((int)$d['w'] * (int)$d['h']) : 0;

    $match = null; // ['tier', 'keeper', 'evidence']

    // --- Tier 1: Exact SHA-256 (verified live against size-matched archive files) ---
    if (isset($bySize[$size])) {
        try {
            $tNode = $root->get($relTarget);
            if ($tNode instanceof File && $tNode->getSize() === $size) {
                $tHash = sha256Node($tNode);
                foreach ($bySize[$size] as $idx) {
                    $c = $archive[$idx];
                    $relKeeper = substr($c['path'], 6);
                    if (!$root->nodeExists($relKeeper)) {
                        continue;
                    }
                    $kNode = $root->get($relKeeper);
                    if (!($kNode instanceof File) || $kNode->getSize() !== $size) {
                        continue;
                    }
                    if (sha256Node($kNode) === $tHash) {
                        $match = [
                            'tier' => 'exact_sha256',
                            'keeper' => $c,
                            'evidence' => ['sha256' => $tHash],
                        ];
                        break;
                    }
                }
            }
        } catch (Throwable $e) {
            // Fall through to other checks if live read fails here; apply stage re-verifies.
        }
    }

    // --- Video tiers ---
    if ($match === null && $isVideo) {
        // Tier 5: Video timestamp + duration match
        if ($ts !== null) {
            $bestVid = null;
            foreach ($tzOffsets as $off) {
                for ($dt = -10; $dt <= 10; $dt++) {
                    if (!isset($byTs[$ts + $off + $dt])) {
                        continue;
                    }
                    foreach ($byTs[$ts + $off + $dt] as $idx) {
                        $c = $archive[$idx];
                        if (!$c['isvideo'] && !in_array($c['ext'], $videoExts, true)) {
                            continue;
                        }
                        // Reject conflicting 4-digit camera numbers
                        if ($dNum !== null && $c['cam_num'] !== null && $dNum !== $c['cam_num']) {
                            continue;
                        }
                        $dDur = $d['video_duration'] !== null ? (float)$d['video_duration'] : 0.0;
                        $cDur = $c['video_duration'] !== null ? (float)$c['video_duration'] : 0.0;
                        $durDiff = ($dDur > 0 && $cDur > 0) ? abs($dDur - $cDur) : null;
                        if ($durDiff === null || $durDiff > 1.5) {
                            continue;
                        }
                        $numMatch = ($dNum !== null && $c['cam_num'] === $dNum);
                        $score = ($numMatch ? 0 : 100) + ($off === 0 ? 0 : 20) + abs($dt) + $durDiff * 5;
                        if ($bestVid === null || $score < $bestVid['score']) {
                            $bestVid = [
                                'keeper' => $c,
                                'score' => $score,
                                'evidence' => ['time_delta_s' => $dt, 'tz_offset_s' => $off, 'dur_diff_s' => round($durDiff, 2), 'num_match' => $numMatch],
                            ];
                        }
                    }
                }
            }
            if ($bestVid !== null) {
                $match = ['tier' => 'video_verified_time_dur', 'keeper' => $bestVid['keeper'], 'evidence' => $bestVid['evidence']];
            }
        }

        // Tier 5b: Slo-Mo / re-encoded video with same timestamp + camera number + resolution + verified first-frame dHash
        if ($match === null && $ts !== null && $dNum !== null) {
            $frameCands = [];
            foreach ($tzOffsets as $off) {
                for ($dt = -10; $dt <= 10; $dt++) {
                    if (!isset($byTs[$ts + $off + $dt])) {
                        continue;
                    }
                    foreach ($byTs[$ts + $off + $dt] as $idx) {
                        $c = $archive[$idx];
                        if (!$c['isvideo'] && !in_array($c['ext'], $videoExts, true)) {
                            continue;
                        }
                        if ($c['cam_num'] !== $dNum) {
                            continue;
                        }
                        $sameRes = ((int)$d['w'] > 0 && (int)$c['w'] > 0 && (
                            ((int)$d['w'] === (int)$c['w'] && (int)$d['h'] === (int)$c['h']) ||
                            ((int)$d['w'] === (int)$c['h'] && (int)$d['h'] === (int)$c['w'])
                        ));
                        if (!$sameRes) {
                            continue;
                        }
                        $frameCands[] = ['c' => $c, 'dt' => $dt, 'off' => $off];
                    }
                }
            }
            if (count($frameCands) > 0) {
                $tLocal = '/var/www/html/data/' . $uid . '/' . $d['path'];
                $tFrame = videoFirstFrameDhash($tLocal);
                if ($tFrame !== null && ($tp = popcount($tFrame['fingerprint'])) >= 4 && $tp <= 60) {
                    foreach ($frameCands as $fc) {
                        $c = $fc['c'];
                        $cLocal = '/var/www/html/data/' . $uid . '/' . $c['path'];
                        $cFrame = videoFirstFrameDhash($cLocal);
                        if ($cFrame === null) {
                            continue;
                        }
                        $fdist = hamming($tFrame['fingerprint'], $cFrame['fingerprint']);
                        if ($fdist <= 6) {
                            $match = [
                                'tier' => 'video_verified_frame_dhash',
                                'keeper' => $c,
                                'evidence' => [
                                    'cam_num' => $dNum,
                                    'frame_dhash_dist' => $fdist,
                                    'time_delta_s' => $fc['dt'],
                                    'tz_offset_s' => $fc['off'],
                                    'dim' => $d['w'] . 'x' . $d['h'],
                                    'target_dur_s' => $d['video_duration'],
                                    'keeper_dur_s' => $c['video_duration'],
                                ],
                            ];
                            break;
                        }
                    }
                }
            }
        }

        // Tier 6: Live Photo companion MOV (IMG_NNNN.MOV with matching companion still timestamp + ffprobe duration)
        if ($match === null && $dNum !== null && $dInfo['ts_name'] !== null && isset($byArchiveBaseNum[$dNum])) {
            $hasCompanionStill = false;
            $movCandidates = [];
            foreach ($byArchiveBaseNum[$dNum] as $idx) {
                $c = $archive[$idx];
                if (in_array($c['ext'], $videoExts, true)) {
                    $movCandidates[] = $c;
                } elseif ($c['ts'] !== null) {
                    foreach ($tzOffsets as $off) {
                        if (abs(($dInfo['ts_name'] + $off) - $c['ts']) <= 10) {
                            $hasCompanionStill = true;
                            break;
                        }
                    }
                }
            }
            if ($hasCompanionStill && count($movCandidates) > 0) {
                $tLocal = '/var/www/html/data/' . $uid . '/' . $d['path'];
                $tDur = ffprobeDuration($tLocal);
                if ($tDur !== null && $tDur > 0.2) {
                    foreach ($movCandidates as $c) {
                        $cLocal = '/var/www/html/data/' . $uid . '/' . $c['path'];
                        $cDur = ffprobeDuration($cLocal);
                        if ($cDur !== null && abs($tDur - $cDur) <= 0.5) {
                            $match = [
                                'tier' => 'live_video_verified',
                                'keeper' => $c,
                                'evidence' => ['cam_num' => $dNum, 'target_dur_s' => round($tDur, 2), 'keeper_dur_s' => round($cDur, 2)],
                            ];
                            break;
                        }
                    }
                }
            }
        }

        if ($match === null) {
            $recordKept($d, 'unmatched_video', ['duration' => $d['video_duration']]);
            continue;
        }
    }

    // --- Image tiers ---
    if ($match === null && $isImage) {
        $fp = $d['fingerprint'] ?? '';
        $fpAspect = (float)($d['fp_aspect'] ?? 0);
        $fpFresh = !empty($fp) && strlen($fp) === 16 && ($d['fp_etag'] === $d['etag']);
        if (!$fpFresh) {
            $live = livePreviewDhash($root, $previews, $relTarget);
            if ($live !== null) {
                $fp = $live['fingerprint'];
                $fpAspect = (float)$live['aspect'];
                $fpFresh = true;
            }
        }
        if (!$fpFresh) {
            $recordKept($d, 'missing_or_stale_fingerprint');
            continue;
        }
        $pop = popcount($fp);
        if ($pop < 4 || $pop > 60) {
            $recordKept($d, 'flat_fingerprint', ['fingerprint' => $fp]);
            continue;
        }

        // Gather candidates from timestamp window (±10s with tz offsets) AND same camera number
        $candIdxs = [];
        if ($ts !== null) {
            foreach ($tzOffsets as $off) {
                for ($dt = -10; $dt <= 10; $dt++) {
                    if (isset($byTs[$ts + $off + $dt])) {
                        foreach ($byTs[$ts + $off + $dt] as $idx) {
                            $candIdxs[$idx] = true;
                        }
                    }
                }
            }
        }
        if ($dNum !== null && isset($byArchiveBaseNum[$dNum])) {
            foreach ($byArchiveBaseNum[$dNum] as $idx) {
                $candIdxs[$idx] = true;
            }
        }

        $bestVisual = null;
        $bestRaw = null;
        $bestRelaxed = null;
        $bestRejected = null; // For diagnostic reporting when kept

        foreach (array_keys($candIdxs) as $idx) {
            $c = $archive[$idx];
            if (!$c['fp_fresh']) {
                continue;
            }
            // Reject conflicting camera numbers (prevents burst-shot mix-ups like 5762 vs 5763)
            if ($dNum !== null && $c['cam_num'] !== null && $dNum !== $c['cam_num']) {
                continue;
            }

            $dist = hamming($fp, $c['fingerprint']);
            $numMatch = ($dNum !== null && $c['cam_num'] !== null && $dNum === $c['cam_num']);

            // Compute best timestamp delta across tzOffsets
            $bestTimeDelta = null;
            $bestTzOff = 0;
            if ($ts !== null && $c['ts'] !== null) {
                foreach ($tzOffsets as $off) {
                    $delta = abs(($ts + $off) - $c['ts']);
                    if ($bestTimeDelta === null || $delta < $bestTimeDelta) {
                        $bestTimeDelta = $delta;
                        $bestTzOff = $off;
                    }
                }
            }

            $aspectDiff = ($fpAspect > 0 && (float)$c['fp_aspect'] > 0)
                ? abs(log($fpAspect / (float)$c['fp_aspect']))
                : 99.0;
            $resOk = ($dPixels === 0 || $c['pixels'] === 0 || $c['pixels'] >= (int)floor($dPixels * 0.98));
            $aspectOk = ($aspectDiff <= 0.03);

            // Track closest diagnostic candidate
            if ($bestRejected === null || $dist < $bestRejected['dist']) {
                $bestRejected = [
                    'keeper' => '/' . substr($c['path'], 6),
                    'dist' => $dist,
                    'time_delta_s' => $bestTimeDelta,
                    'aspect_diff' => round($aspectDiff, 4),
                    'target_dim' => $d['w'] . 'x' . $d['h'],
                    'keeper_dim' => $c['w'] . 'x' . $c['h'],
                    'res_ok' => $resOk,
                    'num_match' => $numMatch,
                ];
            }

            // Tier 2: visual_verified_time
            if ($bestTimeDelta !== null && $bestTimeDelta <= 10 && $dist <= 6 && $aspectOk && $resOk) {
                $score = ($numMatch ? 0 : 1000)
                    + ($bestTzOff === 0 ? 0 : 200)
                    + $dist * 50
                    + $bestTimeDelta * 5
                    - min(40, (int)($c['pixels'] / 1000000));
                if ($bestVisual === null || $score < $bestVisual['score']) {
                    $bestVisual = [
                        'keeper' => $c,
                        'score' => $score,
                        'evidence' => [
                            'dhash_dist' => $dist,
                            'time_delta_s' => $bestTimeDelta,
                            'tz_offset_s' => $bestTzOff,
                            'aspect_diff' => round($aspectDiff, 4),
                            'num_match' => $numMatch,
                            'target_dim' => $d['w'] . 'x' . $d['h'],
                            'keeper_dim' => $c['w'] . 'x' . $c['h'],
                        ],
                    ];
                }
            }

            // Tier 3: raw_preview_verified (JPEG preview/thumbnail of CR2/NEF/DNG)
            if (in_array($ext, ['jpg', 'jpeg'], true) && in_array($c['ext'], $rawExts, true)
                && $numMatch && $bestTimeDelta !== null && $bestTimeDelta <= 10 && $dist <= 12 && $resOk) {
                $score = $dist * 50 + $bestTimeDelta * 5;
                if ($bestRaw === null || $score < $bestRaw['score']) {
                    $bestRaw = [
                        'keeper' => $c,
                        'score' => $score,
                        'evidence' => [
                            'dhash_dist' => $dist,
                            'time_delta_s' => $bestTimeDelta,
                            'raw_ext' => $c['ext'],
                            'cam_num' => $dNum,
                            'target_dim' => $d['w'] . 'x' . $d['h'],
                            'keeper_dim' => $c['w'] . 'x' . $c['h'],
                        ],
                    ];
                }
            }

            // Tier 4: visual_verified_num_relaxed_time (panoramas / 11-120s EXIF offset with same cam number)
            if ($numMatch && $bestTimeDelta !== null && $bestTimeDelta <= 120 && $dist <= 4 && $aspectOk && $resOk) {
                $score = $dist * 50 + $bestTimeDelta;
                if ($bestRelaxed === null || $score < $bestRelaxed['score']) {
                    $bestRelaxed = [
                        'keeper' => $c,
                        'score' => $score,
                        'evidence' => [
                            'dhash_dist' => $dist,
                            'time_delta_s' => $bestTimeDelta,
                            'tz_offset_s' => $bestTzOff,
                            'cam_num' => $dNum,
                            'aspect_diff' => round($aspectDiff, 4),
                            'target_dim' => $d['w'] . 'x' . $d['h'],
                            'keeper_dim' => $c['w'] . 'x' . $c['h'],
                        ],
                    ];
                }
            }
        }

        if ($bestVisual !== null) {
            $match = ['tier' => 'visual_verified_time', 'keeper' => $bestVisual['keeper'], 'evidence' => $bestVisual['evidence']];
        } elseif ($bestRaw !== null) {
            $match = ['tier' => 'raw_preview_verified', 'keeper' => $bestRaw['keeper'], 'evidence' => $bestRaw['evidence']];
        } elseif ($bestRelaxed !== null) {
            $match = ['tier' => 'visual_verified_num_relaxed_time', 'keeper' => $bestRelaxed['keeper'], 'evidence' => $bestRelaxed['evidence']];
        } else {
            // Classify why it was kept for easy human review
            $reason = 'unmatched_image';
            if ($bestRejected !== null && $bestRejected['time_delta_s'] !== null && $bestRejected['time_delta_s'] <= 10) {
                if (!$bestRejected['res_ok'] && $bestRejected['dist'] <= 6) {
                    $reason = 'higher_res_target';
                } elseif ($bestRejected['dist'] > 6 || $bestRejected['aspect_diff'] > 0.03) {
                    $reason = 'different_crop_or_edit';
                }
            }
            $recordKept($d, $reason, ['closest' => $bestRejected]);
            continue;
        }
    }

    // --- Verify live node safety before recording eligible / deleting ---
    $tier = $match['tier'];
    if (!isset($enabledTiers[$tier])) {
        $recordKept($d, 'tier_disabled_' . $tier);
        continue;
    }

    $keeper = $match['keeper'];
    $relKeeper = substr($keeper['path'], 6);
    try {
        if (str_starts_with($relTarget, $archiveFolder . '/') || !str_starts_with($relKeeper, $archiveFolder . '/')) {
            throw new RuntimeException('Path boundary check failed');
        }
        $tNode = $root->get($relTarget);
        $kNode = $root->get($relKeeper);
        foreach ([$tNode, $kNode] as $node) {
            if (!($node instanceof File) || $node->getStorage()->isLocal() !== true || $node->getOwner()?->getUID() !== $uid) {
                throw new RuntimeException('Not an owned local file');
            }
        }
        if ($tNode->getId() !== $fileId || $kNode->getId() !== (int)$keeper['fileid']
            || $tNode->getId() === $kNode->getId() || !$tNode->isDeletable()
            || $tNode->getEtag() !== $d['etag'] || $kNode->getEtag() !== $keeper['etag']) {
            throw new RuntimeException('Live identity, etag, or deletability check failed');
        }

        $row = [
            'tier' => $tier,
            'target' => '/' . $relTarget,
            'target_id' => $fileId,
            'target_bytes' => $size,
            'keeper' => '/' . $relKeeper,
            'keeper_id' => (int)$keeper['fileid'],
            'keeper_bytes' => (int)$keeper['size'],
            'evidence' => $match['evidence'],
        ];
        $counts['eligible']++;
        $counts['eligible_bytes'] += $size;
        $counts['by_tier'][$tier] = ($counts['by_tier'][$tier] ?? 0) + 1;
        $counts['by_tier_bytes'][$tier] = ($counts['by_tier_bytes'][$tier] ?? 0) + $size;

        emit(['event' => $apply ? 'delete_intent' : 'eligible'] + $row);
        if ($apply) {
            $tNode->delete();
            $counts['deleted']++;
            $counts['deleted_bytes'] += $size;
            emit(['event' => 'deleted'] + $row);
        }
    } catch (Throwable $e) {
        $counts['errors']++;
        emit(['event' => 'error', 'tier' => $tier, 'target' => '/' . $relTarget, 'keeper' => '/' . $relKeeper, 'reason' => $e->getMessage()]);
    }
}

emit(['event' => 'summary'] + $counts);
exit($counts['errors'] > 0 ? 2 : 0);
