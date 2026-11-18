<?php
declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Sabre;

use OCA\PhotoVariants\Service\MediaQuery;
use OCA\PhotoVariants\Service\MobileScope;
use OCA\PhotoVariants\Service\SupersededIndex;
use OCA\PhotoVariants\Service\PairRepository;
use OCP\IConfig;
use OCP\IUserSession;
use Psr\Log\LoggerInterface;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\HTTP\RequestInterface;
use Sabre\HTTP\ResponseInterface;

class MobileMediaPlugin extends ServerPlugin {
    private ?array $diagnostic = null;
    public function __construct(
        private MediaQuery $query,
        private MobileScope $scope,
        private SupersededIndex $index,
        private IUserSession $session,
        private LoggerInterface $logger,
        private PairRepository $pairs,
        private IConfig $config,
    ) {
    }

    public function initialize(Server $server): void {
        // Authentication runs at 10; execute before SEARCH and its pagination cache.
        $server->on('beforeMethod:SEARCH', $this->beforeSearch(...), 110);
        $server->on('afterMethod:SEARCH', $this->afterSearch(...));
    }

    public function beforeSearch(RequestInterface $request, ResponseInterface $response): void {
        $user = $this->session->getUser();
        if ($user === null || !preg_match('~\bNextcloud-iOS/[0-9]~i', $request->getHeader('User-Agent') ?? '')) {
            return;
        }
        $roots = $this->scope->forUser($user->getUID());
        if ($roots === []) {
            $response->setHeader('X-Photo-Variants-Media', 'disabled');
            return;
        }
        $body = $request->getBodyAsString();
        // Sabre may expose a non-rewindable request stream; later handlers still need it.
        $request->setBody($body);
        if ((int)$this->config->getAppValue('photo_variants', 'ios_media_diagnostics', '0') > 0) {
            $doc = new \DOMDocument();
            $previous = libxml_use_internal_errors(true);
            try {
                if (strlen($body) <= 1048576 && stripos($body, '<!DOCTYPE') === false && $doc->loadXML($body, LIBXML_NONET)) {
                    $xp = new \DOMXPath($doc);
                    $xp->registerNamespace('d', 'DAV:');
                    $xp->registerNamespace('oc', 'http://owncloud.org/ns');
                    $xp->registerNamespace('nc', 'http://nextcloud.org/ns');
                    $base = '/d:searchrequest/d:basicsearch';
                    $href = rawurldecode($xp->evaluate('string(' . $base . '/d:from/d:scope/d:href)'));
                    $prefix = '/files/' . $user->getUID() . '/';
                    $path = str_starts_with($href, $prefix) ? ltrim(substr($href, strlen($prefix)), '/') : null;
                    $inside = $path !== null && array_filter($roots, fn ($root) => MobileScope::contains($root, rtrim($path, '/'))) !== [];
                    $dates = [];
                    foreach ($xp->query($base . '/d:where//d:prop/*') as $prop) {
                        $dates[] = $prop->localName;
                    }
                    $this->diagnostic = [
                        'scope_inside_configured_folder' => $inside,
                        'scope_is_parent_of_configured_folder' => $path !== null && array_filter($roots, fn ($root) => $path === '' || MobileScope::contains(rtrim($path, '/'), $root)) !== [],
                        'scope_matches_after_second_decode' => $path !== null && array_filter($roots, fn ($root) => MobileScope::contains($root, rtrim(rawurldecode($path), '/'))) !== [],
                        'scope_has_percent_escapes' => $path !== null && preg_match('/%[0-9a-f]{2}/i', $path) === 1,
                        'scope_has_duplicate_slashes' => $path !== null && str_contains($path, '//'),
                        'relative_user_scope' => $path !== null,
                        'depth' => $xp->evaluate('string(' . $base . '/d:from/d:scope/d:depth)'),
                        'fileid_requested' => $xp->query($base . '/d:select/d:prop/oc:fileid')->length > 0,
                        'live_photo_requested' => $xp->query($base . '/d:select/d:prop/nc:metadata-files-live-photo')->length > 0,
                        'where_properties' => array_values(array_unique($dates)),
                    ];
                }
            } finally {
                libxml_clear_errors();
                libxml_use_internal_errors($previous);
            }
        }
        $rewritten = $this->query->rewrite($body, $user->getUID(), $roots);
        if ($rewritten === null) {
            $response->setHeader('X-Photo-Variants-Media', 'unmatched');
            return;
        }
        try {
            $this->index->ensureCurrent($user->getUID(), $roots);
        } catch (\Throwable $e) {
            // A failed refresh must leave the original search and its files visible.
            $this->logger->warning('Photo Variants mobile index refresh failed; leaving search unchanged', ['app' => 'photo_variants']);
            $response->setHeader('X-Photo-Variants-Media', 'unavailable');
            return;
        }
        $request->setBody($rewritten);
        // Re-evaluate pages instead of accepting a snapshot from a different policy/state.
        $request->removeHeader('X-NC-Paginate-Token');
        $response->setHeader('X-Photo-Variants-Media', 'applied');
    }

    public function afterSearch(RequestInterface $request, ResponseInterface $response): void {
        if ($this->diagnostic === null) {
            return;
        }
        $xml = $response->getBodyAsString();
        $response->setBody($xml);
        $doc = new \DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $count = null;
            $originals = null;
            if (strlen($xml) <= 1048576 && $doc->loadXML($xml, LIBXML_NONET)) {
                $xp = new \DOMXPath($doc);
                $xp->registerNamespace('d', 'DAV:');
                $xp->registerNamespace('oc', 'http://owncloud.org/ns');
                $count = $xp->query('/d:multistatus/d:response')->length;
                $ids = [];
                foreach ($xp->query('//d:response/d:propstat/d:prop/oc:fileid') as $id) {
                    $ids[] = (int)$id->textContent;
                }
                $user = $this->session->getUser();
                if ($user !== null) {
                    $paired = array_map(fn ($pair) => (int)$pair['original_id'], $this->pairs->forUser($user->getUID()));
                    $originals = count(array_intersect($ids, $paired));
                }
            }
            $this->logger->warning('Photo Variants Media diagnostic', [
                'app' => 'photo_variants',
                ...$this->diagnostic,
                'filter' => $response->getHeader('X-Photo-Variants-Media'),
                'status' => $response->getStatus(),
                'response_items' => $count,
                'paired_originals_returned' => $originals,
            ]);
            $remaining = (int)$this->config->getAppValue('photo_variants', 'ios_media_diagnostics', '0');
            $this->config->setAppValue('photo_variants', 'ios_media_diagnostics', (string)max(0, $remaining - 1));
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
    }
}
