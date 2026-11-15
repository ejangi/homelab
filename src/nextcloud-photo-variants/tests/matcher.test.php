<?php
declare(strict_types=1);

require (getenv('PHOTO_VARIANTS_APP_ROOT') ?: __DIR__ . '/..') . '/lib/Service/FilenameMatcher.php';

use OCA\PhotoVariants\Service\FilenameMatcher;

$matcher = new FilenameMatcher();
$cases = [
    'HEIC and JPEG' => [['IMG_1.HEIC', 'IMG_1-edited.jpg'], [['original' => 'IMG_1.HEIC', 'edited' => 'IMG_1-edited.jpg']]],
    'same format' => [['IMG_1.HEIC', 'IMG_1-edited.heic'], [['original' => 'IMG_1.HEIC', 'edited' => 'IMG_1-edited.heic']]],
    'real RAW' => [['IMG_1.DNG', 'IMG_1-edited.jpg'], [['original' => 'IMG_1.DNG', 'edited' => 'IMG_1-edited.jpg']]],
    'unedited file' => [['IMG_1.HEIC'], []],
    'orphan edit' => [['IMG_1-edited.jpg'], []],
    'ambiguous originals' => [['IMG_1.HEIC', 'IMG_1.JPG', 'IMG_1-edited.jpg'], []],
    'ambiguous edits' => [['IMG_1.HEIC', 'IMG_1-edited.jpg', 'IMG_1-edited.heic'], []],
    'different assets' => [['IMG_1.HEIC', 'IMG_2-edited.jpg'], []],
    'avoid nested edit chains' => [['IMG_1.HEIC', 'IMG_1-edited.jpg', 'IMG_1-edited-edited.jpg'], [['original' => 'IMG_1.HEIC', 'edited' => 'IMG_1-edited.jpg']]],
];
foreach ($cases as $label => [$names, $expected]) {
    if ($matcher->match($names) !== $expected) {
        throw new RuntimeException('Failed: ' . $label);
    }
    echo 'PASS ', $label, PHP_EOL;
}
