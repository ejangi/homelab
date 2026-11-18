<?php
declare(strict_types=1);
require (getenv('PHOTO_VARIANTS_APP_ROOT') ?: __DIR__.'/..').'/lib/Service/CaptureDatePolicy.php';
use OCA\PhotoVariants\Service\CaptureDatePolicy;
function check(bool $ok,string $message):void{if(!$ok)throw new RuntimeException($message);}
$old=1031752725;$today=time();
check(CaptureDatePolicy::creationFallback($old,$today,[])===$old,'Missing EXIF must prefer phone creation over upload time');
check(CaptureDatePolicy::creationFallback($old,$today,['DateTimeOriginal'=>'2002:09:11 08:38:45'])===null,'Valid EXIF must remain authoritative');
check(CaptureDatePolicy::creationFallback($old,$today,['DateTimeOriginal'=>'0000:00:00 00:00:00'])===$old,'Zero EXIF date must fall back');
check(CaptureDatePolicy::creationFallback($old,$today,['DateTimeOriginal'=>"bad\0date"])===$old,'Malformed EXIF must not break uploads');
check(CaptureDatePolicy::creationFallback(0,$today,[])===null,'Never invent an absent creation date');
check(CaptureDatePolicy::creationFallback($old,0,[])===null,'Do not change files without upload provenance');
check(CaptureDatePolicy::creationFallback($today+172800,$today,[])===null,'Reject implausible future creation date');
echo "PASS phone dates, valid/invalid EXIF, absent provenance and future-date guards\n";
