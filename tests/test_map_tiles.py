import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import ColorInterp
from rasterio.transform import from_origin

from pipeline import server


class RasterMapTileTests(unittest.TestCase):
    def setUp(self):
        self.test_root = (server.ROOT / 'tmp').resolve()
        self.temporary = tempfile.TemporaryDirectory(dir=self.test_root)
        self.folder = Path(self.temporary.name)
        self.source = self.folder / 'fixture.tif'
        y, x = np.indices((730, 1100))
        self.pixels = np.array([x % 256, y % 256, (x + y) % 256], dtype=np.uint8)
        with rasterio.open(self.source, 'w', driver='GTiff', width=1100, height=730,
                           count=3, dtype='uint8', tiled=True, blockxsize=256, blockysize=256,
                           transform=from_origin(0, 730, 1, 1), crs='EPSG:3857') as ds:
            ds.write(self.pixels)
            ds.colorinterp = (ColorInterp.red, ColorInterp.green, ColorInterp.blue)
        stat = self.source.stat()
        self.args = (str(self.source), stat.st_mtime_ns, stat.st_size)
        self.root_patch = patch.object(server, 'ROOT', self.folder)
        self.root_patch.start()
        server.raster_map_tile.cache_clear()

    def tearDown(self):
        self.root_patch.stop()
        server.raster_map_tile.cache_clear()
        self.assertTrue(self.folder.resolve().is_relative_to(self.test_root))
        self.temporary.cleanup()

    def test_native_tile_matches_original_source_pixels_exactly(self):
        image = np.asarray(Image.open(io.BytesIO(server.raster_map_tile(*self.args, 0, 1, 0))))
        np.testing.assert_array_equal(image[:, :, :3], np.moveaxis(self.pixels[:, :512, 512:1024], 0, -1))
        self.assertTrue(np.all(image[:, :, 3] == 255))

    def test_edge_tile_keeps_its_real_extent(self):
        image = Image.open(io.BytesIO(server.raster_map_tile(*self.args, 1, 1, 0)))
        self.assertEqual(image.size, (38, 365))

    def test_persistent_cache_avoids_reading_the_tiff_again(self):
        first = server.raster_map_tile(*self.args, 0, 0, 0)
        server.raster_map_tile.cache_clear()
        with patch.object(server.rasterio, 'open', side_effect=AssertionError('Source reopened')):
            self.assertEqual(server.raster_map_tile(*self.args, 0, 0, 0), first)

    def test_outside_and_invalid_tiles_are_rejected(self):
        for coordinates in [(-1, 0, 0), (0, -1, 0), (0, 100, 100)]:
            with self.assertRaises(ValueError):
                server.raster_map_tile(*self.args, *coordinates)


if __name__ == '__main__':
    unittest.main()
