<?php
declare(strict_types=1);
require (getenv('PHOTO_VARIANTS_APP_ROOT') ?: __DIR__.'/..').'/lib/Service/VisualFingerprint.php';
use OCA\PhotoVariants\Service\VisualFingerprint;
function check(bool $value,string $message): void { if (!$value) { throw new RuntimeException($message); } }
$visual=new VisualFingerprint();$image=imagecreatetruecolor(320,240);
for($y=0;$y<240;$y++)for($x=0;$x<320;$x++) {
    $v=(int)(110+60*sin($x/34)+55*cos($y/29));
    imagesetpixel($image,$x,$y,imagecolorallocate($image,max(0,min(255,$v)),max(0,min(255,$v+20)),max(0,min(255,$v-15))));
}
ob_start();imagepng($image);$png=ob_get_clean();
ob_start();imagejpeg($image,null,75);$jpeg=ob_get_clean();
$a=$visual->image($png);$b=$visual->image($jpeg);
check(VisualFingerprint::distance($a['fingerprint'],$b['fingerprint'])<=2,'Recompression should produce a close visual fingerprint');
check(VisualFingerprint::distance('0000000000000000','ffffffffffffffff')===64,'Full Hamming distance');
check(VisualFingerprint::reason($a+['capture_time'=>100],$b+['capture_time'=>102])!==null,'Capture-time candidate');
check(VisualFingerprint::reason(['fingerprint'=>'0000000000000000','capture_time'=>100,'aspect'=>1],['fingerprint'=>'0000000000000000','capture_time'=>100,'aspect'=>1])===null,'Blank frames must not create suggestions');
check(VisualFingerprint::reason(['fingerprint'=>'aaaaaaaaaaaaaaaa','capture_time'=>100,'aspect'=>1],['fingerprint'=>'5555555555555555','capture_time'=>100,'aspect'=>1])===null,'Same time is insufficient');
check(VisualFingerprint::reason($a+['capture_time'=>100],array_replace($b,['aspect'=>3,'capture_time'=>1000]))===null,'Mismatched time and proportions');
echo "PASS visual recompression, Hamming distance, timestamp corroboration, blank-frame rejection and unrelated-image rejection\n";
