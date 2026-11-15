<?php
declare(strict_types=1);
// Long-running, restartable import of completed downloads through Nextcloud's Files API.
require '/var/www/html/lib/base.php';
use OCP\Server;
use OCP\Files\File;
use OCP\Files\Folder;

umask(0077);
$stopRequested=false;
if(function_exists('pcntl_async_signals')){
    pcntl_async_signals(true);
    pcntl_signal(SIGTERM,static function()use(&$stopRequested):void{$stopRequested=true;});
    pcntl_signal(SIGINT,static function()use(&$stopRequested):void{$stopRequested=true;});
}
register_shutdown_function(static function():void{Server::get(OCP\Lock\ILockingProvider::class)->releaseAll();});
$state='/archive/state';
$lock=fopen($state.'/import.lock','c');
if(!flock($lock,LOCK_EX|LOCK_NB))throw new RuntimeException('Another importer is running');
$user=getenv('ICLOUD_IMPORT_USER')?:'ejangi';
$session=Server::get(OCP\IUserSession::class);
$account=Server::get(OCP\IUserManager::class)->get($user);
if($account===null)throw new RuntimeException('Unknown import user');
$session->setUser($account);
OC_Util::setupFS($user);
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder($user);
function folder(Folder $parent,string $path): Folder {
    foreach(explode('/',$path) as $part){
        if($part===''||$part==='.'||$part==='..')throw new RuntimeException('Unsafe directory');
        $parent=$parent->nodeExists($part)?$parent->get($part):$parent->newFolder($part);
        if(!$parent instanceof Folder)throw new RuntimeException('Destination is not a folder');
    }
    return $parent;
}
// Memories 11 uses its own date index and otherwise prefers embedded EXIF.
// Apply iCloud's capture timestamp to this imported file's index, without
// changing its original bytes. Retain the indexed capture timezone if known.
function memoriesDate(File $file,int $epoch):bool {
    $db=Server::get(OCP\IDBConnection::class);$q=$db->getQueryBuilder();
    $row=$q->select('epoch','exif')->from('memories')->where($q->expr()->eq('fileid',$q->createNamedParameter($file->getId(),OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)))->executeQuery()->fetchAssociative();
    if(!$row)return false; // Live Photo motion resources can have no timeline row.
    if((int)$row['epoch']===$epoch)return true;
    $exif=json_decode($row['exif'],true,flags:JSON_THROW_ON_ERROR);
    $timezone=new DateTimeZone(getenv('TZ')?:'Australia/Brisbane');
    if(isset($exif['OffsetTimeOriginal'])||isset($exif['OffsetTime'])||isset($exif['LocationTZID'])){
        $timezone=Server::get(OCA\Memories\Exif::class)->getDateTaken($file,$exif)->getTimezone();
    }
    $date=(new DateTimeImmutable('@'.$epoch))->setTimezone($timezone);
    $local=$date->format('Y-m-d H:i:s');
    $day=(int)floor((new DateTimeImmutable($local,new DateTimeZone('UTC')))->getTimestamp()/86400);
    $exif['DateTimeEpoch']=$epoch;
    $q=$db->getQueryBuilder();$q->update('memories')->set('epoch',$q->createNamedParameter($epoch,OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT))->set('dayid',$q->createNamedParameter($day,OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT))->set('datetaken',$q->createNamedParameter($local))->set('exif',$q->createNamedParameter(json_encode($exif,JSON_THROW_ON_ERROR)))->where($q->expr()->eq('fileid',$q->createNamedParameter($file->getId(),OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)))->executeStatement();
    return true;
}
$temp=folder($root,'.iCloud Import');
if(!$temp->nodeExists('.nomedia'))$temp->newFile('.nomedia','');
$receipts=[];
if(is_file($state.'/imported.jsonl')){
    $journal=file_get_contents($state.'/imported.jsonl');
    if($journal!==''&&!str_ends_with($journal,"\n")){
        $last=strrpos($journal,"\n");$journal=$last===false?'':substr($journal,0,$last+1);
        file_put_contents($state.'/imported.jsonl',$journal,LOCK_EX);
    }
    foreach(array_filter(explode("\n",$journal)) as $line){
        $row=json_decode($line,true,flags:JSON_THROW_ON_ERROR);$receipts[$row['key']]=$row;
    }
}
$metadata=Server::get(OCP\FilesMetadata\IFilesMetadataManager::class);
while(true){
    if($stopRequested||is_file($state.'/pause-import'))exit(0);
    if(!is_file($state.'/plan.json')){sleep(10);continue;}
    $plan=json_decode(file_get_contents($state.'/plan.json'),true,flags:JSON_THROW_ON_ERROR);
    $imported=0;$bytes=0;$available=0;
    try {
        foreach($plan['groups'] as $group){
            $groupPath=substr($group['destination'],strlen('library/'));
            $hidden=str_ends_with($groupPath,'/Hidden');
            $target=folder($root,($hidden?'.iCloud Photos Hidden/':'Photos/iCloud Photos/').$groupPath);
            if($hidden&&!$target->nodeExists('.nomedia'))$target->newFile('.nomedia','');
            foreach($group['entries'] as $entry){
                if($stopRequested||is_file($state.'/pause-import'))exit(0);
                $name=$entry['path'];
                if(str_contains($name,'/')||$name==='.'||$name==='..')throw new RuntimeException('Unsafe filename');
                $key=hash('sha256',$group['destination']."\0".$name);
                $epoch=(new DateTimeImmutable($entry['capture_time']))->getTimestamp();
                if(isset($receipts[$key])){
                    $file=$target->nodeExists($name)?$target->get($name):null;
                    if(!$file instanceof File||$file->getId()!==$receipts[$key]['file_id']||$file->getSize()!==$entry['size']||$file->getMTime()!==$epoch)
                        throw new RuntimeException('An imported file has changed; refusing to overwrite it');
                    memoriesDate($file,$epoch);
                    $meta=$metadata->getMetadata($file->getId(),true);
                    if(!$meta->hasKey('photo-variants-capture-time')||!$meta->hasKey('photos-original_date_time')||$meta->getInt('photos-original_date_time')!==$epoch){
                        $meta->setInt('photo-variants-capture-time',$epoch,false);$meta->setInt('photos-original_date_time',$epoch,true);$metadata->saveMetadata($meta);
                    }
                    $imported++;$bytes+=$entry['size'];continue;
                }
                $source='/archive/'.$group['destination'].'/'.$name;
                clearstatcache(true,$source);
                if(!is_file($source)||filesize($source)!==$entry['size']||filemtime($source)!==$epoch)continue;
                $available++;
                $hash=hash_file('sha256',$source);
                $storage=$target->getStorage();$internal=$target->getInternalPath().'/'.$name;
                if(!$target->nodeExists($name)&&$storage->file_exists($internal)){
                    // Recover an interrupted rename whose cache update never committed.
                    $storage->releaseLock($internal,OCP\Lock\ILockingProvider::LOCK_EXCLUSIVE,Server::get(OCP\Lock\ILockingProvider::class));
                    $storage->getScanner()->scanFile($internal);
                }
                if($target->nodeExists($name)){
                    $file=$target->get($name);
                    if(!$file instanceof File||!hash_equals($hash,(string)$file->hash('sha256')))
                        throw new RuntimeException('Existing destination differs; refusing to overwrite it');
                } else {
                    if(disk_free_space('/archive')<$entry['size']+50*1024**3)throw new RuntimeException('Less than the 50 GiB disk reserve available');
                    $tempName=$key.'.'.pathinfo($name,PATHINFO_EXTENSION);
                    if($temp->nodeExists($tempName)){
                        $candidate=$temp->get($tempName);
                        if($candidate instanceof File&&!$candidate->getStorage()->file_exists($candidate->getInternalPath())){
                            $candidate->getStorage()->releaseLock($candidate->getInternalPath(),OCP\Lock\ILockingProvider::LOCK_EXCLUSIVE,Server::get(OCP\Lock\ILockingProvider::class));
                            $candidate->getStorage()->getCache()->remove($candidate->getInternalPath());
                        }elseif(!$candidate instanceof File||!hash_equals($hash,(string)$candidate->hash('sha256')))$candidate->delete();
                    }
                    if(!$temp->nodeExists($tempName)){
                        $stream=fopen($source,'rb');
                        try{$file=$temp->newFile($tempName,$stream);}finally{if(is_resource($stream))fclose($stream);}
                    }else{$file=$temp->get($tempName);}
                    if(!hash_equals($hash,(string)$file->hash('sha256')))throw new RuntimeException('Import checksum mismatch');
                    $file->touch($epoch);
                    $file=$file->move($target->getPath().'/'.$name);
                }
                $file->touch($epoch);
                $meta=$metadata->getMetadata($file->getId(),true);
                $meta->setInt('photo-variants-capture-time',$epoch,false);$meta->setInt('photos-original_date_time',$epoch,true);$metadata->saveMetadata($meta);
                Server::get(OCA\Memories\Service\Index::class)->indexFile($file,force:true);
                $memoriesIndexed=memoriesDate($file,$epoch);
                if($file->getMTime()!==$epoch||!hash_equals($hash,(string)$file->hash('sha256')))throw new RuntimeException('Imported bytes/date verification failed');
                // File hashing/indexing can run core metadata providers; apply
                // the source date last, after all file operations have finished.
                $meta=$metadata->getMetadata($file->getId(),true);
                $meta->setInt('photo-variants-capture-time',$epoch,false);$meta->setInt('photos-original_date_time',$epoch,true);$metadata->saveMetadata($meta);
                $row=['key'=>$key,'file_id'=>$file->getId(),'path'=>$root->getRelativePath($file->getPath()),'bytes'=>$entry['size'],'capture_time'=>$entry['capture_time'],'sha256'=>$hash,'memories_indexed'=>$memoriesIndexed,'date_index_version'=>1];
                file_put_contents($state.'/imported.jsonl',json_encode($row,JSON_THROW_ON_ERROR)."\n",FILE_APPEND|LOCK_EX);
                if(is_file($state.'/import-error.json'))unlink($state.'/import-error.json');
                $receipts[$key]=$row;$imported++;$bytes+=$entry['size'];
                if($imported%100===0)echo "Imported $imported files\n";
            }
        }
        if(is_file($state.'/import-error.json'))unlink($state.'/import-error.json');
        $status=['files'=>$imported,'bytes'=>$bytes,'total_files'=>$plan['files'],'phase'=>$imported===$plan['files']?'complete':'importing','checked'=>gmdate('c')];
        file_put_contents($state.'/import-status.json.tmp',json_encode($status,JSON_PRETTY_PRINT|JSON_THROW_ON_ERROR)."\n");rename($state.'/import-status.json.tmp',$state.'/import-status.json');
        if($imported===$plan['files']){echo "Import complete: $imported files. Periodic source-date reconciliation remains active.\n";for($wait=0;$wait<300&&!$stopRequested&&!is_file($state.'/pause-import');$wait++)sleep(1);continue;}
        sleep($available>0?5:30);
    } catch(Throwable $e){
        Server::get(OCP\Lock\ILockingProvider::class)->releaseAll();
        file_put_contents($state.'/import-error.json',json_encode(['time'=>gmdate('c'),'error'=>$e->getMessage(),'line'=>$e->getLine(),'file'=>basename($e->getFile())],JSON_THROW_ON_ERROR));
        echo 'Import paused after an error; see private state/import-error.json',PHP_EOL;
        for($wait=0;$wait<300&&!$stopRequested&&!is_file($state.'/pause-import');$wait++)sleep(1);
    }
}
