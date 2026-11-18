<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\BackgroundJob;
use OCA\PhotoVariants\Service\CaptureDates;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\QueuedJob;
use OCP\BackgroundJob\IJobList;
use OCP\Files\IRootFolder;
use OCP\Files\File;
use Psr\Log\LoggerInterface;
class RepairCaptureDate extends QueuedJob {
    public function __construct(ITimeFactory $time,private CaptureDates $dates,private IRootFolder $root,private IJobList $jobs,private LoggerInterface $logger) { parent::__construct($time); }
    protected function run($argument): void {
        try {
            $file=$this->root->getUserFolder($argument['user'])->getFirstNodeById((int)$argument['fileId']);
            if ($file instanceof File && $file->isReadable() && $file->getOwner()?->getUID()===$argument['user']) { $this->dates->repair($file); }
        } catch (\OCP\Files\NotFoundException $e) {
            // A duplicate removed before this job runs needs no date repair.
        } catch (\Throwable $e) {
            $attempt=(int)($argument['attempt'] ?? 0);
            if ($attempt<3) { $this->jobs->add(self::class,array_replace($argument,['attempt'=>$attempt+1])); }
            $this->logger->warning('Photo capture-date repair deferred or requires retry',['app'=>'photo_variants','exception'=>$e]);
        }
    }
}
