"""Loopback-only API: tile index, bounded raster thumbnails, and preprocessing jobs."""
from __future__ import annotations

import argparse
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import socket
import select
import threading
import uuid
from PIL import Image, ImageDraw
from urllib.parse import parse_qs, urlparse
import numpy as np
from rasterio.enums import Resampling
from rasterio.windows import Window

from .preprocess import ROOT, MODEL_DIR, MODEL_ID, atomic_json, output_directory, read_rgb, run, validate_config, prepare_model
from .embedders import model_catalog, model_spec, model_ready
import rasterio

LOCK = threading.Lock()
JOB = {'running': False, 'run_id': None}
PROCESSED = ROOT / 'processed'
MAP_TILE_READS = threading.BoundedSemaphore(4)
MAP_TILE_SIZE = 512


class TerraHTTPServer(ThreadingHTTPServer):
    # GeoTIFF range readers fetch multiple TIFF blocks concurrently. The
    # standard-library server's default listen backlog of five can reject
    # those requests on Windows before its worker threads accept them.
    request_queue_size = 128


def sources():
    directory = ROOT / 'geotiff'
    return {p.name: p for p in sorted(directory.glob('*')) if p.is_file() and p.suffix.lower() in ('.tif', '.tiff')}


def indexes():
    return {p.parent.relative_to(PROCESSED).as_posix(): p for p in PROCESSED.glob('*/*/manifest.json')}


@lru_cache(maxsize=16)
def cached_manifest(path, modified):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def read_manifest(run_id):
    path = indexes().get(run_id)
    if not path:
        raise ValueError('Index not found. Build a virtual tile index first.')
    return cached_manifest(str(path), path.stat().st_mtime_ns), path.parent


