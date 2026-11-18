<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OCA\PhotoVariants\Listener\PreserveCaptureDate;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\FilesMetadata\IFilesMetadataManager;
use OCP\IDBConnection;
use OCP\DB\QueryBuilder\IQueryBuilder;
class CaptureDates {
    public function __construct(private IDBConnection $db,private IRootFolder $root,private MobileScope $scope,private IFilesMetadataManager $metadata) {}
    public function repair(File $file,bool $apply=true): array {
        $user=$file->getOwner()?->getUID();
        if ($user===null || (!str_starts_with($file->getMimetype(),'image/') && !str_starts_with($file->getMimetype(),'video/'))) { return ['method'=>'ineligible']; }
        $folder=$this->root->getUserFolder($user);
        $path=ltrim((string)$folder->getRelativePath($file->getPath()),'/');
        if ($file->getStorage()->getId()!==$folder->getStorage()->getId() || !array_filter($this->scope->forUser($user),fn($s)=>MobileScope::contains($s,$path))) { return ['method'=>'out-of-scope']; }
        $meta=$this->metadata->getMetadata($file->getId(),true);
        $before=$meta->hasKey('photos-original_date_time') ? $meta->getInt('photos-original_date_time') : null;
        $timestamp=null;$method='exif-or-no-trusted-date';$verified=false;
        if ($meta->hasKey(PreserveCaptureDate::KEY)) {
            $timestamp=$meta->getInt(PreserveCaptureDate::KEY);$method='preserved';
        } elseif ($file->getCreationTime()>0 && $file->getUploadTime()>0) {
            // Only size-collision candidates with a preserved import date are
            // hashed. Never scan/hash the complete imported library per upload.
            $q=$this->db->getQueryBuilder();
            $rows=$q->select('fileid')->from('filecache')->where($q->expr()->eq('storage',$q->createNamedParameter((int)$folder->getStorage()->getCache()->getNumericStorageId(),IQueryBuilder::PARAM_INT)))
                ->andWhere($q->expr()->eq('size',$q->createNamedParameter($file->getSize(),IQueryBuilder::PARAM_INT)))
                ->andWhere($q->expr()->neq('fileid',$q->createNamedParameter($file->getId(),IQueryBuilder::PARAM_INT)))
                ->orderBy('fileid')->setMaxResults(101)->executeQuery()->fetchAllAssociative();
            $dates=[];$sha=null;$etag=$file->getEtag();
            // Refuse ambiguous/high-collision size sets; creation time remains available.
            if (count($rows)<=100) foreach($rows as $row) {
                $source=$folder->getFirstNodeById((int)$row['fileid']);
                if (!$source instanceof File || !$source->isReadable() || $source->getOwner()?->getUID()!==$user) { continue; }
                $sourcePath=ltrim((string)$folder->getRelativePath($source->getPath()),'/');
                if (!array_filter($this->scope->forUser($user),fn($s)=>MobileScope::contains($s,$sourcePath))) { continue; }
                $sourceMeta=$this->metadata->getMetadata($source->getId(),true);
                if (!$sourceMeta->hasKey(PreserveCaptureDate::KEY)) { continue; }
                $sourceEtag=$source->getEtag();$sha ??= $file->hash('sha256');$sourceSha=$source->hash('sha256');
                if ($etag!==$file->getEtag() || $sourceEtag!==$source->getEtag()) { throw new \RuntimeException('Photo changed during date verification'); }
                if (is_string($sha) && is_string($sourceSha) && hash_equals($sha,$sourceSha)) { $dates[$sourceMeta->getInt(PreserveCaptureDate::KEY)]=true; }
            }
            if (count($dates)===1) { $timestamp=(int)array_key_first($dates);$method='verified-import';$verified=true; }
            if ($timestamp===null) {
                $exif=$meta->hasKey('photos-exif') ? $meta->getArray('photos-exif') : [];
                $timestamp=CaptureDatePolicy::creationFallback($file->getCreationTime(),$file->getUploadTime(),$exif);
                if ($timestamp!==null) { $method='phone-creation'; }
            }
        }
        $changed=$timestamp!==null && ($before!==$timestamp || $file->getMtime()!==$timestamp);
        if ($apply && $timestamp!==null && ($changed || $verified)) {
            if ($verified) { $meta->setInt(PreserveCaptureDate::KEY,$timestamp); }
            $meta->setInt('photos-original_date_time',$timestamp,true);$this->metadata->saveMetadata($meta);
            // Align the filesystem fallback too, preserving the image bytes and
            // allowing Memories' ordinary fallback/indexer to retain the date.
            if ($file->getMtime()!==$timestamp) { $file->touch($timestamp); }
            $this->metadata->refreshMetadata($file,IFilesMetadataManager::PROCESS_LIVE);
            $q=$this->db->getQueryBuilder();$q->update('photo_variants_fprints')->set('capture_time',$q->createNamedParameter($timestamp,IQueryBuilder::PARAM_INT))
                ->where($q->expr()->eq('user_id',$q->createNamedParameter($user)))->andWhere($q->expr()->eq('file_id',$q->createNamedParameter($file->getId(),IQueryBuilder::PARAM_INT)))->executeStatement();
        }
        return ['method'=>$method,'changed'=>$changed,'before'=>$before,'capture'=>$timestamp];
    }
}
