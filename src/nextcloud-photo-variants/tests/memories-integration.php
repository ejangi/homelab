<?php
// Run in Nextcloud with an existing, private RAW/edit smoke fixture.
require '/var/www/html/lib/base.php';
use OCP\Server;
function check(bool $condition,string $message):void{if(!$condition)throw new RuntimeException($message);}
Server::get(OCP\IUserSession::class)->setUser(Server::get(OCP\IUserManager::class)->get('admin'));
OC_Util::setupFS('admin');
$folder=Server::get(OCP\Files\IRootFolder::class)->getUserFolder('admin')->get('Photos/Photo Variants RAW Smoke');
$root=new OCA\Memories\Db\TimelineRoot();$root->addFolder($folder);
$controller=Server::get(OCA\Memories\Controller\DaysController::class);
$query=(new ReflectionProperty($controller,'tq'))->getValue($controller);
(new ReflectionProperty($query,'_root'))->setValue($query,$root);
$before=$controller->days()->getData();check(array_sum(array_column($before,'count'))===2,'Expected two actual fixture files before filtering');
$shared=Server::get(OCP\IDBConnection::class);
$middleware=Server::get(OCA\PhotoVariants\Middleware\MemoriesMiddleware::class);
$middleware->beforeController($controller,'days');
$response=$middleware->afterController($controller,'days',$controller->days());
$data=$response->getData();check(array_sum(array_column($data,'count'))===1,'Aggregate counts must exclude the original');
$photos=array_merge(...array_column($data,'detail'));check(count($photos)===1,'Preloaded details must exclude the original');
check(count($photos[0]['pv_originals'])===1 && $photos[0]['pv_originals'][0]['isRaw'],'RAW download metadata must identify the real original');
check(count($photos[0]['stackraw'])===1,'Native Memories RAW download metadata must be available');
check(Server::get(OCP\IDBConnection::class)===$shared,'The global database connection must remain unchanged');
check($shared->getQueryBuilder()->select('fileid')->from('memories')->where('parent = '.$folder->getId())->executeQuery()->rowCount()===2,'Unrelated queries must retain originals');
$dayid=(int)$photos[0]['dayid'];
$limited=$query->getDay([$dayid],true,false,false,false,false,[fn(&$q,$aggregate)=>$query->transformLimit($q,$aggregate,1)]);
check(count($limited)===1 && (int)$limited[0]['fileid']===(int)$photos[0]['fileid'],'Pagination must return the preferred file');
echo "PASS actual Memories aggregate counts, day details, RAW metadata, SQL pagination and isolated database adapter.\n";
