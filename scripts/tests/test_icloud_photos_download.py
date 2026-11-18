import datetime as dt
import os
from pathlib import Path
import runpy
import tempfile
import unittest

worker = runpy.run_path(str(Path(__file__).parents[1] / 'icloud-photos-download.py'), run_name='worker_test')

class DownloadSafetyTests(unittest.TestCase):
    def test_colliding_names_retain_distinct_assets_and_collapse_repeated_pages(self):
        records = [{'Filename': 'IMG.HEIC', 'ID': i, 'ResourceKey': 'original'} for i in ['one', 'two', 'two']]
        result = worker['resolved_records'](records)
        self.assertEqual(set(result), {'IMG_one.HEIC', 'IMG_two.HEIC'})
        self.assertEqual(result['IMG_two.HEIC']['ID'], 'two')

    def test_ambiguous_resources_cannot_overwrite_each_other(self):
        records = [{'Filename': 'IMG.HEIC', 'ID': 'same', 'ResourceKey': r} for r in ['first', 'second']]
        with self.assertRaises(RuntimeError):
            worker['resolved_records'](records)

    def test_date_variants_use_album_listing_and_keep_independent_dates(self):
        function = worker['download_date_variant']
        globals_ = function.__globals__
        previous = {key: globals_[key] for key in ['STATE', 'run']}
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            destination = root / 'photos'
            destination.mkdir()
            name = 'photo_cloud／identifier.jpg'
            calls = []
            def copy(args):
                self.assertEqual(args[:2], ['copy', 'remote:PrimarySync/All Photos'])
                self.assertEqual(Path(args[4]).read_text(), name + '\n')
                (Path(args[2]) / name).write_bytes(b'photo')
                calls.append(args)
            globals_['STATE'] = root / 'state'
            globals_['run'] = copy
            try:
                group = {'source': 'remote:PrimarySync/All Photos'}
                for year in [2020, 2021]:
                    entry = {'source_path': name, 'path': f'variant-{year}.jpg',
                             'size': 5, 'capture_time': f'{year}-01-01T00:00:00+00:00'}
                    function(group, entry, destination)
                self.assertEqual(len(calls), 1)
                for year in [2020, 2021]:
                    file = destination / f'variant-{year}.jpg'
                    self.assertEqual(file.read_bytes(), b'photo')
                    self.assertEqual(dt.datetime.fromtimestamp(file.stat().st_mtime, dt.timezone.utc).year, year)
            finally:
                globals_.update(previous)

    def test_resume_ignores_incomplete_files_and_verifies_capture_date(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            worker['counts'].__globals__['ROOT'] = root
            epoch = 1577836800
            plan = {'groups': [{'destination': 'library', 'entries': [
                {'path': 'complete.jpg', 'size': 3, 'capture_time': '2020-01-01T00:00:00Z'},
                {'path': 'incomplete.jpg', 'size': 5, 'capture_time': '2020-01-01T00:00:00Z'},
            ]}]}
            (root / 'library').mkdir()
            for name in ['complete.jpg', 'incomplete.jpg']:
                f = root / 'library' / name
                f.write_bytes(b'abc')
                os.utime(f, (epoch, epoch))
            self.assertEqual(worker['counts'](plan, verify_dates=True), (1, 3))
            os.utime(root / 'library/complete.jpg', (epoch + 3600, epoch + 3600))
            with self.assertRaises(RuntimeError):
                worker['counts'](plan, verify_dates=True)

if __name__ == '__main__':
    unittest.main()
