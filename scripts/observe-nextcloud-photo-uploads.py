#!/usr/bin/env python3
"""Observe a short iOS auto-upload test without changing Nextcloud or uploads.

Private snapshots/reports live on the system disk, outside this repository.
Only new or changed files are read for hashes; the imported library uses its
existing SHA-256 receipts. Unmatched bytes do not prove a different capture.
"""
import argparse
import collections
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_STATE = Path.home()/'.local/state/nextcloud-photo-upload-test'
HELPER = ROOT/'scripts/nextcloud-photo-upload-snapshot.php'

def save(path, value):
    temporary=path.with_suffix('.tmp')
    with temporary.open('w') as stream: json.dump(value, stream)
    temporary.chmod(0o600); temporary.replace(path)

def server(user, mode='snapshot', ids=None):
    command=['docker','compose','exec','-T','-u','www-data','-e',f'UPLOAD_TEST_USER={user}','-e',f'UPLOAD_TEST_MODE={mode}']
    if ids is not None: command += ['-e','UPLOAD_TEST_IDS='+json.dumps(ids)]
    result=subprocess.run(command+['nextcloud','php'],input=HELPER.read_text(),text=True,capture_output=True,cwd=ROOT,timeout=180)
    if result.returncode: raise RuntimeError('Nextcloud observer query failed; no upload settings were changed')
    try: return json.loads(result.stdout)
    except ValueError: raise RuntimeError('Unexpected Nextcloud response; no upload settings were changed') from None

def compare(before, after):
    old={row['fileid']:row for row in before['files']}
    new={row['fileid']:row for row in after['files']}
    created=[row for key,row in new.items() if key not in old]
    changed=[row for key,row in new.items() if key in old and any(row[k]!=old[key][k] for k in ['size','etag','mtime'])]
    renamed=[row for key,row in new.items() if key in old and row['path']!=old[key]['path']]
    return created, changed, renamed, sorted(old.keys()-new.keys())

def classify(row, hashed, index):
    if not hashed or not hashed.get('stable') or hashed.get('etag')!=row['etag']:
        return {'classification':'unavailable-or-changing'}
    matches=index.get((row['size'],hashed['sha256']),[])
    return {'sha256':hashed['sha256'], 'classification':'exact-imported-copy' if matches else 'unmatched-bytes',
            'import_matches':[{'file_id':m['file_id'],'path':m['path']} for m in matches]}

def request_summary(since, user):
    command=['docker','compose','logs','--since',since,'--no-color','nextcloud']
    result=subprocess.run(command,capture_output=True,text=True,cwd=ROOT,timeout=30)
    counts=collections.Counter()
    for line in result.stdout.splitlines():
        # Keep aggregate request metadata only. Never persist the raw access log,
        # query strings, headers, cookies, credentials, or photo contents.
        match=re.search(r'"(PUT|MOVE|MKCOL|DELETE) ([^ ?]+)[^"\n]*" (\d{3})',line)
        if not match or 'Nextcloud-iOS/' not in line: continue
        method,path,status=match.groups()
        kind=next((k for k in ['files','uploads'] if f'/dav/{k}/{user}/' in path),None)
        if kind: counts[(method,kind,status)]+=1
    return [{'method':m,'route':k,'status':int(s),'count':n} for (m,k,s),n in sorted(counts.items())]

def start(args):
    if (args.state/'baseline.json').exists():
        raise RuntimeError('This observation already has a baseline; use a new --state directory for another test')
    started=dt.datetime.now(dt.timezone.utc).isoformat()
    baseline=server(args.user)
    receipts=[json.loads(line) for line in args.receipts.read_text().splitlines() if line]
    baseline['started']=started
    save(args.state/'import-receipts.json',receipts)
    save(args.state/'baseline.json',baseline)
    print(json.dumps({'ready':True,'user':args.user,'baseline_files':len(baseline['files']),
                      'import_receipts':len(receipts),'state':str(args.state),'started':started}))

def report(args):
    baseline=json.loads((args.state/'baseline.json').read_text())
    current=server(baseline['user'])
    created,changed,renamed,removed=compare(baseline,current)
    cache_path=args.state/'hash-cache.json'
    cache=json.loads(cache_path.read_text()) if cache_path.exists() else {}
    candidates=created+changed
    for offset in range(0,len(candidates),50):
        batch=candidates[offset:offset+50]
        missing=[r['fileid'] for r in batch if cache.get(str(r['fileid']),{}).get('etag')!=r['etag']
                 or not cache.get(str(r['fileid']),{}).get('stable')]
        if missing:
            for row in server(baseline['user'],'hash',missing):cache[str(row['file_id'])]=row
            save(cache_path,cache)
    receipts=json.loads((args.state/'import-receipts.json').read_text())
    index=collections.defaultdict(list)
    by_id={row['file_id']:row for row in receipts}
    for row in receipts:index[(row['bytes'],row['sha256'])].append(row)
    classified=[]
    for row in candidates:
        result={**row,'change':'created' if row in created else 'updated',**classify(row,cache.get(str(row['fileid'])),index)}
        if row['fileid'] in by_id:
            result['original_import_bytes_preserved']=result.get('sha256')==by_id[row['fileid']]['sha256'] if result.get('sha256') else None
        classified.append(result)
    groups=collections.defaultdict(list)
    for row in classified:
        if row.get('sha256'):groups[row['sha256']].append(row['fileid'])
    requests=request_summary(baseline['started'],baseline['user'])
    summary={'new_files':len(created),'updated_files':len(changed),'renamed_files':len(renamed),'removed_files':len(removed),
             'new_bytes':sum(r['size'] for r in created),
             'new_file_matches':dict(collections.Counter(r['classification'] for r in classified if r['change']=='created')),
             'imported_files_with_changed_bytes':sum(r.get('original_import_bytes_preserved') is False for r in classified),
             'duplicate_groups_within_test':sum(len(ids)>1 for ids in groups.values()),
             'new_file_parent_folders':sorted({str(Path(r['path']).parent) for r in created}),
             'ios_write_requests':requests}
    save(args.state/'report.json',{'observed':dt.datetime.now(dt.timezone.utc).isoformat(),'summary':summary,'files':classified,
                                   'renamed':renamed,'removed_file_ids':removed,
                                   'duplicate_groups':[ids for ids in groups.values() if len(ids)>1]})
    print(json.dumps(summary))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['start','report'])
    parser.add_argument('--user',default='ejangi')
    parser.add_argument('--state',type=Path,default=DEFAULT_STATE)
    parser.add_argument('--receipts',type=Path,default=Path('/mnt/storage/icloud-photos-download/state/imported.jsonl'))
    args=parser.parse_args();os.umask(0o077);args.state.mkdir(parents=True,exist_ok=True);args.state.chmod(0o700)
    try:(start if args.action=='start' else report)(args)
    except (OSError,RuntimeError,subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')

if __name__=='__main__':main()
