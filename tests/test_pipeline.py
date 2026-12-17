import csv
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
import rasterio
from rasterio.transform import from_origin, Affine
from rasterio.enums import ColorInterp

from pipeline.preprocess import build_manifest, exclusive_output, read_rgb, run, starts


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / 'tmp' / 'tests'
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=self.test_root)
        self.folder = Path(self.temporary.name)

    def tearDown(self):
        self.assertTrue(self.folder.resolve().is_relative_to(self.test_root.resolve()))
        self.temporary.cleanup()

    def source(self, name='map.tif', width=135, height=113, count=3, dtype='uint8', nodata=None, transform=None, alpha=False):
        path = self.folder / name
        data = np.full((count, height, width), 128, dtype=dtype)
        if nodata is not None:
            data[:, :height//2] = nodata
        if alpha:
            data[-1] = 0
        with rasterio.open(path, 'w', driver='GTiff', width=width, height=height, count=count,
                           dtype=dtype, crs='EPSG:4326', transform=transform or from_origin(76, 32, .001, .001), nodata=nodata) as ds:
            ds.write(data)
            if alpha: ds.colorinterp = (ColorInterp.red, ColorInterp.green, ColorInterp.blue, ColorInterp.alpha)
        return path

    def test_stride_covers_every_pixel_without_redundant_trailing_tiles(self):
        for length in [1, 64, 65, 100, 128, 135, 256]:
            for stride in [1, 16, 48, 64]:
                positions = starts(length, 64, stride)
                coverage = np.zeros(length, dtype=bool)
                for x in positions: coverage[x:min(length, x+64)] = True
                self.assertTrue(coverage.all())
                self.assertEqual(positions[-1] + 64 >= length, True)
                if len(positions) > 1: self.assertLess(positions[-2] + 64, length)
        self.assertEqual(starts(128, 64, 64), [0, 64])

    def test_no_gaps_allowed(self):
        with self.assertRaises(ValueError): starts(100, 64, 65)

    def test_manifest_has_real_coordinates_clipped_edges_and_stable_ids(self):
        path = self.source()
        manifest = build_manifest(path, 64, 48)
        self.assertEqual(manifest['grid'], {'rows': 3, 'cols': 3, 'count': 9})
        first, last = manifest['tiles'][0], manifest['tiles'][-1]
        self.assertAlmostEqual(first['west'], 76)
        self.assertAlmostEqual(first['north'], 32)
        self.assertAlmostEqual(first['center_lon'], 76.032)
        self.assertAlmostEqual(first['center_lat'], 31.968)
        self.assertEqual((last['width'], last['height']), (39, 17))
        self.assertTrue(last['edge'])
        self.assertEqual(manifest['dataset_id'], build_manifest(path, 64, 48)['dataset_id'])
        self.assertNotEqual(manifest['dataset_id'], build_manifest(path, 64, 32)['dataset_id'])
        self.assertEqual([t['embedding_row'] for t in manifest['tiles']], list(range(9)))

    def test_rotated_affine_corners_are_preserved(self):
        angle = np.deg2rad(10)
        affine = Affine(.001*np.cos(angle), -.001*np.sin(angle), 76, -.001*np.sin(angle), -.001*np.cos(angle), 32)
        path = self.source(transform=affine)
        first = build_manifest(path, 64, 48)['tiles'][0]
        expected = (affine.a*64 + affine.b*64 + affine.c, affine.d*64 + affine.e*64 + affine.f)
        np.testing.assert_allclose(first['corners_wgs84'][2], expected)

    def test_rgb_channel_selection_and_thumbnail_dimensions(self):
        path = self.source()
        tile = build_manifest(path, 64, 48)['tiles'][-1]
        with rasterio.open(path) as ds:
            image, valid = read_rgb(ds, tile, [1, 2, 3], 128)
        self.assertEqual(image.size, (128, 128))
        self.assertEqual(valid, 1)
        self.assertEqual(np.asarray(image)[0, 0].tolist(), [128, 128, 128])
        self.assertEqual(np.asarray(image)[-1, -1].tolist(), [0, 0, 0])

    def test_nodata_is_excluded_from_coverage(self):
        path = self.source(nodata=0)
        tile = build_manifest(path, 64, 48)['tiles'][0]
        with rasterio.open(path) as ds:
            _, valid = read_rgb(ds, tile, [1, 2, 3], 128)
        self.assertGreater(valid, 0)
        self.assertLess(valid, .2)

    def test_alpha_mask_prevents_embedding_empty_areas(self):
        path = self.source(count=4, alpha=True)
        tile = build_manifest(path, 64, 48)['tiles'][0]
        with rasterio.open(path) as ds:
            _, valid = read_rgb(ds, tile, [1, 2, 3], 128)
        self.assertEqual(valid, 0)

    def test_six_band_data_requires_explicit_rgb_selection(self):
        path = self.source(count=6, dtype='uint16')
        manifest = build_manifest(path, 64, 48, [4, 3, 2])
        self.assertEqual(manifest['config']['bands'], [4, 3, 2])
        with rasterio.open(path) as ds:
            image, _ = read_rgb(ds, manifest['tiles'][0], [4, 3, 2], 128)
        self.assertEqual(np.asarray(image).dtype, np.uint8)
        with self.assertRaises(ValueError): build_manifest(path, 64, 48, [7, 3, 2])

    def test_index_only_csv_does_not_fabricate_embeddings(self):
        path = self.source()
        output = self.folder / 'index'
        run(path, 64, 48, index_only=True, output=output)
        with (output / 'tiles.csv').open(newline='', encoding='utf-8') as handle:
            rows = list(csv.DictReader(handle))
        self.assertEqual(len(rows), 9)
        self.assertTrue(all(row['embedding'] == '' and row['embedding_status'] == 'pending' for row in rows))
        self.assertFalse((output / 'embeddings.npy').exists())
        self.assertEqual(json.loads((output / 'status.json').read_text())['phase'], 'indexed')

    def test_duplicate_jobs_cannot_lock_the_same_output(self):
        with exclusive_output(self.folder):
            with self.assertRaises(RuntimeError):
                with exclusive_output(self.folder): pass


if __name__ == '__main__':
    unittest.main()
