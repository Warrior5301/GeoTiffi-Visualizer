const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
export const MIN_MAP_ZOOM = 2.04;
export const MAX_MAP_ZOOM = 256;

export function minimumZoom(dataset, viewport) {
  const x = viewport.width / dataset.width, y = viewport.height / dataset.height;
  return Math.max(MIN_MAP_ZOOM, Math.max(x, y) / Math.min(x, y));
}

export function cameraZoom(dataset, viewport, window) {
  const fit = Math.min(viewport.width / dataset.width, viewport.height / dataset.height);
  return viewport.width / (window[2] - window[0]) / fit;
}

export function clampCameraWindow(dataset, viewport, requested, maxZoom = MAX_MAP_ZOOM) {
  const fit = Math.min(viewport.width / dataset.width, viewport.height / dataset.height);
  const floor = minimumZoom(dataset, viewport);
  const sourcePerPixel = clamp(Math.max(
    (requested[2] - requested[0]) / viewport.width,
    (requested[3] - requested[1]) / viewport.height,
  ), 1 / (fit * Math.max(floor, maxZoom)), 1 / (fit * floor));
  const width = Math.min(dataset.width, viewport.width * sourcePerPixel);
  const height = Math.min(dataset.height, viewport.height * sourcePerPixel);
  const left = clamp((requested[0] + requested[2] - width) / 2, 0, dataset.width - width);
  const top = clamp((requested[1] + requested[3] - height) / 2, 0, dataset.height - height);
  return [left, top, left + width, top + height];
}

export function defaultCameraWindow(dataset, viewport) {
  return clampCameraWindow(dataset, viewport, [0, 0, dataset.width, dataset.height]);
}

export function cameraWindowAt(dataset, viewport, centerX, centerY, zoom, maxZoom = MAX_MAP_ZOOM) {
  const fit = Math.min(viewport.width / dataset.width, viewport.height / dataset.height);
  const sourcePerPixel = 1 / (fit * zoom);
  const width = viewport.width * sourcePerPixel;
  const height = viewport.height * sourcePerPixel;
  return clampCameraWindow(dataset, viewport,
    [centerX - width / 2, centerY - height / 2, centerX + width / 2, centerY + height / 2], maxZoom);
}

export function zoomCameraWindow(dataset, viewport, current, factor, fx = .5, fy = .5, maxZoom = MAX_MAP_ZOOM) {
  const floor = minimumZoom(dataset, viewport);
  const target = clamp(cameraZoom(dataset, viewport, current) * factor, floor, Math.max(floor, maxZoom));
  const fit = Math.min(viewport.width / dataset.width, viewport.height / dataset.height);
  const width = viewport.width / (fit * target), height = viewport.height / (fit * target);
  const x = current[0] + fx * (current[2] - current[0]);
  const y = current[1] + fy * (current[3] - current[1]);
  return clampCameraWindow(dataset, viewport,
    [x - fx * width, y - fy * height, x + (1 - fx) * width, y + (1 - fy) * height], maxZoom);
}

export function rasterLayerStyle(window, camera, viewport, pan = { x: 0, y: 0 }) {
  if (!window || !camera) return { display: 'none' };
  const x = viewport.width / (camera[2] - camera[0]);
  const y = viewport.height / (camera[3] - camera[1]);
  return {
    position: 'absolute', left: (window[0] - camera[0]) * x + pan.x,
    top: (window[1] - camera[1]) * y + pan.y,
    width: (window[2] - window[0]) * x, height: (window[3] - window[1]) * y,
    pointerEvents: 'none',
  };
}
