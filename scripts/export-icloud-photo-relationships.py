#!/usr/bin/env python3
"""Read CloudKit asset/master links via rclone; discard all raw HTTP diagnostics.

Run inside the existing download container, with its rclone configuration.
Only minimal source relationships are persisted, never HTTP dumps or tokens.
"""
import datetime
import json
import os
import re
from pathlib import Path
import subprocess

root = Path(os.environ.get('ICLOUD_ARCHIVE', '/archive'))
remote = os.environ.get('ICLOUD_PHOTOS_REMOTE', 'iclouddrive:')
plan = json.loads((root / 'state/plan.json').read_text())
wanted = {e['resource']['ID'] for g in plan['groups'] for e in g['entries']
          if e['resource']['ResourceKey'] in ['resJPEGFullRes', 'resVidFullRes']}
links = {}
conflicts = set()
cache = root / 'state/relationship-cache' / datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S')
command = ['rclone', 'lsjson', remote + 'PrimarySync/All Photos', '--files-only',
           '--iclouddrive-service', 'photos', '--cache-dir', str(cache),
           '--no-gzip-encoding', '--dump', 'bodies', '--log-format', '', '-vv', '--retries', '2']
process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
# rclone dumps JSON response bodies as individual lines. Nothing from this
# diagnostic stream is printed or written; cookies and signed URLs are discarded.
json_bodies = records_seen = references_seen = 0
line_count = record_lines = master_lines = gzip_lines = 0
fragments = []
balance = 0
quoted = re.compile(r'"(?:\\.|[^"\\])*"')
for raw in process.stderr:
    line = raw.decode('utf-8', errors='replace').strip()
    line_count += 1
    record_lines += int('"records"' in line)
    master_lines += int('masterRef' in line)
    gzip_lines += int('content-encoding: gzip' in line.lower())
    if not fragments and not line.startswith('{'):
        continue
    # CloudKit uses pretty-printed response bodies. Count structural braces
    # outside strings and parse once, rather than reparsing every partial line.
    structure = quoted.sub('', line)
    balance += structure.count('{') + structure.count('[') - structure.count('}') - structure.count(']')
    fragments.append(line)
    if balance > 0:
        continue
    try:
        body = json.loads('\n'.join(fragments))
    except (ValueError, TypeError):
        body = {}
    fragments = []
    balance = 0
    json_bodies += 1
    records_seen += len(body.get('records', []))
    references_seen += sum('masterRef' in r.get('fields', {}) for r in body.get('records', []))
    for record in body.get('records', []):
        asset = record.get('recordName')
        if asset not in wanted:
            continue
        fields = record.get('fields', {})
        master = fields.get('masterRef', {}).get('value', {}).get('recordName')
        if not master:
            continue
        link = {'asset_id': asset, 'master_id': master,
                'asset_date_ms': fields.get('assetDate', {}).get('value')}
        if asset in links and links[asset]['master_id'] != master:
            conflicts.add(asset)
        links[asset] = link
code = process.wait()
for asset in conflicts:
    links.pop(asset, None)
result = {'version': 1, 'created': datetime.datetime.now(datetime.timezone.utc).isoformat(),
          'source': 'CloudKit CPLAsset.masterRef via read-only rclone listing',
          'links': list(links.values()), 'unresolved': sorted(wanted - links.keys()),
          'conflicting_asset_ids': sorted(conflicts), 'listing_exit_code': code}
target = root / 'state/source-relationships.json'
temp = target.with_suffix('.tmp')
with temp.open('w') as stream:
    json.dump(result, stream)
os.chmod(temp, 0o600)
temp.replace(target)
print(f"Diagnostic structure: {line_count} lines, {record_lines} records lines, {master_lines} master-reference lines, {gzip_lines} gzip headers")
print(f"Read {json_bodies} JSON bodies, {records_seen} records, {references_seen} master references")
print(f"Retrieved {len(links)} source relationships; {len(result['unresolved'])} unresolved; listing exit {code}")
if code or not links:
    raise SystemExit(1)
