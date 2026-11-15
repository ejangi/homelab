<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;

use OCP\IConfig;

class MobileScope {
    public function __construct(private IConfig $config) {
    }

    /** @return array<string, list<string>> */
    public function all(): array {
        $value = json_decode($this->config->getAppValue('photo_variants', 'ios_media_scopes', '{}'), true);
        if (!is_array($value)) {
            return [];
        }
        $scopes = [];
        foreach ($value as $user => $paths) {
            if (!is_string($user) || !is_array($paths)) {
                continue;
            }
            foreach ($paths as $path) {
                if (is_string($path) && self::normalise($path) !== null) {
                    $scopes[$user][] = self::normalise($path);
                }
            }
        }
        return $scopes;
    }

    public function forUser(string $user): array {
        return $this->all()[$user] ?? [];
    }

    public static function normalise(string $path): ?string {
        $path = trim($path, '/');
        if ($path === '' || str_contains($path, "\0") || str_contains($path, '\\')) {
            return null;
        }
        foreach (explode('/', $path) as $part) {
            if ($part === '' || $part === '.' || $part === '..') {
                return null;
            }
        }
        return $path;
    }

    public static function contains(string $root, string $path): bool {
        return $path === $root || str_starts_with($path, $root . '/');
    }
}
