import test from 'node:test';
import assert from 'node:assert/strict';
import { minimumZoom, cameraZoom, defaultCameraWindow, clampCameraWindow, zoomCameraWindow, rasterLayerStyle } from '../src/camera.js';

const dataset = { width: 47490, height: 47738 };
const viewport = { width: 1345, height: 662 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.00001, `${a} differs from ${b}`);
const inside = window => {
  assert.ok(window[0] >= -0.00001 && window[1] >= -0.00001);
  assert.ok(window[2] <= dataset.width + 0.00001 && window[3] <= dataset.height + 0.00001);
};

test('default matches the screenshot: about 204% and fills every edge', () => {
  const view = defaultCameraWindow(dataset, viewport);
  near(cameraZoom(dataset, viewport, view), minimumZoom(dataset, viewport));
  assert.ok(minimumZoom(dataset, viewport) > 2 && minimumZoom(dataset, viewport) < 2.1);
  near(view[2] - view[0], dataset.width);
  const layer = rasterLayerStyle([0, 0, dataset.width, dataset.height], view, viewport);
  assert.ok(layer.left <= 0 && layer.top <= 0);
  assert.ok(layer.left + layer.width >= viewport.width - 0.00001);
  assert.ok(layer.top + layer.height >= viewport.height - 0.00001);
});

test('repeated zoom-out stays locked at the screenshot level', () => {
  let view = defaultCameraWindow(dataset, viewport);
  const first = [...view];
  for (let i = 0; i < 100; i++) view = zoomCameraWindow(dataset, viewport, view, .5, .1, .9);
  view.forEach((v, i) => near(v, first[i]));
});

test('resizing to a square cannot lower the chosen 204% floor', () => {
  const square = { width: 800, height: 800 };
  near(minimumZoom(dataset, square), 2.04);
  const view = zoomCameraWindow(dataset, square, defaultCameraWindow(dataset, square), .001);
  near(cameraZoom(dataset, square, view), 2.04);
});

test('zoom remains anchored at the pointer and respects the maximum', () => {
  const view = defaultCameraWindow(dataset, viewport);
  const zoomed = zoomCameraWindow(dataset, viewport, view, 3, .4, .6);
  near(view[0] + .4 * (view[2] - view[0]), zoomed[0] + .4 * (zoomed[2] - zoomed[0]));
  near(view[1] + .6 * (view[3] - view[1]), zoomed[1] + .6 * (zoomed[3] - zoomed[1]));
  const deepest = zoomCameraWindow(dataset, viewport, zoomed, 1000);
  near(cameraZoom(dataset, viewport, deepest), 256);
});

test('panning is clamped at all raster edges without changing viewport shape', () => {
  const zoomed = zoomCameraWindow(dataset, viewport, defaultCameraWindow(dataset, viewport), 4);
  for (const dx of [-1e6, 1e6]) for (const dy of [-1e6, 1e6]) {
    const moved = clampCameraWindow(dataset, viewport, [zoomed[0] + dx, zoomed[1] + dy, zoomed[2] + dx, zoomed[3] + dy]);
    inside(moved);
    near((moved[2] - moved[0]) / (moved[3] - moved[1]), viewport.width / viewport.height);
  }
});

test('a portrait resize still fills the viewport and keeps the raster in bounds', () => {
  const portrait = { width: 400, height: 800 };
  const view = clampCameraWindow(dataset, portrait, defaultCameraWindow(dataset, viewport));
  inside(view);
  near((view[2] - view[0]) / (view[3] - view[1]), .5);
});

test('a loaded source window covers the exact viewport without stretching the overview', () => {
  const view = zoomCameraWindow(dataset, viewport, defaultCameraWindow(dataset, viewport), 5);
  const layer = rasterLayerStyle(view, view, viewport);
  near(layer.left, 0); near(layer.top, 0);
  near(layer.width, viewport.width); near(layer.height, viewport.height);
});

