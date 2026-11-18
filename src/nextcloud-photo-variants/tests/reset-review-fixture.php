<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
use OCP\Server;
$fixture=json_decode(getenv('PV_REVIEW_FIXTURE'),true,flags:JSON_THROW_ON_ERROR);
if ($fixture['user']!=='admin' || !preg_match('#^Photos/Photo Variants Review Smoke [a-f0-9]{10}$#D',$fixture['folder'])) { throw new RuntimeException('Not a disposable review fixture'); }
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));OC_Util::setupFS('admin');
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin');$base=$root->get($fixture['folder'])->getPath().'/';
foreach($fixture['ids'] as $id) {
    $file=$root->getFirstNodeById($id);
    if (!$file || !str_starts_with($file->getPath(),$base)) { throw new RuntimeException('Fixture identity changed'); }
}
[$a,$b,$c]=$fixture['ids'];
Server::get(OCA\PhotoVariants\Service\StackService::class)->replace('admin',[$a,$b],$b,[$c]);
$reviews=Server::get(OCA\PhotoVariants\Service\ReviewRepository::class);
foreach([[$a,$c],[$b,$c]] as [$x,$y]) { $reviews->decide('admin',$x,$y,'pending'); }
echo "Reset disposable review fixture\n";
