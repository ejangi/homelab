<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;

use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

class PairRepository {
    public function __construct(private IDBConnection $db) {
    }

    public function findEdited(string $userId, int $originalId): ?int {
        $q = $this->db->getQueryBuilder();
        $q->select('edited_id')->from('photo_variants_pairs')
            ->where($q->expr()->eq('user_id', $q->createNamedParameter($userId)))
            ->andWhere($q->expr()->eq('original_id', $q->createNamedParameter($originalId, IQueryBuilder::PARAM_INT)));
        $value = $q->executeQuery()->fetchOne();
        return $value === false ? null : (int)$value;
    }

    public function forUser(string $userId): array {
        $q = $this->db->getQueryBuilder();
        return $q->select('original_id', 'edited_id')->from('photo_variants_pairs')
            ->where($q->expr()->eq('user_id', $q->createNamedParameter($userId)))
            ->executeQuery()->fetchAllAssociative();
    }

    public function save(string $userId, int $originalId, int $editedId): void {
        $this->db->beginTransaction();
        try {
            $q = $this->db->getQueryBuilder();
            $q->delete('photo_variants_pairs')
                ->where($q->expr()->eq('user_id', $q->createNamedParameter($userId)))
                ->andWhere($q->expr()->eq('original_id', $q->createNamedParameter($originalId, IQueryBuilder::PARAM_INT)))
                ->executeStatement();
            $q = $this->db->getQueryBuilder();
            $q->insert('photo_variants_pairs')->values([
                'user_id' => $q->createNamedParameter($userId),
                'original_id' => $q->createNamedParameter($originalId, IQueryBuilder::PARAM_INT),
                'edited_id' => $q->createNamedParameter($editedId, IQueryBuilder::PARAM_INT),
            ])->executeStatement();
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
