#!/usr/bin/env python3
"""Check upload detection and protection using disposable Nextcloud fixtures.

Optionally verify every file in a private observer report against the app's
index. Only aggregate results are printed; no report contents enter the repo.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--user', default='ejangi')
parser.add_argument('--report', type=Path)
args = parser.parse_args()
expectations = []
if args.report:
    report = json.loads(args.report.read_text())
    expectations = report['files']
    if any(row.get('classification') not in {'exact-imported-copy', 'unmatched-bytes'}
           for row in expectations):
        raise SystemExit('Report includes unfinished files; refresh it before testing')
environment = dict(os.environ, DUPLICATE_EXPECTATIONS=json.dumps(expectations))
result = subprocess.run([
    'docker', 'compose', 'exec', '-T', '-u', 'www-data',
    '-e', f'DUPLICATE_USER={args.user}', '-e', 'DUPLICATE_EXPECTATIONS',
    'nextcloud', 'php',
], input=(ROOT/'scripts/test-nextcloud-duplicate-finder.php').read_text(),
    text=True, cwd=ROOT, env=environment)
raise SystemExit(result.returncode)
