<?php
declare(strict_types=1);
$app = getenv('PHOTO_VARIANTS_APP_ROOT') ?: __DIR__ . '/..';
require_once $app . '/lib/Service/PairResolver.php';
require_once $app . '/lib/Service/MemoriesSqlFilter.php';
$filter = new OCA\PhotoVariants\Service\MemoriesSqlFilter();
foreach ([
    'SELECT `m`.`fileid` FROM `*PREFIX*memories` `m`',
    'SELECT COUNT(*) FROM "oc_memories" "m" GROUP BY m.dayid',
    'WITH RECURSIVE c AS (SELECT 1) SELECT m.* FROM *PREFIX*memories m LIMIT 10',
    'SELECT r.id FROM oc_recognize_face_detections r INNER JOIN "oc_memories" m ON r.file_id=m.fileid',
    'SELECT m.* FROM oc_memories AS m ORDER BY m.epoch DESC LIMIT 1 OFFSET 2',
] as $query) {
    $changed = $filter->rewrite($query, 'oc_');
    if ($changed === $query || !str_contains($changed, 'pv_visibility_user') || !str_contains($changed, 'pv_e.etag')) { throw new RuntimeException('Media query was not guarded'); }
    if (str_contains($query, 'LIMIT 1 OFFSET 2') && !str_ends_with($changed, 'LIMIT 1 OFFSET 2')) { throw new RuntimeException('Pagination changed'); }
}
foreach ([
    'UPDATE oc_memories SET epoch=1',
    'SELECT * FROM oc_memories WHERE fileid=1',
    'SELECT m.* FROM oc_memories_livephoto m',
    'SELECT m.* FROM oc_filecache m',
] as $query) {
    if ($filter->rewrite($query, 'oc_') !== $query) { throw new RuntimeException('Unrelated or single-file query modified'); }
}
echo "PASS Memories media/People queries, pagination, etag guards and unchanged writes/direct-file lookups.\n";
