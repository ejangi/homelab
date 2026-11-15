#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
set -a
. ./.env
set +a
archive=${ICLOUD_PHOTOS_ARCHIVE_DIR:-/mnt/storage/icloud-photos-download}
case ${1:-status} in
  start|resume)
    mkdir -p "$archive/state" "$archive/cache"
    chmod 700 "$archive"
    rm -f "$archive/state/pause-import"
    docker compose --profile photo-import up -d --build icloud-photos-download icloud-photos-import
    ;;
  stop|pause)
    touch "$archive/state/pause-import"
    docker compose --profile photo-import stop icloud-photos-download icloud-photos-import
    ;;
  status)
    docker compose ps --all --format '{{.Service}}: {{.State}}' icloud-photos-download icloud-photos-import
    python3 - "$archive" <<'PY'
import json,sys
from pathlib import Path
root=Path(sys.argv[1]); state=root/'state'
if (state/'status.json').exists(): print(json.dumps(json.loads((state/'status.json').read_text()),indent=2))
plan=state/'plan.json'
if not plan.exists():
    print('Inventory is still being prepared.');raise SystemExit(0)
p=json.loads(plan.read_text());done=size=0
for g in p['groups']:
 for e in g['entries']:
  f=root/g['destination']/e['path']
  if f.is_file() and f.stat().st_size==e['size']:done+=1;size+=e['size']
print(f"Completed files: {done:,} / {p['files']:,}")
print(f"Completed data: {size/1e9:.2f} / {p['bytes']/1e9:.2f} GB")
if (state/'imported.jsonl').exists():
 rows=[json.loads(line) for line in (state/'imported.jsonl').read_text().splitlines(keepends=True) if line.endswith('\n')]
 print(f"Imported to Nextcloud: {len(rows):,} files, {sum(x['bytes'] for x in rows)/1e9:.2f} GB")
if (state/'import-error.json').exists(): print('Importer recorded an error; inspect private state/import-error.json.')
if (state/'error.json').exists():print('A previous attempt recorded an error; inspect private state/error.json and rclone.log if progress stops.')
PY
    ;;
  logs)
    docker compose logs --tail=30 icloud-photos-download
    ;;
  *) echo 'Usage: icloud-photos-download.sh {start|pause|resume|status|logs}' >&2; exit 2 ;;
esac
