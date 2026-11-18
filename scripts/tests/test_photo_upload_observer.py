import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('observer',Path(__file__).parents[1]/'observe-nextcloud-photo-uploads.py')
observer=importlib.util.module_from_spec(spec);spec.loader.exec_module(observer)

def file(ident=1,path='Photos/a.HEIC',size=12,etag='a',mtime=10):
    return dict(fileid=ident,path=path,size=size,etag=etag,mtime=mtime)

class ObserverTests(unittest.TestCase):
    def test_detects_new_files_and_same_id_overwrites(self):
        before={'files':[file()]};after={'files':[file(size=15,etag='b'),file(2)]}
        new,changed,renamed,removed=observer.compare(before,after)
        self.assertEqual([r['fileid'] for r in new],[2]);self.assertEqual([r['fileid'] for r in changed],[1])
        self.assertEqual(renamed,[]);self.assertEqual(removed,[])
    def test_renames_and_deletions_are_separate(self):
        before={'files':[file(),file(2)]};after={'files':[file(path='Photos/new-name.HEIC')]}
        new,changed,renamed,removed=observer.compare(before,after)
        self.assertEqual(new,[]);self.assertEqual(changed,[])
        self.assertEqual(len(renamed),1);self.assertEqual(removed,[2])
    def test_hash_match_ignores_filename_and_destination(self):
        row=file(path='InstantUpload/renamed.HEIC');hashed={'stable':True,'etag':'a','sha256':'abc'}
        index={(12,'abc'):[{'file_id':99,'path':'Photos/iCloud Photos/original.HEIC'}]}
        result=observer.classify(row,hashed,index)
        self.assertEqual(result['classification'],'exact-imported-copy');self.assertEqual(result['import_matches'][0]['file_id'],99)
    def test_unmatched_hash_does_not_claim_new_capture(self):
        self.assertEqual(observer.classify(file(),{'stable':True,'etag':'a','sha256':'different'}, {})['classification'],'unmatched-bytes')
    def test_changing_or_stale_hash_is_not_used(self):
        for hashed in [None,{'stable':False,'etag':'a'},{'stable':True,'etag':'old'}]:
            self.assertEqual(observer.classify(file(),hashed,{})['classification'],'unavailable-or-changing')

if __name__=='__main__':unittest.main()
