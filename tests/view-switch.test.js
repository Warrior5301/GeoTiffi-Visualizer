import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { preferredSource, indexForSource, DEFAULT_SOURCE } from '../src/catalog.js';

const sources = [{ name: 'both_sites_55km_30cm.tif', size_bytes: 130300754964 },
  { name: DEFAULT_SOURCE, size_bytes: 6635733877 }];
const run = 'region_25km_z18/2048-1536-b1-2-3';
const indexOnlyRun = 'region_25km_z18/1024-768-b1-2-3';
const indexes = [
  { source: DEFAULT_SOURCE, run_id: run, config: { tile_size: 2048, stride: 1536 } },
  { source: DEFAULT_SOURCE, run_id: indexOnlyRun, config: { tile_size: 1024, stride: 768 } },
];

test('default source and index always agree even when the large TIFF sorts first', () => {
  assert.equal(preferredSource(sources), DEFAULT_SOURCE);
  assert.equal(indexForSource(indexes, DEFAULT_SOURCE), run);
  assert.equal(indexForSource(indexes, sources[0].name, run), '');
  assert.equal(preferredSource([sources[0]]), '');
});

test('repeated toggles retain both viewers, selected source, tile size and coordinate zoom', async () => {
  const folder = path.resolve('tmp/view-switch-test');
  await mkdir(folder, { recursive: true });
  const bundle = path.join(folder, 'app.mjs');
  await build({ entryPoints: ['src/App.jsx'], outfile: bundle, bundle: true, platform: 'node', format: 'esm',
    packages: 'external', loader: { '.css': 'empty' },
    plugins: [{ name: 'small-raster-fixture', setup(builder) {
      builder.onLoad({ filter: /[\\/]src[\\/]raster\.js$/ }, () => ({ loader: 'js', contents: `
        const tile = window => ({ window, width:2, height:2, rgb:true,
          rasters:[new Uint8Array(4),new Uint8Array(4),new Uint8Array(4)],
          sourceWidth:window[2]-window[0], sourceHeight:window[3]-window[1], bounds:[112,28,113,29] });
        export const openDataset=async()=>({width:47490,height:47738,bands:3,
          image:{fileDirectory:{PhotometricInterpretation:2}},
          projection:{label:'EPSG:3857'},geographicBounds:[112,28,113,29]});
        export const makeDemo=openDataset;
        export const readRasterPreview=async(dataset,name,window=[0,0,47490,47738])=>{
          globalThis.__viewerReads++; return {...tile(window),overview:true,previewScaled:true};
        };
        export const readTileWindow=async(dataset,window)=>tile(window);
        export const readTile=async()=>tile([0,0,47490,47738]);
        export const paintRaster=()=>[0,255];
      ` }));
    } }] });
  const originals = Object.fromEntries(['fetch', 'window', 'document', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT', '__viewerReads']
    .map(key => [key, globalThis[key]]));
  const tiles = Array.from({ length: 4 }, (_, i) => ({ tile_id: `tile_${i}`, row: Math.floor(i / 2), col: i % 2,
    x: 0, y: 0, width: 2048, height: 2048, center_lat: 28.2, center_lon: 113.0,
    valid_fraction: 1, embedding_status: 'ready', edge: false }));
  const manifest = { dataset_id: 'test', source: { name: DEFAULT_SOURCE, width: 47490, height: 47738, crs: 'EPSG:3857' },
    grid: { count: 4, rows: 2, cols: 2 }, config: { tile_size: 2048, stride: 1536 },
    embedding: { completed: 4, status: 'complete', dimensions: 384, errors: 0 },
    progress: { phase: 'complete', completed: 4, total: 4 }, run_id: run, downloads: { csv: true, npy: true }, tiles };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__viewerReads = 0;
  const savedSettings = new Map();
  globalThis.window = { location: { origin: 'http://127.0.0.1:8010' }, devicePixelRatio: 1, innerWidth: 1920, innerHeight: 1080,
    localStorage: { getItem: key => savedSettings.get(key) ?? null, setItem: (key, value) => savedSettings.set(key, value) } };
  globalThis.document = { documentElement: { dataset: {} } };
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} };
  const builds = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('/api/preprocess')) {
      builds.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ run_id: run, running: false, source: DEFAULT_SOURCE }) };
    }
    if (new URL(url, window.location.origin).searchParams.get('run') === indexOnlyRun) {
      return { ok: true, json: async () => ({
        ...structuredClone(manifest), run_id: indexOnlyRun, downloads: { csv: true, npy: false },
        progress: { phase: 'indexed', completed: 4, total: 4 },
      }) };
    }
    return { ok: true, json: async () => String(url).startsWith('/api/catalog')
    ? { sources, indexes, model_available: true } : String(url).startsWith('/api/job') ? { running: false }
      : structuredClone(manifest) };
  };
  const nodeMock = () => ({ clientWidth: 1345, clientHeight: 662, scrollLeft: 0, scrollTop: 0,
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1345, height: 662 }) });
  let renderer;
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
  try {
    const { default: App } = await import(pathToFileURL(bundle).href);
    await act(async () => { renderer = create(React.createElement(App), { createNodeMock: nodeMock }); await settle(); });
    await act(settle);
    const root = renderer.root;
    const click = async label => act(async () => { root.findByProps({ 'aria-label': label }).props.onClick(); await settle(); });
    assert.equal(root.findByProps({ className: 'app-shell' }).props['data-theme'], 'light');
    await click('Switch to dark mode');
    assert.equal(root.findByProps({ className: 'app-shell' }).props['data-theme'], 'dark');
    assert.equal(document.documentElement.dataset.theme, 'dark');
    assert.equal(savedSettings.get('terra-theme'), 'dark');
    assert.equal(root.findAllByType('header').length, 1);
    assert.equal(root.findAllByProps({ className: 'active-source' }).length, 0);
    assert.equal(root.findByProps({ className: 'page-heading studio-heading' }).findByType('h1').children.join(''), 'Tile Studio');
    assert.equal(root.findByProps({ 'aria-label': 'Reference source' }).props.value, DEFAULT_SOURCE);
    assert.equal(root.findAllByType('input').some(input => input.props.type === 'checkbox'), false);
    const exportNpy = () => root.findByProps({ 'aria-label': 'Export embeddings NPY' }).props;
    const selectIndex = value => act(async () => {
      root.findByProps({ 'aria-label': 'Preprocessed index' }).props.onChange({ target: { value } });
      await settle();
    });
    assert.equal(exportNpy().href, `/api/download?run=${encodeURIComponent(run)}&file=embeddings.npy`);
    await selectIndex(indexOnlyRun);
    assert.equal(exportNpy().href, undefined);
    assert.equal(exportNpy()['aria-disabled'], true);
    await selectIndex(run);
    assert.equal(exportNpy()['aria-disabled'], false);
    const overlapText = () => root.findByProps({ className: 'overlap-preview' }).findByType('strong').children.join('');
    assert.equal(overlapText(), '25% overlap');
    await act(async () => { root.findByProps({ 'aria-label': 'Stride' }).props.onChange({ target: { value: '1024' } }); });
    assert.equal(overlapText(), '50% overlap');
    assert.ok(root.findAll(node => node.type === 'button' && node.props.className?.startsWith('virtual-tile ')).length > 0);
    const tileSizeInput = () => root.findAllByType('input').find(input => input.props.max === '8192');
    await act(async () => { tileSizeInput().props.onChange({ target: { value: '1024' } }); });
    assert.equal(overlapText(), '0% overlap');
    await act(async () => { await root.findByProps({ className: 'pipeline-form' }).props.onSubmit({ preventDefault() {} }); });
    assert.deepEqual(builds[0], { source: DEFAULT_SOURCE, tile_size: 1024, stride: 1024,
      model_id: 'facebook/dinov2-small', embed: true, prepare_model: true });
    await click('Coordinate viewer');
    await act(settle);
    assert.equal(root.findByProps({ className: 'page-heading coordinate-heading' }).findByType('h1').children.join(''), 'Map Studio');
    assert.equal(root.findByProps({ 'aria-label': 'Map source' }).props.value, DEFAULT_SOURCE);
    assert.ok(root.findByProps({ 'aria-label': 'Top left latitude' }));
    assert.equal(root.findByProps({ 'aria-label': 'Top left latitude' }).parent.findByType('span').children.join(''), '\u00b0');
    assert.equal(root.findAllByProps({ id: 'palette' }).length, 0, 'RGB imagery does not need a disabled terrain palette');
    assert.ok(root.findByProps({ 'aria-label': 'Upload GeoTIFF' }));
    const bandPicker = () => root.findByProps({ className: 'band-picker' });
    const toggleBands = () => act(async () => bandPicker().findByType('summary').props.onClick({ preventDefault() {} }));
    await toggleBands();
    assert.equal(bandPicker().props.open, true);
    await click('Search coordinates');
    assert.equal(bandPicker().props.open, false);
    assert.ok(root.findByProps({ 'aria-label': 'Search map coordinates' }));
    await toggleBands();
    assert.equal(root.findAllByProps({ 'aria-label': 'Search map coordinates' }).length, 0);
    await toggleBands();
    await click('Center and size');
    await act(async () => { root.findByProps({ 'aria-label': 'Center latitude' }).props.onChange({ target: { value: '28.5' } }); });
    assert.equal(root.findByProps({ 'aria-label': 'Center latitude' }).props.value, '28.5');
    assert.ok(root.findByProps({ 'aria-label': 'Width' }));
    assert.equal(root.findByProps({ 'aria-label': 'Width' }).parent.findByType('span').children.join(''), 'm');
    await click('Bounding box');
    await click('Center and size');
    assert.equal(root.findByProps({ 'aria-label': 'Center latitude' }).props.value, '28.5');
    await click('Toggle grid');
    assert.equal(root.findAllByProps({ className: 'map-grid' }).length, 1);
    await click('Toggle grid');
    assert.equal(root.findAllByProps({ className: 'map-grid' }).length, 0);
    await click('Remote URL');
    assert.ok(root.findByProps({ 'aria-label': 'GeoTIFF URL' }));
    await click('From geotiff folder');
    assert.equal(root.findByProps({ 'aria-label': 'Map source' }).props.value, DEFAULT_SOURCE);
    await click('Zoom in');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
    const zoomText = () => root.findByProps({ className: 'stage-bottom' }).findAllByType('span').at(-1).children.join('');
    const retainedZoom = zoomText();
    assert.notEqual(retainedZoom, '204%');
    const mapImages = () => root.findAllByProps({ className: 'map-source-tile' });
    assert.ok(mapImages().length > 0, 'the coordinate viewer must request visible image tiles');
    await act(async () => { for (const image of mapImages()) image.props.onLoad(); });
    const detailLabel = () => root.findByProps({ className: 'preview-label' }).props['aria-label'];
    assert.equal(detailLabel(), 'Source map tiles', 'loading must finish as individual tiles arrive');
    const reads = globalThis.__viewerReads;
    assert.equal(reads, 1, 'zoom must not trigger another slow, whole-viewport raster render');
    for (let i = 0; i < 5; i++) {
      await click('Virtual tiles');
      assert.equal(root.findByProps({ 'aria-label': 'Virtual tiles view' }).props.hidden, false);
      assert.equal(tileSizeInput().props.value, '1024');
      assert.ok(root.findAll(node => node.type === 'button' && node.props.className?.startsWith('virtual-tile ')).length > 0);
      await click('Coordinate viewer');
      assert.equal(root.findByProps({ 'aria-label': 'Coordinate view' }).props.hidden, false);
      assert.equal(zoomText(), retainedZoom);
      assert.equal(detailLabel(), 'Source map tiles');
      assert.equal(root.findAllByType('header').length, 1);
      assert.equal(root.findByProps({ className: 'app-shell' }).props['data-theme'], 'dark');
    }
    assert.equal(globalThis.__viewerReads, reads, 'switching should reuse the already loaded TIFF');
    assert.equal(root.findAllByProps({ className: 'active-source' }).length, 0);
    assert.equal(root.findByProps({ 'aria-label': 'Reference source' }).props.value, DEFAULT_SOURCE);
    await click('Switch to light mode');
    assert.equal(savedSettings.get('terra-theme'), 'light');
    await click('Switch to dark mode');
    await act(async () => renderer.unmount());
    await act(async () => { renderer = create(React.createElement(App), { createNodeMock: nodeMock }); await settle(); });
    assert.equal(renderer.root.findByProps({ className: 'app-shell' }).props['data-theme'], 'dark', 'a reload must restore the saved theme');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
    await rm(bundle, { force: true });
  }
});
