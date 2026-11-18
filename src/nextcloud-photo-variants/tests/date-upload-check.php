<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
set_exception_handler(function(Throwable $e):void{fwrite(STDERR,$e::class.': '.$e->getMessage().PHP_EOL);exit(1);});
use OCP\Server;
use OCP\FilesMetadata\IFilesMetadataManager;
function check(bool $ok,string $message):void{if(!$ok)throw new RuntimeException($message);}
$fixture=json_decode(getenv('PV_DATE_FIXTURE'),true,flags:JSON_THROW_ON_ERROR);
check((bool)preg_match('#^Photos/Photo Variants Date Smoke [a-f0-9]{12}$#D',$fixture['folder']),'Invalid disposable fixture');
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));OC_Util::setupFS('admin');
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin');$manager=Server::get(OCP\FilesMetadata\IFilesMetadataManager::class);
$phase=getenv('PV_DATE_PHASE') ?: 'before';
if ($phase==='cleanup') {
    $root->get($fixture['folder'])->delete();Server::get(OCP\IConfig::class)->setAppValue('photo_variants','ios_media_scopes',$fixture['scopes']);
    echo "Cleaned disposable date-upload fixture\n";exit;
}
foreach(['copy','fallback'] as $name) {
    $file=$root->get($fixture['folder'].'/'.$name.'.png');$meta=$manager->getMetadata($file->getId(),true);
    $expected=$phase==='before'?$fixture['phoneDate']:($name==='copy'?$fixture['sourceDate']:$fixture['phoneDate']);
    check($file->getCreationTime()===$fixture['phoneDate'],'DAV creation time not preserved');
    check($meta->getInt('photos-original_date_time')===$expected,'Wrong upload capture date');
    check(hash_equals(hash('sha256',base64_decode($fixture[$name])),$file->hash('sha256')),'Upload bytes changed');
    if ($phase==='after') {
        check($file->getMtime()===$expected,'Modified-date fallback not aligned');
        foreach([IFilesMetadataManager::PROCESS_LIVE,IFilesMetadataManager::PROCESS_BACKGROUND] as $mode) {
            $manager->refreshMetadata($file,$mode);$fresh=$manager->getMetadata($file->getId(),true);
            check($fresh->getInt('photos-original_date_time')===$expected,'Metadata refresh lost capture date');
        }
        $result=Server::get(OCA\PhotoVariants\Service\CaptureDates::class)->repair($file);
        check(!$result['changed'],'Repeated repair must be idempotent');
    }
}
echo 'PASS '.$phase.' DAV upload dates, original bytes'.($phase==='after'?', exact-import priority, live/background refresh and idempotency':''),PHP_EOL;
