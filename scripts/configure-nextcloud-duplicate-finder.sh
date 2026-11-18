#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
user=${1:-ejangi}
occ() { docker compose exec -T -u www-data nextcloud php occ "$@"; }
if [[ -z "$(occ config:app:get duplicatefinder installed_version)" ]]; then
  occ app:install duplicatefinder --keep-disabled
fi
occ app:enable duplicatefinder
docker compose exec -T -u www-data -e "DUPLICATE_USER=$user" nextcloud php \
  < "$root/scripts/configure-nextcloud-duplicate-finder.php"
echo 'Run a scoped initial index separately: duplicates:find-all --user=USER --path=Photos'
