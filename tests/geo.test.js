import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionBounds, pixelWindow, transformBounds, previewSize } from '../src/geo.js';

test('bounding box preserves longitude / latitude axis order', () => {
  assert.deepEqual(selectionBounds('bounds', { north: 33, west: 76, south: 32, east: 77 }), [76, 32, 77, 33]);
});
test('center dimensions produce the specified ground size near the equator', () => {
  const [w, s, e, n] = selectionBounds('center', { lat: 0, lon: 0, width: 1000, height: 2000 });
  assert.ok(Math.abs((e - w) * Math.PI / 180 * 6371008.8 - 1000) < .01);
  assert.ok(Math.abs((n - s) * Math.PI / 180 * 6371008.8 - 2000) < .01);
});
test('invalid, empty, reversed and antimeridian coordinates are rejected', () => {
  for (const values of [{ north: '', west: 0, south: -1, east: 1 }, { north: 10, south: 20, west: 0, east: 1 }, { north: 10, south: 0, west: 170, east: -170 }]) assert.throws(() => selectionBounds('bounds', values));
  assert.throws(() => selectionBounds('center', { lat: 0, lon: 180, width: 1000, height: 1000 }));
  assert.throws(() => selectionBounds('center', { lat: 0, lon: 0, width: -1, height: 10 }));
});
const image = { getOrigin: () => [100, 200], getResolution: () => [2, -2], getWidth: () => 100, getHeight: () => 100 };
test('maps coordinates to a north-up source pixel window', () => {
  assert.deepEqual(pixelWindow(image, [120, 140, 160, 180]), { window: [10, 10, 30, 30], clipped: false });
});
test('clips partial overlap and rejects non-overlapping selections', () => {
  assert.deepEqual(pixelWindow(image, [80, 140, 160, 220]), { window: [0, 0, 30, 30], clipped: true });
  assert.throws(() => pixelWindow(image, [500, 500, 600, 600]), /does not overlap/);
});
test('projected bounds round-trip between WGS84 and Web Mercator', () => {
  const bounds = [76, 32, 77, 33];
  const projected = transformBounds(bounds, 'EPSG:4326', 'EPSG:3857');
  const restored = transformBounds(projected, 'EPSG:3857', 'EPSG:4326');
  restored.forEach((n, i) => assert.ok(Math.abs(n - bounds[i]) < 1e-8));
});
test('large previews stay bounded and preserve aspect ratio', () => {
  assert.deepEqual(previewSize(28000, 14000), [2048, 1024]);
  assert.deepEqual(previewSize(12, 30000), [1, 2048]);
  assert.deepEqual(previewSize(28000, 14000, 4096), [4096, 2048]);
  assert.deepEqual(previewSize(512, 256, 4096), [512, 256]);
});
