<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;

use DOMDocument;
use DOMElement;
use DOMXPath;

class MediaQuery {
    /** Rewrite native Media searches that intersect an opted-in root. */
    public function rewrite(string $xml, string $user, array $roots): ?string {
        if ($roots === [] || strlen($xml) > 1048576 || stripos($xml, '<!DOCTYPE') !== false) {
            return null;
        }
        $doc = new DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $loaded = $doc->loadXML($xml, LIBXML_NONET);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        if (!$loaded || $doc->doctype !== null) {
            return null;
        }
        $xp = new DOMXPath($doc);
        $xp->registerNamespace('d', 'DAV:');
        $xp->registerNamespace('oc', 'http://owncloud.org/ns');
        $xp->registerNamespace('nc', 'http://nextcloud.org/ns');
        $base = '/d:searchrequest/d:basicsearch';
        if ($xp->query($base)->length !== 1 || $xp->query($base . '/d:from/d:scope')->length !== 1
            || $xp->query($base . '/d:select/d:prop/oc:fileid')->length !== 1
            || $xp->query($base . '/d:select/d:prop/nc:metadata-files-live-photo')->length !== 1) {
            return null;
        }
        $scope = $xp->query($base . '/d:from/d:scope')->item(0);
        if ($xp->evaluate('string(d:depth)', $scope) !== 'infinity') {
            return null;
        }
        $href = rawurldecode($xp->evaluate('string(d:href)', $scope));
        // Native iOS uses a DAV-relative /files/USER scope, not an arbitrary URL.
        $prefix = '/files/' . $user . '/';
        if (!str_starts_with($href, $prefix)) {
            return null;
        }
        $relative = trim(substr($href, strlen($prefix)), '/');
        $path = $relative === '' ? '' : MobileScope::normalise($relative);
        // iOS may search an ancestor even when Media displays a narrower folder.
        // The index is reconciled against configured roots, so unrelated files stay visible.
        if ($path === null || array_filter($roots, fn (string $root): bool => $path === ''
            || MobileScope::contains($root, $path) || MobileScope::contains($path, $root)) === []) {
            return null;
        }
        $where = $xp->query($base . '/d:where')->item(0);
        if (!$where instanceof DOMElement || $where->childElementCount !== 1 || $xp->query('d:and', $where)->length !== 1) {
            return null;
        }
        $likes = $xp->query('d:and/d:or/d:like[d:prop/d:getcontenttype]/d:literal', $where);
        $types = [];
        foreach ($likes as $literal) {
            $types[] = trim($literal->textContent);
        }
        sort($types);
        if ($types !== ['image/%', 'video/%']) {
            return null;
        }
        // Files name searches and other SEARCH operations must not be rewritten.
        $dates = ['d:getlastmodified', 'd:creationdate', 'nc:upload_time', 'nc:metadata-photos-original_date_time'];
        $hasDateRange = false;
        foreach ($dates as $date) {
            if ($xp->query('.//d:lte/d:prop/' . $date, $where)->length === 1
                && $xp->query('.//d:gte/d:prop/' . $date, $where)->length === 1) {
                $hasDateRange = true;
            }
        }
        if (!$hasDateRange) {
            return null;
        }
        $condition = $doc->createElementNS('DAV:', 'd:and');
        $condition->appendChild($where->removeChild($where->firstElementChild));
        $visible = $doc->createElementNS('DAV:', 'd:or');
        $not = $doc->createElementNS('DAV:', 'd:not');
        $defined = $doc->createElementNS('DAV:', 'd:is-defined');
        $prop = $doc->createElementNS('DAV:', 'd:prop');
        $prop->appendChild($doc->createElementNS('http://nextcloud.org/ns', 'nc:metadata-' . SupersededIndex::KEY));
        $defined->appendChild($prop);
        $not->appendChild($defined);
        $visible->appendChild($not);
        $equal = $doc->createElementNS('DAV:', 'd:eq');
        $equal->appendChild($prop->cloneNode(true));
        // Use integers: Nextcloud's false boolean search parameter becomes '' on Postgres.
        $equal->appendChild($doc->createElementNS('DAV:', 'd:literal', '0'));
        $visible->appendChild($equal);
        $condition->appendChild($visible);
        $where->appendChild($condition);
        return $doc->saveXML();
    }
}
