#!/usr/bin/env python3
"""Snapshot and download iCloud resources, retaining dates and source identity."""
import collections
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import posixpath
import signal
import subprocess
import time
import shutil

ROOT = Path(os.environ.get('ICLOUD_ARCHIVE', '/archive'))
REMOTE = os.environ.get('ICLOUD_PHOTOS_REMOTE', 'iclouddrive:')
CACHE = ROOT / 'cache'
STATE = ROOT / 'state'
ALBUMS = {
    'All Photos': 'CPLAssetByAssetDateWithoutHiddenOrDeleted',
    'Hidden': 'CPLAssetHiddenByAssetDate',
    'Bursts': 'CPLAssetBurstStackAssetByAssetDate',
}
child = None

def save(path, value):
    temp = path.with_name(path.name + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    temp.replace(path)

def stop(signum, frame):
    if child is not None and child.poll() is None:
        child.send_signal(signal.SIGINT)
        try:
            child.wait(timeout=25)
        except subprocess.TimeoutExpired:
            child.kill()
    raise SystemExit(0)

def run(args, output=None):
    global child
    command = ['rclone', '--cache-dir', str(CACHE), '--iclouddrive-service', 'photos',
               '--retries', '5', '--retries-sleep', '30s', '--low-level-retries', '10', *args]
    with (STATE / 'rclone.log').open('a') as log:
        child = subprocess.Popen(command, stdout=output if output is not None else log, stderr=log)
        code = child.wait()
        child = None
    if code:
        raise RuntimeError(f'rclone exited {code}; see private state/rclone.log')

def listing(source, target, *flags):
    temp = target.with_name(target.name + '.partial')
    with temp.open('w') as out:
        run(['lsjson', source, *flags], output=out)
    items = json.loads(temp.read_text())
    temp.replace(target)
    return items

def resolved_records(records):
    """Mirror the pinned backend's duplicate-name suffix; fail on ambiguity."""
    counts = collections.Counter(r['Filename'] for r in records)
    by_path = {}
    for record in records:
        name = record['Filename']
        if counts[name] > 1:
            stem, ext = posixpath.splitext(name)
            name = stem + '_' + record['ID'] + ext
        name = name.replace('/', '／').replace('\\', '＼')
        key = (record['ID'], record['ResourceKey'])
        if name in by_path and key != (by_path[name]['ID'], by_path[name]['ResourceKey']):
            raise RuntimeError('Ambiguous resource name; refusing to risk an overwrite')
        by_path[name] = record
    return by_path

def make_plan():
    libraries = listing(REMOTE, STATE / 'libraries.json', '--dirs-only')
    groups, seen = [], set()
    for lib in libraries:
        zone = lib['Name']
        if '/' in zone or zone in ('', '.', '..'):
            raise RuntimeError('Invalid library name')
        for album, record_type in ALBUMS.items():
            print(f'Inventorying {zone}/{album}', flush=True)
            tag = hashlib.sha256((zone + '/' + album).encode()).hexdigest()[:16]
            source = REMOTE + zone + '/' + album
            items = listing(source, STATE / (tag + '.json'), '--metadata', '--files-only')
            cache_key = hashlib.sha256(record_type.encode()).hexdigest()[:16]
            cache_file = CACHE / 'iclouddrive-photos' / REMOTE.rstrip(':') / zone / (cache_key + '.json')
            derived = False
            if items and not cache_file.exists() and album == 'Bursts':
                # This backend can derive Bursts from the primary cache without
                # persisting a separate album cache. Match its unique resources.
                main_key = hashlib.sha256(ALBUMS['All Photos'].encode()).hexdigest()[:16]
                raw = json.loads(cache_file.with_name(main_key + '.json').read_text())
                records = list({(r['ID'], r['ResourceKey']): r for r in raw
                                if 'Bursts' in r.get('SmartAlbums', [])}.values())
                derived = True
            else:
                records = json.loads(cache_file.read_text()) if items else []
            save(STATE / (tag + '-resources.json'), records)
            lookup = resolved_records(records)
            if (not derived and set(lookup) != {x['Path'] for x in items}) or any(x['Path'] not in lookup for x in items):
                raise RuntimeError('Backend name encoding changed; inventory cannot be safely matched')
            by_identity = collections.defaultdict(list)
            for record in records:
                by_identity[(record['ID'], record['ResourceKey'])].append(record)
            path_dates = collections.defaultdict(set)
            for item in items:
                path_dates[item['Path']].add(item['ModTime'])
            entries, paths_seen = [], set()
            for item in items:
                path = item['Path']
                if '/' in path or '\n' in path or '\r' in path or path in ('', '.', '..') or item['Size'] < 0:
                    raise RuntimeError('Unsafe filename or invalid size')
                rec = lookup[path]
                capture_ms = dt.datetime.fromisoformat(item['ModTime'].replace('Z', '+00:00')).timestamp() * 1000
                candidates = [r for r in by_identity[(rec['ID'], rec['ResourceKey'])]
                              if r['Size'] == item['Size'] and r['AssetDate'] // 1000 == int(capture_ms // 1000)]
                if not candidates:
                    raise RuntimeError('Source identity/date/size changed while inventorying')
                rec = candidates[0]
                source_path = path
                date_variant = len(path_dates[path]) > 1
                if date_variant:
                    stem, ext = posixpath.splitext(path)
                    suffix = hashlib.sha256(item['ModTime'].encode()).hexdigest()[:12]
                    path = stem + '-icloud-date-' + suffix + ext
                key = (zone, rec['ID'], rec['ResourceKey'], rec['AssetDate'] // 1000)
                if key in seen:
                    continue
                seen.add(key)
                if path in paths_seen:
                    raise RuntimeError('Multiple resources map to one local file')
                paths_seen.add(path)
                entries.append({'path': path, 'source_path': source_path, 'date_variant': date_variant, 'size': item['Size'], 'capture_time': dt.datetime.fromtimestamp(rec['AssetDate'] / 1000, dt.timezone.utc).isoformat(timespec='milliseconds'),
                                'resource': rec, 'metadata': item.get('Metadata', {})})
            files_list = STATE / (tag + '.files')
            files_list.write_text(''.join(x['source_path'] + '\n' for x in entries if not x['date_variant']))
            groups.append({'source': source, 'destination': 'library/' + zone + '/' + album,
                           'files_list': files_list.name, 'entries': entries})
    plan = {'version': 1, 'created': dt.datetime.now(dt.timezone.utc).isoformat(),
            'groups': groups, 'files': sum(len(g['entries']) for g in groups),
            'bytes': sum(e['size'] for g in groups for e in g['entries'])}
    save(STATE / 'plan.json', plan)
    return plan

def counts(plan, verify_dates=False):
    done = size = 0
    for group in plan['groups']:
        for entry in group['entries']:
            path = ROOT / group['destination'] / entry['path']
            if path.is_file() and path.stat().st_size == entry['size']:
                if verify_dates:
                    expected = dt.datetime.fromisoformat(entry['capture_time'].replace('Z', '+00:00')).timestamp()
                    if abs(path.stat().st_mtime - expected) >= 1:
                        raise RuntimeError('Capture timestamp verification failed')
                done += 1
                size += entry['size']
    return done, size

def download_date_variant(group, entry, destination):
    # Copy from the album listing: treating an encoded filename as a remote
    # root can turn the fullwidth slash in a CloudKit ID into a directory.
    key = hashlib.sha256((group['source'] + '/' + entry['source_path']).encode()).hexdigest()
    cache = STATE / 'variant-resources' / key
    cache.mkdir(parents=True, exist_ok=True)
    source = cache / entry['source_path']
    if not source.exists():
        files = cache / 'source.files'
        files.write_text(entry['source_path'] + '\n')
        run(['copy', group['source'], str(cache), '--files-from-raw', str(files), '--immutable'])
    if source.stat().st_size != entry['size']:
        raise RuntimeError('Date variant source size verification failed')
    target = destination / entry['path']
    with source.open('rb') as stream:
        expected = hashlib.file_digest(stream, 'sha256').hexdigest()
    if target.exists():
        with target.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise RuntimeError('Existing date variant differs; refusing to overwrite it')
    else:
        temp = target.with_name(target.name + '.variant.partial')
        shutil.copyfile(source, temp)
        capture = dt.datetime.fromisoformat(entry['capture_time']).timestamp()
        os.utime(temp, (capture, capture))
        temp.replace(target)
    capture = dt.datetime.fromisoformat(entry['capture_time']).timestamp()
    os.utime(target, (capture, capture))

def main():
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True)
    lock = (STATE / 'download.lock').open('w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    plan_file = STATE / 'plan.json'
    plan = json.loads(plan_file.read_text()) if plan_file.exists() else make_plan()
    done, size = counts(plan)
    imported = 0
    receipts = STATE / 'imported.jsonl'
    if receipts.exists():
        imported = sum(json.loads(line)['bytes'] for line in receipts.read_text().splitlines(keepends=True) if line.endswith('\n'))
    copies = 2 if os.environ.get('ICLOUD_IMPORT_ENABLED') == 'true' else 1
    if shutil.disk_usage(ROOT).free < copies * plan['bytes'] - size - imported + 50 * 2**30:
        raise RuntimeError('Insufficient space: preserve a 50 GiB free-space reserve')
    (STATE / 'error.json').unlink(missing_ok=True)
    save(STATE / 'status.json', {'phase': 'downloading', 'total_files': plan['files'],
                               'total_bytes': plan['bytes'], 'already_complete': done,
                               'started': dt.datetime.now(dt.timezone.utc).isoformat()})
    print(f"Downloading snapshot: {plan['files']} files, {plan['bytes']} bytes; {done} already present", flush=True)
    for group in plan['groups']:
        if not group['entries']:
            continue
        destination = ROOT / group['destination']
        destination.mkdir(parents=True, exist_ok=True)
        if any(not e['date_variant'] for e in group['entries']):
            run(['copy', group['source'], str(destination), '--files-from-raw', str(STATE / group['files_list']),
             '--immutable', '--metadata', '--transfers', '4', '--checkers', '8',
                 '--multi-thread-streams', '2', '--stats', '1m', '--stats-one-line', '--log-level', 'INFO'])
        for entry in group['entries']:
            if not entry['date_variant']:
                continue
            download_date_variant(group, entry, destination)
    done, size = counts(plan, verify_dates=True)
    if done != plan['files'] or size != plan['bytes']:
        raise RuntimeError('Final size/count verification failed')
    save(STATE / 'status.json', {'phase': 'complete', 'files': done, 'bytes': size,
                               'dates_verified': True, 'completed': dt.datetime.now(dt.timezone.utc).isoformat()})
    print('Snapshot download complete; file counts, sizes and capture timestamps verified. Waiting idle.', flush=True)
    while True:
        time.sleep(3600)

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        if STATE.exists():
            save(STATE / 'error.json', {'time': dt.datetime.now(dt.timezone.utc).isoformat(), 'error': str(exc)})
        print(str(exc), flush=True)
        raise SystemExit(1)
