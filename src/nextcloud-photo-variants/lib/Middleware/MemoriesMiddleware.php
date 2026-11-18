<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Middleware;
use OCA\PhotoVariants\Service\MemoriesConnection;
use OCA\PhotoVariants\Service\MemoriesSqlFilter;
use OCA\PhotoVariants\Service\OriginalsService;
use OCP\AppFramework\Middleware;
use OCP\AppFramework\Http\JSONResponse;
use OCP\App\IAppManager;
use OCP\IConfig;
use OCP\IRequest;
use OCP\IUserSession;
use OCP\Server;
use Psr\Log\LoggerInterface;
class MemoriesMiddleware extends Middleware {
    private bool $enabled = false;
    public function __construct(private IUserSession $session, private IRequest $request, private IConfig $config, private IAppManager $apps, private MemoriesSqlFilter $filter, private OriginalsService $originals, private LoggerInterface $logger) {}
    public function beforeController($controller, $methodName) {
        $user = $this->session->getUser();
        if ($user === null || !str_starts_with($controller::class, 'OCA\\Memories\\Controller\\') || $this->request->getParam('token') !== null
            || $this->config->getAppValue('photo_variants', 'memories_enabled', 'yes') !== 'yes') { return; }
        // Fail open on unvalidated versions instead of modifying private contracts.
        if (!str_starts_with($this->apps->getAppVersion('memories'), '11.1.')) { return; }
        try {
            $queries = [Server::get(\OCA\Memories\Db\TimelineQuery::class)];
            if (property_exists($controller, 'tq')) {
                $candidate = (new \ReflectionProperty($controller, 'tq'))->getValue($controller);
                if ($candidate instanceof \OCA\Memories\Db\TimelineQuery) { $queries[] = $candidate; }
            }
            foreach ($queries as $query) {
                $property = new \ReflectionProperty($query, 'connection');
                $connection = $property->getValue($query);
                if ($connection instanceof \OC\DB\ConnectionAdapter && !$connection instanceof MemoriesConnection) {
                    $property->setValue($query, new MemoriesConnection($connection, $this->filter, $this->config->getSystemValueString('dbtableprefix', 'oc_'), $user->getUID()));
                }
            }
            $this->enabled = true;
        } catch (\Throwable $e) { $this->logger->warning('Photo Variants Memories adapter unavailable; leaving gallery unchanged', ['app' => 'photo_variants']); }
    }
    public function afterController($controller, $methodName, $response) {
        if (!$this->enabled || !$response instanceof JSONResponse || $response->getStatus() !== 200
            || $controller::class !== 'OCA\\Memories\\Controller\\DaysController') { return $response; }
        $data = $response->getData();
        if (!is_array($data)) { return $response; }
        $ids = [];
        foreach ($data as $row) {
            if (isset($row['fileid'])) { $ids[] = (int)$row['fileid']; }
            foreach ($row['detail'] ?? [] as $photo) { $ids[] = (int)$photo['fileid']; }
        }
        if ($ids === []) { return $response; }
        $map = $this->originals->forEdited(array_unique($ids));
        $enrich = static function (array &$photo) use ($map): void {
            $originals = $map[(int)($photo['fileid'] ?? 0)] ?? [];
            if ($originals === []) { return; }
            $photo['pv_originals'] = $originals;
            // Native RAW download menu; leave other originals to our explicit
            // original-download control so HEIC/JPEG are never labelled RAW.
            $raws = array_values(array_filter($originals, fn ($original) => $original['isRaw']));
            if ($raws !== []) {
                $existing = $photo['stackraw'] ?? [];
                foreach ($raws as $original) { $existing[] = ['fileid' => $original['id'], 'basename' => $original['name']]; }
                $photo['stackraw'] = array_values(array_column($existing, null, 'fileid'));
            }
        };
        foreach ($data as &$row) {
            if (isset($row['fileid'])) { $enrich($row); }
            if (isset($row['detail'])) { foreach ($row['detail'] as &$photo) { $enrich($photo); } unset($photo); }
        } unset($row);
        $response->setData($data);
        $response->addHeader('X-Photo-Variants-Memories', 'applied');
        return $response;
    }
}
