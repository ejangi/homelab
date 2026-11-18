<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
class CaptureDatePolicy {
    /** The DAV creation timestamp is useful only when EXIF has no valid capture date. */
    public static function creationFallback(int $created,int $uploaded,array $exif): ?int {
        if ($created<=0 || $uploaded<=0 || $created>time()+86400) { return null; }
        $value=$exif['DateTimeOriginal'] ?? null;
        if (is_string($value)) {
            try {
                $date=\DateTimeImmutable::createFromFormat('!Y:m:d H:i:s',$value,new \DateTimeZone('UTC'));
                $errors=\DateTimeImmutable::getLastErrors();
            } catch (\ValueError $e) { $date=false;$errors=false; }
            if ($date!==false && ($errors===false || ($errors['warning_count']===0 && $errors['error_count']===0))) { return null; }
        }
        return $created;
    }
}
