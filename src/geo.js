import proj4 from 'proj4';

export function selectionBounds(mode, values) {
  const number = (key) => {
    if (String(values[key] ?? '').trim() === '') throw new Error('Fill in all coordinates and dimensions.');
    const n = Number(values[key]);
    if (!Number.isFinite(n)) throw new Error('Coordinates and dimensions must be valid numbers.');
    return n;
  };
  let west, south, east, north;
  if (mode === 'bounds') {
    north = number('north'); west = number('west'); south = number('south'); east = number('east');
  } else {
    const lat = number('lat'), lon = number('lon'), width = number('width'), height = number('height');
    if (Math.abs(lat) >= 89 || Math.abs(lon) > 180) throw new Error('Use a center between 89°S and 89°N, and 180°W and 180°E.');
    if (width <= 0 || height <= 0) throw new Error('Width and height must be greater than zero.');
    // Local ground dimensions on a spherical Earth (meters).
    const dy = height / 2 / 6371008.8 * 180 / Math.PI;
    const dx = width / 2 / (6371008.8 * Math.cos(lat * Math.PI / 180)) * 180 / Math.PI;
    west = lon - dx; east = lon + dx; south = lat - dy; north = lat + dy;
  }
  if (west < -180 || east > 180 || south < -90 || north > 90) throw new Error('Selection exceeds valid latitude/longitude limits. Tiles crossing the antimeridian are not supported.');
  if (north <= south || east <= west) throw new Error('Top-left must be north and west of bottom-right.');
  return [west, south, east, north];
}

export function getProjection(image, custom = '') {
  const keys = image.getGeoKeys();
  const code = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey;
  if (custom.trim()) { proj4(custom); return { definition: custom, label: 'Custom CRS' }; }
  if (code === 4326 || code === 3857 || code === 4269) return { definition: `EPSG:${code}`, label: `EPSG:${code}` };
  if (code >= 32601 && code <= 32660 || code >= 32701 && code <= 32760) {
    return { definition: `+proj=utm +zone=${code % 100} ${code >= 32701 ? '+south' : ''} +datum=WGS84 +units=m +no_defs`, label: `EPSG:${code}` };
  }
  throw new Error(`Unsupported or missing CRS${code ? ` (EPSG:${code})` : ''}. Enter its PROJ definition below and reload.`);
}

export function transformBounds(bounds, source, target) {
  const points = [];
  for (let i = 0; i <= 20; i++) {
    const x = bounds[0] + (bounds[2] - bounds[0]) * i / 20;
    const y = bounds[1] + (bounds[3] - bounds[1]) * i / 20;
    points.push([x, bounds[1]], [x, bounds[3]], [bounds[0], y], [bounds[2], y]);
  }
  const converted = points.map(p => proj4(source, target, p));
  if (converted.some(p => !p.every(Number.isFinite))) throw new Error('This selection cannot be transformed into the raster CRS.');
  return [Math.min(...converted.map(p => p[0])), Math.min(...converted.map(p => p[1])), Math.max(...converted.map(p => p[0])), Math.max(...converted.map(p => p[1]))];
}

export function geographicToPixel(image, projection, latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new Error('Enter a valid latitude (−90 to 90) and longitude (−180 to 180).');
  }
  const [x, y] = proj4('EPSG:4326', projection, [longitude, latitude]);
  const [originX, originY] = image.getOrigin();
  const [resolutionX, resolutionY] = image.getResolution();
  if (![x, y, originX, originY, resolutionX, resolutionY].every(Number.isFinite) || !resolutionX || !resolutionY) {
    throw new Error('Could not convert these coordinates into raster pixels.');
  }
  return [(x - originX) / resolutionX, (y - originY) / resolutionY];
}

export function pixelToGeographic(image, projection, pixelX, pixelY) {
  const [originX, originY] = image.getOrigin();
  const [resolutionX, resolutionY] = image.getResolution();
  const [lon, lat] = proj4(projection, 'EPSG:4326', [originX + pixelX * resolutionX, originY + pixelY * resolutionY]);
  if (![lon, lat].every(Number.isFinite)) throw new Error('Could not determine coordinates for this point.');
  return { lat, lon };
}

export function pixelWindow(image, bounds) {
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  const xs = [(bounds[0] - ox) / rx, (bounds[2] - ox) / rx];
  const ys = [(bounds[1] - oy) / ry, (bounds[3] - oy) / ry];
  const raw = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...xs)), Math.ceil(Math.max(...ys))];
  const window = [Math.max(0, raw[0]), Math.max(0, raw[1]), Math.min(image.getWidth(), raw[2]), Math.min(image.getHeight(), raw[3])];
  if (window[2] <= window[0] || window[3] <= window[1]) throw new Error('This selection does not overlap the GeoTIFF. Try coordinates within the dataset bounds.');
  return { window, clipped: window.some((v, i) => v !== raw[i]) };
}

export function previewSize(width, height, limit = 2048) {
  const scale = Math.min(1, limit / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}
