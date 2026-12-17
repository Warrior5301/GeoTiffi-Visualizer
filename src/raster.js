import { fromBlob, fromUrl, fromArrayBuffer, writeArrayBuffer } from 'geotiff';
import { getProjection, transformBounds, pixelWindow, previewSize } from './geo.js';

export async function openDataset(source, custom = '') {
  const tiff = typeof source === 'string' ? await fromUrl(source) : source instanceof ArrayBuffer ? await fromArrayBuffer(source) : await fromBlob(source);
  return inspect(tiff, custom);
}

export function readBandInfo(image) {
  const count = image.getSamplesPerPixel();
  const defaults = count >= 3 ? ['Red', 'Green', 'Blue', 'NIR'] : [];
  const normalize = metadata => Object.fromEntries(Object.entries(metadata || {}).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ''), value]));
  const usable = value => typeof value === 'string' && value.trim() && !['undefined', 'unspecified', 'unknown'].includes(value.trim().toLowerCase()) ? value.trim() : null;
  let global = {};
  try { global = normalize(image.getGDALMetadata()); } catch { /* Dataset metadata is optional. */ }
  let names = global.bandnames || global.banddescriptions;
  if (typeof names === 'string') {
    try { names = JSON.parse(names); } catch { names = names.split(/[,;|]/).map(name => name.trim()); }
  }
  return Array.from({ length: count }, (_, index) => {
    let metadata = {};
    try { metadata = normalize(image.getGDALMetadata(index)); } catch { /* Band metadata is optional. */ }
    const band = index + 1;
    const storedName = [metadata.description, metadata.bandname, metadata.longname, metadata.name, metadata.colorinterp,
      global[`band${band}name`], global[`band${band}description`], global[`b${band}name`],
      Array.isArray(names) && names.length === count ? names[index] : null].map(usable).find(Boolean);
    const fallback = defaults[index];
    return { index: band, name: storedName || fallback || 'Unspecified', source: storedName ? 'metadata' : fallback ? 'default' : 'unknown' };
  });
}

async function inspect(tiff, custom) {
  const image = await tiff.getImage();
  const matrix = image.fileDirectory.ModelTransformation;
  if (matrix && (matrix[1] !== 0 || matrix[4] !== 0)) throw new Error('Rotated rasters are not supported. Reproject to a north-up GeoTIFF first.');
  const projection = getProjection(image, custom);
  const bounds = image.getBoundingBox();
  const geographicBounds = transformBounds(bounds, projection.definition, 'EPSG:4326');
  if (geographicBounds.some(v => !Number.isFinite(v))) throw new Error('Could not read geographic bounds.');
  return { tiff, image, projection, bounds, geographicBounds, bandInfo: readBandInfo(image), width: image.getWidth(), height: image.getHeight(), bands: image.getSamplesPerPixel() };
}

export async function makeDemo() {
  const width = 900, height = 700;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height;
    const ridge = Math.sin(u * 16 + v * 11 + Math.sin(v * 13) * 1.3);
    const detail = Math.sin(u * 73 - v * 49) * Math.cos(v * 62 + u * 31);
    const elevation = 300 + 2400 * Math.exp(-((u - .5) ** 2 * 5 + (v - .52) ** 2 * 4)) + ridge * 380 + detail * 65 + Math.sin(u * 180 + v * 130) * 15;
    data[y * width + x] = Math.max(0, Math.min(255, Math.round(elevation / 3400 * 255)));
  }
  const buffer = writeArrayBuffer(data, { width, height, BitsPerSample: [8], SampleFormat: [1], SamplesPerPixel: 1, PhotometricInterpretation: 1, ModelPixelScale: [.001, .001, 0], ModelTiepoint: [0, 0, 0, 76.7, 32.6, 0], GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1 });
  return inspect(await fromArrayBuffer(buffer), '');
}

export async function readTile(dataset, geographicBounds = null) {
  const { image, projection } = dataset;
  const selection = geographicBounds ? pixelWindow(image, transformBounds(geographicBounds, 'EPSG:4326', projection.definition)) : { window: [0, 0, dataset.width, dataset.height], clipped: false };
  return readTileWindow(dataset, selection.window, selection.clipped);
}

export async function readTileWindow(dataset, requestedWindow, clipped = false) {
  const { image, projection } = dataset;
  const [rawLeft, rawTop, rawRight, rawBottom] = requestedWindow;
  const left = Math.max(0, Math.floor(rawLeft)), top = Math.max(0, Math.floor(rawTop));
  const right = Math.min(dataset.width, Math.ceil(rawRight)), bottom = Math.min(dataset.height, Math.ceil(rawBottom));
  if (right <= left || bottom <= top) throw new Error('The map view is outside this GeoTIFF.');
  const window = [left, top, right, bottom];
  const [width, height] = previewSize(right - left, bottom - top);
  const selected = dataset.displayBands || (image.fileDirectory.PhotometricInterpretation === 2 && dataset.bands >= 3 ? [1, 2, 3] : [1]);
  const rgb = selected.length > 1;
  const rasters = await image.readRasters({ window, width, height, samples: selected.map(band => band - 1), interleave: false, resampleMethod: 'bilinear' });
  if (rasters.length === 2) rasters.push(new Float32Array(width * height));
  const [ox, oy] = image.getOrigin(), [rx, ry] = image.getResolution();
  const corners = [ox + left * rx, oy + top * ry, ox + right * rx, oy + bottom * ry];
  const actualBounds = [Math.min(corners[0], corners[2]), Math.min(corners[1], corners[3]), Math.max(corners[0], corners[2]), Math.max(corners[1], corners[3])];
  return { displayTint: dataset.displayTint || 'gray', window, clipped, rasters, width, height, rgb, nodata: image.getGDALNoData(), sourceWidth: right - left, sourceHeight: bottom - top, bounds: transformBounds(actualBounds, projection.definition, 'EPSG:4326') };
}

