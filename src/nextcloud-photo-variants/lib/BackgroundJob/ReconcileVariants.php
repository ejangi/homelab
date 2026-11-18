<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\BackgroundJob;
use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Service\MobileScope;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\TimedJob;
use Psr\Log\LoggerInterface;
class ReconcileVariants extends TimedJob {
    public function __construct(ITimeFactory $time, private PairRepository $pairs, private MobileScope $scope, private SupersededIndex $index, private LoggerInterface $logger) {
        parent::__construct($time); $this->setInterval(900);
    }
    protected function run($argument): void {
        foreach ($this->pairs->users() as $user) {
            try { $this->index->synchronise($user, $this->scope->forUser($user)); }
            catch (\Throwable $e) { $this->logger->warning('Photo Variants scheduled reconciliation failed', ['app' => 'photo_variants']); }
        }
    }
}
