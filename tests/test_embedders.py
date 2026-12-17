import csv
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
import rasterio
from rasterio.transform import from_origin

from pipeline.embedders import DEFAULT_MODEL, model_spec, extract_features
from pipeline.preprocess import ROOT, build_manifest, output_directory, run
from pipeline import server


class EmbedderTests(unittest.TestCase):
    def test_build_api_uses_selected_model_and_automatic_bands(self):
        test_root = (ROOT / 'tmp').resolve()
        temporary = tempfile.TemporaryDirectory(dir=test_root)
        folder = Path(temporary.name)
        try:
            source = folder / 'single-band.tif'
            with rasterio.open(source, 'w', driver='GTiff', width=64, height=64, count=1,
                               dtype='uint8', crs='EPSG:3857', transform=from_origin(0, 64, 1, 1)) as ds:
                ds.write(np.ones((1, 64, 64), dtype=np.uint8))
            payload = json.dumps({'source': source.name, 'tile_size': 64, 'stride': 48,
                                  'model_id': 'openai/clip-vit-base-patch32', 'embed': True, 'prepare_model': True}).encode()
            handler = server.Handler.__new__(server.Handler)
            handler.path = '/api/preprocess'
            handler.server = SimpleNamespace(server_port=8010)
            handler.headers = {'Content-Length': str(len(payload)), 'Content-Type': 'application/json'}
            handler.rfile = io.BytesIO(payload)
            handler.send_json = Mock()
            class ImmediateThread:
                def __init__(self, target, daemon): self.target = target
                def start(self): self.target()
            with patch.object(server, 'sources', return_value={source.name: source}), \
                 patch.object(server, 'output_directory', return_value=folder / 'job'), \
                 patch.object(server, 'JOB', {'running': False, 'run_id': None}), \
                 patch.object(server, 'model_ready', return_value=False), \
                 patch.object(server, 'prepare_model') as prepare, \
                 patch.object(server, 'run') as execute, \
                 patch.object(server.threading, 'Thread', ImmediateThread), \
                 patch.object(server, 'PROCESSED', folder):
                handler.do_POST()
                self.assertEqual(handler.send_json.call_args.args[1], 202)
                prepare.assert_called_once_with('openai/clip-vit-base-patch32')
                self.assertEqual(execute.call_args.args[3], (1,))
                self.assertEqual(execute.call_args.kwargs['model_id'], 'openai/clip-vit-base-patch32')
                self.assertFalse(execute.call_args.kwargs['index_only'])
        finally:
            self.assertTrue(folder.resolve().is_relative_to(test_root))
            temporary.cleanup()

    def test_supported_models_and_unknown_model_validation(self):
        self.assertEqual(model_spec()['dimensions'], 384)
        self.assertEqual(model_spec('facebook/dinov2-base')['dimensions'], 768)
        self.assertEqual(model_spec('openai/clip-vit-base-patch32')['dimensions'], 512)
        with self.assertRaises(ValueError):
            model_spec('not-a-supported-model')

    def test_models_use_separate_outputs_and_default_keeps_existing_path(self):
        default = output_directory('example.tif', 2048, 1536, (1, 2, 3))
        self.assertEqual(default.name, '2048-1536-b1-2-3')
        clip = output_directory('example.tif', 2048, 1536, (1, 2, 3), 'openai/clip-vit-base-patch32')
        self.assertNotEqual(default, clip)

    def test_feature_adapters_apply_cls_or_clip_visual_projection(self):
        tokens = np.arange(24).reshape(2, 3, 4)
        class Dino:
            def __call__(self, **inputs):
                return SimpleNamespace(last_hidden_state=tokens)
        class Clip:
            def vision_model(self, pixel_values, return_dict=True):
                return SimpleNamespace(pooler_output=tokens[:, 1])
            def visual_projection(self, values):
                return values * 2
        np.testing.assert_array_equal(extract_features(Dino(), {}), tokens[:, 0])
        np.testing.assert_array_equal(extract_features(Clip(), {'pixel_values': 'fixture'}, 'openai/clip-vit-base-patch32'), tokens[:, 1] * 2)

    def test_manifest_and_csv_store_selected_model_dimensions(self):
        test_root = (ROOT / 'tmp').resolve()
        temporary = tempfile.TemporaryDirectory(dir=test_root)
        folder = Path(temporary.name)
        try:
            source = folder / 'fixture.tif'
            with rasterio.open(source, 'w', driver='GTiff', width=128, height=128,
                               count=3, dtype='uint8', transform=from_origin(0, 128, 1, 1), crs='EPSG:3857') as ds:
                ds.write(np.full((3, 128, 128), 100, dtype=np.uint8))
            dino = build_manifest(source, 64, 48)
            clip = build_manifest(source, 64, 48, model_id='openai/clip-vit-base-patch32')
            self.assertNotEqual(dino['dataset_id'], clip['dataset_id'])
            self.assertEqual(clip['embedding']['dimensions'], 512)
            self.assertEqual(clip['config']['embedding'], 'l2_normalized_image')
            output = run(source, 64, 48, index_only=True, output=folder / 'clip', model_id='openai/clip-vit-base-patch32')
            with (output / 'tiles.csv').open(newline='', encoding='utf-8') as handle:
                row = next(csv.DictReader(handle))
            self.assertEqual(row['embedding_model'], 'openai/clip-vit-base-patch32')
            self.assertEqual(row['embedding_dimensions'], '512')
            self.assertEqual(row['embedding'], '')
        finally:
            self.assertTrue(folder.resolve().is_relative_to(test_root))
            temporary.cleanup()


if __name__ == '__main__':
    unittest.main()
