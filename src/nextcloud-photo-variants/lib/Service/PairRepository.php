<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;
class PairRepository {
    public function __construct(private IDBConnection $db) {}
    /** Replace the whole connected stack atomically with a star around its cover. */
    public function replaceStack(string $user, array $ids, int $preferred, array $evidence, array $removed = []): void {
        $this->db->beginTransaction();
        try {
            $q=$this->db->getQueryBuilder();
            $affected=array_values(array_unique([...$ids,...$removed]));
            $q->delete('photo_variants_pairs')->where($q->expr()->eq('user_id',$q->createNamedParameter($user)))
                ->andWhere($q->expr()->orX(
                    $q->expr()->in('original_id',$q->createNamedParameter($affected,IQueryBuilder::PARAM_INT_ARRAY)),
                    $q->expr()->in('edited_id',$q->createNamedParameter($affected,IQueryBuilder::PARAM_INT_ARRAY))))->executeStatement();
            foreach($ids as $id) {
                if ($id===$preferred) { continue; }
                $q=$this->db->getQueryBuilder();
                $row=['user_id'=>$user,'original_id'=>$id,'edited_id'=>$preferred,'is_valid'=>1,'evidence'=>'user-confirmed',
                    'original_etag'=>$evidence[$id]['etag'],'edited_etag'=>$evidence[$preferred]['etag'],
                    'original_sha256'=>$evidence[$id]['sha256'],'edited_sha256'=>$evidence[$preferred]['sha256']];
                $values=[];foreach($row as $key=>$value) { $values[$key]=$q->createNamedParameter($value); }
                $q->insert('photo_variants_pairs')->values($values)->executeStatement();
            }
            $this->db->commit();
        } catch (\Throwable $e) { $this->db->rollBack();throw $e; }
    }
    public function findEdited(string $userId, int $originalId): ?int {
        $rows = $this->forOriginals($userId, [$originalId]);
        return $rows === [] ? null : (int)$rows[0]['edited_id'];
    }
    public function forUser(string $userId): array { return $this->select($userId); }
    private function select(string $userId, ?array $originalIds = null, ?array $editedIds = null): array {
        $q = $this->db->getQueryBuilder();
        $q->select('*')->from('photo_variants_pairs')->where($q->expr()->eq('user_id', $q->createNamedParameter($userId)));
        if ($originalIds !== null) { $q->andWhere($q->expr()->in('original_id', $q->createNamedParameter($originalIds, IQueryBuilder::PARAM_INT_ARRAY))); }
        if ($editedIds !== null) { $q->andWhere($q->expr()->in('edited_id', $q->createNamedParameter($editedIds, IQueryBuilder::PARAM_INT_ARRAY))); }
        return $q->orderBy('original_id')->addOrderBy('edited_id')->executeQuery()->fetchAllAssociative();
    }
    public function forOriginals(string $user, array $ids): array { return $ids === [] ? [] : $this->select($user, $ids); }
    public function forEdited(string $user, array $ids): array { return $ids === [] ? [] : $this->select($user, null, $ids); }
    public function affected(array $ids): array {
        if ($ids === []) { return []; }
        $q = $this->db->getQueryBuilder();
        return $q->select('*')->from('photo_variants_pairs')->where($q->expr()->orX(
            $q->expr()->in('original_id', $q->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY)),
            $q->expr()->in('edited_id', $q->createNamedParameter($ids, IQueryBuilder::PARAM_INT_ARRAY))
        ))->executeQuery()->fetchAllAssociative();
    }
    public function users(): array {
        $q = $this->db->getQueryBuilder();
        return $q->selectDistinct('user_id')->from('photo_variants_pairs')->executeQuery()->fetchFirstColumn();
    }
    public function markValid(string $user, int $original, int $edited, bool $valid): void {
        $q = $this->db->getQueryBuilder();
        $q->update('photo_variants_pairs')->set('is_valid', $q->createNamedParameter($valid ? 1 : 0, IQueryBuilder::PARAM_INT))
            ->where($q->expr()->eq('user_id', $q->createNamedParameter($user)))
            ->andWhere($q->expr()->eq('original_id', $q->createNamedParameter($original, IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->eq('edited_id', $q->createNamedParameter($edited, IQueryBuilder::PARAM_INT)))
            ->executeStatement();
    }
    public function updateEtags(string $user, int $original, int $edited, string $originalEtag, string $editedEtag): void {
        $q = $this->db->getQueryBuilder();
        $q->update('photo_variants_pairs')->set('original_etag', $q->createNamedParameter($originalEtag))->set('edited_etag', $q->createNamedParameter($editedEtag))
            ->where($q->expr()->eq('user_id', $q->createNamedParameter($user)))
            ->andWhere($q->expr()->eq('original_id', $q->createNamedParameter($original, IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->eq('edited_id', $q->createNamedParameter($edited, IQueryBuilder::PARAM_INT)))->executeStatement();
    }
    public function save(string $userId, int $originalId, int $editedId, array $evidence = []): void {
        $this->db->beginTransaction();
        try {
            $q = $this->db->getQueryBuilder();
            $q->delete('photo_variants_pairs')->where($q->expr()->eq('user_id', $q->createNamedParameter($userId)))
                ->andWhere($q->expr()->eq('original_id', $q->createNamedParameter($originalId, IQueryBuilder::PARAM_INT)))
                ->andWhere($q->expr()->eq('edited_id', $q->createNamedParameter($editedId, IQueryBuilder::PARAM_INT)))->executeStatement();
            $q = $this->db->getQueryBuilder();
            $values = ['user_id' => $q->createNamedParameter($userId), 'original_id' => $q->createNamedParameter($originalId, IQueryBuilder::PARAM_INT), 'edited_id' => $q->createNamedParameter($editedId, IQueryBuilder::PARAM_INT)];
            foreach (['source_asset', 'source_master', 'evidence', 'original_sha256', 'edited_sha256', 'original_etag', 'edited_etag'] as $key) {
                $values[$key] = $q->createNamedParameter((string)($evidence[$key] ?? ''));
            }
            $q->insert('photo_variants_pairs')->values($values)->executeStatement();
            $this->db->commit();
        } catch (\Throwable $e) { $this->db->rollBack(); throw $e; }
    }
}
