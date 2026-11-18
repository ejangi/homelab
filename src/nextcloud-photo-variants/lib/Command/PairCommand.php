<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Command;

use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Service\PairResolver;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

class PairCommand extends Command {
    public function __construct(private IRootFolder $root, private IUserManager $users, private PairRepository $pairs, private \OCA\PhotoVariants\Service\SupersededIndex $index, private \OCA\PhotoVariants\Service\MobileScope $scope) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('photo-variants:pair')->setDescription('Associate an explicitly verified original and edited rendition')
            ->addArgument('user', InputArgument::REQUIRED)
            ->addArgument('original', InputArgument::REQUIRED, 'Original path relative to the user files root')
            ->addArgument('edited', InputArgument::REQUIRED, 'Edited path relative to the user files root')
            ->addArgument('original-sha256', InputArgument::REQUIRED, 'SHA-256 of the reviewed original')
            ->addArgument('edited-sha256', InputArgument::REQUIRED, 'SHA-256 of the reviewed edited rendition');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $userId = $input->getArgument('user');
        if ($this->users->get($userId) === null) {
            throw new \InvalidArgumentException('Unknown user');
        }
        $folder = $this->root->getUserFolder($userId);
        $original = $folder->get(trim($input->getArgument('original'), '/'));
        $edited = $folder->get(trim($input->getArgument('edited'), '/'));
        foreach (['original' => $original, 'edited' => $edited] as $kind => $file) {
            $expected = strtolower($input->getArgument($kind . '-sha256'));
            if (!$file instanceof File || !$file->isReadable() || $file->getSize() <= 0
                || $file->getOwner()?->getUID() !== $userId || (!str_starts_with($file->getMimetype(), 'image/') && !str_starts_with($file->getMimetype(), 'video/'))) {
                throw new \InvalidArgumentException('Both paths must be readable, nonempty images owned by this user');
            }
            if (!preg_match('/^[a-f0-9]{64}$/D', $expected) || !hash_equals($expected, $file->hash('sha256'))) {
                throw new \InvalidArgumentException('Checksum mismatch for ' . $kind . '; association was not changed');
            }
        }
        if ($original->getId() === $edited->getId() || $original->getParentId() !== $edited->getParentId()
            || !in_array($edited->getMimetype(), PairResolver::EDITED_MIMES, true)) {
            throw new \InvalidArgumentException('Expected distinct images in the same folder, with a Photos-compatible edited format');
        }
        $this->pairs->save($userId, (int)$original->getId(), (int)$edited->getId(), ['evidence' => 'reviewed-checksums', 'original_sha256' => strtolower($input->getArgument('original-sha256')), 'edited_sha256' => strtolower($input->getArgument('edited-sha256')), 'original_etag' => $original->getEtag(), 'edited_etag' => $edited->getEtag()]);
        $this->index->synchronise($userId, $this->scope->forUser($userId), [(int)$original->getId()]);
        $output->writeln('Verified pair indexed. File checksums confirm the reviewed bytes, not visual identity.');
        return Command::SUCCESS;
    }
}
