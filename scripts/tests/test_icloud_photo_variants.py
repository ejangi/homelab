import importlib.util
import hashlib
import pathlib
import unittest

spec=importlib.util.spec_from_file_location('variants',pathlib.Path(__file__).parents[1]/'plan-icloud-photo-variants.py')
variants=importlib.util.module_from_spec(spec);spec.loader.exec_module(variants)

class IdentityTests(unittest.TestCase):
    def plan(self, rows):
        entries=[];receipts=[]
        for ident,kind,name,date in rows:
            entries.append({'path':name,'size':1,'capture_time':date,'resource':{'ID':ident,'ResourceKey':kind,'AssetDate':1000}})
            receipts.append({'key':hashlib.sha256(('library/PrimarySync/All Photos\0'+name).encode()).hexdigest(),'file_id':len(entries),'bytes':1,'capture_time':date,'sha256':'a'*64,'path':'Photos/iCloud Photos/'+name})
        return {'groups':[{'destination':'library/PrimarySync/All Photos','entries':entries}]},receipts
    def build(self, rows, links):
        plan,receipts=self.plan(rows)
        return variants.build(plan,receipts,{'listing_exit_code':0,'conflicting_asset_ids':[],'links':links},'user')
    def test_source_identity_over_names(self):
        result=self.build([('master','resOriginalRes','camera.NEF','date'),('asset','resJPEGFullRes','unrelated-name.jpg','date')],[{'asset_id':'asset','master_id':'master','asset_date_ms':1000}])
        self.assertEqual(len(result['pairs']),1)
    def test_same_name_date_different_identity_remains_unpaired(self):
        result=self.build([('master','resOriginalRes','a.HEIC','date'),('asset','resJPEGFullRes','a-edited.jpg','date')],[{'asset_id':'asset','master_id':'different','asset_date_ms':1000}])
        self.assertEqual(result['pairs'],[])
    def test_date_variants_not_cross_paired(self):
        result=self.build([('master','resOriginalRes','a.HEIC','date1'),('asset','resJPEGFullRes','a-edited.jpg','date2')],[{'asset_id':'asset','master_id':'master','asset_date_ms':1000}])
        self.assertEqual(result['pairs'],[])
    def test_shared_master_raw_and_rendered(self):
        result=self.build([('master','resOriginalRes','a.NEF','date'),('master','resOriginalAltRes','a.JPG','date')],[])
        self.assertEqual(result['pairs'][0]['evidence'],'shared-master-raw')
    def test_changed_source_date_rejected(self):
        result=self.build([('master','resOriginalRes','a.HEIC','date'),('asset','resJPEGFullRes','a-edited.jpg','date')],[{'asset_id':'asset','master_id':'master','asset_date_ms':2000}])
        self.assertEqual(result['pairs'],[])
        self.assertEqual(result['review'][0]['reason'],'missing-or-changed-source-link')

if __name__=='__main__':unittest.main()
