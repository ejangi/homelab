<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;

use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\FilesMetadata\IFilesMetadataManager;

class SupersededIndex {
    public const KEY = 'photo-variants-superseded';

    public function __construct(
        private PairRepository $pairs,
        private PairResolver $resolver,
        private IRootFolder $root,
        private IFilesMetadataManager $metadata,
    ) {
    }

    /** Reconcile before searching, including changes made outside normal Files hooks. */
    public function synchronise(string $user, array $scopes): void {
        $folder = $this->root->getUserFolder($user);
        $this->resolver->clearCache();
        foreach ($this->pairs->forUser($user) as $pair) {
            $original = $folder->getFirstNodeById((int)$pair['original_id']);
            if (!$original instanceof File || $original->getOwner()?->getUID() !== $user) {
                continue;
            }
            $path = ltrim((string)$folder->getRelativePath($original->getPath()), '/');
            $inScope = array_filter($scopes, fn (string $scope): bool => MobileScope::contains($scope, $path)) !== [];
            $superseded = $inScope && $this->resolver->isSupersededForUser($original, $user);
            $metadata = $this->metadata->getMetadata((int)$original->getId(), true);
            // Persist false as well: removing a metadata key does not clear its SQL index.
            $metadata->setInt(self::KEY, $superseded ? 1 : 0, true);
            $this->metadata->saveMetadata($metadata);
        }
    }
}
