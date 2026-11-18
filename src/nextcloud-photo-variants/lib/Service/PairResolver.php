<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OCP\Files\File;
use OCP\Files\FileInfo;
use OCP\Files\IRootFolder;
use OCP\IUserSession;
use OCP\IPreview;
class PairResolver {
    public const EDITED_MIMES = ['image/png', 'image/jpeg', 'image/heic', 'image/heif', 'image/webp', 'image/avif', 'video/mp4', 'video/quicktime', 'video/webm'];
    private array $resolved = [];
    private array $maps = [];
    public function __construct(private PairRepository $pairs, private IRootFolder $root, private IUserSession $session, private IPreview $previews, private MobileScope $scope) {}
    public function isSuperseded(FileInfo $original): bool {
        $user = $this->session->getUser();
        return $user !== null && $this->isSupersededForUser($original, $user->getUID());
    }
    public function clearCache(): void { $this->resolved = []; $this->maps = []; }
    public function isPairValid(FileInfo $original, int $editedId, string $user, array $evidence = []): bool {
        if ($original->getOwner()?->getUID() !== $user || !$original->isReadable()) { return false; }
        $edited = $this->root->getUserFolder($user)->getFirstNodeById($editedId);
        if (($evidence['original_etag'] ?? '') !== '' && $original->getEtag() !== $evidence['original_etag']) { return false; }
        if (($evidence['edited_etag'] ?? '') !== '' && $edited?->getEtag() !== $evidence['edited_etag']) { return false; }
        return $edited instanceof File && $edited->isReadable() && $edited->getSize() > 0
            && $edited->getStorage()->file_exists($edited->getInternalPath())
            && in_array($edited->getMimetype(), self::EDITED_MIMES, true)
            && (str_starts_with($edited->getMimetype(), 'video/') || $this->previews->isAvailable($edited))
            && $edited->getOwner()?->getUID() === $user
            && ($edited->getParentId() === $original->getParentId()
                || (($evidence['evidence'] ?? '') === 'user-confirmed' && $this->withinScope($user,$original) && $this->withinScope($user,$edited)));
    }
    private function withinScope(string $user,FileInfo $file): bool {
        $folder=$this->root->getUserFolder($user);
        $path=ltrim((string)$folder->getRelativePath($file->getPath()),'/');
        return array_filter($this->scope->forUser($user),fn($scope)=>MobileScope::contains($scope,$path))!==[];
    }
    public function isSupersededForUser(FileInfo $original, string $user): bool {
        $key = $user . ':' . $original->getId();
        if (array_key_exists($key, $this->resolved)) { return $this->resolved[$key]; }
        if (!isset($this->maps[$user])) {
            $this->maps[$user] = [];
            foreach ($this->pairs->forUser($user) as $pair) { $this->maps[$user][(int)$pair['original_id']][] = $pair; }
        }
        foreach ($this->maps[$user][(int)$original->getId()] ?? [] as $pair) {
            if ($this->isPairValid($original, (int)$pair['edited_id'], $user, $pair)) { return $this->resolved[$key] = true; }
        }
        return $this->resolved[$key] = false;
    }
}
