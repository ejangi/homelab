<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Service;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IURLGenerator;
use OCP\IPreview;
use OCP\FilesMetadata\IFilesMetadataManager;
class StackService {
    public function __construct(private PairRepository $pairs,private PairResolver $resolver,private IRootFolder $root,
        private MobileScope $scope,private IURLGenerator $urls,private SupersededIndex $index,private IFilesMetadataManager $metadata,private IPreview $previews) {}
    private function canPrefer(File $file): bool {
        return in_array($file->getMimetype(),PairResolver::EDITED_MIMES,true)
            && (str_starts_with($file->getMimetype(),'video/') || $this->previews->isAvailable($file));
    }
    public function file(string $user,int $id): File {
        $folder=$this->root->getUserFolder($user);$file=$folder->getFirstNodeById($id);
        if (!$file instanceof File || !$file->isReadable() || $file->getOwner()?->getUID()!==$user
            || $file->getSize()<=0 || (!str_starts_with($file->getMimetype(),'image/') && !str_starts_with($file->getMimetype(),'video/'))) {
            throw new \InvalidArgumentException('Variant unavailable');
        }
        return $file;
    }
    public function scoped(string $user,int $id): File {
        $file=$this->file($user,$id);$path=ltrim((string)$this->root->getUserFolder($user)->getRelativePath($file->getPath()),'/');
        if (!array_filter($this->scope->forUser($user),fn($scope)=>MobileScope::contains($scope,$path))) {
            throw new \InvalidArgumentException('Variant is outside the permitted photo folders');
        }
        if ($file->getStorage()->getId()!==$this->root->getUserFolder($user)->getStorage()->getId()) {
            throw new \InvalidArgumentException('External and shared mounts are not supported');
        }
        return $file;
    }
    public function describe(string $user,File $file): array {
        $extension=strtolower(pathinfo($file->getName(),PATHINFO_EXTENSION));
        $meta=$this->metadata->getMetadata($file->getId(),true);
        $size=$meta->hasKey('photos-size') ? $meta->getArray('photos-size') : [];
        return ['id'=>$file->getId(),'name'=>$file->getName(),'path'=>$this->root->getUserFolder($user)->getRelativePath($file->getPath()),
            'etag'=>$file->getEtag(),'size'=>$file->getSize(),'format'=>strtoupper($extension),'mime'=>$file->getMimetype(),
            'width'=>(int)($size['width'] ?? 0),'height'=>(int)($size['height'] ?? 0),
            'isRaw'=>in_array($extension,OriginalsService::RAW_EXTENSIONS,true),
            'canPrefer'=>$this->canPrefer($file),
            'captureTime'=>$meta->hasKey('photos-original_date_time') ? $meta->getInt('photos-original_date_time') : $file->getMtime(),
            'preview'=>$this->urls->linkToRoute('core.Preview.getPreviewByFileId',['fileId'=>$file->getId(),'x'=>1600,'y'=>1600,'a'=>1,'v'=>$file->getEtag()]),
            'download'=>$this->urls->linkToRoute('photo_variants.variant.download',['fileId'=>$file->getId()])];
    }
    public function get(string $user,int $id): array {
        $this->file($user,$id);$ids=[$id=>true];$edges=[];$all=$this->pairs->forUser($user);
        do {
            $changed=false;
            foreach($all as $pair) {
                $a=(int)$pair['original_id'];$b=(int)$pair['edited_id'];
                if (!isset($ids[$a]) && !isset($ids[$b])) { continue; }
                try { $valid=$this->resolver->isPairValid($this->file($user,$a),$b,$user,$pair); }
                catch (\InvalidArgumentException $e) { $valid=false; }
                if (!$valid) { continue; }
                $edges[$a.':'.$b]=$pair;
                if (!isset($ids[$a]) || !isset($ids[$b])) { $ids[$a]=$ids[$b]=true;$changed=true; }
            }
            if (count($ids)>100) { throw new \RuntimeException('Stack is too large to edit'); }
        } while($changed);
        $members=[];$nonPreferred=[];
        foreach($edges as $pair) { $nonPreferred[(int)$pair['original_id']]=true; }
        $preferred=$id;
        $memberIds=array_keys($ids);sort($memberIds);
        foreach($memberIds as $memberId) {
            $members[]=$this->describe($user,$this->file($user,$memberId));
            if (!isset($nonPreferred[$memberId])) { $preferred=$memberId; }
        }
        $revision=hash('sha256',json_encode([$members,array_values($edges)]));
        return ['members'=>$members,'preferredId'=>$preferred,'revision'=>$revision];
    }
    /** Called only with a per-user mutation lock and freshly checked revisions. */
    public function replace(string $user,array $ids,int $preferred,array $removed=[]): void {
        $ids=array_values(array_unique(array_map('intval',$ids)));sort($ids);
        if (count($ids)>100) { throw new \InvalidArgumentException('A stack can contain at most 100 variants'); }
        if (!in_array($preferred,$ids,true)) { throw new \InvalidArgumentException('Select a preferred member'); }
        $evidence=[];
        foreach($ids as $id) {
            $file=$this->scoped($user,$id);$etag=$file->getEtag();
            $sha=$file->hash('sha256');
            if (!is_string($sha) || $file->getEtag()!==$etag) { throw new \RuntimeException('A file changed; refresh before confirming'); }
            if ($id===$preferred && !$this->canPrefer($file)) {
                throw new \InvalidArgumentException('Choose a gallery-compatible preferred format');
            }
            $evidence[$id]=['etag'=>$etag,'sha256'=>$sha];
        }
        $this->pairs->replaceStack($user,$ids,$preferred,$evidence,$removed);
        // Unlinked files and a former cover must regain timeline visibility.
        foreach(array_unique([...$ids,...$removed]) as $id) {
            $meta=$this->metadata->getMetadata($id,true);$meta->setInt(SupersededIndex::KEY,0,true);$this->metadata->saveMetadata($meta);
        }
        $this->resolver->clearCache();
        $this->index->synchronise($user,$this->scope->forUser($user),$ids);
    }
}
