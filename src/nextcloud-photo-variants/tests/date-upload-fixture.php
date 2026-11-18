<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
set_exception_handler(function(Throwable $e):void{fwrite(STDERR,$e::class.': '.$e->getMessage().PHP_EOL);exit(1);});
use OCP\Server;
$config=Server::get(OCP\IConfig::class);$scopes=$config->getAppValue('photo_variants','ios_media_scopes','{}');
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));OC_Util::setupFS('admin');
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin');
$photos=$root->nodeExists('Photos')?$root->get('Photos'):$root->newFolder('Photos');
$folder='Photos/Photo Variants Date Smoke '.bin2hex(random_bytes(6));$dir=$root->newFolder($folder);
$all=json_decode($scopes,true);$all['admin'][]=$folder;$config->setAppValue('photo_variants','ios_media_scopes',json_encode($all));
$image=imagecreatetruecolor(96,64);imagefilledrectangle($image,0,0,95,63,imagecolorallocate($image,80,130,200));
ob_start();imagepng($image);$png=ob_get_clean();
imagefilledellipse($image,40,30,35,35,imagecolorallocate($image,210,70,40));ob_start();imagepng($image);$other=ob_get_clean();
$sourceDate=978307200;$phoneDate=1031752725;
$source=$dir->newFile('trusted-original.png',$png);$m=Server::get(OCP\FilesMetadata\IFilesMetadataManager::class)->getMetadata($source->getId(),true);
$m->setInt(OCA\PhotoVariants\Listener\PreserveCaptureDate::KEY,$sourceDate);Server::get(OCP\FilesMetadata\IFilesMetadataManager::class)->saveMetadata($m);$source->touch($sourceDate);
echo json_encode(['folder'=>$folder,'scopes'=>$scopes,'sourceId'=>$source->getId(),'sourceDate'=>$sourceDate,'phoneDate'=>$phoneDate,
    'copy'=>base64_encode($png),'fallback'=>base64_encode($other)],JSON_THROW_ON_ERROR),PHP_EOL;
