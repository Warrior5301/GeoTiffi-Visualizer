export function visibleTiles(tiles, viewport, cell, overscan = 1) {
  const left = Math.max(0, Math.floor(viewport.left / cell) - overscan);
  const right = Math.ceil((viewport.left + viewport.width) / cell) + overscan;
  const top = Math.max(0, Math.floor(viewport.top / cell) - overscan);
  const bottom = Math.ceil((viewport.top + viewport.height) / cell) + overscan;
  return tiles.filter(t => t.col >= left && t.col < right && t.row >= top && t.row < bottom);
}

export function overlapPercentage(tileSize, stride) {
  const tile = Number(tileSize), step = Number(stride);
  return tile > 0 && step > 0 ? Math.max(0, Math.min(100, (1 - step / tile) * 100)) : 0;
}

export function thumbnailUrl(run, tile, size = 256) {
  return `/api/thumbnail?${new URLSearchParams({ run, tile: tile.tile_id, size: String(size) })}`;
}

export function embeddingLabel(tile, manifest) {
  if (!tile) return 'Pending';
  if (tile.embedding_status === 'ready') return `${manifest.embedding.dimensions}D · L2 normalized`;
  if (tile.embedding_status === 'read_error') return 'Unreadable source window';
  if (tile.embedding_status === 'skipped_nodata') return 'Skipped · no valid imagery';
  return manifest.progress?.phase === 'embedding' ? 'Embedding in progress' : 'Pending embedding';
}
