<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Migration;
use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;
class Version000300Date20261116010000 extends SimpleMigrationStep {
    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        $schema = $schemaClosure();
        $table = $schema->getTable('photo_variants_pairs');
        $table->dropPrimaryKey();
        if ($table->hasIndex('pv_unique_edited')) { $table->dropIndex('pv_unique_edited'); }
        $table->setPrimaryKey(['user_id', 'original_id', 'edited_id']);
        $table->addIndex(['user_id', 'edited_id'], 'pv_edited');
        $table->addIndex(['edited_id'], 'pv_edited_file');
        $table->addIndex(['original_id'], 'pv_original_file');
        $table->addColumn('is_valid', Types::SMALLINT, ['default' => 0, 'notnull' => true]);
        foreach (['source_asset', 'source_master', 'evidence', 'original_etag', 'edited_etag'] as $column) {
            $table->addColumn($column, Types::STRING, ['length' => 128, 'default' => null, 'notnull' => false]);
        }
        foreach (['original_sha256', 'edited_sha256'] as $column) {
            $table->addColumn($column, Types::STRING, ['length' => 64, 'default' => null, 'notnull' => false]);
        }
        return $schema;
    }
}
