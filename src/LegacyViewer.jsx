import React, { useEffect, useRef, useState } from 'react';
import { Mountain, Layers, Upload, ArrowUpRight, Crosshair, Scan, Download, Plus, Minus, Maximize, MapPin, FileImage, Link, X, LoaderCircle, Check, Info, ArrowUpLeft, ArrowDownRight, ChevronDown, MoveHorizontal, MoveVertical, LockKeyhole, Settings2, Globe2, Mouse, Hand, ArrowUp, CheckCircle2, Search, LocateFixed } from 'lucide-react';
import { selectionBounds, geographicToPixel, pixelToGeographic } from './geo';
import { MIN_MAP_ZOOM as MIN_ZOOM, MAX_MAP_ZOOM as MAX_ZOOM, minimumZoom, cameraZoom, clampCameraWindow, defaultCameraWindow, cameraWindowAt, zoomCameraWindow, rasterLayerStyle } from './camera';
import { makeDemo, openDataset, paintRaster, readRasterPreview, readTile, readTileWindow } from './raster';
import { FolderOpen } from 'lucide-react';
import './styles.css';
import './folder-select.css';
import { DEFAULT_SOURCE, preferredSource } from './catalog';
import MapTileLayer from './MapTileLayer';

const initial = { north: '32.45', west: '76.88', south: '32.12', east: '77.42', lat: '32.285', lon: '77.15', width: '30000', height: '24000' };
const fmt = n => Number(n).toFixed(5);

