#!/usr/bin/env python3
"""Repair iOS-uploaded photo mtimes and re-exported QuickTime video timestamps.

Defaults to a dry run. Private JSONL audit logs include file paths and timestamps.
"""
import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--user', default='ejangi')
parser.add_argument('--folder', default='Photos', help='User-relative folder (non-recursive)')
parser.add_argument('--apply', action='store_true', help='Apply mtime and QuickTime metadata repairs')
args = parser.parse_args()

state = Path.home() / '.local/state/nextcloud-ios-timestamp-fix'
state.mkdir(parents=True, exist_ok=True, mode=0o700)
with (state / 'run.lock').open('w') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    report = state / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + '.jsonl')
    fd = os.open(report, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        result = subprocess.run(
            [
                'docker', 'compose', 'exec', '-T', '-u', 'www-data',
                '-e', f'TIMESTAMP_FIX_USER={args.user}',
                '-e', f'TIMESTAMP_FIX_FOLDER={args.folder}',
                '-e', f'TIMESTAMP_FIX_APPLY={int(args.apply)}',
                'nextcloud', 'php',
            ],
            input=(ROOT / 'scripts/fix-nextcloud-ios-photo-timestamps.php').read_text(),
            text=True,
            stdout=output,
            cwd=ROOT,
        )
    print(f'Audit report: {report}')
    saw_summary = False
    for line in report.read_text().splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if row.get('event') == 'summary':
            saw_summary = True
            print(json.dumps(row))
    if not saw_summary and result.returncode == 0:
        raise SystemExit('Worker exited without emitting a summary event')
    raise SystemExit(result.returncode)
