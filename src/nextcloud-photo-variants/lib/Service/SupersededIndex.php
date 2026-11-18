<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\IConfig;
class SupersededIndex {
    public const KEY = 'photo-variants-superseded';
    public function __construct(private PairRepository $pairs, private PairResolver $resolver, private IRootFolder $root, private IFilesMetadataManager $metadata, private IConfig $config) {}
    /** Requests only reconcile when policy changed; file events maintain ordinary edits. */
    public function ensureCurrent(string $user, array $scopes): void {
        $key = 'scope_index_' . substr(hash('sha256', $user), 0, 24);
        $hash = hash('sha256', json_encode($scopes));
        if ($this->config->getAppValue('photo_variants', $key, '') !== $hash) { $this->synchronise($user, $scopes); }
    }
    public function synchronise(string $user, array $scopes, ?array $ids = null): void {
        $folder = $this->root->getUserFolder($user);
        $this->resolver->clearCache();
        $groups = [];
        foreach ($ids === null ? $this->pairs->forUser($user) : $this->pairs->forOriginals($user, $ids) as $pair) {
            $groups[(int)$pair['original_id']][] = $pair;
        }
        foreach ($groups as $originalId => $pairs) {
            $original = $folder->getFirstNodeById($originalId);
            $valid = false;
            foreach ($pairs as $pair) {
                $edited = $folder->getFirstNodeById((int)$pair['edited_id']);
                $oldEtags = [$pair['original_etag'], $pair['edited_etag']];
                $evidenceValid = true;
                foreach (['original' => $original, 'edited' => $edited] as $kind => $node) {
                    if ($node instanceof File && ($pair[$kind . '_etag'] ?? '') !== '' && $node->getEtag() !== $pair[$kind . '_etag']) {
                        $expected = $pair[$kind . '_sha256'] ?? '';
                        if ($expected !== '' && hash_equals($expected, (string)$node->hash('sha256'))) { $pair[$kind . '_etag'] = $node->getEtag(); }
                        else { $evidenceValid = false; }
                    }
                }
                if ($evidenceValid && $original instanceof File && $edited instanceof File && $oldEtags !== [$pair['original_etag'], $pair['edited_etag']]) {
                    $this->pairs->updateEtags($user, $originalId, (int)$pair['edited_id'], $pair['original_etag'], $pair['edited_etag']);
                }
                $pairValid = $evidenceValid && $original instanceof File && $this->resolver->isPairValid($original, (int)$pair['edited_id'], $user, $pair);
                if ((int)$pair['is_valid'] !== (int)$pairValid) { $this->pairs->markValid($user, $originalId, (int)$pair['edited_id'], $pairValid); }
                $valid = $valid || $pairValid;
            }
            if (!$original instanceof File || $original->getOwner()?->getUID() !== $user) { continue; }
            $path = ltrim((string)$folder->getRelativePath($original->getPath()), '/');
            $inScope = array_filter($scopes, fn ($scope) => MobileScope::contains($scope, $path)) !== [];
            $flag = $inScope && $valid ? 1 : 0;
            $metadata = $this->metadata->getMetadata($originalId, true);
            if (!$metadata->hasKey(self::KEY) || $metadata->getInt(self::KEY) !== $flag) {
                $metadata->setInt(self::KEY, $flag, true);
                $this->metadata->saveMetadata($metadata);
            }
        }
        if ($ids === null) {
            $this->config->setAppValue('photo_variants', 'scope_index_' . substr(hash('sha256', $user), 0, 24), hash('sha256', json_encode($scopes)));
        }
    }
}
