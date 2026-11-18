<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Listener;
use OCA\PhotoVariants\Service\MobileScope;
use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Events\Node\AbstractNodeEvent;
use OCP\Files\Events\Node\AbstractNodesEvent;
use OCP\Files\Folder;
use Psr\Log\LoggerInterface;
class RefreshMobileIndex implements IEventListener {
    public function __construct(private MobileScope $scope, private SupersededIndex $index, private PairRepository $pairs, private LoggerInterface $logger) {}
    public function handle(Event $event): void {
        $nodes = $event instanceof AbstractNodesEvent ? [$event->getSource(), $event->getTarget()] : ($event instanceof AbstractNodeEvent ? [$event->getNode()] : []);
        try {
            $ids = []; $folders = [];
            foreach ($nodes as $node) {
                try {
                    if ($id = $node->getId()) { $ids[] = (int)$id; }
                    if ($node instanceof Folder && $node->getOwner() !== null) { $folders[$node->getOwner()->getUID()] = true; }
                } catch (\OCP\Files\NotFoundException $e) {
                    // The source path of a completed rename no longer exists.
                    // Its target still supplies the stable file ID.
                }
            }
            $users = [];
            foreach ($this->pairs->affected(array_unique($ids)) as $pair) { $users[$pair['user_id']][] = (int)$pair['original_id']; }
            foreach ($users as $user => $originalIds) { $this->index->synchronise($user, $this->scope->forUser($user), array_unique($originalIds)); }
            foreach (array_keys($folders) as $user) { $this->index->synchronise($user, $this->scope->forUser($user)); }
        } catch (\Throwable $e) {
            $this->logger->warning('Photo Variants index refresh deferred to reconciliation job', ['app' => 'photo_variants']);
        }
    }
}
