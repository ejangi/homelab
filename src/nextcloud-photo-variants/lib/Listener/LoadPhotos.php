<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCA\Files\Event\LoadSidebar;
use OCA\PhotoVariants\AppInfo\Application;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\IRequest;
use OCP\App\IAppManager;
use OCP\AppFramework\Services\IInitialState;
use OCP\Util;

class LoadPhotos implements IEventListener {
    public function __construct(private IRequest $request, private IAppManager $apps, private IInitialState $initialState) {
    }

    public function handle(Event $event): void {
        $route = (string)($this->request->getParams()['_route'] ?? '');
        if (!$event instanceof LoadSidebar || (!str_starts_with($route, 'photos.page.') && !str_starts_with($route, 'memories.page.'))) {
            return;
        }
        Util::addScript(Application::APP_ID, 'bootstrap');
        Util::addStyle(Application::APP_ID, 'originals');
        Util::addStyle(Application::APP_ID, 'variants');
        if (str_starts_with($route, 'memories.page.')) { return; }
        if ($this->apps->getAppVersion('photos') === '8.0.0') {
            $chunks = glob($this->apps->getAppPath('photos') . '/js/fileFetcher-*.chunk.mjs') ?: [];
            if (count($chunks) === 1) {
                $this->initialState->provideInitialState('photos-layout-compat', ['version' => '8.0.0', 'chunk' => basename($chunks[0])]);
            }
        }
        // Express the dependency explicitly: Photos caches its DAV property list.
        Util::addScript('photos', 'photos-main', Application::APP_ID);
    }
}
