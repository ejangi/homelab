<?php
declare(strict_types=1);

// Run inside the existing Nextcloud container as www-data, passing USER MANIFEST.
require '/var/www/html/lib/base.php';

use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Service\PairResolver;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\IUserManager;
use OCP\IUserSession;
use OCP\Server;

[$script, $userId, $manifestPath] = $argv;
$user = Server::get(IUserManager::class)->get($userId);
if ($user === null) {
    throw new InvalidArgumentException('Unknown destination user');
}
$manifest = json_decode(file_get_contents($manifestPath), true, flags: JSON_THROW_ON_ERROR);
if (($manifest['version'] ?? null) !== 1 || count($manifest['pairs'] ?? []) !== 2) {
    throw new InvalidArgumentException('Expected the two visually verified sample pairs');
}
$root = Server::get(IRootFolder::class);
$source = $root->getUserFolder('admin')->get('Photos/Photo Variants Prototype');
$destination = $root->getUserFolder($userId);
foreach (['Photos', 'Photo Variants Prototype'] as $name) {
    $destination = $destination->nodeExists($name) ? $destination->get($name) : $destination->newFolder($name);
    if (!$destination instanceof Folder) {
        throw new RuntimeException('Destination must be a folder');
    }
}
$pairs = [];
foreach ($manifest['pairs'] as $pair) {
    $captureMilliseconds = $pair['source']['asset_date_ms'] ?? null;
    if (!is_int($captureMilliseconds) || $captureMilliseconds <= 0) {
        throw new InvalidArgumentException('A verified iCloud capture timestamp is required for each pair');
    }
    $takenAt = intdiv($captureMilliseconds, 1000);
    $folderName = $pair['folder'];
    if (str_contains($folderName, '/') || $folderName === '..') {
        throw new InvalidArgumentException('Expected a simple sample folder name');
    }
    $folder = $destination->nodeExists($folderName) ? $destination->get($folderName) : $destination->newFolder($folderName);
    $copies = [];
    foreach (['original', 'edited'] as $kind) {
        $sourceFile = $source->get($pair[$kind]);
        $expected = $pair[$kind . '_sha256'];
        if (!$sourceFile instanceof File || !hash_equals($expected, $sourceFile->hash('sha256'))) {
            throw new RuntimeException('Reviewed sample bytes do not match source');
        }
        $stem = str_starts_with($folderName, '01') ? 'Room-photo' : 'Worksheet';
        $name = $stem . '-' . $kind . '.' . pathinfo($pair[$kind], PATHINFO_EXTENSION);
        if ($folder->nodeExists($name)) {
            $file = $folder->get($name);
        } else {
            $stream = $sourceFile->fopen('r');
            try {
                $file = $folder->newFile($name, $stream);
            } finally {
                if (is_resource($stream)) {
                    fclose($stream);
                }
            }
        }
        if (!$file instanceof File || !hash_equals($expected, $file->hash('sha256')) || $file->getOwner()?->getUID() !== $userId) {
            throw new RuntimeException('Destination bytes/owner differ; existing files were not overwritten');
        }
        // Photos uses this indexed value; mtime is its fallback and is also used by mobile clients.
        if ($file->getMTime() !== $takenAt) {
            $file->touch($takenAt);
        }
        $metadataManager = Server::get(IFilesMetadataManager::class);
        $metadata = $metadataManager->getMetadata((int)$file->getId(), true);
        $metadata->setInt('photos-original_date_time', $takenAt, true);
        $metadataManager->saveMetadata($metadata);
        if (!hash_equals($expected, $file->hash('sha256'))) {
            throw new RuntimeException('Photo content changed while preserving dates');
        }
        $copies[$kind] = $file;
    }
    Server::get(PairRepository::class)->save($userId, (int)$copies['original']->getId(), (int)$copies['edited']->getId());
    $pairs[] = $copies;
}
$session = Server::get(IUserSession::class);
$session->setUser($user);
try {
    $resolver = Server::get(PairResolver::class);
    foreach ($pairs as $pair) {
        if (!$resolver->isSuperseded($pair['original']) || $resolver->isSuperseded($pair['edited'])) {
            throw new RuntimeException('Expected only the original to be superseded');
        }
        echo 'PASS ', $userId, ': ', $pair['original']->getName(), ' -> ', $pair['edited']->getName(), PHP_EOL;
    }
} finally {
    $session->setUser(null);
}
echo 'Two verified sample pairs provisioned. Passwords and login tokens were not changed.', PHP_EOL;
