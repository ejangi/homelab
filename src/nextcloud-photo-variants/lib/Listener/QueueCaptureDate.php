<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;
use OCA\PhotoVariants\BackgroundJob\RepairCaptureDate;
use OCA\PhotoVariants\Service\MobileScope;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Events\Node\NodeWrittenEvent;
use OCP\Files\IRootFolder;
use OCP\Files\File;
use OCP\BackgroundJob\IJobList;
class QueueCaptureDate implements IEventListener {
    public function __construct(private IRootFolder $root,private MobileScope $scope,private IJobList $jobs) {}
    public function handle(Event $event): void {
        if (!$event instanceof NodeWrittenEvent) { return; }
        $file=$event->getNode();
        if (!$file instanceof File || $file->getSize()<=0 || $file->getCreationTime()<=0 || $file->getUploadTime()<=0
            || (!str_starts_with($file->getMimetype(),'image/') && !str_starts_with($file->getMimetype(),'video/'))) { return; }
        $user=$file->getOwner()?->getUID();if ($user===null) { return; }
        $folder=$this->root->getUserFolder($user);$path=ltrim((string)$folder->getRelativePath($file->getPath()),'/');
        if ($file->getStorage()->getId()!==$folder->getStorage()->getId()
            || !array_filter($this->scope->forUser($user),fn($s)=>MobileScope::contains($s,$path))) { return; }
        $this->jobs->add(RepairCaptureDate::class,['user'=>$user,'fileId'=>$file->getId()]);
    }
}
