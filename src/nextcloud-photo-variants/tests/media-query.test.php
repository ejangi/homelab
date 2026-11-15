<?php
declare(strict_types=1);

$app = getenv('PHOTO_VARIANTS_APP_ROOT') ?: __DIR__ . '/..';
foreach (['MobileScope', 'SupersededIndex', 'MediaQuery'] as $class) {
    require $app . '/lib/Service/' . $class . '.php';
}
$fixture = getenv('PHOTO_VARIANTS_MEDIA_FIXTURE') ?: __DIR__ . '/fixtures/ios-media-search.xml';
$xml = str_replace('TEST_USER', 'tester', file_get_contents($fixture));
$query = new \OCA\PhotoVariants\Service\MediaQuery();
$roots = ['Photos/Photo Variants Prototype'];
$changed = $query->rewrite($xml, 'tester', $roots);
if ($changed === null || !str_contains($changed, 'metadata-photo-variants-superseded')) {
    throw new RuntimeException('Native media query must gain a superseded filter');
}
$before = new DOMDocument(); $before->loadXML($xml);
$after = new DOMDocument(); $after->loadXML($changed);
foreach (['select', 'from', 'orderby', 'limit'] as $element) {
    if ($before->getElementsByTagNameNS('DAV:', $element)->item(0)->C14N() !== $after->getElementsByTagNameNS('DAV:', $element)->item(0)->C14N()) {
        throw new RuntimeException('Must preserve ' . $element);
    }
}
foreach (['/Photos', '/'] as $parent) {
    $parentXml = str_replace('/Photos/Photo Variants Prototype', $parent, $xml);
    $rewritten = $query->rewrite($parentXml, 'tester', $roots);
    if ($rewritten === null || !str_contains($rewritten, 'metadata-photo-variants-superseded')) {
        throw new RuntimeException('Ancestor Media searches must apply the scoped index');
    }
}
$cases = [
    'disabled account' => [$xml, 'tester', []],
    'other account' => [$xml, 'someone-else', $roots],
    'similar sibling scope' => [str_replace('Prototype</', 'Prototype Other</', $xml), 'tester', $roots],
    'directory traversal' => [str_replace('Prototype</', 'Prototype/../Other</', $xml), 'tester', $roots],
    'non-media search' => [str_replace('image/%', 'application/%', $xml), 'tester', $roots],
    'unbounded search' => [str_replace('d:gte', 'd:gt', $xml), 'tester', $roots],
    'folder listing' => ['<d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>', 'tester', $roots],
    'invalid XML' => ['<broken', 'tester', $roots],
    'DTD' => [str_replace('<?xml version="1.0"?>', '<?xml version="1.0"?><!DOCTYPE test [<!ENTITY local SYSTEM "file:///etc/passwd">]>', $xml), 'tester', $roots],
];
foreach ($cases as $name => $args) {
    if ($query->rewrite(...$args) !== null) {
        throw new RuntimeException('Must leave unchanged: ' . $name);
    }
    echo 'PASS ', $name, PHP_EOL;
}
echo 'PASS native Media restriction with original selection, scope, ordering and pagination preserved.', PHP_EOL;
