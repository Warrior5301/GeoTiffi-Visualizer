export const MAP_TILE_SIZE = 512;

export function visibleMapTiles(dataset, view, viewport, pixelRatio = 1) {
  if (!dataset || !view || viewport.width <= 1 || viewport.height <= 1) return [];
  const sourcePerPixel = (view[2] - view[0]) / viewport.width / Math.min(2, Math.max(1, pixelRatio));
  const level = Math.max(0, Math.min(12, Math.floor(Math.log2(Math.max(1, sourcePerPixel)))));
  const span = MAP_TILE_SIZE * 2 ** level;
  const lastX = Math.min(Math.ceil(dataset.width / span), Math.ceil(view[2] / span));
  const lastY = Math.min(Math.ceil(dataset.height / span), Math.ceil(view[3] / span));
  const centerX = (view[0] + view[2]) / 2, centerY = (view[1] + view[3]) / 2;
  const result = [];
  for (let y = Math.max(0, Math.floor(view[1] / span)); y < lastY; y++) {
    for (let x = Math.max(0, Math.floor(view[0] / span)); x < lastX; x++) {
      const window = [x * span, y * span, Math.min(dataset.width, (x + 1) * span), Math.min(dataset.height, (y + 1) * span)];
      const key = `${dataset.localRasterName}:${dataset.revision || ''}:${(dataset.displayBands || []).join('-')}:${dataset.displayTint || 'gray'}:${level}:${x}:${y}`;
      const url = `/api/map-tile?${new URLSearchParams({ name: dataset.localRasterName, level, x, y, revision: dataset.revision || '', bands: (dataset.displayBands || []).join(','), tint: dataset.displayTint || 'gray' })}`;
      result.push({ key, url, level, x, y, window, distance: ((window[0] + window[2]) / 2 - centerX) ** 2 + ((window[1] + window[3]) / 2 - centerY) ** 2 });
    }
  }
  return result.sort((a, b) => a.distance - b.distance);
}

export function intersectsView(tile, view) {
  return tile.window[0] < view[2] && tile.window[2] > view[0] && tile.window[1] < view[3] && tile.window[3] > view[1];
}
