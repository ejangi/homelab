<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Migration;

use Closure;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\FilesMetadata\Model\IMetadataValueWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

class Version000201Date20261116000001 extends SimpleMigrationStep {
    public function __construct(private IFilesMetadataManager $metadata) {
    }

    public function postSchemaChange(IOutput $output, Closure $schemaClosure, array $options): void {
        // Numeric 0/1 avoids false-boolean SQL parameter casting in the DAV search backend.
        $this->metadata->initMetadata(SupersededIndex::KEY, IMetadataValueWrapper::TYPE_INT, true, IMetadataValueWrapper::EDIT_FORBIDDEN);
    }
}
