import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDemo, readTile, openDataset } from '../src/raster.js';
import { selectionBounds } from '../src/geo.js';
import { writeArrayBuffer } from 'geotiff';

test('demo GeoTIFF can be decoded in full and cropped with both input modes', async () => {
  const dataset = await makeDemo();
  assert.equal(dataset.projection.label, 'EPSG:4326');
  const full = await readTile(dataset);
  assert.equal(full.rasters[0].length, 900 * 700);
  assert.ok(full.rasters[0].some(value => value > 100));
  for (const bounds of [[76.9, 32.1, 77.3, 32.4], selectionBounds('center', { lat: 32.3, lon: 77.1, width: 10000, height: 10000 })]) {
    const tile = await readTile(dataset, bounds);
    assert.ok(tile.width < full.width && tile.height < full.height);
    assert.equal(tile.rasters[0].length, tile.width * tile.height);
    assert.equal(tile.clipped, false);
  }
  const clipped = await readTile(dataset, [76, 32.1, 77.3, 33]);
  assert.equal(clipped.clipped, true);
  await assert.rejects(readTile(dataset, [0, 0, 1, 1]), /does not overlap/);
});

test('RGB GeoTIFF preserves distinct channels and source pixel values', async () => {
  const buffer = writeArrayBuffer(new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]), {
    width: 2, height: 2, SamplesPerPixel: 3, BitsPerSample: [8, 8, 8], PhotometricInterpretation: 2,
    GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, ModelPixelScale: [1, 1, 0], ModelTiepoint: [0, 0, 0, 70, 30, 0],
  });
  const dataset = await openDataset(buffer);
  const tile = await readTile(dataset);
  assert.equal(tile.rgb, true);
  assert.equal(dataset.bands, 3);
  assert.deepEqual(Array.from(tile.rasters[0]), [10, 40, 70, 100]);
  assert.deepEqual(Array.from(tile.rasters[2]), [30, 60, 90, 120]);
});
