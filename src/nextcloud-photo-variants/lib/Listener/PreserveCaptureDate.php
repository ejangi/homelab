<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\File;
use OCP\FilesMetadata\Event\MetadataLiveEvent;
use OCP\FilesMetadata\Event\MetadataBackgroundEvent;
use OCP\Files\IRootFolder;
use OCA\PhotoVariants\Service\MobileScope;
use OCA\PhotoVariants\Service\CaptureDatePolicy;

/** Retain explicitly imported capture dates when core EXIF providers run again. */
class PreserveCaptureDate implements IEventListener {
    public const KEY = 'photo-variants-capture-time';
    public function __construct(private MobileScope $scope,private IRootFolder $root) {}

    public function handle(Event $event): void {
        if ((!$event instanceof MetadataLiveEvent && !$event instanceof MetadataBackgroundEvent)
            || !$event->getNode() instanceof File) {
            return;
        }
        $metadata = $event->getMetadata();
        if ($metadata->hasKey(self::KEY)) {
            $metadata->setInt('photos-original_date_time', $metadata->getInt(self::KEY), true);
            return;
        }
        // No hashing or writes to the file during upload handling. DAV has already
        // persisted the iPhone's X-OC-CTime before dispatching post-write metadata.
        $file=$event->getNode();$user=$file->getOwner()?->getUID();
        if ($user===null || (!str_starts_with($file->getMimetype(),'image/') && !str_starts_with($file->getMimetype(),'video/'))) { return; }
        $folder=$this->root->getUserFolder($user);
        if ($file->getStorage()->getId()!==$folder->getStorage()->getId()) { return; }
        $path=ltrim((string)$folder->getRelativePath($file->getPath()),'/');
        if (!array_filter($this->scope->forUser($user),fn($root)=>MobileScope::contains($root,$path))) { return; }
        $exif=$metadata->hasKey('photos-exif') ? $metadata->getArray('photos-exif') : [];
        $date=CaptureDatePolicy::creationFallback($file->getCreationTime(),$file->getUploadTime(),$exif);
        if ($date!==null) { $metadata->setInt('photos-original_date_time',$date,true); }
    }
}
