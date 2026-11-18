#!/usr/bin/env python3
"""Build a private, dry-run pairing manifest from source identities and import receipts.

No filename/date-only matching. The Nextcloud import command rechecks file hashes
before applying this manifest. Inputs and output stay outside the repository.
"""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path

RAW = {'dng','cr2','cr3','nef','nrw','arw','raf','rw2','orf','pef','srw','raw','3fr','erf','kdc','mos','mrw','rwl','sr2','srf','x3f'}
ORIGINAL = {'resOriginalRes', 'resOriginalAltRes'}
EDITED = {'resJPEGFullRes', 'resVidFullRes'}

def build(plan, receipts, relationships, user):
    if relationships.get('listing_exit_code') != 0 or relationships.get('conflicting_asset_ids'):
        raise ValueError('Source relationship export is incomplete or conflicted')
    links = {r['asset_id']: r for r in relationships['links']}
    imported = {r['key']: r for r in receipts}
    groups = collections.defaultdict(list)
    issues = []
    for group in plan['groups']:
        if not group['destination'].endswith('/All Photos'):
            continue
        for entry in group['entries']:
            resource = entry['resource']; kind = resource['ResourceKey']
            if kind not in ORIGINAL | EDITED:
                continue  # Live Photo motion companions remain under native handling.
            key = hashlib.sha256((group['destination']+'\0'+entry['path']).encode()).hexdigest()
            receipt = imported.get(key)
            if not receipt or receipt['bytes'] != entry['size'] or receipt['capture_time'] != entry['capture_time']:
                issues.append({'reason':'missing-or-stale-receipt','key':key}); continue
            link = links.get(resource['ID']) if kind in EDITED else None
            if kind in EDITED and (not link or link.get('asset_date_ms') != resource['AssetDate']):
                issues.append({'reason':'missing-or-changed-source-link','key':key}); continue
            master = link['master_id'] if link else resource['ID']
            # Date variants are distinct imports: do not cross-pair adjusted captures.
            groups[(group['destination'],master,entry['capture_time'])].append((entry,receipt))
    pairs = []
    for (_,master,_), entries in groups.items():
        originals = [(e,r) for e,r in entries if e['resource']['ResourceKey'] in ORIGINAL]
        edits = [(e,r) for e,r in entries if e['resource']['ResourceKey'] in EDITED]
        if edits and not originals:
            issues.extend({'reason':'source-original-unavailable','file_id':r['file_id']} for e,r in edits)
            continue
        preferred = edits
        evidence = 'cloudkit-masterRef'
        if not preferred:
            raw = [(e,r) for e,r in originals if Path(e['path']).suffix.lower().lstrip('.') in RAW]
            rendered = [(e,r) for e,r in originals if Path(e['path']).suffix.lower() in {'.jpg','.jpeg','.heic','.heif','.png'}]
            if raw and len(rendered) == 1:
                originals = raw; preferred = rendered; evidence = 'shared-master-raw'
        for original, orig_receipt in originals:
            for edited, edit_receipt in preferred:
                if orig_receipt['file_id'] == edit_receipt['file_id']:
                    continue
                if Path(orig_receipt['path']).parent != Path(edit_receipt['path']).parent:
                    issues.append({'reason':'different-import-directories','file_id':orig_receipt['file_id']}); continue
                pairs.append({'original_id':orig_receipt['file_id'], 'edited_id':edit_receipt['file_id'],
                              'original_sha256':orig_receipt['sha256'], 'edited_sha256':edit_receipt['sha256'],
                              'source_master':master, 'source_asset':edited['resource']['ID'], 'evidence':evidence})
    originals = {p['original_id'] for p in pairs}; preferred = {p['edited_id'] for p in pairs}
    if originals & preferred:
        raise ValueError('Pair chains require review; no manifest written')
    return {'version':1,'user':user,'pairs':pairs,'review':issues}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive',type=Path,default=Path('/mnt/storage/icloud-photos-download'))
    parser.add_argument('--user',default='ejangi')
    args=parser.parse_args(); state=args.archive/'state'
    result=build(json.loads((state/'plan.json').read_text()),
                 [json.loads(line) for line in (state/'imported.jsonl').read_text().splitlines() if line],
                 json.loads((state/'source-relationships.json').read_text()),args.user)
    target=state/'bulk-pairs.json'; temporary=target.with_suffix('.tmp')
    with temporary.open('w') as stream: json.dump(result,stream)
    os.chmod(temporary,0o600); temporary.replace(target)
    print(json.dumps({'associations':len(result['pairs']), 'originals':len({p['original_id'] for p in result['pairs']}),
                      'preferred':len({p['edited_id'] for p in result['pairs']}),
                      'evidence':dict(collections.Counter(p['evidence'] for p in result['pairs'])),
                      'review':dict(collections.Counter(r['reason'] for r in result['review']))}))

if __name__=='__main__': main()
