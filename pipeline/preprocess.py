"""Create virtual GeoTIFF tiles and normalized visual reference embeddings."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import time
from contextlib import contextmanager

import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling, ColorInterp
from rasterio.warp import transform as transform_coordinates
from rasterio.windows import Window
from .embedders import MODELS, model_spec, model_directory, model_ready, extract_features

ROOT = Path(__file__).resolve().parents[1]
MODEL_ID = 'facebook/dinov2-small'
MODEL_REVISION = 'ed25f3a31f01632728cabb09d1542f84ab7b0056'
MODEL_DIR = ROOT / 'models' / 'dinov2-small'
EMBEDDING_DIM = 384
SCHEMA_VERSION = 1


def atomic_json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, allow_nan=False, separators=(',', ':')), encoding='utf-8')
    os.replace(temporary, path)


def starts(length, tile_size, stride):
    """Stride-aligned windows with clipped edges, excluding redundant trailing windows."""
    if min(length, tile_size, stride) < 1 or stride > tile_size:
        raise ValueError('Dimensions must be positive and stride cannot exceed tile size.')
    positions = [0]
    while positions[-1] + tile_size < length:
        positions.append(positions[-1] + stride)
    return positions


def validate_config(tile_size, stride, bands):
    if not 64 <= tile_size <= 8192:
        raise ValueError('Tile size must be between 64 and 8192 pixels.')
    if not 1 <= stride <= tile_size:
        raise ValueError('Stride must be between 1 and the tile size (no coverage gaps).')
    if len(bands) not in (1, 3) or any(b < 1 for b in bands):
        raise ValueError('Select either one band or three 1-based RGB band indices.')


def output_directory(source, tile_size, stride, bands, model_id=MODEL_ID):
    suffix = '' if model_id == MODEL_ID else '--' + model_spec(model_id)['folder']
    return ROOT / 'processed' / Path(source).stem / f'{tile_size}-{stride}-b{"-".join(map(str, bands))}{suffix}'


def source_info(source, ds):
    stat = source.stat()
    return {'name': source.name, 'path': str(source.resolve()), 'size_bytes': stat.st_size,
            'mtime_ns': stat.st_mtime_ns, 'width': ds.width, 'height': ds.height,
            'bands': ds.count, 'dtypes': list(ds.dtypes), 'crs': str(ds.crs),
            'transform': list(ds.transform)[:6], 'bounds': list(ds.bounds),
            'pixel_size_crs_units': [abs(ds.res[0]), abs(ds.res[1])],
            'color_interpretation': [c.name for c in ds.colorinterp]}


def build_manifest(source, tile_size=2048, stride=1536, bands=(1, 2, 3), model_id=MODEL_ID):
    spec = model_spec(model_id)
    source = Path(source).resolve()
    validate_config(tile_size, stride, bands)
    with rasterio.open(source) as ds:
        if ds.crs is None:
            raise ValueError('The source has no coordinate reference system.')
        if max(bands) > ds.count:
            raise ValueError(f'The source has {ds.count} bands; requested {bands}.')
        info = source_info(source, ds)
        config = {'tile_size': tile_size, 'stride': stride, 'bands': list(bands),
                  'edge_policy': 'clip', 'model': model_id, 'input_size': 224,
                  'normalization': 'clip' if spec['features'] == 'clip' else 'imagenet',
                  'embedding': 'l2_normalized_image' if spec['features'] == 'clip' else 'l2_normalized_cls',
                  'min_valid_fraction': 0.05}
        key = hashlib.sha256(json.dumps([SCHEMA_VERSION, info, config], sort_keys=True).encode()).hexdigest()[:16]
        xs, ys = starts(ds.width, tile_size, stride), starts(ds.height, tile_size, stride)
        if len(xs) * len(ys) > 250000:
            raise ValueError('More than 250,000 windows. Increase stride or process a smaller region.')
        tiles = []
        for row, y in enumerate(ys):
            for col, x in enumerate(xs):
                w, h = min(tile_size, ds.width - x), min(tile_size, ds.height - y)
                affine = ds.transform
                point = lambda px, py: (affine.a * px + affine.b * py + affine.c, affine.d * px + affine.e * py + affine.f)
                corners = [point(*p) for p in [(x, y), (x+w, y), (x+w, y+h), (x, y+h)]]
                lons, lats = transform_coordinates(ds.crs, 'EPSG:4326', [p[0] for p in corners], [p[1] for p in corners])
                cx, cy = point(x+w/2, y+h/2)
                lon, lat = transform_coordinates(ds.crs, 'EPSG:4326', [cx], [cy])
                west, south, east, north = min(lons), min(lats), max(lons), max(lats)
                tiles.append({'tile_id': f'{key}_r{row:04d}_c{col:04d}', 'embedding_row': len(tiles),
                              'row': row, 'col': col, 'x': x, 'y': y, 'width': w, 'height': h,
                              'center_lat': lat[0], 'center_lon': lon[0],
                              'west': west, 'south': south, 'east': east, 'north': north,
                              'corners_wgs84': list(map(list, zip(lons, lats))),
                              'transform': list(ds.window_transform(Window(x, y, w, h)))[:6],
                              'edge': w < tile_size or h < tile_size, 'valid_fraction': None,
                              'embedding_status': 'pending'})
        return {'schema_version': SCHEMA_VERSION, 'dataset_id': key, 'created_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                'source': info, 'config': config, 'grid': {'rows': len(ys), 'cols': len(xs), 'count': len(tiles)},
                'embedding': {'model_id': model_id, 'dimensions': spec['dimensions'], 'dtype': 'float32',
                              'file': 'embeddings.npy', 'normalized': True, 'completed': 0, 'status': 'pending'},
                'tiles': tiles}


def read_rgb(ds, tile, bands, size=224):
    """Read only a window; preserve aspect ratio and pad clipped edges on the right/bottom."""
    w, h = tile['width'], tile['height']
    scale = size / max(w, h)
    ow, oh = max(1, round(w * scale)), max(1, round(h * scale))
    window = Window(tile['x'], tile['y'], w, h)
    data = ds.read(bands, window=window, out_shape=(len(bands), oh, ow),
                   masked=True, resampling=Resampling.bilinear)
    mask = ~np.any(np.ma.getmaskarray(data), axis=0)
    # Honor a dataset alpha band even when it isn't an input band.
    if ColorInterp.alpha in ds.colorinterp:
        alpha_band = ds.colorinterp.index(ColorInterp.alpha) + 1
        mask &= ds.read(alpha_band, window=window, out_shape=(oh, ow), resampling=Resampling.nearest) > 0
    arr = np.asarray(data.filled(0), dtype=np.float32)
    mask &= np.all(np.isfinite(arr), axis=0)
    if ds.dtypes[bands[0] - 1] != 'uint8':
        for channel in arr:
            values = channel[mask]
            if values.size:
                low, high = np.percentile(values, [2, 98])
                channel[:] = np.clip((channel - low) / max(high - low, 1e-8), 0, 1) * 255
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    if len(bands) == 1:
        arr = np.repeat(arr, 3, axis=0)
    arr[:, ~mask] = 0
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    rgb[:oh, :ow] = np.moveaxis(arr, 0, -1)
    return Image.fromarray(rgb), float(mask.mean())


def export_csv(output, manifest, embeddings=None):
    fields = ['tile_id', 'source', 'row', 'col', 'x', 'y', 'width', 'height', 'center_lat', 'center_lon',
              'west', 'south', 'east', 'north', 'crs', 'bands', 'tile_size', 'stride', 'edge',
              'transform', 'corners_wgs84', 'valid_fraction', 'embedding_model', 'embedding_revision',
              'embedding_row', 'embedding_dimensions', 'embedding_status', 'read_error', 'embedding']
    temporary = output / 'tiles.csv.tmp'
    with temporary.open('w', newline='', encoding='utf-8') as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for tile in manifest['tiles']:
            row = {k: tile[k] for k in fields if k in tile}
            row.update(source=manifest['source']['name'], crs=manifest['source']['crs'],
                       bands=json.dumps(manifest['config']['bands']), tile_size=manifest['config']['tile_size'],
                       stride=manifest['config']['stride'], transform=json.dumps(tile['transform']),
                       corners_wgs84=json.dumps(tile['corners_wgs84']), embedding_model=manifest['embedding']['model_id'],
                       embedding_revision=manifest['embedding'].get('revision', ''),
                       embedding_dimensions=manifest['embedding']['dimensions'],
                       embedding=json.dumps(embeddings[tile['embedding_row']].tolist(), separators=(',', ':'))
                       if embeddings is not None and tile['embedding_status'] == 'ready' else '')
            writer.writerow(row)
    os.replace(temporary, output / 'tiles.csv')


def prepare_model(model_id=MODEL_ID):
    """Explicit model setup; the selected revision is recorded for reproducibility."""
    from huggingface_hub import HfApi, snapshot_download
    import shutil
    spec = model_spec(model_id)
    directory = model_directory(model_id)
    if model_ready(model_id):
        return directory
    info = HfApi().model_info(model_id, revision=spec['revision'] or 'main')
    files = {entry.rfilename for entry in info.siblings}
    weight = 'model.safetensors' if 'model.safetensors' in files else 'pytorch_model.bin'
    if weight not in files:
        raise RuntimeError('No supported model weights were found.')
    names = ['config.json', 'preprocessor_config.json', weight]
    snapshot = snapshot_download(model_id, revision=info.sha, cache_dir=str(ROOT / '.model-cache'), allow_patterns=names)
    directory.mkdir(parents=True, exist_ok=True)
    for name in names:
        shutil.copyfile(Path(snapshot) / name, directory / name)
    atomic_json(directory / 'provenance.json', {'model_id': model_id, 'revision': info.sha,
                'source': f'https://huggingface.co/{model_id}/tree/{info.sha}'})
    print(f'Model cached locally: {directory} (revision {info.sha})', flush=True)
    return directory


@contextmanager
def exclusive_output(output):
    """OS-backed lock: released automatically even if a process is interrupted."""
    handle = (output / '.pipeline.lock').open('a+b')
    handle.seek(0, os.SEEK_END)
    if handle.tell() == 0:
        handle.write(b'0'); handle.flush()
    handle.seek(0)
    try:
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        raise RuntimeError('This output already has a running pipeline. Wait for it to finish.')
    try:
        yield
    finally:
        if os.name == 'nt':
            handle.seek(0); msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


def run(source, tile_size=2048, stride=1536, bands=(1, 2, 3), index_only=False, batch_size=16, device='auto', output=None, retry_errors=False, model_id=MODEL_ID):
    output = Path(output) if output else output_directory(source, tile_size, stride, bands, model_id)
    output.mkdir(parents=True, exist_ok=True)
    with exclusive_output(output):
        return _run(source, tile_size, stride, bands, index_only, batch_size, device, output, retry_errors, model_id)


def _run(source, tile_size, stride, bands, index_only, batch_size, device, output, retry_errors, model_id=MODEL_ID):
    spec = model_spec(model_id)
    directory = model_directory(model_id)
    dimensions = spec['dimensions']
    output = Path(output) if output else output_directory(source, tile_size, stride, bands, model_id)
    output.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    def status(phase, completed=0, total=0, message=''):
        atomic_json(output / 'status.json', {'phase': phase, 'completed': completed, 'total': total,
                    'message': message, 'elapsed_seconds': round(time.monotonic() - started, 1)})
        print(f'{phase}: {completed}/{total} {message}', flush=True)
    try:
        status('indexing', message='Reading source metadata and generating windows')
        manifest = build_manifest(source, tile_size, stride, bands, model_id)
        if (output / 'manifest.json').exists():
            old = json.loads((output / 'manifest.json').read_text(encoding='utf-8'))
            if old['dataset_id'] != manifest['dataset_id']:
                raise ValueError('Source or configuration changed. Choose a new output folder to avoid reusing stale embeddings.')
            manifest = old
        total = len(manifest['tiles'])
        atomic_json(output / 'manifest.json', manifest)
        if not (output / 'tiles.csv').exists():
            export_csv(output, manifest)
        status('indexed', total=total, message=f'{total} virtual tiles; no tile TIFFs written')
        if index_only:
            status('indexed', total, total, 'Index ready; embeddings were not requested')
            return output
        if not model_ready(model_id):
            raise RuntimeError(f"{spec['label']} weights are missing. Set up the selected model before preprocessing.")
        import torch
        from transformers import AutoImageProcessor, AutoModel
        if batch_size < 1:
            raise ValueError('Batch size must be positive.')
        torch.set_num_threads(min(8, os.cpu_count() or 1))
        target = 'cuda' if device == 'auto' and torch.cuda.is_available() else 'cpu' if device == 'auto' else device
        status('loading_model', total=total, message=f"Loading {spec['label']} on {target}")
        processor = AutoImageProcessor.from_pretrained(str(directory), local_files_only=True)
        model = AutoModel.from_pretrained(str(directory), local_files_only=True).eval().to(target)
        revision = json.loads((directory / 'provenance.json').read_text())['revision']
        previous_revision = manifest['embedding'].get('revision')
        if previous_revision and previous_revision != revision:
            raise ValueError('Model revision changed; use a fresh output folder.')
        manifest['embedding'].update(revision=revision, device=target, status='running')
        atomic_json(output / 'manifest.json', manifest)
        vector_path, done_path, valid_path = (output / f for f in ['embeddings.npy', 'completed.npy', 'valid_fraction.npy'])
        if vector_path.exists() and not (done_path.exists() and valid_path.exists()):
            raise RuntimeError('Incomplete checkpoint files; choose a new output folder.')
        resume = vector_path.exists()
        vectors = np.lib.format.open_memmap(vector_path, mode='r+' if resume else 'w+', dtype='float32', shape=(total, dimensions))
        done = np.lib.format.open_memmap(done_path, mode='r+' if resume else 'w+', dtype='uint8', shape=(total,))
        fractions = np.lib.format.open_memmap(valid_path, mode='r+' if resume else 'w+', dtype='float32', shape=(total,))
        if not resume:
            vectors[:] = np.nan; fractions[:] = np.nan; done[:] = 0
            vectors.flush(); fractions.flush(); done.flush()
        errors_path = output / 'read_errors.json'
        read_errors = json.loads(errors_path.read_text(encoding='utf-8')) if errors_path.exists() else {}
        remaining = [i for i in range(total) if not done[i] or retry_errors and done[i] == 2]
        completed = total - len(remaining)
        with rasterio.Env(GDAL_CACHEMAX=256 * 1024 * 1024), rasterio.open(source) as ds, torch.inference_mode():
            for offset in range(0, len(remaining), batch_size):
                ids = remaining[offset:offset+batch_size]
                images, good_ids, failed_ids = [], [], []
                for idx in ids:
                    tile_id = manifest['tiles'][idx]['tile_id']
                    try:
                        image, fraction = read_rgb(ds, manifest['tiles'][idx], bands)
                        read_errors.pop(tile_id, None)
                    except rasterio.errors.RasterioIOError as error:
                        read_errors[tile_id] = str(error.__cause__ or error)
                        fractions[idx] = np.nan; vectors[idx] = np.nan
                        failed_ids.append(idx)
                        print(f'Unreadable source window: {tile_id} / {read_errors[tile_id]}', flush=True)
                        continue
                    fractions[idx] = fraction
                    if fraction >= manifest['config']['min_valid_fraction']:
                        images.append(image); good_ids.append(idx)
                if images:
                    inputs = processor(images=images, return_tensors='pt', do_resize=False, do_center_crop=False).to(target)
                    features = extract_features(model, inputs, model_id)
                    features = torch.nn.functional.normalize(features.float(), p=2, dim=1).cpu().numpy()
                    if features.shape[1] != dimensions or not np.isfinite(features).all():
                        raise RuntimeError('The embedding model returned invalid features.')
                    vectors[good_ids] = features
                vectors.flush(); fractions.flush()
                atomic_json(errors_path, read_errors)
                done[ids] = 1
                done[failed_ids] = 2
                done.flush()
                completed += len(ids)
                status('embedding', completed, total, f"{spec['label']} / {target}")
        ready = 0
        for i, tile in enumerate(manifest['tiles']):
            tile['valid_fraction'] = float(fractions[i]) if np.isfinite(fractions[i]) else None
            tile['embedding_status'] = 'read_error' if done[i] == 2 else 'ready' if np.isfinite(vectors[i]).all() else 'skipped_nodata'
            if tile['embedding_status'] == 'read_error':
                tile['read_error'] = read_errors.get(tile['tile_id'], 'Source window could not be decoded.')
            else:
                tile.pop('read_error', None)
            ready += tile['embedding_status'] == 'ready'
        errors = int(np.count_nonzero(done == 2))
        manifest['embedding'].update(completed=int(ready), skipped=total-int(ready)-errors, errors=errors, status='partial' if errors else 'complete')
        atomic_json(output / 'manifest.json', manifest)
        export_csv(output, manifest, vectors)
        status('complete_with_errors' if errors else 'complete', total, total, f'{ready} normalized embeddings; {errors} source read errors; CSV and NPY saved')
        return output
    except Exception as error:
        status('error', message=str(error))
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', nargs='?', type=Path)
    parser.add_argument('--tile-size', type=int, default=2048)
    parser.add_argument('--stride', type=int, default=1536)
    parser.add_argument('--bands', type=int, nargs='+', default=[1, 2, 3])
    parser.add_argument('--batch-size', type=int, default=16)
    parser.add_argument('--device', choices=['auto', 'cpu', 'cuda'], default='auto')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--index-only', action='store_true')
    parser.add_argument('--prepare-model', action='store_true')
    parser.add_argument('--model', choices=list(MODELS), default=MODEL_ID)
    parser.add_argument('--retry-errors', action='store_true', help='Retry unreadable source windows while preserving completed vectors')
    args = parser.parse_args()
    if args.prepare_model:
        prepare_model(args.model)
    if args.source:
        run(args.source, args.tile_size, args.stride, args.bands, args.index_only, args.batch_size, args.device, args.output, args.retry_errors, model_id=args.model)
    elif not args.prepare_model:
        parser.error('Provide a GeoTIFF path or --prepare-model.')


if __name__ == '__main__':
    main()
