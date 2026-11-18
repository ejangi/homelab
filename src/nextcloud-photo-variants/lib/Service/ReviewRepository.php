<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Service;
use OCP\IDBConnection;
use OCP\DB\QueryBuilder\IQueryBuilder;
class ReviewRepository {
    public function __construct(private IDBConnection $db) {}
    private function query(string $table, string $user) {
        $q=$this->db->getQueryBuilder();
        return $q->select('*')->from($table)->where($q->expr()->eq('user_id',$q->createNamedParameter($user)));
    }
    public function fingerprints(string $user): array { return $this->query('photo_variants_fprints',$user)->executeQuery()->fetchAllAssociative(); }
    public function remember(string $user, array $row): void {
        $q=$this->db->getQueryBuilder();
        $q->delete('photo_variants_fprints')->where($q->expr()->eq('user_id',$q->createNamedParameter($user)))
            ->andWhere($q->expr()->eq('file_id',$q->createNamedParameter($row['file_id'],IQueryBuilder::PARAM_INT)))->executeStatement();
        $q=$this->db->getQueryBuilder(); $values=['user_id'=>$q->createNamedParameter($user)];
        foreach ($row as $key=>$value) { $values[$key]=$q->createNamedParameter($value); }
        $q->insert('photo_variants_fprints')->values($values)->executeStatement();
    }
    public function find(string $user,int $a,int $b): ?array {
        $q=$this->query('photo_variants_reviews',$user);
        $row=$q->andWhere($q->expr()->eq('file_a',$q->createNamedParameter(min($a,$b),IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->eq('file_b',$q->createNamedParameter(max($a,$b),IQueryBuilder::PARAM_INT)))
            ->executeQuery()->fetchAssociative();
        return $row ?: null;
    }
    public function suggest(string $user,array $a,array $b,string $reason): void {
        if ($a['file_id']>$b['file_id']) { [$a,$b]=[$b,$a]; }
        $old=$this->find($user,(int)$a['file_id'],(int)$b['file_id']);
        if ($old && $old['etag_a']===$a['etag'] && $old['etag_b']===$b['etag']) { return; }
        $row=['etag_a'=>$a['etag'],'etag_b'=>$b['etag'],'distance'=>VisualFingerprint::distance($a['fingerprint'],$b['fingerprint']),
            'reason'=>$reason,'status'=>'pending','updated_at'=>time()];
        $q=$this->db->getQueryBuilder();
        if ($old) {
            $q->update('photo_variants_reviews');
            foreach($row as $key=>$value) { $q->set($key,$q->createNamedParameter($value)); }
            $this->wherePair($q,$user,(int)$a['file_id'],(int)$b['file_id']);
        } else {
            $row+=['user_id'=>$user,'file_a'=>$a['file_id'],'file_b'=>$b['file_id']];$values=[];
            foreach($row as $key=>$value) { $values[$key]=$q->createNamedParameter($value); }
            $q->insert('photo_variants_reviews')->values($values);
        }
        $q->executeStatement();
    }
    private function wherePair($q,string $user,int $a,int $b): void {
        $q->where($q->expr()->eq('user_id',$q->createNamedParameter($user)))
            ->andWhere($q->expr()->eq('file_a',$q->createNamedParameter(min($a,$b),IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->eq('file_b',$q->createNamedParameter(max($a,$b),IQueryBuilder::PARAM_INT)));
    }
    public function decide(string $user,int $a,int $b,string $status): void {
        $q=$this->db->getQueryBuilder();$q->update('photo_variants_reviews')->set('status',$q->createNamedParameter($status))
            ->set('updated_at',$q->createNamedParameter(time(),IQueryBuilder::PARAM_INT));
        $this->wherePair($q,$user,$a,$b);$q->executeStatement();
    }
    public function listing(string $user,string $status,int $offset): array {
        $q=$this->query('photo_variants_reviews',$user);
        return $q->andWhere($q->expr()->eq('status',$q->createNamedParameter($status)))->orderBy('distance')->addOrderBy('file_a')->addOrderBy('file_b')
            ->setFirstResult(max(0,$offset))->setMaxResults(25)->executeQuery()->fetchAllAssociative();
    }
}
