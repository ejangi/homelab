<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;

class FilenameMatcher {
    /** Match only unambiguous rclone-style names within one directory. */
    public function match(array $names): array {
        $originals = [];
        $edits = [];
        foreach ($names as $name) {
            $stem = pathinfo($name, PATHINFO_FILENAME);
            if (str_ends_with($stem, '-edited')) {
                $edits[substr($stem, 0, -7)][] = $name;
            } else {
                $originals[$stem][] = $name;
            }
        }
        $pairs = [];
        foreach ($edits as $stem => $versions) {
            if (count($versions) === 1 && count($originals[$stem] ?? []) === 1) {
                $pairs[] = ['original' => $originals[$stem][0], 'edited' => $versions[0]];
            }
        }
        return $pairs;
    }
}
