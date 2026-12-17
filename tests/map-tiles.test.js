import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleMapTiles, intersectsView } from '../src/mapTiles.js';
import { cameraZoom, defaultCameraWindow, zoomCameraWindow } from '../src/camera.js';

const dataset = { width: 47490, height: 47738, localRasterName: 'region_25km_z18.tif', revision: 'version-1' };
const viewport = { width: 1345, height: 662 };

test('the blurry 5005% example requests native source tiles rather than enlarging its overview', () => {
  const view = zoomCameraWindow(dataset, viewport, defaultCameraWindow(dataset, viewport), 50.05 / cameraZoom(dataset, viewport, defaultCameraWindow(dataset, viewport)));
  const tiles = visibleMapTiles(dataset, view, viewport);
  assert.ok(tiles.length > 0 && tiles.length < 25);
  assert.ok(tiles.every(tile => tile.level === 0));
  assert.ok(tiles.every(tile => tile.window[2] - tile.window[0] <= 512 && tile.window[3] - tile.window[1] <= 512));
});

test('virtual-atlas viewing extent loads source windows at the same or finer sampling', () => {
  const view = [10000, 10000, 23450, 16620]; // Ten source pixels per screen pixel.
  const tiles = visibleMapTiles(dataset, view, viewport);
  assert.ok(tiles.every(tile => tile.level === 3));
  assert.ok(tiles.every(tile => tile.window[2] - tile.window[0] <= 4096));
  assert.ok(visibleMapTiles(dataset, view, viewport, 2).every(tile => tile.level === 2));
});

test('tile grid stays in raster bounds at the edges and prioritizes the center', () => {
  const view = [46390, 47000, 47490, 47738];
  const tiles = visibleMapTiles(dataset, view, viewport);
  assert.ok(tiles.every(tile => tile.window[0] >= 0 && tile.window[1] >= 0 && tile.window[2] <= dataset.width && tile.window[3] <= dataset.height));
  assert.ok(tiles.every(tile => intersectsView(tile, view)));
  assert.deepEqual(tiles.map(tile => tile.distance), tiles.map(tile => tile.distance).sort((a, b) => a - b));
  const url = new URL(tiles[0].url, 'http://localhost');
  assert.equal(url.searchParams.get('revision'), 'version-1');
});

test('default context is served from the overview level and extended zoom reaches 256x', () => {
  const initial = defaultCameraWindow(dataset, viewport);
  assert.ok(visibleMapTiles(dataset, initial, viewport).every(tile => tile.level >= 4));
  const closest = zoomCameraWindow(dataset, viewport, initial, 1000);
  assert.ok(Math.abs(cameraZoom(dataset, viewport, closest) - 256) < 1e-6);
  assert.ok(visibleMapTiles(dataset, closest, viewport).every(tile => tile.level === 0));
});
