<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\File;
use OCP\FilesMetadata\Event\MetadataLiveEvent;
use OCP\FilesMetadata\Event\MetadataBackgroundEvent;

/** Retain explicitly imported capture dates when core EXIF providers run again. */
class PreserveCaptureDate implements IEventListener {
    public const KEY = 'photo-variants-capture-time';

    public function handle(Event $event): void {
        if ((!$event instanceof MetadataLiveEvent && !$event instanceof MetadataBackgroundEvent)
            || !$event->getNode() instanceof File) {
            return;
        }
        $metadata = $event->getMetadata();
        if ($metadata->hasKey(self::KEY)) {
            $metadata->setInt('photos-original_date_time', $metadata->getInt(self::KEY), true);
        }
    }
}
