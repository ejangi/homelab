<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
/** Scoped to Memories 11's read queries, never the shared connection or writes. */
class MemoriesSqlFilter {
    public function rewrite(string $sql, string $prefix): string {
        if (!preg_match('/^[a-zA-Z0-9_]*$/D', $prefix) || !preg_match('/^\s*(?:SELECT|WITH)\b/i', $sql)) { return $sql; }
        $mimes = implode(',', array_map(fn ($mime) => "'" . $mime . "'", PairResolver::EDITED_MIMES));
        $table = $prefix . 'memories';
        $visible = '(SELECT pv_m.* FROM ' . $table . ' pv_m WHERE NOT EXISTS ('
            . 'SELECT 1 FROM ' . $prefix . 'photo_variants_pairs pv_p '
            . 'INNER JOIN ' . $prefix . 'filecache pv_o ON pv_o.fileid = pv_p.original_id '
            . 'INNER JOIN ' . $prefix . 'filecache pv_e ON pv_e.fileid = pv_p.edited_id '
            . 'INNER JOIN ' . $prefix . 'mimetypes pv_t ON pv_t.id = pv_e.mimetype '
            . 'WHERE pv_p.user_id = :pv_visibility_user AND pv_p.original_id = pv_m.fileid AND pv_p.is_valid = 1 '
            . "AND (pv_e.parent = pv_o.parent OR pv_p.evidence = 'user-confirmed') AND pv_e.storage = pv_o.storage AND pv_e.size > 0 "
            . 'AND (pv_e.permissions & 1) = 1 AND (pv_o.permissions & 1) = 1 '
            . "AND pv_t.mimetype IN ($mimes) "
            . "AND (pv_p.original_etag IS NULL OR pv_p.original_etag = '' OR pv_p.original_etag = pv_o.etag) "
            . "AND (pv_p.edited_etag IS NULL OR pv_p.edited_etag = '' OR pv_p.edited_etag = pv_e.etag)))";
        // The pinned TimelineQuery uses m for media tables. Leave unaliased
        // single-file lookups intact so originals stay directly accessible.
        $pattern = '/\b(FROM|JOIN)(\s+)[`"]?(?:\*PREFIX\*memories|' . preg_quote($table, '/') . ')[`"]?(?=\s+(?:AS\s+)?[`"]?m[`"]?(?:\s|,|\)|$))/i';
        return preg_replace_callback($pattern, fn ($match) => $match[1] . $match[2] . $visible, $sql);
    }
}
