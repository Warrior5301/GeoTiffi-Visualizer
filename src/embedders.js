export const DEFAULT_EMBEDDER = 'facebook/dinov2-small';
export const EMBEDDERS = [
  { id: DEFAULT_EMBEDDER, label: 'DINOv2 Small', dimensions: 384 },
  { id: 'facebook/dinov2-base', label: 'DINOv2 Base', dimensions: 768 },
  { id: 'openai/clip-vit-base-patch32', label: 'CLIP ViT-B/32', dimensions: 512 },
];
export const embeddingModelLabel = id => EMBEDDERS.find(model => model.id === id)?.label || id?.split('/').pop() || 'Embedder';
