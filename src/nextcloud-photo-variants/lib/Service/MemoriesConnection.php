<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Service;
use OC\DB\ConnectionAdapter;
use OCP\DB\IResult;
use OCP\DB\QueryBuilder\IQueryBuilder;
/** Adapter for one request's TimelineQuery; the global DB connection is unchanged. */
class MemoriesConnection extends ConnectionAdapter {
    public function __construct(ConnectionAdapter $connection, private MemoriesSqlFilter $filter, private string $prefix, private string $user) {
        parent::__construct($connection->getInner());
    }
    public function executeQuery(string $sql, array $params = [], $types = []): IResult {
        $filtered = $this->filter->rewrite($sql, $this->prefix);
        if ($filtered !== $sql) {
            if (isset($params['pv_visibility_user'])) { throw new \LogicException('Reserved parameter collision'); }
            $params['pv_visibility_user'] = $this->user;
            $types['pv_visibility_user'] = IQueryBuilder::PARAM_STR;
        }
        return parent::executeQuery($filtered, $params, $types);
    }
}
