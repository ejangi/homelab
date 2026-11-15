<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCA\DAV\Events\SabrePluginAddEvent;
use OCA\PhotoVariants\Sabre\PreferEditedPlugin;
use OCA\PhotoVariants\Sabre\MobileMediaPlugin;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;

class RegisterDav implements IEventListener {
    public function __construct(private PreferEditedPlugin $plugin, private MobileMediaPlugin $mobile) {
    }

    public function handle(Event $event): void {
        if ($event instanceof SabrePluginAddEvent) {
            $event->getServer()->addPlugin($this->plugin);
            $event->getServer()->addPlugin($this->mobile);
        }
    }
}
