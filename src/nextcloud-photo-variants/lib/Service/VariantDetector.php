<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Service;
use OCP\IDBConnection;
use OCP\Files\IRootFolder;
use OCP\Files\File;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\IPreview;
use OCP\IConfig;
use OCP\Lock\ILockingProvider;
use OCP\DB\QueryBuilder\IQueryBuilder;
class VariantDetector {
    public function __construct(private IDBConnection $db,private IRootFolder $root,private MobileScope $scope,
        private ReviewRepository $reviews,private PairRepository $pairs,private IPreview $previews,
        private VisualFingerprint $visual,private IFilesMetadataManager $metadata,private IConfig $config,
        private ILockingProvider $locks) {}
    public function status(string $user): array {
        $cached=json_decode($this->config->getAppValue('photo_variants','detector_'.substr(hash('sha256',$user),0,24),'{}'),true) ?: [];
        $rows=$this->reviews->fingerprints($user);
        return $cached+['indexed'=>count($rows),'unavailable'=>count(array_filter($rows,fn($r)=>$r['fingerprint']===''))];
    }
    public function run(string $user,int $limit=10,array $ids=[]): array {
        if ($this->scope->forUser($user)===[]) { return ['processed'=>0,'disabled'=>true]; }
        $key='photo_variants:detect:'.$user;
        try { $this->locks->acquireLock($key,ILockingProvider::LOCK_EXCLUSIVE); }
        catch (\OCP\Lock\LockedException $e) { return ['processed'=>0,'busy'=>true]; }
        try { return $this->scan($user,max(1,min(100,$limit)),$ids); }
        finally { $this->locks->releaseLock($key,ILockingProvider::LOCK_EXCLUSIVE); }
    }
    private function scan(string $user,int $limit,array $ids): array {
        $folder=$this->root->getUserFolder($user);$q=$this->db->getQueryBuilder();
        $q->select('f.fileid','f.etag')->from('filecache','f')
            ->innerJoin('f','mimetypes','m',$q->expr()->eq('m.id','f.mimetype'))
            ->leftJoin('f','photo_variants_fprints','p',$q->expr()->andX($q->expr()->eq('p.file_id','f.fileid'),
                $q->expr()->eq('p.user_id',$q->createNamedParameter($user))))
            ->where($q->expr()->eq('f.storage',$q->createNamedParameter((int)$folder->getStorage()->getCache()->getNumericStorageId(),IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->like('m.mimetype',$q->createNamedParameter('image/%')))
            ->andWhere($q->expr()->gt('f.size',$q->createNamedParameter(0,IQueryBuilder::PARAM_INT)))
            ->andWhere($q->expr()->orX($q->expr()->isNull('p.file_id'),$q->expr()->neq('p.etag','f.etag')));
        $paths=[];
        foreach($this->scope->forUser($user) as $path) {
            $paths[]=$q->expr()->like('f.path',$q->createNamedParameter($this->db->escapeLikeParameter('files/'.$path.'/').'%'));
        }
        $q->andWhere($q->expr()->orX(...$paths));
        if ($ids!==[]) { $q->andWhere($q->expr()->in('f.fileid',$q->createNamedParameter(array_map('intval',$ids),IQueryBuilder::PARAM_INT_ARRAY))); }
        // Incoming uploads first; the initial library fills in over bounded batches.
        $nodes=$q->orderBy('f.fileid','DESC')->setMaxResults($limit)->executeQuery()->fetchAllAssociative();
        $cache=$this->reviews->fingerprints($user);$associated=[];
        foreach($this->pairs->forUser($user) as $pair) {
            $associated[min($pair['original_id'],$pair['edited_id']).':'.max($pair['original_id'],$pair['edited_id'])]=true;
        }
        $processed=0;$failed=0;$start=microtime(true);
        foreach($nodes as $entry) {
            if ($processed>0 && microtime(true)-$start>20) { break; }
            $file=$folder->getFirstNodeById((int)$entry['fileid']);
            if (!$file instanceof File || $file->getOwner()?->getUID()!==$user || !$file->isReadable()) { continue; }
            $etag=$file->getEtag();$row=['file_id'=>(int)$file->getId(),'etag'=>$etag,'fingerprint'=>'','capture_time'=>0,'aspect'=>0,'updated_at'=>time()];
            try {
                $preview=$this->previews->getPreview($file,256,256,false,IPreview::MODE_FILL);
                $row=array_replace($row,$this->visual->image($preview->getContent()));
                $meta=$this->metadata->getMetadata($file->getId(),true);
                $row['capture_time']=$meta->hasKey('photos-original_date_time') ? $meta->getInt('photos-original_date_time') : $file->getMtime();
            } catch (\Throwable $e) { $failed++; }
            if ($file->getEtag()!==$etag) { continue; }
            $this->reviews->remember($user,$row);$processed++;
            if ($row['fingerprint']!=='') {
                $matches=[];
                foreach($cache as $other) {
                    if ($other['file_id']===$row['file_id'] || (int)$other['file_id']===$row['file_id'] || $other['fingerprint']==='') { continue; }
                    if (isset($associated[min($other['file_id'],$row['file_id']).':'.max($other['file_id'],$row['file_id'])])) { continue; }
                    $reason=VisualFingerprint::reason($row,$other);
                    if ($reason!==null) { $matches[]=['row'=>$other,'reason'=>$reason,'distance'=>VisualFingerprint::distance($row['fingerprint'],$other['fingerprint'])]; }
                }
                usort($matches,fn($a,$b)=>$a['distance']<=>$b['distance']);
                foreach(array_slice($matches,0,5) as $match) { $this->reviews->suggest($user,$row,$match['row'],$match['reason']); }
            }
            $cache[]=$row;
        }
        $result=['processed'=>$processed,'failed'=>$failed,'lastBatchAt'=>time(),'initialIndexComplete'=>$ids===[] && count($nodes)<$limit && $processed===count($nodes)];
        $this->config->setAppValue('photo_variants','detector_'.substr(hash('sha256',$user),0,24),json_encode($result));
        return $result;
    }
}
