<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IUserSession;
use OCP\IURLGenerator;
class OriginalsService {
    public const RAW_EXTENSIONS = ['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'raf', 'rw2', 'orf', 'pef', 'srw', 'raw', '3fr', 'erf', 'kdc', 'mos', 'mrw', 'rwl', 'sr2', 'srf', 'x3f'];
    public function __construct(private PairRepository $pairs, private PairResolver $resolver, private IRootFolder $root, private IUserSession $session, private IURLGenerator $urls) {}
    public function forEdited(array $ids): array {
        $user = $this->session->getUser();
        if ($user === null || $ids === []) { return []; }
        $folder = $this->root->getUserFolder($user->getUID());
        $map = [];
        foreach ($this->pairs->forEdited($user->getUID(), $ids) as $pair) {
            $original = $folder->getFirstNodeById((int)$pair['original_id']);
            if (!$original instanceof File || !$original->isReadable() || $original->getSize() <= 0
                || !$original->getStorage()->file_exists($original->getInternalPath())
                || !$this->resolver->isPairValid($original, (int)$pair['edited_id'], $user->getUID(), $pair)) { continue; }
            $extension = strtolower(pathinfo($original->getName(), PATHINFO_EXTENSION));
            $map[(int)$pair['edited_id']][] = ['id' => (int)$original->getId(), 'name' => $original->getName(),
                'extension' => strtoupper($extension), 'isRaw' => in_array($extension, self::RAW_EXTENSIONS, true),
                'size' => $original->getSize(),
                'url' => $this->urls->linkToRoute('photo_variants.original.download', ['editedId' => (int)$pair['edited_id'], 'originalId' => (int)$original->getId()])];
        }
        foreach ($map as &$items) { usort($items, fn ($a, $b) => ($b['isRaw'] <=> $a['isRaw']) ?: strcmp($a['name'], $b['name'])); } unset($items);
        return $map;
    }
    public function download(int $editedId, int $originalId): ?File {
        foreach ($this->forEdited([$editedId])[$editedId] ?? [] as $item) {
            if ($item['id'] === $originalId) { return $this->root->getUserFolder($this->session->getUser()->getUID())->getFirstNodeById($originalId); }
        }
        return null;
    }
}
