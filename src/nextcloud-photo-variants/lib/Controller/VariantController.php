<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Controller;
use OCA\PhotoVariants\Service\StackService;
use OCA\PhotoVariants\Service\ReviewRepository;
use OCA\PhotoVariants\Service\VariantDetector;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\AppFramework\Http\FileDisplayResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IRequest;
use OCP\IUserSession;
use OCP\Lock\ILockingProvider;
use OCP\Util;
class VariantController extends Controller {
    public function __construct(IRequest $request,private IUserSession $session,private StackService $stacks,
        private ReviewRepository $reviews,private VariantDetector $detector,private ILockingProvider $locks) { parent::__construct('photo_variants',$request); }
    private function user(): string { return $this->session->getUser()->getUID(); }
    private function response(callable $callback): JSONResponse {
        try { $data=$callback();$r=new JSONResponse($data); }
        catch (\DomainException|\OCP\Lock\LockedException $e) { $r=new JSONResponse(['message'=>'The photos or stack changed. Refresh and try again.'],409); }
        catch (\InvalidArgumentException|\OCP\Files\NotFoundException $e) { $r=new JSONResponse(['message'=>$e instanceof \InvalidArgumentException ? $e->getMessage() : 'Photo unavailable'],404); }
        $r->addHeader('Cache-Control','private, no-store');return $r;
    }
    private function mutate(callable $callback): JSONResponse {
        return $this->response(function() use($callback) {
            $key='photo_variants:review:'.$this->user();$this->locks->acquireLock($key,ILockingProvider::LOCK_EXCLUSIVE);
            try { return $callback(); } finally { $this->locks->releaseLock($key,ILockingProvider::LOCK_EXCLUSIVE); }
        });
    }
    #[NoAdminRequired] #[NoCSRFRequired]
    public function page(): TemplateResponse {
        Util::addScript('photo_variants','review');Util::addStyle('photo_variants','variants');
        return new TemplateResponse('photo_variants','review');
    }
    #[NoAdminRequired] #[NoCSRFRequired]
    public function stack(int $fileId): JSONResponse { return $this->response(fn()=>$this->stacks->get($this->user(),$fileId)); }
    #[NoAdminRequired] #[NoCSRFRequired]
    public function suggestions(string $status='pending',int $offset=0): JSONResponse {
        return $this->response(function() use($status,$offset) {
            if (!in_array($status,['pending','rejected','skipped','confirmed'],true)) { throw new \InvalidArgumentException('Invalid review filter'); }
            $rows=$this->reviews->listing($this->user(),$status,$offset);$items=[];
            foreach($rows as $row) {
                try {
                    $a=$this->stacks->scoped($this->user(),(int)$row['file_a']);$b=$this->stacks->scoped($this->user(),(int)$row['file_b']);
                    if ($a->getEtag()!==$row['etag_a'] || $b->getEtag()!==$row['etag_b']) { continue; }
                    $left=$this->stacks->get($this->user(),$a->getId());$right=$this->stacks->get($this->user(),$b->getId());
                    if ($status==='pending' && in_array($b->getId(),array_column($left['members'],'id'),true)) { continue; }
                    $items[]=['a'=>$this->stacks->describe($this->user(),$a),'b'=>$this->stacks->describe($this->user(),$b),
                        'left'=>$left,'right'=>$right,'distance'=>(int)$row['distance'],'reason'=>$row['reason'],'status'=>$status];
                } catch (\InvalidArgumentException|\OCP\Files\NotFoundException $e) { continue; }
            }
            return ['items'=>$items,'nextOffset'=>$offset+count($rows),'hasMore'=>count($rows)===25,'detector'=>$this->detector->status($this->user())];
        });
    }
    #[NoAdminRequired]
    public function decide(int $a,int $b,string $etagA,string $etagB,string $action,int $preferredId=0,string $revisionA='',string $revisionB=''): JSONResponse {
        return $this->mutate(function() use($a,$b,$etagA,$etagB,$action,$preferredId,$revisionA,$revisionB) {
            $user=$this->user();$row=$this->reviews->find($user,$a,$b);
            if (!$row || $a!== (int)$row['file_a'] || $b!==(int)$row['file_b']) { throw new \InvalidArgumentException('Suggestion unavailable'); }
            if ($etagA!==$row['etag_a'] || $etagB!==$row['etag_b']
                || $this->stacks->scoped($user,$a)->getEtag()!==$etagA || $this->stacks->scoped($user,$b)->getEtag()!==$etagB) { throw new \DomainException(); }
            if (!in_array($action,['confirm','reject','skip','restore'],true)) { throw new \InvalidArgumentException('Invalid action'); }
            if (in_array($action,['reject','skip'],true) && $row['status']!=='pending') { throw new \DomainException(); }
            if ($action==='restore' && !in_array($row['status'],['rejected','skipped'],true)) { throw new \DomainException(); }
            if ($action==='restore' && $row['status']==='confirmed') { throw new \InvalidArgumentException('Unlink a confirmed variant through its stack'); }
            if ($action==='confirm') {
                if ($row['status']!=='pending') { throw new \DomainException(); }
                $left=$this->stacks->get($user,$a);$right=$this->stacks->get($user,$b);
                if ($left['revision']!==$revisionA || $right['revision']!==$revisionB) { throw new \DomainException(); }
                $ids=array_values(array_unique([...array_column($left['members'],'id'),...array_column($right['members'],'id')]));
                $this->stacks->replace($user,$ids,$preferredId);
            }
            $this->reviews->decide($user,$a,$b,match($action) {'confirm'=>'confirmed','reject'=>'rejected','skip'=>'skipped','restore'=>'pending'});
            return ['ok'=>true];
        });
    }
    #[NoAdminRequired]
    public function change(int $fileId,string $revision,string $action,int $preferredId,int $removeId=0): JSONResponse {
        return $this->mutate(function() use($fileId,$revision,$action,$preferredId,$removeId) {
            $user=$this->user();$stack=$this->stacks->get($user,$fileId);
            if ($stack['revision']!==$revision) { throw new \DomainException(); }
            $ids=array_column($stack['members'],'id');$removed=[];
            if ($action==='unlink') {
                if (!in_array($removeId,$ids,true) || $removeId===$preferredId || count($ids)<2) { throw new \InvalidArgumentException('Select a remaining preferred version before unlinking'); }
                $ids=array_values(array_diff($ids,[$removeId]));$removed=[$removeId];
            } elseif ($action!=='prefer') { throw new \InvalidArgumentException('Invalid action'); }
            $this->stacks->replace($user,$ids,$preferredId,$removed);
            return $this->stacks->get($user,$preferredId);
        });
    }
    #[NoAdminRequired] #[NoCSRFRequired]
    public function download(int $fileId): FileDisplayResponse|JSONResponse {
        try { $file=$this->stacks->file($this->user(),$fileId); }
        catch (\InvalidArgumentException|\OCP\Files\NotFoundException $e) { return new JSONResponse(['message'=>'Variant unavailable'],404); }
        $r=new FileDisplayResponse($file);$r->addHeader('Content-Type',$file->getMimetype());
        $r->addHeader('Content-Disposition',"attachment; filename=\"variant\"; filename*=UTF-8''".rawurlencode($file->getName()));
        $r->addHeader('Cache-Control','private, no-store');$r->addHeader('X-Content-Type-Options','nosniff');return $r;
    }
}
