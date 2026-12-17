import React, { useEffect, useMemo, useState } from 'react';
import { rasterLayerStyle } from './camera';
import { visibleMapTiles, intersectsView } from './mapTiles';

export default function MapTileLayer({ dataset, view, viewport, pan, active, onStatus }) {
  const [loaded, setLoaded] = useState(() => new Map());
  const [failed, setFailed] = useState(() => new Set());
  const sourceKey = `${dataset.localRasterName}:${dataset.revision || ''}:${(dataset.displayBands || []).join('-')}:${dataset.displayTint || 'gray'}`;
  useEffect(() => { setLoaded(new Map()); setFailed(new Set()); }, [sourceKey]);
  const required = useMemo(() => active
    ? visibleMapTiles(dataset, view, viewport, window.devicePixelRatio || 1) : [],
    [dataset, view, viewport.width, viewport.height, active]);
  const pending = required.filter(tile => !loaded.has(tile.key) && !failed.has(tile.key)).length;
  const errors = required.filter(tile => failed.has(tile.key)).length;
  useEffect(() => { onStatus({ pending, total: required.length, errors }); }, [pending, required.length, errors, onStatus]);
  useEffect(() => {
    if (!active || !errors) return;
    const retry = setTimeout(() => setFailed(new Set()), 2000);
    return () => clearTimeout(retry);
  }, [active, errors]);
  if (!active || !view) return null;
  const layers = new Map([...loaded].filter(([key, tile]) => !failed.has(key) && tile.key.startsWith(sourceKey + ':') && intersectsView(tile, view)));
  for (const tile of required) if (!failed.has(tile.key)) layers.set(tile.key, tile);
  function complete(tile) {
    setLoaded(previous => {
      if (previous.has(tile.key)) return previous;
      const next = new Map(previous); next.set(tile.key, tile);
      while (next.size > 128) next.delete(next.keys().next().value);
      return next;
    });
  }
  return <div className="map-tile-layer" aria-hidden="true">
    {[...layers.values()].sort((a, b) => b.level - a.level).map(tile => <img
      key={tile.key} className="map-source-tile" src={tile.url} alt="" draggable={false}
      style={rasterLayerStyle(tile.window, view, viewport, pan)}
      onLoad={() => complete(tile)}
      onError={() => setFailed(previous => new Set(previous).add(tile.key))}/>) }
  </div>;
}
