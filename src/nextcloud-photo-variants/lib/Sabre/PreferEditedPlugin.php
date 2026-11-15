<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Sabre;

use OCA\DAV\Connector\Sabre\File;
use OCA\PhotoVariants\Service\PairResolver;
use OCP\Files\NotFoundException;
use OCP\Files\NotPermittedException;
use Psr\Log\LoggerInterface;
use Sabre\DAV\INode;
use Sabre\DAV\PropFind;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;

class PreferEditedPlugin extends ServerPlugin {
    public const MARKER = '{http://nextcloud.org/ns}photo-variants-prefer-edited';
    public const HIDDEN = '{http://nextcloud.org/ns}hidden';

    public function __construct(private PairResolver $resolver, private LoggerInterface $logger) {
    }

    public function initialize(Server $server): void {
        // Lower priorities run first; leave normal Live Photo handling untouched.
        $server->on('propFind', $this->propFind(...), 50);
    }

    public function propFind(PropFind $properties, INode $node): void {
        if (!in_array(self::MARKER, $properties->getRequestedProperties(), true)) {
            return;
        }
        $properties->handle(self::MARKER, 'true');
        if (!$node instanceof File) {
            return;
        }
        try {
            if ($this->resolver->isSuperseded($node->getFileInfo())) {
                $properties->handle(self::HIDDEN, 'true');
            }
        } catch (NotFoundException|NotPermittedException $e) {
            // An unavailable counterpart must never make the original disappear.
            $this->logger->debug('Photo variant counterpart unavailable', ['app' => 'photo_variants']);
        }
    }
}