def read_status(directory):
    try:
        return json.loads((directory / 'status.json').read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return {'phase': 'pending', 'completed': 0, 'total': 0}


@lru_cache(maxsize=384)
def thumbnail(source, modified, dataset_id, tile_id, x, y, width, height, bands, size):
    tile = {'x': x, 'y': y, 'width': width, 'height': height}
    with rasterio.Env(GDAL_CACHEMAX=64 * 1024 * 1024), rasterio.open(source) as ds:
        image, _ = read_rgb(ds, tile, bands, size)
    buffer = io.BytesIO()
    image.save(buffer, format='JPEG', quality=82)
    return buffer.getvalue()


@lru_cache(maxsize=3)
def unreadable_thumbnail(size):
    image = Image.new('RGB', (size, size), '#493b33')
    drawing = ImageDraw.Draw(image)
    drawing.line((0, 0, size, size), fill='#795744', width=2)
    drawing.line((size, 0, 0, size), fill='#795744', width=2)
    drawing.rectangle((8, size // 2 - 14, size - 8, size // 2 + 14), fill='#493b33')
    drawing.text((size // 2, size // 2), 'SOURCE READ ERROR', fill='#e8c5a6', anchor='mm')
    buffer = io.BytesIO(); image.save(buffer, format='JPEG')
    return buffer.getvalue()


def display_bands(ds, selected=()):
    bands = selected or ((1, 2, 3) if ds.count >= 3 and ds.colorinterp[:3] == (
        rasterio.enums.ColorInterp.red, rasterio.enums.ColorInterp.green, rasterio.enums.ColorInterp.blue) else (1,))
    if not 1 <= len(bands) <= 3 or len(set(bands)) != len(bands) or any(b < 1 or b > ds.count for b in bands):
        raise ValueError('Select one, two, or three distinct bands within the raster band count.')
    return bands


def display_channels(channels, tint='gray'):
    if tint not in ('gray', 'red', 'green', 'blue'):
        raise ValueError('Invalid band display color.')
    if len(channels) == 1:
        if tint == 'gray':
            return np.repeat(channels, 3, axis=0)
        output = np.zeros((3, *channels.shape[1:]), dtype=channels.dtype)
        output[('red', 'green', 'blue').index(tint)] = channels[0]
        return output
    if len(channels) == 2:
        return np.concatenate((channels, np.zeros_like(channels[:1])), axis=0)
    return channels


@lru_cache(maxsize=4)
def raster_preview(source, modified, size_bytes, left, top, right, bottom, max_size, selected=(), tint='gray'):
    """Render a proper multiscale viewport preview from source TIFF pixels."""
    cache_key = hashlib.sha256(repr((source, modified, size_bytes, left, top, right, bottom, max_size, selected, tint, 'bands-v2')).encode()).hexdigest()
    cache_path = ROOT / 'tmp' / 'raster-previews' / f'{cache_key}.png'
    if cache_path.is_file():
        return cache_path.read_bytes()
    with rasterio.open(source) as ds:
        left, top = max(0, left), max(0, top)
        right, bottom = min(ds.width, right), min(ds.height, bottom)
        if right <= left or bottom <= top:
            raise ValueError('The map view is outside this GeoTIFF.')
        source_width, source_height = right - left, bottom - top
        scale = min(1.0, max_size / max(source_width, source_height))
        width, height = max(1, round(source_width * scale)), max(1, round(source_height * scale))
        window = Window(left, top, source_width, source_height)
        bands = display_bands(ds, selected)
        values = np.zeros((len(bands), height, width), dtype=np.float32)
        valid = np.zeros((height, width), dtype=bool)
        # Read adjoining source windows, covering every source pixel. Keep
        # failures local so the known damaged blocks cannot erase the map.
        step = max(1, round(1024 * scale))
        for y in range(0, height, step):
            for x in range(0, width, step):
                h, w = min(step, height - y), min(step, width - x)
                part = Window(left + x * source_width / width, top + y * source_height / height,
                              w * source_width / width, h * source_height / height)
                try:
                    values[:, y:y+h, x:x+w] = ds.read(
                        bands, window=part, out_shape=(len(bands), h, w),
                        resampling=Resampling.average, out_dtype='float32')
                    valid[y:y+h, x:x+w] = ds.dataset_mask(
                        window=part, out_shape=(h, w), resampling=Resampling.nearest) > 0
                except rasterio.errors.RasterioError:
                    continue
    channels = []
    for band in values:
        good = valid & np.isfinite(band)
        if not good.any():
            channels.append(np.zeros((height, width), dtype=np.uint8))
            continue
        low, high = np.percentile(band[good], (2, 98))
        if high <= low:
            high = low + 1
        channels.append(np.clip((band - low) * (255.0 / (high - low)), 0, 255).astype(np.uint8))
    channels = display_channels(np.stack(channels), tint)
    image = Image.fromarray(np.dstack((np.moveaxis(channels, 0, -1), valid.astype(np.uint8) * 255)), 'RGBA')
    output = io.BytesIO()
    image.save(output, format='PNG', optimize=True)
    data = output.getvalue()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = cache_path.with_suffix(f'.{uuid.uuid4().hex}.tmp')
    temporary.write_bytes(data)
    temporary.replace(cache_path)
    return data


@lru_cache(maxsize=2)
def map_overview(source, modified, size_bytes, width, height, selected=(), tint='gray'):
    data = raster_preview(source, modified, size_bytes, 0, 0, width, height, 2048, selected, tint)
    image = Image.open(io.BytesIO(data)).convert('RGBA')
    image.load()
    return image


@lru_cache(maxsize=128)
def raster_map_tile(source, modified, size_bytes, level, x, y, selected=(), tint='gray'):
    """A stable raster pyramid: coarse context from the cached overview,
    finer levels from bounded, block-aligned source windows."""
    if not 0 <= level <= 12 or x < 0 or y < 0:
        raise ValueError('Invalid map tile coordinates.')
    key = hashlib.sha256(repr(('map-tile-bands-v3', source, modified, size_bytes, selected, tint)).encode()).hexdigest()
    cache_path = ROOT / 'tmp' / 'map-tiles' / key / f'{level}-{x}-{y}.png'
    if cache_path.is_file():
        return cache_path.read_bytes()
    factor = 2 ** level
    span = MAP_TILE_SIZE * factor
    with rasterio.Env(GDAL_CACHEMAX=64 * 1024 * 1024), rasterio.open(source) as ds:
        bands = display_bands(ds, selected)
        left, top = x * span, y * span
        right, bottom = min(ds.width, left + span), min(ds.height, top + span)
        if right <= left or bottom <= top:
            raise ValueError('Map tile is outside the raster.')
        width = (right - left + factor - 1) // factor
        height = (bottom - top + factor - 1) // factor
        if level >= 4:
            overview = map_overview(source, modified, size_bytes, ds.width, ds.height, selected, tint)
            image = overview.transform((width, height), Image.Transform.EXTENT,
                (left / ds.width * overview.width, top / ds.height * overview.height,
                 right / ds.width * overview.width, bottom / ds.height * overview.height),
                resample=Image.Resampling.BICUBIC)
        else:
            values = np.zeros((len(bands), height, width), dtype=np.float32)
            valid = np.zeros((height, width), dtype=bool)
            def read_part(px, py, w, h):
                window = Window(left + px * factor, top + py * factor,
                                min(right - left - px * factor, w * factor),
                                min(bottom - top - py * factor, h * factor))
                part = ds.read(bands, window=window, out_shape=(len(bands), h, w),
                               resampling=Resampling.lanczos if level else Resampling.nearest,
                               out_dtype='float32', masked=True)
                values[:, py:py+h, px:px+w] = part.filled(0)
                valid[py:py+h, px:px+w] = ~np.any(np.ma.getmaskarray(part), axis=0)
            try:
                read_part(0, 0, width, height)
            except rasterio.errors.RasterioError:
                # Isolate damaged blocks rather than blanking an entire tile.
                step = max(1, 256 // factor)
                for py in range(0, height, step):
                    for px in range(0, width, step):
                        try:
                            read_part(px, py, min(step, width - px), min(step, height - py))
                        except rasterio.errors.RasterioError:
                            continue
            if len(bands) >= 2 and all(ds.dtypes[band - 1] == 'uint8' for band in bands):
                # Preserve encoded imagery colours across tile boundaries.
                channels = np.clip(np.rint(values), 0, 255).astype(np.uint8)
            else:
                channels = np.zeros_like(values, dtype=np.uint8)
                for i, band in enumerate(values):
                    samples = band[valid & np.isfinite(band)]
                    if samples.size:
                        low, high = np.percentile(samples, (2, 98))
                        channels[i] = np.clip((band - low) * 255 / max(1e-6, high - low), 0, 255).astype(np.uint8)
            channels = display_channels(channels, tint)
            image = Image.fromarray(np.dstack((np.moveaxis(channels, 0, -1), valid.astype(np.uint8) * 255)))
    output = io.BytesIO()
    image.save(output, format='PNG', compress_level=3)
    data = output.getvalue()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = cache_path.with_suffix(f'.{uuid.uuid4().hex}.tmp')
    temporary.write_bytes(data)
    temporary.replace(cache_path)
    return data


def disconnected(connection):
    try:
        ready, _, _ = select.select([connection], [], [], 0)
        return bool(ready) and connection.recv(1, socket.MSG_PEEK) == b''
    except OSError:
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = 'Terra/2.0'

    def log_message(self, fmt, *args):
        # Tile requests are intentionally quiet; errors and job logs remain visible.
        if args and str(args[1] if len(args) > 1 else '') not in ('200', '304'):
            super().log_message(fmt, *args)

    def send_bytes(self, data, content_type='application/json', code=200, cache='no-store'):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, data, code=200):
        self.send_bytes(json.dumps(data, allow_nan=False).encode(), code=code)

    def serve_raster(self, name, send_body=True):
        source = sources().get(name)
        if source is None:
            self.send_json({'error': 'That GeoTIFF is not in the geotiff folder.'}, 404)
            return
        size = source.stat().st_size
        header = self.headers.get('Range')
        start, end, code = 0, size - 1, 200
        if header:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', header.strip())
            if not match or size == 0:
                self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.end_headers(); return
            first, last = match.groups()
            if not first:
                suffix = int(last or 0)
                if suffix <= 0:
                    self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.end_headers(); return
                start = max(0, size - suffix)
            else:
                start = int(first); end = min(size - 1, int(last)) if last else size - 1
            if start >= size or end < start:
                self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.end_headers(); return
            code = 206
        length = end - start + 1
        self.send_response(code)
        self.send_header('Content-Type', 'image/tiff')
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(length))
        self.send_header('Cache-Control', 'private, no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if code == 206:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.end_headers()
        if send_body:
            with source.open('rb') as handle:
                handle.seek(start)
                remaining = length
                while remaining:
                    chunk = handle.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        arg = lambda name, default='': query.get(name, [default])[0]
        try:
            if parsed.path == '/api/raster':
                self.serve_raster(arg('name'))
            elif parsed.path == '/api/map-tile':
                source = sources().get(arg('name'))
                if source is None:
                    raise ValueError('That GeoTIFF is not in the geotiff folder.')
                with MAP_TILE_READS:
                    if disconnected(self.connection):
                        return
                    stat = source.stat()
                    data = raster_map_tile(str(source), stat.st_mtime_ns, stat.st_size,
                                           int(arg('level', '0')), int(arg('x', '0')), int(arg('y', '0')),
                                           tuple(int(b) for b in arg('bands').split(',') if b), arg('tint', 'gray'))
                self.send_bytes(data, 'image/png', cache='private, max-age=3600')
            elif parsed.path == '/api/preview':
                source = sources().get(arg('name'))
                if source is None:
                    raise ValueError('That GeoTIFF is not in the geotiff folder.')
                with rasterio.open(source) as ds:
                    left = int(arg('left', '0')); top = int(arg('top', '0'))
                    right = int(arg('right', str(ds.width))); bottom = int(arg('bottom', str(ds.height)))
                max_size = max(256, min(4096, int(arg('size', '2048'))))
                stat = source.stat()
                preview = raster_preview(str(source), stat.st_mtime_ns, stat.st_size,
                                         left, top, right, bottom, max_size,
                                         tuple(int(b) for b in arg('bands').split(',') if b), arg('tint', 'gray'))
                self.send_bytes(preview, 'image/png', cache='private, max-age=3600')
            elif parsed.path == '/api/catalog':
                runs = []
                for run_id, path in indexes().items():
                    try:
                        manifest, directory = read_manifest(run_id)
                        runs.append({'run_id': run_id, 'source': manifest['source']['name'], 'grid': manifest['grid'],
                                     'config': manifest['config'], 'status': read_status(directory)})
                    except (ValueError, OSError):
                        continue
                self.send_json({'sources': [{'name': name, 'size_bytes': p.stat().st_size, 'mtime_ns': p.stat().st_mtime_ns} for name, p in sources().items()],
                                'indexes': runs, 'model_available': model_ready(), 'models': model_catalog()})
            elif parsed.path == '/api/job':
                with LOCK:
                    job = dict(JOB)
                if job.get('run_id'):
                    directory = PROCESSED / job['run_id']
                    job['status'] = read_status(directory)
                self.send_json(job)
            elif parsed.path == '/api/manifest':
                manifest, directory = read_manifest(arg('run'))
                downloads = {
                    'csv': (directory / 'tiles.csv').is_file(),
                    'npy': manifest['embedding']['status'] in ('complete', 'partial') and (directory / 'embeddings.npy').is_file(),
                }
                self.send_json({**manifest, 'run_id': arg('run'), 'progress': read_status(directory), 'downloads': downloads})
            elif parsed.path == '/api/thumbnail':
                manifest, _ = read_manifest(arg('run'))
                tile = next((t for t in manifest['tiles'] if t['tile_id'] == arg('tile')), None)
                if tile is None:
                    raise ValueError('Unknown tile ID.')
                size = int(arg('size', '256'))
                if size not in (128, 256, 512):
                    raise ValueError('Thumbnail size must be 128, 256 or 512.')
                if tile['embedding_status'] == 'read_error':
                    self.send_bytes(unreadable_thumbnail(size), 'image/jpeg')
                    return
                source = sources().get(manifest['source']['name'])
                if source is None:
                    raise ValueError('Source TIFF is missing from geotiff/.')
                stat = source.stat()
                if stat.st_mtime_ns != manifest['source']['mtime_ns'] or stat.st_size != manifest['source']['size_bytes']:
                    raise ValueError('Source TIFF changed. Rebuild its index into a new output directory.')
                image = thumbnail(str(source), stat.st_mtime_ns, manifest['dataset_id'], tile['tile_id'], tile['x'], tile['y'],
                                  tile['width'], tile['height'], tuple(manifest['config']['bands']), size)
                self.send_bytes(image, 'image/jpeg', cache='private, max-age=3600')
            elif parsed.path == '/api/download':
                manifest, directory = read_manifest(arg('run'))
                filename = arg('file', 'tiles.csv')
                if filename not in ('tiles.csv', 'embeddings.npy', 'manifest.json'):
                    raise ValueError('Unknown export.')
                if filename == 'embeddings.npy' and manifest['embedding']['status'] not in ('complete', 'partial'):
                    raise ValueError('Embeddings are still being generated. Wait for the run to finish.')
                path = directory / filename
                if not path.is_file():
                    raise ValueError('This export is not ready yet.')
                self.send_response(200)
                self.send_header('Content-Type', 'text/csv' if filename.endswith('.csv') else 'application/octet-stream')
                self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
                self.send_header('Content-Length', str(path.stat().st_size))
                self.end_headers()
                with path.open('rb') as handle:
                    while block := handle.read(1024 * 1024):
                        self.wfile.write(block)
            elif parsed.path.startswith('/api/'):
                self.send_json({'error': 'Unknown API endpoint.'}, 404)
            else:
                self.serve_frontend(parsed.path)
        except ConnectionError:
            pass
        except (ValueError, OSError) as error:
            self.send_json({'error': str(error)}, 400)
        except Exception as error:
            self.send_json({'error': str(error)}, 500)

    def do_HEAD(self):
        parsed = urlparse(self.path)
        if parsed.path != '/api/raster':
            self.send_response(404); self.end_headers(); return
        try:
            self.serve_raster(parse_qs(parsed.query).get('name', [''])[0], send_body=False)
        except OSError as error:
            self.send_json({'error': str(error)}, 400)

    def serve_frontend(self, url_path):
        directory = (ROOT / 'dist').resolve()
        candidate = (directory / url_path.lstrip('/')).resolve()
        if not candidate.is_relative_to(directory):
            self.send_json({'error': 'Invalid path.'}, 400)
            return
        if not candidate.is_file():
            candidate = directory / 'index.html'
        if not candidate.is_file():
            self.send_json({'error': 'Run npm run build, or use Vite on port 5173.'}, 404)
            return
        self.send_bytes(candidate.read_bytes(), mimetypes.guess_type(candidate.name)[0] or 'application/octet-stream')

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path not in ('/api/preprocess', '/api/upload'):
            self.send_json({'error': 'Unknown endpoint.'}, 404)
            return
        # Only same-origin local UI requests or local command-line clients can start jobs.
        origin = self.headers.get('Origin')
        allowed_origins = {'http://127.0.0.1:5173', 'http://localhost:5173', f'http://127.0.0.1:{self.server.server_port}', f'http://localhost:{self.server.server_port}'}
        if origin and origin not in allowed_origins:
            self.send_json({'error': 'Unrecognized origin.'}, 403)
            return
        if parsed.path == '/api/upload':
            self.receive_upload(parsed)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8192 or not self.headers.get('Content-Type', '').startswith('application/json'):
                raise ValueError('Provide a small application/json request.')
            body = json.loads(self.rfile.read(length))
            source = sources().get(body.get('source'))
            if source is None:
                raise ValueError('Select a TIFF from the geotiff folder.')
            tile_size, stride = int(body.get('tile_size', 2048)), int(body.get('stride', 1536))
            if 'bands' in body:
                bands = tuple(int(n) for n in body['bands'])
            else:
                with rasterio.open(source) as ds:
                    rgb = (rasterio.enums.ColorInterp.red, rasterio.enums.ColorInterp.green, rasterio.enums.ColorInterp.blue)
                    bands = tuple(ds.colorinterp.index(colour) + 1 for colour in rgb) if all(colour in ds.colorinterp for colour in rgb) else (1, 2, 3) if ds.count >= 3 else (1,)
            model_id = body.get('model_id', MODEL_ID)
            spec = model_spec(model_id)
            validate_config(tile_size, stride, bands)
            output = output_directory(source, tile_size, stride, bands, model_id)
            run_id = output.relative_to(PROCESSED).as_posix()
            embed = body.get('embed', True)
            if not isinstance(embed, bool):
                raise ValueError('embed must be a boolean.')
            setup_model = body.get('prepare_model', False)
            if not isinstance(setup_model, bool):
                raise ValueError('prepare_model must be a boolean.')
            with LOCK:
                if JOB['running']:
                    self.send_json({'error': 'A preprocessing job is already running.'}, 409)
                    return
                JOB.update(running=True, run_id=run_id, source=source.name, model_id=model_id)
            def worker():
                try:
                    if embed and setup_model and not model_ready(model_id):
                        output.mkdir(parents=True, exist_ok=True)
                        atomic_json(output / 'status.json', {'phase': 'loading_model', 'completed': 0, 'total': 0,
                                    'message': f"Preparing {spec['label']}", 'elapsed_seconds': 0})
                        prepare_model(model_id)
                    run(source, tile_size, stride, bands, index_only=not embed, output=output, model_id=model_id)
                except Exception as error:
                    output.mkdir(parents=True, exist_ok=True)
                    atomic_json(output / 'status.json', {'phase': 'error', 'completed': 0, 'total': 0,
                                'message': str(error), 'elapsed_seconds': 0})
                    print(f'Preprocessing error: {error}', flush=True)
                finally:
                    with LOCK:
                        JOB['running'] = False
            threading.Thread(target=worker, daemon=True).start()
            self.send_json({'run_id': run_id, 'running': True, 'source': source.name, 'model_id': model_id}, 202)
        except (ValueError, TypeError) as error:
            self.send_json({'error': str(error)}, 400)

    def receive_upload(self, parsed):
        temporary = None
        try:
            origin = self.headers.get('Origin')
            allowed_origins = {'http://127.0.0.1:5173', 'http://localhost:5173', f'http://127.0.0.1:{self.server.server_port}', f'http://localhost:{self.server.server_port}'}
            if origin and origin not in allowed_origins:
                self.send_json({'error': 'Unrecognized origin.'}, 403); return
            supplied = parse_qs(parsed.query).get('name', [''])[0].replace('\\', '/')
            name = supplied.rsplit('/', 1)[-1]
            if (not name or name in ('.', '..') or name.startswith('.') or
                    any(ord(ch) < 32 or ch in '<>:"|?*' for ch in name) or
                    Path(name).suffix.lower() not in ('.tif', '.tiff')):
                raise ValueError('Choose a .tif or .tiff file with a valid filename.')
            length = int(self.headers.get('Content-Length', '0'))
            directory = ROOT / 'geotiff'
            directory.mkdir(parents=True, exist_ok=True)
            target = directory / name
            if target.exists():
                self.send_json({'error': f'{name} already exists in geotiff/. Select it from the folder list or rename the file before uploading.'}, 409)
                return
            available = max(0, shutil.disk_usage(directory).free - 128 * 1024 * 1024)
            limit = min(16 * 1024**3, available)
            if length <= 0 or length > limit:
                raise ValueError(f'Upload must be non-empty and fit the available disk space (up to {limit / 1024**3:.1f} GB).')
            temporary = directory / f'.upload-{uuid.uuid4().hex}.part'
            received = 0
            prefix = bytearray()
            with temporary.open('xb') as output:
                while received < length:
                    chunk = self.rfile.read(min(1024 * 1024, length - received))
                    if not chunk:
                        raise ValueError('Upload ended before the complete file arrived.')
                    if len(prefix) < 16:
                        prefix.extend(chunk[:16 - len(prefix)])
                    output.write(chunk)
                    received += len(chunk)
            if not bytes(prefix).startswith((b'II*\x00', b'MM\x00*', b'II+\x00', b'MM\x00+')):
                raise ValueError('The file does not have a valid TIFF header.')
            if target.exists():
                self.send_json({'error': f'{name} was uploaded by another request. Select it from the folder list.'}, 409)
                return
            os.rename(temporary, target)
            temporary = None
            self.send_json({'name': name, 'size_bytes': received}, 201)
        except (ValueError, OSError) as error:
            self.send_json({'error': str(error)}, 400)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8010)
    args = parser.parse_args()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.5)
        if probe.connect_ex(('127.0.0.1', args.port)) == 0:
            parser.error(f'Port {args.port} already has a running server. Stop it before starting another instance.')
    server = TerraHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'Terra API: http://127.0.0.1:{args.port} (loopback only)', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
