<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Migration;
use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\DB\Types;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;
class Version000400Date20261117010000 extends SimpleMigrationStep {
    public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
        $schema = $schemaClosure();
        $t = $schema->createTable('photo_variants_fprints');
        $t->addColumn('user_id', Types::STRING, ['length'=>64]);
        $t->addColumn('file_id', Types::BIGINT);
        $t->addColumn('etag', Types::STRING, ['length'=>128]);
        $t->addColumn('fingerprint', Types::STRING, ['length'=>16, 'default'=>'']);
        $t->addColumn('capture_time', Types::BIGINT, ['default'=>0]);
        $t->addColumn('aspect', Types::FLOAT, ['default'=>0]);
        $t->addColumn('updated_at', Types::BIGINT);
        $t->setPrimaryKey(['user_id','file_id']);
        $t = $schema->createTable('photo_variants_reviews');
        $t->addColumn('user_id', Types::STRING, ['length'=>64]);
        foreach (['file_a','file_b'] as $c) { $t->addColumn($c, Types::BIGINT); }
        foreach (['etag_a','etag_b'] as $c) { $t->addColumn($c, Types::STRING, ['length'=>128]); }
        $t->addColumn('distance', Types::SMALLINT);
        $t->addColumn('reason', Types::STRING, ['length'=>128]);
        $t->addColumn('status', Types::STRING, ['length'=>16, 'default'=>'pending']);
        $t->addColumn('updated_at', Types::BIGINT);
        $t->setPrimaryKey(['user_id','file_a','file_b']);
        $t->addIndex(['user_id','status'], 'pv_review_status');
        return $schema;
    }
}
