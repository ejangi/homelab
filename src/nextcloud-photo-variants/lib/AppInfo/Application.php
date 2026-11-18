<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\AppInfo;

use OCA\DAV\Events\SabrePluginAddEvent;
use OCA\Files\Event\LoadSidebar;
use OCA\PhotoVariants\Listener\LoadPhotos;
use OCA\PhotoVariants\Listener\RegisterDav;
use OCA\PhotoVariants\Listener\RefreshMobileIndex;
use OCA\PhotoVariants\Listener\PreserveCaptureDate;
use OCP\FilesMetadata\Event\MetadataLiveEvent;
use OCP\FilesMetadata\Event\MetadataBackgroundEvent;
use OCP\Files\Events\Node\NodeWrittenEvent;
use OCP\Files\Events\Node\NodeTouchedEvent;
use OCP\Files\Events\Node\NodeRenamedEvent;
use OCP\Files\Events\Node\NodeDeletedEvent;
use OCP\AppFramework\App;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;

class Application extends App implements IBootstrap {
    public const APP_ID = 'photo_variants';

    public function __construct() {
        parent::__construct(self::APP_ID);
    }

    public function register(IRegistrationContext $context): void {
        $context->registerEventListener(NodeWrittenEvent::class, \OCA\PhotoVariants\Listener\QueueCaptureDate::class);
        $context->registerMiddleware(\OCA\PhotoVariants\Middleware\MemoriesMiddleware::class, true);
        $context->registerEventListener(NodeTouchedEvent::class, RefreshMobileIndex::class);
        $context->registerEventListener(MetadataLiveEvent::class, PreserveCaptureDate::class, -1000);
        $context->registerEventListener(MetadataBackgroundEvent::class, PreserveCaptureDate::class, -1000);
        $context->registerEventListener(LoadSidebar::class, LoadPhotos::class);
        $context->registerEventListener(SabrePluginAddEvent::class, RegisterDav::class);
        $context->registerEventListener(NodeWrittenEvent::class, RefreshMobileIndex::class);
        $context->registerEventListener(NodeRenamedEvent::class, RefreshMobileIndex::class);
        $context->registerEventListener(NodeDeletedEvent::class, RefreshMobileIndex::class);
    }

    public function boot(IBootContext $context): void {
    }
}
