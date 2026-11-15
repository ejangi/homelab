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
    public const EDITED_MIMES = ['image/png', 'image/jpeg', 'image/heic', 'image/webp'];
    private array $resolved = [];

    public function __construct(
        private PairRepository $pairs,
        private IRootFolder $root,
        private IUserSession $session,
        private IPreview $previews,
    ) {
    }

    public function isSuperseded(FileInfo $original): bool {
        $user = $this->session->getUser();
        return $user !== null && $this->isSupersededForUser($original, $user->getUID());
    }

    public function clearCache(): void {
        $this->resolved = [];
    }

    public function isSupersededForUser(FileInfo $original, string $userId): bool {
        if ($original->getOwner()?->getUID() !== $userId) {
            return false;
        }
        $key = $userId . ':' . $original->getId();
        if (array_key_exists($key, $this->resolved)) {
            return $this->resolved[$key];
        }
        $this->resolved[$key] = false;
        $editedId = $this->pairs->findEdited($userId, (int)$original->getId());
        if ($editedId === null || $editedId === (int)$original->getId()) {
            return false;
        }
        foreach ($this->root->getUserFolder($userId)->getById($editedId) as $edited) {
            if ($edited instanceof File && $edited->isReadable() && $edited->getSize() > 0
                && in_array($edited->getMimetype(), self::EDITED_MIMES, true)
                && $this->previews->isAvailable($edited)
                && $edited->getOwner()?->getUID() === $userId
                && $edited->getParentId() === $original->getParentId()) {
                return $this->resolved[$key] = true;
            }
        }
        return false;
    }
}