export default function LegacyViewer({ active = true, sourceName = DEFAULT_SOURCE, onSourceChange }) {
  const [dataset, setDataset] = useState(null), [tile, setTile] = useState(null), [overview, setOverview] = useState(null);
  const [name, setName] = useState(''), [demo, setDemo] = useState(false), [mode, setMode] = useState('bounds');
  const [values, setValues] = useState(initial), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [sourceTab, setSourceTab] = useState('file'), [url, setUrl] = useState(''), [custom, setCustom] = useState('');
  const [folderFiles, setFolderFiles] = useState([]), [folderRaster, setFolderRaster] = useState('');
  const [sourceBytes, setSourceBytes] = useState(0);
  const [bandDraft, setBandDraft] = useState([1, 2, 3]);
  const [bandTint, setBandTint] = useState('auto');
  const [palette, setPalette] = useState('terrain'), [zoom, setZoom] = useState(MIN_ZOOM), [pan, setPan] = useState({ x: 0, y: 0 });
  const [viewport, setViewport] = useState({ width: 1, height: 1 });
  const [mapTileStatus, setMapTileStatus] = useState({ pending: 0, total: 0, errors: 0 });
  const [viewWindow, setViewWindow] = useState(null), [detailLoading, setDetailLoading] = useState(false);
  const [grid, setGrid] = useState(false), [range, setRange] = useState(null), [cursor, setCursor] = useState(null);
  const [mapPanel, setMapPanel] = useState(null);
  const coordinateSearchOpen = mapPanel === 'coordinates';
  const [coordinateSearch, setCoordinateSearch] = useState({ lat: '', lon: '' }), [coordinateSearchError, setCoordinateSearchError] = useState('');
  const canvas = useRef(null), mini = useRef(null), backdrop = useRef(null), fileInput = useRef(null), stage = useRef(null), drag = useRef(null), request = useRef(0);
  const cameraWindow = useRef(null), viewRequest = useRef(0), viewTimer = useRef(null);
  const [copiedCoordinate, setCopiedCoordinate] = useState('');
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  function getViewport() {
    return { width: stage.current?.clientWidth || viewport.width, height: stage.current?.clientHeight || viewport.height };
  }

  function clampWindow(requested) {
    return dataset ? clampCameraWindow(dataset, getViewport(), requested, MAX_ZOOM) : requested;
  }

  function setCameraWindow(requested, immediate = false) {
    if (!dataset) return;
    const bounds = clampWindow(requested);
    if (!immediate && cameraWindow.current?.every((value, i) => Math.abs(value - bounds[i]) < 0.00001)) {
      setPan({ x: 0, y: 0 });
      return;
    }
    cameraWindow.current = bounds;
    setViewWindow(bounds);
    const nextZoom = cameraZoom(dataset, getViewport(), bounds);
    setZoom(nextZoom);
    setPan({ x: 0, y: 0 });
    const id = ++viewRequest.current;
    clearTimeout(viewTimer.current);
    if (dataset.localRasterName) {
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    viewTimer.current = setTimeout(async () => {
      try {
        const detail = await readTileWindow(dataset, bounds);
        if (id !== viewRequest.current) return;
        setTile({ ...detail, detailView: true, windowView: true });
      } catch (e) {
        if (id !== viewRequest.current) return;
        if (id === viewRequest.current) setError(`Could not load sharper pixels for this map area. ${e.message || ''}`);
      } finally {
        if (id === viewRequest.current) setDetailLoading(false);
      }
    }, immediate ? 0 : 140);
  }

  function resetView() {
    if (!dataset || !overview) return;
    const fitted = defaultCameraWindow(dataset, getViewport());
    viewRequest.current++;
    clearTimeout(viewTimer.current);
    cameraWindow.current = fitted;
    setViewWindow(fitted); setTile(overview); setDetailLoading(false);
    setZoom(minimumZoom(dataset, getViewport())); setPan({ x: 0, y: 0 });
  }

  function zoomAt(factor, clientX, clientY) {
    if (!dataset || !stage.current || !cameraWindow.current) return;
    const rect = stage.current.getBoundingClientRect();
    const fx = Math.max(0, Math.min(1, ((clientX ?? rect.left + rect.width / 2) - rect.left) / rect.width));
    const fy = Math.max(0, Math.min(1, ((clientY ?? rect.top + rect.height / 2) - rect.top) / rect.height));
    setCameraWindow(zoomCameraWindow(dataset, getViewport(), cameraWindow.current, factor, fx, fy, MAX_ZOOM));
  }

  function panWindow(deltaX, deltaY) {
    if (!dataset || !stage.current || !cameraWindow.current) return;
    const size = getViewport(), current = cameraWindow.current;
    const x = deltaX * (current[2] - current[0]) / size.width;
    const y = deltaY * (current[3] - current[1]) / size.height;
    setCameraWindow([current[0] + x, current[1] + y, current[2] + x, current[3] + y]);
  }

  function clampDragOffset(deltaX, deltaY, startWindow) {
    if (!dataset || !stage.current) return { x: deltaX, y: deltaY };
    const size = getViewport();
    const xScale = size.width / (startWindow[2] - startWindow[0]);
    const yScale = size.height / (startWindow[3] - startWindow[1]);
    const target = clampWindow([startWindow[0] - deltaX / xScale, startWindow[1] - deltaY / yScale,
      startWindow[2] - deltaX / xScale, startWindow[3] - deltaY / yScale]);
    return { x: -(target[0] - startWindow[0]) * xScale, y: -(target[1] - startWindow[1]) * yScale };
  }

  async function load(source, isDemo = false, displayName = '', revision = '') {
    const id = ++request.current;
    viewRequest.current++;
    clearTimeout(viewTimer.current);
    setBusy('Reading dataset'); setError('');
    try {
      const next = isDemo ? await makeDemo() : await openDataset(source, custom);
      const localPath = typeof source === 'string' ? new URL(source, window.location.origin).pathname : '';
      const localRasterName = localPath === '/api/raster'
        ? displayName || decodeURIComponent(new URL(source, window.location.origin).searchParams.get('name') || '')
        : '';
      const displayBands = next.image.fileDirectory.PhotometricInterpretation === 2 && next.bands >= 3 ? [1, 2, 3] : [1];
      const loadedDataset = { ...next, localRasterName, revision, displayBands };
      const needsOverview = !isDemo && next.width * next.height > 100_000_000;
      let full;
      if (needsOverview) {
        setBusy('Preparing detailed map overview — first load may take a minute');
        full = localRasterName
          ? await readRasterPreview(loadedDataset, localRasterName)
          : await readTile(loadedDataset);
      } else {
        full = await readTile(loadedDataset);
      }
      if (id !== request.current) return;
      const fullWindow = defaultCameraWindow(loadedDataset, getViewport());
      cameraWindow.current = fullWindow;
      setBandDraft(displayBands); setBandTint('auto');
      setPalette('gray');
      setDataset(loadedDataset); setTile(full); setOverview(full); setViewWindow(fullWindow); setDetailLoading(false); setDemo(isDemo);
      setName(isDemo ? 'himalayan_terrain_demo.tif' : displayName || (typeof source === 'string' ? decodeURIComponent(new URL(source, window.location.origin).pathname.split('/').pop()) || 'remote.tif' : source.name));
      const [w, s, e, n] = loadedDataset.geographicBounds;
      setValues({ north: fmt(n), west: fmt(w), south: fmt(s), east: fmt(e), lat: fmt((n + s) / 2), lon: fmt((w + e) / 2), width: '10000', height: '10000' });
      setCoordinateSearch({ lat: fmt((n + s) / 2), lon: fmt((w + e) / 2) });
      setZoom(minimumZoom(loadedDataset, getViewport())); setPan({ x: 0, y: 0 });
    } catch (e) { if (id === request.current) setError(e.message || 'Unable to open this GeoTIFF.'); }
    finally { if (id === request.current) setBusy(''); }
  }

  async function refreshFolderFiles(preferred = '') {
    const response = await fetch('/api/catalog');
    const catalog = await response.json();
    if (!response.ok) throw new Error(catalog.error || 'Could not read the geotiff folder.');
    const files = catalog.sources.map(item => item.name);
    setFolderFiles(files);
    const next = files.includes(preferred) ? preferred : preferredSource(catalog.sources, folderRaster);
    if (next) setFolderRaster(next);
    return next;
  }

  function openFolderRaster(fileName) {
    setFolderRaster(fileName);
    if (fileName) {
      if (onSourceChange) onSourceChange(fileName);
      else load(`/api/raster?${new URLSearchParams({ name: fileName })}`, false, fileName);
    }
  }

  async function uploadToFolder(file) {
    if (!file || busy) return;
    setError(''); setBusy('Saving GeoTIFF to geotiff/');
    try {
      const response = await fetch(`/api/upload?${new URLSearchParams({ name: file.name })}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'GeoTIFF upload failed.');
      const name = await refreshFolderFiles(result.name);
      if (name) {
        if (onSourceChange) onSourceChange(name);
        else await load(`/api/raster?${new URLSearchParams({ name })}`, false, name);
      }
    } catch (e) { setError(e.message || 'GeoTIFF upload failed.'); }
    finally { setBusy(''); }
  }

  useEffect(() => {
    if (!active) { setDetailLoading(false); return; }
    let alive = true;
    (async () => {
      try {
        const response = await fetch('/api/catalog');
        const catalog = await response.json();
        if (!response.ok) throw new Error(catalog.error || 'Could not read the geotiff folder.');
        if (!alive) return;
        setFolderFiles(catalog.sources.map(item => item.name));
        const selected = preferredSource(catalog.sources, sourceName);
        if (selected) {
          setFolderRaster(selected);
          const info = catalog.sources.find(item => item.name === selected);
          setSourceBytes(info?.size_bytes || 0);
          if (selected !== sourceName) onSourceChange?.(selected);
          if (dataset?.localRasterName !== selected) {
            load(`/api/raster?${new URLSearchParams({ name: selected })}`, false, selected, `${info?.mtime_ns || ''}-${info?.size_bytes || ''}`);
          } else if (cameraWindow.current && cameraZoom(dataset, getViewport(), cameraWindow.current) > minimumZoom(dataset, getViewport()) + 0.00001
            && (!tile?.detailView || !tile.window.every((value, i) => Math.abs(value - cameraWindow.current[i]) < 1))) {
            setCameraWindow(cameraWindow.current, true);
          }
        } else if (!dataset) {
          load(null, true);
        }
      } catch (e) { if (alive) setError(e.message || 'Could not read the geotiff folder.'); }
    })();
    return () => { alive = false; request.current++; viewRequest.current++; clearTimeout(viewTimer.current); };
  }, [active, sourceName]);
  useEffect(() => {
    const node = stage.current;
    if (!node || !active) return;
    const update = () => {
      if (node.clientWidth > 0 && node.clientHeight > 0) setViewport({ width: node.clientWidth, height: node.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    if (active && dataset && cameraWindow.current) setCameraWindow(cameraWindow.current, true);
  }, [viewport.width, viewport.height]);
  useEffect(() => { if (canvas.current && tile) setRange(paintRaster(canvas.current, tile, palette)); }, [tile, palette]);
  useEffect(() => { if (mini.current && overview) paintRaster(mini.current, overview, palette); }, [overview, palette]);
  useEffect(() => { if (backdrop.current && overview) paintRaster(backdrop.current, overview, palette); }, [overview, palette]);

  async function extract(event) {
    event.preventDefault();
    if (!dataset || busy) return;
    setError('');
    try {
      const bounds = selectionBounds(mode, values);
      setBusy('Extracting tile');
      const extracted = await readTile(dataset, bounds);
      viewRequest.current++; clearTimeout(viewTimer.current);
      const selectedView = clampWindow(extracted.window);
      cameraWindow.current = selectedView; setViewWindow(selectedView);
      setTile({ ...extracted, detailView: true }); setDetailLoading(false); setPan({ x: 0, y: 0 });
      setZoom(cameraZoom(dataset, getViewport(), selectedView));
    } catch (e) { setError(e.message || 'Tile extraction failed.'); }
    finally { setBusy(''); }
  }

  async function applyBands(event) {
    event.preventDefault();
    if (!dataset || busy || !bandDraft.length) return;
    const id = ++request.current;
    viewRequest.current++;
    clearTimeout(viewTimer.current);
    setBusy('Loading selected bands'); setError('');
    const spectralName = dataset.bandInfo?.[bandDraft[0] - 1]?.name?.toLowerCase();
    const displayTint = bandTint === 'auto' ? (['red', 'green', 'blue'].includes(spectralName) ? spectralName : 'gray') : bandTint;
    const next = { ...dataset, displayBands: [...bandDraft], displayTint };
    try {
      const full = next.localRasterName
        ? await readRasterPreview(next, next.localRasterName)
        : await readTile(next);
      const detail = next.localRasterName || !cameraWindow.current ? full : await readTileWindow(next, cameraWindow.current);
      if (id !== request.current) return;
      setPalette('gray'); setDataset(next); setOverview(full); setTile(detail); setDetailLoading(false);
    } catch (e) {
      if (id === request.current) setError(e.message || 'Could not display the selected bands.');
    } finally {
      if (id === request.current) setBusy('');
    }
  }

  function searchCoordinate(event) {
    event.preventDefault();
    if (!dataset) return;
    try {
      const latitude = Number(coordinateSearch.lat), longitude = Number(coordinateSearch.lon);
      if (coordinateSearch.lat.trim() === '' || coordinateSearch.lon.trim() === '') throw new Error('Enter both latitude and longitude.');
      const [pixelX, pixelY] = geographicToPixel(dataset.image, dataset.projection.definition, latitude, longitude);
      if (pixelX < 0 || pixelY < 0 || pixelX > dataset.width || pixelY > dataset.height) {
        throw new Error('That coordinate is outside the loaded GeoTIFF.');
      }
      const currentZoom = cameraWindow.current ? cameraZoom(dataset, getViewport(), cameraWindow.current) : minimumZoom(dataset, getViewport());
      const nextWindow = cameraWindowAt(dataset, getViewport(), pixelX, pixelY, Math.min(MAX_ZOOM, Math.max(50, currentZoom)), MAX_ZOOM);
      setCoordinateSearchError('');
      setCameraWindow(nextWindow, true);
      setMapPanel(null);
    } catch (e) {
      setCoordinateSearchError(e.message || 'Could not find that coordinate.');
    }
  }

  function download() {
    if (!stage.current) return;
    const rect = stage.current.getBoundingClientRect();
    const output = document.createElement('canvas');
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    output.width = Math.round(rect.width * ratio); output.height = Math.round(rect.height * ratio);
    const context = output.getContext('2d');
    context.scale(ratio, ratio); context.imageSmoothingQuality = 'high';
    for (const layer of stage.current.querySelectorAll('canvas.map-raster, img.map-source-tile')) {
      if (layer.tagName === 'IMG' && (!layer.complete || !layer.naturalWidth)) continue;
      const bounds = layer.getBoundingClientRect();
      context.drawImage(layer, bounds.left - rect.left, bounds.top - rect.top, bounds.width, bounds.height);
    }
    output.toBlob(blob => {
      if (!blob) return;
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `${name.replace(/\.tiff?$/i, '')}-map.png`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
  }

  function updateCursor(event) {
    if (drag.current) {
      drag.current.lastX = event.clientX; drag.current.lastY = event.clientY;
      drag.current.moved = drag.current.moved || Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) >= 4;
      setPan(clampDragOffset(event.clientX - drag.current.x, event.clientY - drag.current.y, drag.current.window));
    }
    if (!canvas.current || !tile || !dataset || !stage.current) return;
    const rect = stage.current.getBoundingClientRect();
    const camera = cameraWindow.current;
    if (!camera) return;
    const sourceX = camera[0] + (event.clientX - rect.left - pan.x) / rect.width * (camera[2] - camera[0]);
    const sourceY = camera[1] + (event.clientY - rect.top - pan.y) / rect.height * (camera[3] - camera[1]);
    const x = (sourceX - tile.window[0]) / tile.sourceWidth;
    const y = (sourceY - tile.window[1]) / tile.sourceHeight;
    if (x < 0 || x > 1 || y < 0 || y > 1) { setCursor(null); return; }
    const value = tile.previewScaled ? Number.NaN : tile.rasters[0][Math.min(tile.height - 1, Math.floor(y * tile.height)) * tile.width + Math.min(tile.width - 1, Math.floor(x * tile.width))];
    const coordinates = pixelToGeographic(dataset.image, dataset.projection.definition, sourceX, sourceY);
    setCursor({ ...coordinates, value });
  }

  async function copyPoint(clientX, clientY) {
    if (!dataset || busy || !stage.current || !cameraWindow.current) return;
    const rect = stage.current.getBoundingClientRect(), view = cameraWindow.current;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return;
    const x = view[0] + (clientX - rect.left) / rect.width * (view[2] - view[0]);
    const y = view[1] + (clientY - rect.top) / rect.height * (view[3] - view[1]);
    try {
      const { lat, lon } = pixelToGeographic(dataset.image, dataset.projection.definition, x, y);
      const text = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
      await navigator.clipboard.writeText(text);
      clearTimeout(copyTimer.current);
      setCopiedCoordinate(text);
      copyTimer.current = setTimeout(() => setCopiedCoordinate(''), 2500);
    } catch {
      setError('Could not copy coordinates. Allow clipboard access for this page and try again.');
    }
  }

  function finishDrag(event) {
    if (!drag.current || !cameraWindow.current || !stage.current) return;
    const { x, y, window: start, moved } = drag.current;
    const deltaX = event.clientX - x, deltaY = event.clientY - y;
    drag.current = null;
    if (!moved && Math.hypot(deltaX, deltaY) < 4) {
      setPan({ x: 0, y: 0 });
      copyPoint(event.clientX, event.clientY);
      return;
    }
    const rect = stage.current.getBoundingClientRect();
    const width = start[2] - start[0], height = start[3] - start[1];
    const sourceX = -deltaX * width / rect.width;
    const sourceY = -deltaY * height / rect.height;
    setCameraWindow([start[0] + sourceX, start[1] + sourceY, start[2] + sourceX, start[3] + sourceY]);
  }

  function handleWheel(event) {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      zoomAt(Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
      return;
    }
    if (event.deltaX !== 0 || event.shiftKey) {
      const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      panWindow(dx, event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY);
      return;
    }
    zoomAt(Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
  }

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    // React registers wheel handlers as passive in some browsers, so use a
    // native non-passive listener to keep page scrolling from stealing map zoom.
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  const field = (key, label, unit, step = 'any') => {
    const latitude = ['north', 'south', 'lat'].includes(key);
    const longitude = ['west', 'east', 'lon'].includes(key);
    const corner = ['north', 'west'].includes(key) ? 'Top left' : ['south', 'east'].includes(key) ? 'Bottom right' : 'Center';
    const accessibleLabel = latitude ? `${corner} latitude` : longitude ? `${corner} longitude` : label;
    const Icon = latitude || key === 'height' ? MoveVertical : MoveHorizontal;
    return <label className="field coordinate-field" key={key}><span className="icon-field-label"><Icon size={16}/>{label}</span><div><input aria-label={accessibleLabel} required type="number" step={step} value={values[key]} onChange={e => setValues(v => ({ ...v, [key]: e.target.value }))}/><span>{unit}</span></div></label>;
  };
  const selectionStyle = viewWindow && dataset ? { left: `${viewWindow[0] / dataset.width * 100}%`, top: `${viewWindow[1] / dataset.height * 100}%`, width: `${(viewWindow[2] - viewWindow[0]) / dataset.width * 100}%`, height: `${(viewWindow[3] - viewWindow[1]) / dataset.height * 100}%` } : {};
  const minimum = dataset ? minimumZoom(dataset, viewport) : MIN_ZOOM;
  const baseLayerStyle = rasterLayerStyle(dataset ? [0, 0, dataset.width, dataset.height] : null, viewWindow, viewport, pan);
  const detailLayerStyle = rasterLayerStyle(tile?.window, viewWindow, viewport, pan);

  const statusText = mapTileStatus.pending ? `Loading ${mapTileStatus.pending} map tiles` : mapTileStatus.errors ? 'Some map tiles unavailable' : dataset?.localRasterName && mapTileStatus.total ? 'Source map tiles' : detailLoading ? 'Loading map detail' : 'Map overview';
  const statusCaption = mapTileStatus.pending ? `${mapTileStatus.pending} loading` : mapTileStatus.errors ? 'Unavailable' : detailLoading ? 'Loading' : mapTileStatus.total ? 'Source detail' : 'Overview';

  return <div className="app coordinate-app">
    <main>
      <div className="page-heading coordinate-heading"><h1>Map Studio</h1><button className="button secondary icon-tooltip demo-button" data-tooltip="Explore demo" aria-label="Explore demo" disabled={!!busy} onClick={() => load(null, true)}><Mountain size={20}/></button></div>
      <div className="workspace">
        <aside className="sidebar">
          <section className="source-section">
            <div className="section-title"><FolderOpen size={20}/><h2>Reference source</h2></div>
            <div className="small-tabs" role="group" aria-label="Source type"><button className={`icon-tooltip ${sourceTab === 'file' ? 'active' : ''}`} data-tooltip="Local maps" aria-label="From geotiff folder" aria-pressed={sourceTab === 'file'} onClick={() => setSourceTab('file')}><FolderOpen size={20}/></button><button className={`icon-tooltip ${sourceTab === 'url' ? 'active' : ''}`} data-tooltip="Remote URL" aria-label="Remote URL" aria-pressed={sourceTab === 'url'} onClick={() => setSourceTab('url')}><Link size={20}/></button></div>
            {sourceTab === 'file' ? <>
              <label className="field folder-select"><span className="sr-only">Map source</span><div className="studio-select"><FileImage size={20}/><select aria-label="Map source" value={folderRaster} onChange={e => openFolderRaster(e.target.value)}><option value="">{folderFiles.length ? 'Select map' : 'No maps'}</option>{folderFiles.map(file => <option key={file} value={file}>{file}</option>)}</select><ChevronDown size={18}/></div></label>
              <div className="coordinate-source-actions"><span className="source-size" title="Source file size"><FolderOpen size={18}/>{sourceBytes ? `${(sourceBytes / 1e9).toFixed(2)} GB` : '-'}</span><button className="dropzone coordinate-upload" aria-label="Upload GeoTIFF" title="Upload or drop a TIFF; saved in geotiff/" disabled={!!busy} onClick={() => fileInput.current.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy && e.dataTransfer.files[0]) uploadToFolder(e.dataTransfer.files[0]); }}><Upload size={20}/><span>Upload</span></button></div>
            </> : <form className="url-form" onSubmit={e => { e.preventDefault(); load(url); }}><label className="field"><span className="sr-only">GeoTIFF URL</span><div className="studio-select"><Link size={20}/><input aria-label="GeoTIFF URL" type="url" required placeholder="https://.../map.tif" value={url} onChange={e => setUrl(e.target.value)}/></div></label><button className="button secondary" disabled={!!busy}><ArrowUpRight size={20}/>Load</button></form>}
            <input ref={fileInput} aria-label="GeoTIFF file" type="file" accept=".tif,.tiff,image/tiff" hidden onChange={e => { if (e.target.files[0]) uploadToFolder(e.target.files[0]); e.target.value = ''; }}/>
            {dataset && <div className="file-card coordinate-file" title={name} aria-label="Dataset details"><FileImage size={20}/><div><strong>{dataset.width.toLocaleString()} {'\u00d7'} {dataset.height.toLocaleString()} <small>px</small></strong><small>{demo ? 'Demo' : dataset.projection.label}</small></div><Check size={18}/></div>}
            <details className="advanced"><summary title="Override projection for the next file"><Settings2 size={18}/><span>CRS</span><ChevronDown size={16}/></summary><label className="field"><span>PROJ definition</span><input value={custom} onChange={e => setCustom(e.target.value)} placeholder="+proj=utm +zone=43 +datum=WGS84"/></label></details>
          </section>
          <section className="selection-section">
            <div className="section-title"><Scan size={20}/><h2>Tile area</h2><span className="badge" title="Latitude / longitude in decimal degrees">WGS84</span></div>
            <div className="mode-tabs" role="group" aria-label="Tile input mode"><button className={`icon-tooltip ${mode === 'bounds' ? 'active' : ''}`} data-tooltip="Bounding box" aria-label="Bounding box" aria-pressed={mode === 'bounds'} onClick={() => setMode('bounds')}><Scan size={20}/></button><button className={`icon-tooltip ${mode === 'center' ? 'active' : ''}`} data-tooltip="Center and size" aria-label="Center and size" aria-pressed={mode === 'center'} onClick={() => setMode('center')}><Crosshair size={20}/></button></div>
            <form onSubmit={extract} aria-label="Tile coordinates">
              {mode === 'bounds' ? <>
                <div className="coordinate-title"><ArrowUpLeft size={18}/>Top left</div><div className="field-row">{field('north', 'Lat', '\u00b0')}{field('west', 'Lon', '\u00b0')}</div>
                <div className="coordinate-title bottom-corner"><ArrowDownRight size={18}/>Bottom right</div><div className="field-row">{field('south', 'Lat', '\u00b0')}{field('east', 'Lon', '\u00b0')}</div>
              </> : <>
                <div className="coordinate-title"><Crosshair size={18}/>Center</div><div className="field-row">{field('lat', 'Lat', '\u00b0')}{field('lon', 'Lon', '\u00b0')}</div>
                <div className="coordinate-title bottom-corner"><Scan size={18}/>Size</div><div className="field-row">{field('width', 'Width', 'm')}{field('height', 'Height', 'm')}</div>
              </>}
              <div className="coordinate-submit"><span title={mode === 'bounds' ? 'Decimal degrees; use negative values for south or west' : 'Width and height are ground distances in meters'}><Info size={18}/></span><button className="button primary" aria-label="Extract and visualize tile" disabled={!dataset || !!busy}>{busy ? <LoaderCircle className="spin" size={20}/> : <Scan size={20}/>}View</button></div>
            </form>
          </section>
          <div className="privacy-note" title="Uploads are saved in geotiff/ and processed on this device"><LockKeyhole size={18}/><span>Local</span></div>
        </aside>
        <section className="viewer-panel">
          <div className="viewer-heading"><div><Layers size={20}/><h2>Map view</h2>{demo && <span className="badge subtle">Demo</span>}</div><button className="button export icon-tooltip" data-tooltip="Export PNG" aria-label="Export PNG" disabled={!tile || !!busy} onClick={download}><Download size={20}/></button></div>
          <div className="viewer-toolbar"><details className="band-picker" open={mapPanel === 'bands'}><summary onClick={event => {
            event.preventDefault();
            setMapPanel(panel => panel === 'bands' ? null : 'bands');
          }}><Layers size={20}/><span>{(dataset?.displayBands || []).map(b => dataset?.bandInfo?.[b - 1]?.name === 'Unspecified' ? `Band ${b}` : dataset?.bandInfo?.[b - 1]?.name || `Band ${b}`).join(' + ')}</span><ChevronDown size={16}/></summary><form onSubmit={applyBands} aria-label="Display bands"><strong>Display bands</strong><div className="band-count" role="group" aria-label="Number of display bands">{[1, 2, 3].filter(count => count <= (dataset?.bands || 0)).map(count => <button key={count} type="button" disabled={!!busy} aria-pressed={bandDraft.length === count} onClick={() => setBandDraft(current => { const next = current.slice(0, count); for (let band = 1; next.length < count && band <= dataset.bands; band++) if (!next.includes(band)) next.push(band); return next; })}>{count === 1 ? 'Single' : count === 2 ? 'Pair' : 'RGB'}</button>)}</div><span className="band-picker-hint">{bandDraft.length === 2 ? 'Any two bands; first fills red, second fills green.' : 'Select 1 to 3 bands; click order sets channels.'}</span><div className="band-options">{Array.from({ length: dataset?.bands || 0 }, (_, i) => i + 1).map(band => { const channel = bandDraft.indexOf(band); return <label key={band}><input type="checkbox" checked={channel >= 0} disabled={!!busy || (channel < 0 && bandDraft.length >= 3)} onChange={() => setBandDraft(current => current.includes(band) ? current.filter(b => b !== band) : [...current, band])}/><span title={dataset?.bandInfo?.[band - 1]?.source === 'default' ? 'Default band assignment' : dataset?.bandInfo?.[band - 1]?.source === 'metadata' ? 'Name from TIFF metadata' : 'Pixel data is available; spectral name is not stored in this TIFF'}>Band {band} <b>{dataset?.bandInfo?.[band - 1]?.name || 'Unspecified'}</b></span>{channel >= 0 && <small>{bandDraft.length === 1 ? 'Single' : ['R', 'G', 'B'][channel]}</small>}</label>; })}</div>{bandDraft.length === 1 && <label className="single-band-color">Display color<select aria-label="Single band display color" value={bandTint} onChange={e => setBandTint(e.target.value)}><option value="auto">Automatic</option><option value="gray">Grayscale</option><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select></label>}<button type="submit" disabled={!dataset || !!busy || !bandDraft.length}>Apply</button></form></details><div className="viewer-toolbar-actions"><button className={`coordinate-search-toggle icon-tooltip ${coordinateSearchOpen ? 'active' : ''}`} data-tooltip="Search coordinates" aria-label="Search coordinates" aria-expanded={coordinateSearchOpen} onClick={() => { setMapPanel(panel => panel === 'coordinates' ? null : 'coordinates'); setCoordinateSearchError(''); }}><Search size={20}/></button><button className={`grid-toggle icon-tooltip ${grid ? 'active' : ''}`} data-tooltip="Grid" aria-label="Toggle grid" onClick={() => setGrid(v => !v)} aria-pressed={grid}><Scan size={20}/></button></div></div>
          <div ref={stage} className="stage" onPointerMove={updateCursor} onPointerLeave={() => setCursor(null)} onPointerDown={e => { if (e.button !== 0 || !e.isPrimary || e.target.closest('button,input,form,label,select,.overview,.loading-overlay') || !dataset || busy) return; drag.current = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, window: cameraWindow.current || tile?.window }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerUp={finishDrag} onPointerCancel={() => { drag.current = null; setPan({ x: 0, y: 0 }); }}>
            <canvas ref={backdrop} className="map-raster" style={baseLayerStyle} aria-hidden="true"/>
            <canvas ref={canvas} className="map-raster" style={detailLayerStyle}/>
            {dataset?.localRasterName && viewWindow && <MapTileLayer dataset={dataset} view={viewWindow} viewport={viewport} pan={pan} active={active} onStatus={setMapTileStatus}/>}
            {grid && <div className="map-grid"/>}<div className="stage-vignette"/>
            <div className="preview-label" role="status" aria-label={statusText} title={statusText}>{mapTileStatus.pending || detailLoading ? <LoaderCircle size={17} className="spin"/> : mapTileStatus.errors ? <Info size={17}/> : <CheckCircle2 size={17}/>}<span>{statusCaption}</span></div>
            {coordinateSearchOpen && <form className="coordinate-map-search" onSubmit={searchCoordinate} aria-label="Search map coordinates"><div className="coordinate-map-search-heading"><LocateFixed size={18}/><strong>Find on map</strong><button type="button" aria-label="Close coordinate search" onClick={() => setMapPanel(null)}><X size={18}/></button></div><div className="coordinate-map-search-fields"><label>Latitude<input aria-label="Search latitude" type="number" step="any" min="-90" max="90" placeholder="28.36" value={coordinateSearch.lat} onChange={e => setCoordinateSearch(v => ({ ...v, lat: e.target.value }))}/></label><label>Longitude<input aria-label="Search longitude" type="number" step="any" min="-180" max="180" placeholder="112.92" value={coordinateSearch.lon} onChange={e => setCoordinateSearch(v => ({ ...v, lon: e.target.value }))}/></label></div>{coordinateSearchError && <p role="alert">{coordinateSearchError}</p>}<button className="coordinate-map-search-submit" type="submit" disabled={!dataset}><Search size={16}/>Find coordinate</button></form>}
            <div className="compass" title="North"><span>N</span><ArrowUp size={23}/></div>
            <div className="map-controls"><button aria-label="Zoom in" title="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => zoomAt(1.4)}><Plus size={22}/></button><button aria-label="Zoom out" title="Zoom out" disabled={zoom <= minimum + 0.00001} onClick={() => zoomAt(1 / 1.4)}><Minus size={22}/></button><span/><button aria-label="Reset map view" title="Reset view" onClick={resetView}><Maximize size={20}/></button><button aria-label="Toggle full screen" title="Full screen" onClick={() => { if (document.fullscreenElement) document.exitFullscreen?.(); else stage.current.requestFullscreen?.().catch(() => setError('Full screen is unavailable in this browser.')); }}><Scan size={20}/></button></div>
            {overview && <div className="overview" aria-label="Map overview" title="Map overview"><canvas ref={mini}/><div className="overview-selection" style={selectionStyle}/></div>}
            {copiedCoordinate && <div className="coordinate-copy-toast" role="status"><Check size={18}/><span>Copied {copiedCoordinate}</span></div>}
            <div className="stage-bottom"><span>{demo ? 'Demo' : dataset?.projection.label}</span><span>{Math.round(zoom * 100)}%</span></div>
            {busy && <div className="loading-overlay"><LoaderCircle className="spin" size={28}/><span>{busy}...</span></div>}
          </div>
          <div className="viewer-status"><span title="Click the map to copy latitude, longitude"><MapPin size={18}/>{cursor ? `${fmt(cursor.lat)}\u00b0, ${fmt(cursor.lon)}\u00b0` : '-'}</span><span className="map-gestures">{cursor && Number.isFinite(cursor.value) && cursor.value !== tile?.nodata ? <span title="Band 1 value">{cursor.value.toFixed(2)}</span> : <><span title="Scroll to zoom"><Mouse size={18}/></span><span title="Drag or use two fingers to pan"><Hand size={18}/></span></>}</span></div>
          <div className="tile-details coordinate-metadata"><div><span className="metadata-label"><Scan size={18}/>Window</span><strong>{viewWindow ? `${Math.round(viewWindow[2] - viewWindow[0]).toLocaleString()}\u00d7${Math.round(viewWindow[3] - viewWindow[1]).toLocaleString()}` : '-'} <small>px</small></strong></div><div><span className="metadata-label"><Globe2 size={18}/>CRS</span><strong>{dataset?.projection.label || '-'}</strong></div><div><span className="metadata-label"><Layers size={18}/>Bands</span><strong>{dataset?.bands || '-'}</strong></div></div>
        </section>
      </div>
      {error && <div className="error-message" role="alert"><Info size={20}/><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={20}/></button></div>}
      <footer><span className="footer-brand"><Mountain size={18}/>terra</span><span title="Local files and processing"><LockKeyhole size={18}/></span></footer>
    </main>
  </div>;
}
