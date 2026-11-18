#!/usr/bin/env python3
"""Remove verified exact unprotected copies when a protected copy survives.

Defaults to a dry run. Private JSONL audit logs include paths and hashes.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--user', default='ejangi')
parser.add_argument('--apply', action='store_true', help='Delete qualifying copies through Nextcloud')
args = parser.parse_args()
state = Path.home() / '.local/state/nextcloud-duplicate-cleanup'
state.mkdir(parents=True, exist_ok=True, mode=0o700)
with (state / 'run.lock').open('w') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    report = state / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + '.jsonl')
    fd = os.open(report, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        result = subprocess.run([
            'docker', 'compose', 'exec', '-T', '-u', 'www-data',
            '-e', f'DUPLICATE_USER={args.user}',
            '-e', f'DUPLICATE_APPLY={int(args.apply)}', 'nextcloud', 'php',
        ], input=(ROOT / 'scripts/cleanup-nextcloud-duplicates.php').read_text(),
            text=True, stdout=output, cwd=ROOT)
    print(f'Audit report: {report}')
    for line in report.read_text().splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if row.get('event') == 'summary':
            print(json.dumps(row))
    raise SystemExit(result.returncode)