export async function readRasterPreview(dataset, fileName, requestedWindow = [0, 0, dataset.width, dataset.height], maxSize = 2048) {
  if (!dataset.localRasterName) throw new Error('A local preview is unavailable for this TIFF.');
  const [left, top, right, bottom] = requestedWindow.map(Math.round);
  const query = new URLSearchParams({ name: fileName, left, top, right, bottom, size: String(maxSize), bands: (dataset.displayBands || []).join(','), tint: dataset.displayTint || 'gray' });
  const response = await fetch(`/api/preview?${query}`);
  if (!response.ok) {
    let message = 'Could not render this map area.';
    try { message = (await response.json()).error || message; } catch { /* Keep fallback error. */ }
    throw new Error(message);
  }
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0); bitmap.close?.();
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const rgb = true; // The preview API returns the final display composite.
  const count = canvas.width * canvas.height;
  const bands = (rgb ? [0, 1, 2] : [0]).map(() => new Float32Array(count));
  for (let i = 0; i < count; i++) {
    const source = i * 4;
    if (!pixels[source + 3]) {
      for (const band of bands) band[i] = Number.NaN;
    } else {
      for (let band = 0; band < bands.length; band++) bands[band][i] = pixels[source + band];
    }
  }
  const [ox, oy] = dataset.image.getOrigin(), [rx, ry] = dataset.image.getResolution();
  const corners = [ox + left * rx, oy + top * ry, ox + right * rx, oy + bottom * ry];
  const actualBounds = [Math.min(corners[0], corners[2]), Math.min(corners[1], corners[3]), Math.max(corners[0], corners[2]), Math.max(corners[1], corners[3])];
  return {
    rasters: bands, width: canvas.width, height: canvas.height, rgb, overview: true, previewScaled: true,
    nodata: undefined, sourceWidth: right - left, sourceHeight: bottom - top,
    bounds: transformBounds(actualBounds, dataset.projection.definition, 'EPSG:4326'),
    clipped: false, window: [left, top, right, bottom],
  };
}

const palettes = {
  terrain: [[30, 65, 64], [53, 99, 79], [112, 140, 99], [185, 180, 130], [203, 177, 137], [227, 218, 195], [250, 249, 240]],
  ocean: [[14, 31, 66], [27, 78, 119], [33, 130, 155], [94, 183, 184], [220, 242, 215]],
  gray: [[22, 27, 33], [249, 250, 251]],
};

export function paintRaster(canvas, tile, palette = 'terrain') {
  canvas.width = tile.width; canvas.height = tile.height;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(tile.width, tile.height);
  const valid = v => Number.isFinite(v) && v !== tile.nodata;
  const ranges = tile.rasters.map(band => {
    const sample = [];
    const step = Math.max(1, Math.floor(band.length / 40000));
    for (let i = 0; i < band.length; i += step) if (valid(band[i])) sample.push(band[i]);
    sample.sort((a, b) => a - b);
    return sample.length ? [sample[Math.floor(sample.length * .02)], sample[Math.min(sample.length - 1, Math.floor(sample.length * .98))]] : [0, 1];
  });
  const normalize = (value, band = 0) => Math.max(0, Math.min(1, (value - ranges[band][0]) / (ranges[band][1] - ranges[band][0] || 1)));
  const stops = palettes[palette] || palettes.terrain;
  const band = tile.rasters[0];
  for (let i = 0; i < band.length; i++) {
    if (tile.rasters.some(b => !valid(b[i]))) continue;
    if (tile.rgb) {
      for (let c = 0; c < 3; c++) pixels.data[i * 4 + c] = tile.previewScaled ? tile.rasters[c][i] : normalize(tile.rasters[c][i], c) * 255;
    } else if (tile.displayTint && tile.displayTint !== 'gray') {
      const channel = ['red', 'green', 'blue'].indexOf(tile.displayTint);
      if (channel >= 0) pixels.data[i * 4 + channel] = normalize(band[i]) * 255;
    } else {
      const value = normalize(band[i]) * (stops.length - 1), low = Math.min(stops.length - 2, Math.floor(value)), mix = value - low;
      const x = i % tile.width, y = Math.floor(i / tile.width);
      const east = band[y * tile.width + Math.min(tile.width - 1, x + 1)], south = band[Math.min(tile.height - 1, y + 1) * tile.width + x];
      const slope = valid(east) && valid(south) ? (east - band[i] + south - band[i]) / (ranges[0][1] - ranges[0][0] || 1) : 0;
      const shade = palette === 'gray' ? 1 : Math.max(.65, Math.min(1.18, 1 - slope * 8));
      for (let c = 0; c < 3; c++) pixels.data[i * 4 + c] = (stops[low][c] * (1 - mix) + stops[low + 1][c] * mix) * shade;
    }
    pixels.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return ranges[0];
}
