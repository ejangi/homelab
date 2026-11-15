<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Migration;

use Closure;
use OCA\PhotoVariants\Listener\PreserveCaptureDate;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\FilesMetadata\Model\IMetadataValueWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

class Version000203Date20261116000003 extends SimpleMigrationStep {
    public function __construct(private IFilesMetadataManager $metadata) {
    }

    public function postSchemaChange(IOutput $output, Closure $schemaClosure, array $options): void {
        $this->metadata->initMetadata(PreserveCaptureDate::KEY, IMetadataValueWrapper::TYPE_INT, false, IMetadataValueWrapper::EDIT_FORBIDDEN);
    }
}
