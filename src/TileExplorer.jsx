import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Mountain, Layers, SlidersHorizontal, Grid2X2, Plus, Minus, Scan, MapPin, Cpu, FileSpreadsheet, ChevronRight, Info, LoaderCircle, RefreshCw, X, Check, FolderOpen, MousePointer2, Eye, EyeOff, Compass, FileImage, ChevronDown, MoveHorizontal, Play, Search, Binary } from 'lucide-react';
import { thumbnailUrl, visibleTiles, overlapPercentage } from './virtual';
import { DEFAULT_SOURCE, preferredSource, indexForSource } from './catalog';
import { DEFAULT_EMBEDDER } from './embedders';

async function api(url, options) {
  const response = await fetch(url, options);
  let data;
  try { data = await response.json(); } catch { throw new Error('The tile API is unavailable. Start it with python -m pipeline.server, then refresh.'); }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}
const number = value => Number(value).toLocaleString();
const coordinate = value => Number(value).toFixed(6);
const shortId = tile => `R${String(tile.row).padStart(2, '0')} · C${String(tile.col).padStart(2, '0')}`;
const gap = 6;
const downloadUrl = (run, file) => `/api/download?${new URLSearchParams({ run, file })}`;

export default function TileExplorer({ active = true, sourceName = DEFAULT_SOURCE, onSourceChange }) {
  const source = sourceName;
  const [catalog, setCatalog] = useState(null), [runId, setRunId] = useState(''), [loadedManifest, setManifest] = useState(null);
  const [tileSize, setTileSize] = useState(2048), [stride, setStride] = useState(1536);
  const [job, setJob] = useState(null), [submitting, setSubmitting] = useState(false), [error, setError] = useState('');
  const [cell, setCell] = useState(198), [labels, setLabels] = useState(true), [hovered, setHovered] = useState(null), [selected, setSelected] = useState(null), [pointer, setPointer] = useState(null);
  const [viewport, setViewport] = useState({ left: 0, top: 0, width: 900, height: 600 });
  const [goto, setGoto] = useState(''), [imageError, setImageError] = useState('');
  const scroll = useRef(null), pendingScroll = useRef(null), manifestVersion = useRef('');

  useEffect(() => {
    if (!active) { setHovered(null); setPointer(null); }
  }, [active]);

  const refresh = useCallback(async () => {
    const data = await api('/api/catalog'); setCatalog(data);
    onSourceChange?.(previous => preferredSource(data.sources, previous));
  }, [onSourceChange]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    async function poll() {
      try {
        const data = await api('/api/catalog');
        if (!alive) return;
        setCatalog(data);
        onSourceChange?.(previous => preferredSource(data.sources, previous));
        const next = await api('/api/job');
        if (alive) {
          setJob(next);
        }
      } catch (e) { if (alive) setError(e.message); }
    }
    poll(); const timer = setInterval(poll, 2500);
    return () => { alive = false; clearInterval(timer); };
  }, [active, onSourceChange, sourceName]);

  useEffect(() => {
    if (catalog) setRunId(previous => job?.running && job.source === source && job.run_id === previous
      ? previous : indexForSource(catalog.indexes, source, previous));
  }, [catalog, source, job?.running, job?.run_id, job?.source]);

  const manifest = loadedManifest?.run_id === runId && loadedManifest?.source?.name === source ? loadedManifest : null;

  useEffect(() => {
    manifestVersion.current = '';
    setManifest(null); setSelected(null); setHovered(null); setImageError('');
  }, [runId]);

  useEffect(() => {
    if (!active) return;
    if (!runId) { setManifest(null); return; }
    let alive = true;
    const load = async () => {
      try {
        const next = await api(`/api/manifest?${new URLSearchParams({ run: runId })}`);
        if (!alive) return;
        const key = `${next.dataset_id}-${next.progress.phase}-${next.progress.completed}-${next.downloads?.csv}-${next.downloads?.npy}`;
        if (key !== manifestVersion.current) { setManifest(next); manifestVersion.current = key; }
      } catch (e) { if (alive && !e.message.startsWith('Index not found')) setError(e.message); }
    };
    load(); const timer = setInterval(load, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [runId, active]);

  useEffect(() => {
    if (!active || !scroll.current) return;
    const element = scroll.current;
    const update = () => {
      if (element.clientWidth > 0 && element.clientHeight > 0) setViewport({ left: element.scrollLeft, top: element.scrollTop, width: element.clientWidth, height: element.clientHeight });
    };
    const observer = new ResizeObserver(update); observer.observe(element);
    element.addEventListener('scroll', update, { passive: true }); update();
    return () => { observer.disconnect(); element.removeEventListener('scroll', update); };
  }, [!!manifest, active]);

  useLayoutEffect(() => {
    if (pendingScroll.current && scroll.current) {
      scroll.current.scrollLeft = pendingScroll.current.left;
      scroll.current.scrollTop = pendingScroll.current.top;
      pendingScroll.current = null;
    }
  }, [cell]);

  function resizeTiles(value) {
    const next = Math.max(70, Math.min(454, Math.round(value)));
    if (scroll.current) {
      const el = scroll.current;
      pendingScroll.current = { left: (el.scrollLeft + el.clientWidth / 2) / cell * next - el.clientWidth / 2,
                                top: (el.scrollTop + el.clientHeight / 2) / cell * next - el.clientHeight / 2 };
    }
    setCell(next); setHovered(null);
  }

  const shown = useMemo(() => manifest ? visibleTiles(manifest.tiles, viewport, cell) : [], [manifest, viewport, cell]);
  const inspected = manifest?.tiles.find(t => t.tile_id === (hovered || selected)) || null;
  const activeIndex = catalog?.indexes.find(i => i.run_id === runId);
  const progress = (runId && job?.run_id === runId ? job.status : null) || manifest?.progress;
  const running = submitting || job?.running;
  const overlap = overlapPercentage(tileSize, stride);
  const sourceSize = catalog?.sources.find(item => item.name === source)?.size_bytes;
  const ready = manifest?.embedding.completed || 0;
  const csvUrl = manifest?.downloads?.csv ? downloadUrl(runId, 'tiles.csv') : undefined;
  const npyUrl = manifest?.downloads?.npy && !(job?.running && job.run_id === runId)
    ? downloadUrl(runId, 'embeddings.npy') : undefined;

  async function preprocess(event) {
    event.preventDefault(); setError(''); setSubmitting(true);
    try {
      const result = await api('/api/preprocess', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, tile_size: Number(tileSize), stride: Number(stride), model_id: DEFAULT_EMBEDDER, embed: true, prepare_model: true }) });
      setJob(result); setRunId(result.run_id);
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  }

  function locate(event) {
    event.preventDefault();
    const text = goto.trim();
    const match = /^(\d+)\s*[, /]\s*(\d+)$/.exec(text);
    const tile = match ? manifest.tiles.find(t => t.row === Number(match[1]) && t.col === Number(match[2])) : manifest.tiles.find(t => t.tile_id === text || t.tile_id.endsWith(text));
    if (!tile) { setError('Tile not found. Enter its full ID or a zero-based row,column pair, such as 5,8.'); return; }
    setError(''); setSelected(tile.tile_id); setHovered(null);
    scroll.current.scrollTo({ left: tile.col * cell - (scroll.current.clientWidth - cell) / 2, top: tile.row * cell - (scroll.current.clientHeight - cell) / 2, behavior: 'smooth' });
  }

  return <div className="tile-app">
    <main className="explorer-main">
      <div className="page-heading studio-heading">
        <h1>Tile Studio</h1>
        <div className="tile-downloads" role="group" aria-label="Tile downloads">
          <a className="button secondary csv-top icon-tooltip" data-tooltip="Export CSV" aria-label="Export tile CSV" href={csvUrl} aria-disabled={!csvUrl}><FileSpreadsheet size={18}/></a>
          <a className="button secondary csv-top icon-tooltip" data-tooltip={npyUrl ? 'Export NPY' : 'NPY available after embeddings are saved'} aria-label="Export embeddings NPY" href={npyUrl} aria-disabled={!npyUrl}><Binary size={18}/></a>
        </div>
      </div>
      {error && <div className="error-message" role="alert"><Info size={18}/><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={16}/></button></div>}
      <div className="explorer-layout">
        <aside className="pipeline-sidebar">
          <div className="panel-heading"><SlidersHorizontal size={15}/><h2>Pipeline</h2></div>
          <form className="pipeline-form" onSubmit={preprocess}>
            <div className="section-caption"><FolderOpen size={14}/>Reference source</div>
            <label className="field"><span className="sr-only">Reference source</span><div className="studio-select"><FileImage size={15}/><select aria-label="Reference source" value={source} onChange={e => onSourceChange?.(e.target.value)} required><option value="" disabled>Select map</option>{catalog?.sources.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select><ChevronDown size={14}/></div></label>
            <p className="source-hint" title="Source file size"><FolderOpen size={12}/>{sourceSize ? `${(sourceSize / 1e9).toFixed(2)} GB` : '-'}</p>
            <div className="section-caption"><Grid2X2 size={14}/>Virtual windows</div>
            <div className="field-row">
              <label className="field"><span className="icon-field-label"><Scan size={13}/>Tile</span><div className="pixel-input"><input aria-label="Tile size" type="number" min="64" max="8192" step="1" required value={tileSize} onChange={e => { setTileSize(e.target.value); if (Number(e.target.value) >= 64 && Number(stride) > Number(e.target.value)) setStride(e.target.value); }}/><span>px</span></div></label>
              <label className="field"><span className="icon-field-label"><MoveHorizontal size={13}/>Stride</span><div className="pixel-input"><input aria-label="Stride" type="number" min="1" max={tileSize} step="1" required value={stride} onChange={e => setStride(e.target.value)}/><span>px</span></div></label>
            </div>
            <div className="overlap-preview" style={{ '--overlap-offset': `${-28 * overlap / 100}px` }}><span/><span/><div aria-live="polite"><strong>{overlap.toFixed(0)}% overlap</strong></div></div>
            <button className="button primary build-button" disabled={!source || running} type="submit" title={running ? 'Building tiles and embeddings' : 'Build tiles and embeddings'}>{running ? <LoaderCircle size={15} className="spin"/> : <Play size={15}/>}Build</button>
            {progress && <div className={`pipeline-progress ${progress.phase === 'error' ? 'failed' : ''}`} role="status"><div><span>{['complete', 'complete_with_errors'].includes(progress.phase) ? <Check size={13}/> : <Cpu size={13}/>} {progress.phase.replaceAll('_', ' ')}</span><strong>{progress.total ? `${progress.completed} / ${progress.total}` : ''}</strong></div><progress value={['complete', 'complete_with_errors'].includes(progress.phase) ? 1 : progress.completed || 0} max={['complete', 'complete_with_errors'].includes(progress.phase) ? 1 : progress.total || 1}/><small>{progress.message}</small></div>}
          </form>
          <button className="refresh-indexes icon-tooltip" data-tooltip="Refresh local indexes" aria-label="Refresh local indexes" onClick={() => refresh().then(() => setError('')).catch(e => setError(e.message))}><RefreshCw size={14}/></button>
        </aside>
        <section className="tile-workbench">
          <div className="tile-workbench-heading"><div><span className="live-dot"/><h2>Virtual tiles</h2><span className="badge">{manifest ? number(manifest.grid.count) : 'MAP'}</span></div><div className="atlas-controls"><button aria-label="Smaller tiles" disabled={cell <= 70} onClick={() => resizeTiles(cell - 32)}><Minus size={15}/></button><span>{cell - gap}px</span><button aria-label="Larger tiles" disabled={cell >= 454} onClick={() => resizeTiles(cell + 32)}><Plus size={15}/></button></div></div>
          <div className="atlas-toolbar"><label><Layers size={13}/><select aria-label="Preprocessed index" value={runId} onChange={e => setRunId(e.target.value)}><option value="" disabled>Select a generated index</option>{catalog?.indexes.filter(i => i.source === source).map(i => <option key={i.run_id} value={i.run_id}>{i.config.tile_size}/{i.config.stride}</option>)}</select></label><button className="icon-tooltip" data-tooltip={labels ? 'Hide tile labels' : 'Show tile labels'} aria-label={labels ? 'Hide tile labels' : 'Show tile labels'} onClick={() => setLabels(v => !v)} aria-pressed={labels}>{labels ? <Eye size={15}/> : <EyeOff size={15}/>}</button></div>
          <div className="atlas-area">
            {manifest ? <div className="tile-scroll" ref={scroll} onPointerLeave={() => { setHovered(null); setPointer(null); }} aria-label="Scrollable virtual tile map" tabIndex={0}>
              <div className="tile-plane" style={{ width: manifest.grid.cols * cell + 20, height: manifest.grid.rows * cell + 20 }}>
                {shown.map(tile => <button key={`${manifest.dataset_id}-${tile.tile_id}`} className={`virtual-tile ${selected === tile.tile_id ? 'selected' : ''} ${hovered === tile.tile_id ? 'hovered' : ''}`} style={{ left: tile.col * cell + 10, top: tile.row * cell + 10, width: cell - gap, height: cell - gap }} aria-label={`Tile row ${tile.row}, column ${tile.col}, center ${coordinate(tile.center_lat)}, ${coordinate(tile.center_lon)}`} onClick={() => setSelected(tile.tile_id)} onPointerEnter={e => { setHovered(tile.tile_id); setPointer({ x: e.clientX, y: e.clientY }); }} onPointerMove={e => setPointer({ x: e.clientX, y: e.clientY })} onPointerLeave={() => { setHovered(null); setPointer(null); }} onFocus={() => setHovered(tile.tile_id)} onBlur={() => setHovered(null)}>
                  <img src={thumbnailUrl(runId, tile, cell > 300 ? 512 : cell < 134 ? 128 : 256)} alt="" draggable="false" onError={() => setImageError('Some tile previews could not be read. Check that the source TIFF is present and unchanged, then refresh.')}/>
                  {labels && <><span className="tile-address">{shortId(tile)}</span><span className="tile-coordinate">{tile.center_lat.toFixed(4)}° N · {tile.center_lon.toFixed(4)}° E</span></>}{tile.embedding_status === 'read_error' && <span className="read-error-mark">!</span>}{tile.edge && <span className="edge-mark" title="Clipped edge tile"/>}{selected === tile.tile_id && <span className="selected-check"><Check size={11}/></span>}
                </button>)}
              </div>
            </div> : <div className="empty-atlas"><span><Grid2X2 size={35}/></span><h3>{running ? 'Building tiles' : 'No tiles yet'}</h3><p>{running || runId ? 'Your atlas will appear here when the index is available.' : catalog?.sources.length === 0 ? 'Add a TIFF to the geotiff folder, or upload one in Map Studio.' : 'Select a map, then Build.'}</p>{!catalog && <code>python -m pipeline.server</code>}</div>}
            <span className="atlas-north" aria-label="North"><Compass size={17}/></span>
          </div>
          <div className="atlas-status"><span title="Scroll to explore; Shift + scroll to move sideways"><MousePointer2 size={12}/><MoveHorizontal size={12}/></span><span title="Visible / indexed tiles">{manifest ? `${shown.length} / ${number(manifest.grid.count)}` : '-'}</span></div>
          <div className="atlas-summary"><div><span>GRID</span><strong>{manifest ? `${manifest.grid.rows} × ${manifest.grid.cols}` : '—'}</strong></div><div><span>WINDOW / STRIDE</span><strong>{manifest ? `${manifest.config.tile_size} / ${manifest.config.stride}` : '—'} <small>px</small></strong></div><div><span>EMBEDDINGS</span><strong>{manifest ? ['complete', 'partial'].includes(manifest.embedding.status) ? number(ready) : progress?.phase === 'embedding' ? `${progress.completed} processing` : 'Pending' : '—'} <small>{manifest?.embedding.status === 'complete' ? 'ready' : ''}</small></strong></div><div><span>SOURCE CRS</span><strong>{manifest?.source.crs || '—'}</strong></div></div>
        </section>
        <aside className="inspector"><div className="panel-heading"><Info size={15}/><h2>Tile details</h2><span className="badge">{hovered ? 'HOVER' : selected ? 'PINNED' : 'DETAILS'}</span></div>
          {inspected ? <><div className="inspector-image"><img src={thumbnailUrl(runId, inspected, 512)} alt={`Selected map tile ${shortId(inspected)}`}/><span>{shortId(inspected)}</span></div><div className="inspector-body"><strong className="full-tile-id">{inspected.tile_id}</strong><dl><dt>Latitude</dt><dd>{coordinate(inspected.center_lat)}°</dd><dt>Longitude</dt><dd>{coordinate(inspected.center_lon)}°</dd><dt>Origin</dt><dd>{inspected.x}, {inspected.y}</dd><dt>Size</dt><dd>{inspected.width} × {inspected.height} px</dd><dt>Status</dt><dd>{inspected.embedding_status === 'read_error' ? 'Read error' : inspected.embedding_status === 'pending' ? 'Not yet checked' : 'Readable window'}</dd><dt>Coverage</dt><dd>{inspected.valid_fraction === null ? 'Pending analysis' : `${(inspected.valid_fraction * 100).toFixed(1)}%`}</dd><dt>Edge</dt><dd>{inspected.edge ? 'Clipped to raster' : 'Full window'}</dd></dl><details className="bounds-details"><summary>Geographic bounds</summary><dl>{['west', 'south', 'east', 'north'].map(key => <React.Fragment key={key}><dt>{key}</dt><dd>{coordinate(inspected[key])}°</dd></React.Fragment>)}</dl></details><button className="button secondary pin-button icon-tooltip" data-tooltip="Pin tile details" aria-label="Pin tile details" onClick={() => { setSelected(inspected.tile_id); setHovered(null); setPointer(null); }}><MapPin size={15}/></button></div></> : <div className="inspector-empty"><MousePointer2 size={27}/><h3>Hover to inspect</h3></div>}
          {manifest && <form className="jump-to" onSubmit={locate}><label className="field"><span className="icon-field-label"><Search size={12}/>Find tile</span><div><input value={goto} onChange={e => setGoto(e.target.value)} placeholder="Row, column" required/><button aria-label="Locate tile"><ChevronRight size={15}/></button></div></label></form>}
        </aside>
      </div>
      {manifest?.embedding.errors > 0 && <div className="source-warning" role="status"><Info size={15}/><span>{manifest.embedding.errors} unreadable / {manifest.embedding.completed} ready</span></div>}
      {imageError && <div className="error-message" role="alert"><Info size={15}/>{imageError}<button onClick={() => setImageError('')} aria-label="Dismiss preview error"><X size={15}/></button></div>}
      <div className="below-workspace"><span title="Virtual windows retain their source coordinates and overlap"><Layers size={13}/></span><span>{activeIndex && manifest ? `${number(manifest.source.width)} \u00d7 ${number(manifest.source.height)} px` : ''}</span></div>
      <footer><span className="footer-brand"><Mountain size={15}/>terra</span><span title="Local files and processing"><FolderOpen size={13}/></span></footer>
    </main>
    {hovered && inspected && pointer && <div className="tile-tooltip" role="tooltip" style={{ left: Math.max(8, Math.min(pointer.x + 18, window.innerWidth - 300)), top: Math.max(8, Math.min(pointer.y + 18, window.innerHeight - 200)) }}><div><span className="live-dot"/><strong>{shortId(inspected)}</strong><Grid2X2 size={12}/></div><p>{coordinate(inspected.center_lat)}°, {coordinate(inspected.center_lon)}°</p><small>{inspected.width} × {inspected.height} px</small><span className="tooltip-hint"><MapPin size={11}/></span></div>}
  </div>;
}
