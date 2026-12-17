"""Check row alignment, vector norms and honest failure reporting in a finished index."""
import argparse
import csv
import json
from pathlib import Path

import numpy as np


def validate(directory):
    directory = Path(directory)
    manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
    vectors = np.load(directory / 'embeddings.npy', mmap_mode='r')
    count = manifest['grid']['count']
    assert vectors.shape == (count, manifest['embedding']['dimensions']), 'Embedding shape does not match metadata.'
    assert len(manifest['tiles']) == count, 'Tile count mismatch.'
    assert len({t['tile_id'] for t in manifest['tiles']}) == count, 'Duplicate tile IDs.'
    ready, failed, skipped = 0, 0, 0
    with (directory / 'tiles.csv').open(newline='', encoding='utf-8') as handle:
        reader = csv.DictReader(handle)
        rows = list(reader)
    assert len(rows) == count, 'CSV row count mismatch.'
    for i, (tile, row) in enumerate(zip(manifest['tiles'], rows)):
        assert tile['embedding_row'] == i == int(row['embedding_row']), 'Embedding row alignment mismatch.'
        assert row['tile_id'] == tile['tile_id'], 'Tile IDs differ between manifest and CSV.'
        assert row['embedding_status'] == tile['embedding_status'], 'Status mismatch.'
        assert tile['x'] + tile['width'] <= manifest['source']['width'], 'Window exceeds source width.'
        assert tile['y'] + tile['height'] <= manifest['source']['height'], 'Window exceeds source height.'
        if tile['embedding_status'] == 'ready':
            assert np.isfinite(vectors[i]).all(), 'Ready vector contains invalid values.'
            assert abs(np.linalg.norm(vectors[i]) - 1) < 1e-4, 'Ready vector is not L2-normalized.'
            np.testing.assert_allclose(json.loads(row['embedding']), vectors[i], atol=1e-7)
            ready += 1
        else:
            assert not row['embedding'], 'Failed/skipped tile has a fabricated CSV vector.'
            assert np.isnan(vectors[i]).all(), 'Failed/skipped tile has a fabricated NPY vector.'
            if tile['embedding_status'] == 'read_error':
                assert row.get('read_error') or tile.get('read_error'), 'Read error has no diagnostic.'
                failed += 1
            else:
                skipped += 1
    assert ready == manifest['embedding']['completed'], 'Ready count mismatch.'
    result = {'tiles': count, 'ready_embeddings': ready, 'read_errors': failed, 'skipped_nodata': skipped,
              'embedding_dimensions': vectors.shape[1], 'csv_npy_alignment': 'passed', 'l2_norms': 'passed'}
    print(json.dumps(result, indent=2))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    validate(parser.parse_args().directory)
