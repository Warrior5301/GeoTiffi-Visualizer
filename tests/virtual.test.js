import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleTiles, thumbnailUrl, embeddingLabel, overlapPercentage } from '../src/virtual.js';

test('overlap follows tile and stride edits without retaining a stale percentage', () => {
  assert.equal(overlapPercentage(2048, 1536), 25);
  assert.equal(overlapPercentage('2048', '1024'), 50);
  assert.equal(overlapPercentage(1024, 1024), 0);
  assert.equal(overlapPercentage('', ''), 0);
});

const tiles = Array.from({ length: 10000 }, (_, i) => ({ tile_id: `tile_${i}`, row: Math.floor(i / 100), col: i % 100 }));
test('only tiles around the viewport are mounted, even for a large map', () => {
  const visible = visibleTiles(tiles, { left: 1000, top: 2000, width: 500, height: 300 }, 100);
  assert.equal(visible.length, 35);
  assert.ok(visible.every(t => t.col >= 9 && t.col < 16 && t.row >= 19 && t.row < 24));
});
test('top-left viewport never produces negative tile coordinates', () => {
  const visible = visibleTiles(tiles, { left: 0, top: 0, width: 200, height: 200 }, 100);
  assert.equal(visible.length, 9);
});
test('thumbnail URLs safely encode an index path and tile identifier', () => {
  const url = new URL(thumbnailUrl('map name/2048-1536-b1-2-3', { tile_id: 'id & value' }), 'http://localhost');
  assert.equal(url.searchParams.get('run'), 'map name/2048-1536-b1-2-3');
  assert.equal(url.searchParams.get('tile'), 'id & value');
});
test('pending embeddings are never labeled ready', () => {
  assert.equal(embeddingLabel({ embedding_status: 'pending' }, { progress: { phase: 'indexed' } }), 'Pending embedding');
  assert.equal(embeddingLabel({ embedding_status: 'ready' }, { embedding: { dimensions: 384 } }), '384D · L2 normalized');
  assert.equal(embeddingLabel({ embedding_status: 'read_error' }, {}), 'Unreadable source window');
});
