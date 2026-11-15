<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCA\Files\Event\LoadSidebar;
use OCA\PhotoVariants\AppInfo\Application;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\IRequest;
use OCP\Util;

class LoadPhotos implements IEventListener {
    public function __construct(private IRequest $request) {
    }

    public function handle(Event $event): void {
        if (!$event instanceof LoadSidebar
            || !str_starts_with((string)($this->request->getParams()['_route'] ?? ''), 'photos.page.')) {
            return;
        }
        Util::addScript(Application::APP_ID, 'bootstrap');
        // Express the dependency explicitly: Photos caches its DAV property list.
        Util::addScript('photos', 'photos-main', Application::APP_ID);
    }
}
