<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Command;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCA\PhotoVariants\Service\MobileScope;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
class ReconcileCommand extends Command {
    public function __construct(private SupersededIndex $index, private MobileScope $scope) { parent::__construct(); }
    protected function configure(): void { $this->setName('photo-variants:reconcile')->setDescription('Refresh variant validity and native Media index')->addArgument('user', InputArgument::REQUIRED); }
    protected function execute(InputInterface $input, OutputInterface $output): int {
        $this->index->synchronise($input->getArgument('user'), $this->scope->forUser($input->getArgument('user')));
        $output->writeln('Variant validity and Media index reconciled.'); return Command::SUCCESS;
    }
}
