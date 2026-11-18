<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Service;
/** Dupli's default approach: a 64-bit horizontal difference hash, not AI. */
class VisualFingerprint {
    public function image(string $bytes): array {
        $image = @imagecreatefromstring($bytes);
        if ($image === false) { throw new \RuntimeException('Preview cannot be decoded'); }
        $aspect = imagesx($image) / imagesy($image);
        $small = imagecreatetruecolor(9, 8);
        imagecopyresampled($small, $image, 0, 0, 0, 0, 9, 8, imagesx($image), imagesy($image));
        $bits = '';
        for ($y=0; $y<8; $y++) {
            for ($x=0; $x<8; $x++) {
                $values = [];
                foreach ([$x,$x+1] as $column) {
                    $rgb = imagecolorat($small, $column, $y);
                    $values[] = 299*(($rgb>>16)&255) + 587*(($rgb>>8)&255) + 114*($rgb&255);
                }
                $bits .= $values[1] > $values[0] ? '1' : '0';
            }
        }
        $hash = '';
        foreach (str_split($bits,4) as $nibble) { $hash .= dechex(bindec($nibble)); }
        unset($small,$image);
        return ['fingerprint'=>$hash, 'aspect'=>$aspect];
    }
    public static function distance(string $a, string $b): int {
        if (!preg_match('/^[a-f0-9]{16}$/D',$a) || !preg_match('/^[a-f0-9]{16}$/D',$b)) { return 64; }
        $counts = [0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4]; $distance=0;
        for ($i=0;$i<16;$i++) { $distance += $counts[hexdec($a[$i]) ^ hexdec($b[$i])]; }
        return $distance;
    }
    public static function reason(array $a, array $b): ?string {
        // Flat/blank frames have almost no distinguishing structure.
        foreach ([$a['fingerprint'],$b['fingerprint']] as $hash) {
            $ones=0;foreach(str_split($hash) as $digit) { $ones+=substr_count(decbin(hexdec($digit)),'1'); }
            if ($ones<4 || $ones>60) { return null; }
        }
        $distance = self::distance($a['fingerprint'],$b['fingerprint']);
        if ($distance > 6) { return null; }
        if ((int)$a['capture_time'] > 0 && (int)$b['capture_time'] > 0
            && abs((int)$a['capture_time']-(int)$b['capture_time']) <= 3) {
            return 'Similar appearance and capture times within 3 seconds';
        }
        if ($distance <= 2 && min((float)$a['aspect'],(float)$b['aspect']) > 0
            && abs(log((float)$a['aspect']/(float)$b['aspect'])) < 0.03) {
            return 'Very similar appearance and matching proportions';
        }
        return null;
    }
}
