from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL = 'facebook/dinov2-small'
MODELS = {
    DEFAULT_MODEL: {'label': 'DINOv2 Small', 'folder': 'dinov2-small', 'dimensions': 384,
                    'features': 'cls', 'revision': 'ed25f3a31f01632728cabb09d1542f84ab7b0056'},
    'facebook/dinov2-base': {'label': 'DINOv2 Base', 'folder': 'dinov2-base', 'dimensions': 768,
                           'features': 'cls', 'revision': None},
    'openai/clip-vit-base-patch32': {'label': 'CLIP ViT-B/32', 'folder': 'clip-vit-base-patch32',
                                  'dimensions': 512, 'features': 'clip', 'revision': None},
}


def model_spec(model_id=DEFAULT_MODEL):
    if model_id not in MODELS:
        raise ValueError('Choose a supported embedding model.')
    return MODELS[model_id]


def model_directory(model_id=DEFAULT_MODEL):
    return ROOT / 'models' / model_spec(model_id)['folder']


def model_ready(model_id=DEFAULT_MODEL):
    directory = model_directory(model_id)
    return (all((directory / name).is_file() for name in ('config.json', 'preprocessor_config.json', 'provenance.json'))
            and any((directory / name).is_file() for name in ('model.safetensors', 'pytorch_model.bin')))


def model_catalog():
    return [{'id': model_id, 'label': spec['label'], 'dimensions': spec['dimensions'],
             'ready': model_ready(model_id)} for model_id, spec in MODELS.items()]


def extract_features(model, inputs, model_id=DEFAULT_MODEL):
    if model_spec(model_id)['features'] == 'clip':
        vision = model.vision_model(pixel_values=inputs['pixel_values'], return_dict=True)
        return model.visual_projection(vision.pooler_output)
    return model(**inputs).last_hidden_state[:, 0]
