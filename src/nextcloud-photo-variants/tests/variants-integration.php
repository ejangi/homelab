<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
set_exception_handler(function(Throwable $e):void{fwrite(STDERR,$e::class.': '.$e->getMessage().PHP_EOL);exit(1);});
use OCP\Server;
use OCA\PhotoVariants\Service\StackService;
use OCA\PhotoVariants\Service\ReviewRepository;
use OCA\PhotoVariants\Service\VariantDetector;
use OCA\PhotoVariants\Service\PairRepository;
use OCA\PhotoVariants\Controller\VariantController;
function check(bool $ok,string $message):void{if(!$ok)throw new RuntimeException($message);}
$config=Server::get(OCP\IConfig::class);$originalScopes=$config->getAppValue('photo_variants','ios_media_scopes','{}');
$originalTimelinePath=$config->getUserValue('admin','memories','timelinePath','_empty_');
$config->setUserValue('admin','memories','timelinePath','/Photos');
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));OC_Util::setupFS('admin');
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin');
$name='Photo Variants Review Smoke '.bin2hex(random_bytes(5));
$photos=$root->nodeExists('Photos')?$root->get('Photos'):$root->newFolder('Photos');
$folder=$photos->newFolder($name);$aFolder=$folder->newFolder('Originals');$bFolder=$folder->newFolder('Uploads');
$scopes=json_decode($originalScopes,true);$scopes['admin'][]='Photos/'.$name;
$config->setAppValue('photo_variants','ios_media_scopes',json_encode($scopes));
$image=imagecreatetruecolor(640,480);
for($y=0;$y<480;$y++)for($x=0;$x<640;$x++) {
    $v=(int)(110+60*sin($x/68)+55*cos($y/58));
    imagesetpixel($image,$x,$y,imagecolorallocate($image,max(0,min(255,$v)),max(0,min(255,$v+20)),max(0,min(255,$v-15))));
}
ob_start();imagepng($image);$png=ob_get_clean();ob_start();imagejpeg($image,null,80);$jpeg=ob_get_clean();
$a=$aFolder->newFile('original.png',$png);$b=$bFolder->newFile('edited.jpg',$jpeg);
$stacks=Server::get(StackService::class);$reviews=Server::get(ReviewRepository::class);$detector=Server::get(VariantDetector::class);
$controller=Server::get(VariantController::class);$pairs=Server::get(PairRepository::class);
$result=$detector->run('admin',10,[$a->getId(),$b->getId()]);check($result['processed']===2 && $result['failed']===0,'Synthetic previews must be indexed');
$row=$reviews->find('admin',$a->getId(),$b->getId());check($row!==null,'Cross-folder visual suggestion missing');
$left=$stacks->get('admin',$a->getId());$right=$stacks->get('admin',$b->getId());
$bad=$controller->decide($a->getId(),$b->getId(),'stale',$b->getEtag(),'confirm',$b->getId(),$left['revision'],$right['revision']);
check($bad->getStatus()===409 && count($pairs->forOriginals('admin',[$a->getId()]))===0,'Stale review must not link');
$response=$controller->decide($a->getId(),$b->getId(),$a->getEtag(),$b->getEtag(),'confirm',$b->getId(),$left['revision'],$right['revision']);
check($response->getStatus()===200,'Confirmation failed');
$stack=$stacks->get('admin',$a->getId());check(count($stack['members'])===2 && $stack['preferredId']===$b->getId(),'Confirmed stack has wrong members or cover');
check(Server::get(OCA\PhotoVariants\Service\PairResolver::class)->isSupersededForUser($a,'admin'),'Confirmed cross-folder original should be hidden');
check($controller->change($a->getId(),'stale','prefer',$a->getId())->getStatus()===409,'Stale preference mutation must fail');
$changed=$controller->change($a->getId(),$stack['revision'],'prefer',$a->getId());check($changed->getStatus()===200,'Preference change failed');
$stack=$changed->getData();check($stack['preferredId']===$a->getId(),'Wrong preferred version');
$unlinked=$controller->change($a->getId(),$stack['revision'],'unlink',$a->getId(),$b->getId());
check($unlinked->getStatus()===200 && count($unlinked->getData()['members'])===1,'Unlink failed');
check(hash_equals(hash('sha256',$png),$a->hash('sha256')) && hash_equals(hash('sha256',$jpeg),$b->hash('sha256')),'File bytes changed');
check(!Server::get(OCA\PhotoVariants\Service\PairResolver::class)->isSupersededForUser($b,'admin'),'Unlinked photo stayed hidden');
try{$stacks->file('ejangi',$a->getId());throw new RuntimeException('Cross-user lookup allowed');}catch(InvalidArgumentException $e){}
$left=$stacks->get('admin',$a->getId());$right=$stacks->get('admin',$b->getId());$reviews->decide('admin',$a->getId(),$b->getId(),'pending');
check($controller->decide($a->getId(),$b->getId(),$a->getEtag(),$b->getEtag(),'confirm',$b->getId(),$left['revision'],$right['revision'])->getStatus()===200,'Fixture re-link failed');
ob_start();imagejpeg($image,null,60);$jpeg2=ob_get_clean();$c=$bFolder->newFile('another-edit.jpg',$jpeg2);
$detector->run('admin',10,[$c->getId()]);
check($reviews->find('admin',$a->getId(),$c->getId())!==null,'New candidate missing');
echo json_encode(['user'=>'admin','folder'=>'Photos/'.$name,'ids'=>[$a->getId(),$b->getId(),$c->getId()],
    'originalScopes'=>$originalScopes,'originalTimelinePath'=>$originalTimelinePath,'checks'=>'detection, cross-folder confirmation, stale review, stale stack, preference, unlink, byte preservation, ownership'],JSON_THROW_ON_ERROR),PHP_EOL;
