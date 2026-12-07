#!/usr/bin/env python3
"""Audit or delete iOS re-exported photo/video duplicates directly under /Photos.

Defaults to a read-only dry run. Verifies every deletion candidate against an
owned, local, equal-or-higher-resolution counterpart in /Photos/iCloud Photos
using exact SHA-256, perceptual dHash + capture metadata, or video duration.
Private JSONL audit logs are written under ~/.local/state/nextcloud-ios-reexport-dedupe/.
"""
import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_TIERS = (
    'exact_sha256,visual_verified_time,raw_preview_verified,'
    'visual_verified_num_relaxed_time,video_verified_time_dur,'
    'video_verified_frame_dhash,live_video_verified'
)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--user', default='ejangi')
parser.add_argument('--folder', default='Photos', help='User-relative direct folder to clean (non-recursive)')
parser.add_argument('--archive', default='Photos/iCloud Photos', help='User-relative protected archive folder')
parser.add_argument('--tiers', default=DEFAULT_TIERS, help='Comma-separated match tiers eligible for removal')
parser.add_argument('--apply', action='store_true', help='Delete qualifying copies through Nextcloud (moves to Trash)')
args = parser.parse_args()

state = Path.home() / '.local/state/nextcloud-ios-reexport-dedupe'
state.mkdir(parents=True, exist_ok=True, mode=0o700)
with (state / 'run.lock').open('w') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    report = state / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + '.jsonl')
    fd = os.open(report, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        result = subprocess.run(
            [
                'docker', 'compose', 'exec', '-T', '-u', 'www-data',
                '-e', f'DEDUPE_USER={args.user}',
                '-e', f'DEDUPE_FOLDER={args.folder}',
                '-e', f'DEDUPE_ARCHIVE={args.archive}',
                '-e', f'DEDUPE_TIERS={args.tiers}',
                '-e', f'DEDUPE_APPLY={int(args.apply)}',
                'nextcloud', 'php', '-d', 'memory_limit=512M',
            ],
            input=(ROOT / 'scripts/dedupe-nextcloud-ios-reexports.php').read_text(),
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
            print(json.dumps(row, indent=2))
    if not saw_summary and result.returncode == 0:
        raise SystemExit('Worker exited without emitting a summary event')
    raise SystemExit(result.returncode)
