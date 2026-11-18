<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Command;
use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Service\PairResolver;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCA\PhotoVariants\Service\MobileScope;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
class BulkPairCommand extends Command {
    public function __construct(private IRootFolder $root, private IUserManager $users, private PairRepository $pairs, private SupersededIndex $index, private MobileScope $scope) { parent::__construct(); }
    protected function configure(): void {
        $this->setName('photo-variants:import-manifest')->setDescription('Verify source-identity associations and their imported file hashes')
            ->addArgument('user', InputArgument::REQUIRED)->addArgument('manifest', InputArgument::REQUIRED)
            ->addArgument('folder', InputArgument::REQUIRED, 'Restrict every file to this user-owned folder')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Persist associations after every pair passes verification');
    }
    protected function execute(InputInterface $input, OutputInterface $output): int {
        $user = $input->getArgument('user');
        if ($this->users->get($user) === null) { throw new \InvalidArgumentException('Unknown user'); }
        $manifest = json_decode(file_get_contents($input->getArgument('manifest')), true, flags: JSON_THROW_ON_ERROR);
        if (($manifest['version'] ?? null) !== 1 || ($manifest['user'] ?? null) !== $user || !is_array($manifest['pairs'] ?? null)) { throw new \InvalidArgumentException('Invalid manifest'); }
        $folder = $this->root->getUserFolder($user);
        $base = $folder->get(trim($input->getArgument('folder'), '/'))->getPath() . '/';
        $nodes = []; $hashes = []; $verified = []; $originals = []; $preferred = [];
        foreach ($manifest['pairs'] as $pair) {
            if (!in_array($pair['evidence'] ?? '', ['cloudkit-masterRef', 'shared-master-raw'], true) || empty($pair['source_master'])) { throw new \InvalidArgumentException('Source identity evidence is required'); }
            foreach (['original', 'edited'] as $kind) {
                $id = (int)($pair[$kind . '_id'] ?? 0);
                $expected = $pair[$kind . '_sha256'] ?? '';
                $node = $nodes[$id] ??= $folder->getFirstNodeById($id);
                if (!$node instanceof File || $node->getOwner()?->getUID() !== $user || !$node->isReadable()
                    || $node->getSize() <= 0 || !str_starts_with($node->getPath(), $base)) { throw new \InvalidArgumentException('A manifest file is unavailable or outside the import folder'); }
                if (!preg_match('/^[a-f0-9]{64}$/D', $expected)) { throw new \InvalidArgumentException('Invalid checksum'); }
                $before = $node->getEtag();
                if (($hashes[$id]['etag'] ?? null) !== $before) { $hashes[$id] = ['etag' => $before, 'hash' => $node->hash('sha256')]; }
                $hash = $hashes[$id]['hash'];
                if (!is_string($hash) || !hash_equals($expected, $hash) || $before !== $node->getEtag()) { throw new \InvalidArgumentException('File bytes changed; no new associations were written'); }
                $pair[$kind . '_etag'] = $node->getEtag();
            }
            $original = $nodes[(int)$pair['original_id']]; $edited = $nodes[(int)$pair['edited_id']];
            if ($original->getId() === $edited->getId() || $original->getParentId() !== $edited->getParentId()
                || !in_array($edited->getMimetype(), PairResolver::EDITED_MIMES, true)) { throw new \InvalidArgumentException('Invalid preferred rendition'); }
            $originals[$original->getId()] = true; $preferred[$edited->getId()] = true;
            $verified[$original->getId() . ':' . $edited->getId()] = $pair;
            if (count($verified) % 200 === 0) { $output->writeln('Verified ' . count($verified) . ' source associations'); }
        }
        if (array_intersect_key($originals, $preferred) !== []) { throw new \InvalidArgumentException('Associations must be flattened; chains and cycles are not accepted'); }
        if ($input->getOption('apply')) {
            foreach ($verified as $pair) { $this->pairs->save($user, (int)$pair['original_id'], (int)$pair['edited_id'], $pair); }
            $this->index->synchronise($user, $this->scope->forUser($user));
        }
        $output->writeln(($input->getOption('apply') ? 'Applied ' : 'Dry run: ') . count($verified) . ' verified associations; ' . count($nodes) . ' file hashes checked.');
        return Command::SUCCESS;
    }
}
