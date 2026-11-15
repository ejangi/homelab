<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;

use OCA\PhotoVariants\Service\MobileScope;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Events\Node\AbstractNodeEvent;
use OCP\Files\Events\Node\AbstractNodesEvent;
use Psr\Log\LoggerInterface;

class RefreshMobileIndex implements IEventListener {
    public function __construct(private MobileScope $scope, private SupersededIndex $index, private LoggerInterface $logger) {
    }

    public function handle(Event $event): void {
        $nodes = $event instanceof AbstractNodesEvent ? [$event->getSource(), $event->getTarget()]
            : ($event instanceof AbstractNodeEvent ? [$event->getNode()] : []);
        foreach ($this->scope->all() as $user => $scopes) {
            foreach ($nodes as $node) {
                foreach ($scopes as $scope) {
                    if (MobileScope::contains('/' . $user . '/files/' . $scope, $node->getPath())) {
                        try {
                            $this->index->synchronise($user, $scopes);
                        } catch (\Throwable $e) {
                            $this->logger->warning('Photo Variants index refresh deferred to next Media search', ['app' => 'photo_variants']);
                        }
                        continue 3;
                    }
                }
            }
        }
    }
}
