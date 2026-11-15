<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Command;

use OCA\PhotoVariants\Service\FilenameMatcher;
use OCA\PhotoVariants\Service\PairResolver;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

class ScanCommand extends Command {
    public function __construct(
        private IRootFolder $root,
        private IUserManager $users,
        private FilenameMatcher $matcher,
    ) {
        parent::__construct();
    }

    protected function configure(): void {
        $this->setName('photo-variants:scan')->setDescription('Preview filename candidates; filenames do not prove photo identity')
            ->addArgument('user', InputArgument::REQUIRED)
            ->addArgument('folder', InputArgument::REQUIRED, 'Path relative to the user files root');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int {
        $userId = $input->getArgument('user');
        if ($this->users->get($userId) === null) {
            throw new \InvalidArgumentException('Unknown user');
        }
        $folder = $this->root->getUserFolder($userId)->get(trim($input->getArgument('folder'), '/'));
        if (!$folder instanceof Folder) {
            throw new \InvalidArgumentException('Expected a folder');
        }
        $files = [];
        foreach ($folder->getDirectoryListing() as $file) {
            if ($file instanceof File && $file->isReadable() && $file->getSize() > 0
                && $file->getOwner()?->getUID() === $userId
                && str_starts_with($file->getMimetype(), 'image/')) {
                $files[$file->getName()] = $file;
            }
        }
        $pairs = $this->matcher->match(array_keys($files));
        $matched = 0;
        foreach ($pairs as $pair) {
            $original = $files[$pair['original']];
            $edited = $files[$pair['edited']];
            if (!in_array($edited->getMimetype(), PairResolver::EDITED_MIMES, true)) {
                continue;
            }
            $matched++;
            $output->writeln(json_encode(['original' => $original->getName(), 'original_id' => $original->getId(),
                'edited' => $edited->getName(), 'edited_id' => $edited->getId()], JSON_THROW_ON_ERROR));
        }
        $output->writeln($matched . ' candidate(s). Inspect source identity and both images, then use photo-variants:pair with their checksums.');
        return Command::SUCCESS;
    }
}
