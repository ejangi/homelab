<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

class Version000100Date20261115000000 extends SimpleMigrationStep {
    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        $schema = $schemaClosure();
        if ($schema->hasTable('photo_variants_pairs')) {
            return null;
        }
        $table = $schema->createTable('photo_variants_pairs');
        $table->addColumn('user_id', Types::STRING, ['length' => 64, 'notnull' => true]);
        $table->addColumn('original_id', Types::BIGINT, ['notnull' => true]);
        $table->addColumn('edited_id', Types::BIGINT, ['notnull' => true]);
        $table->setPrimaryKey(['user_id', 'original_id']);
        $table->addUniqueIndex(['user_id', 'edited_id'], 'pv_unique_edited');
        return $schema;
    }
}
