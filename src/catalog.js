export const DEFAULT_SOURCE = 'region_25km_z18.tif';

export function preferredSource(sources = [], current = '') {
  if (sources.some(source => source.name === current)) return current;
  if (sources.some(source => source.name === DEFAULT_SOURCE)) return DEFAULT_SOURCE;
  return [...sources].filter(source => source.size_bytes <= 10 * 1024 ** 3)
    .sort((a, b) => a.size_bytes - b.size_bytes)[0]?.name || '';
}

export function indexForSource(indexes = [], source, current = '') {
  const matching = indexes.filter(index => index.source === source);
  return matching.find(index => index.run_id === current)?.run_id || matching[0]?.run_id || '';
}
