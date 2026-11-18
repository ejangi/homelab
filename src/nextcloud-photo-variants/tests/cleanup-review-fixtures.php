<?php
declare(strict_types=1);
require '/var/www/html/lib/base.php';
set_exception_handler(function(Throwable $e):void{fwrite(STDERR,$e::class.': '.$e->getMessage().PHP_EOL);exit(1);});
use OCP\Server;
use OCP\DB\QueryBuilder\IQueryBuilder;
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));OC_Util::setupFS('admin');
$root=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin');$ids=[];$folders=[];
// This exact random-name pattern belongs to this test suite, not user photos.
foreach($root->get('Photos')->getDirectoryListing() as $folder) {
    if (!preg_match('/^Photo Variants Review Smoke [a-f0-9]{10}$/D',$folder->getName())) { continue; }
    $folders[]=$folder;
    $walk=function($node) use (&$walk,&$ids):void {
        if ($node->getOwner()?->getUID()!=='admin') { throw new RuntimeException('Unexpected fixture owner'); }
        $ids[]=$node->getId();
        if ($node instanceof OCP\Files\Folder) { foreach($node->getDirectoryListing() as $child) { $walk($child); } }
    };$walk($folder);
}
$db=Server::get(OCP\IDBConnection::class);
foreach(['photo_variants_pairs'=>['original_id','edited_id'],'photo_variants_reviews'=>['file_a','file_b'],
    'photo_variants_fprints'=>['file_id']] as $table=>$columns) {
    if ($ids===[]) { break; }
    $q=$db->getQueryBuilder();$conditions=[];
    foreach($columns as $column) { $conditions[]=$q->expr()->in($column,$q->createNamedParameter($ids,IQueryBuilder::PARAM_INT_ARRAY)); }
    $q->delete($table)->where($q->expr()->eq('user_id',$q->createNamedParameter('admin')))->andWhere($q->expr()->orX(...$conditions))->executeStatement();
}
foreach($folders as $folder) { $folder->delete(); }
$config=Server::get(OCP\IConfig::class);$scopes=json_decode($config->getAppValue('photo_variants','ios_media_scopes','{}'),true);
$scopes['admin']=array_values(array_filter($scopes['admin'] ?? [],fn($path)=>!preg_match('#^Photos/Photo Variants Review Smoke [a-f0-9]{10}$#D',$path)));
if ($scopes['admin']===[]) { unset($scopes['admin']); }
$config->setAppValue('photo_variants','ios_media_scopes',json_encode($scopes));
$fixture=json_decode(getenv('PV_REVIEW_FIXTURE') ?: '{}',true);
$config->setUserValue('admin','memories','timelinePath',$fixture['originalTimelinePath'] ?? '_empty_');
echo json_encode(['removed_disposable_folders'=>count($folders),'restored_admin_preferences'=>true]),PHP_EOL;
