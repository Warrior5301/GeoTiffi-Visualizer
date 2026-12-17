# Terra - GeoTIFF Visualizer

A local React application and Python service for exploring large GeoTIFFs, inspecting spectral bands, extracting geographic windows, and generating virtual tile indexes with image embeddings.

## Requirements

- **Node.js 22.19 or newer** and npm. The test script uses Node's `--experimental-test-isolation` option.
- **Python 3.10 or newer**, with pip. Python 3.13 was used during development.
- A modern browser and a GeoTIFF with a coordinate reference system.
- Disk space for imagery, dependencies, model weights, preview caches, and generated indexes.

CPU processing is supported. CUDA requires an appropriate PyTorch installation for your GPU. Model setup needs internet access. Prepared model weights are loaded locally during subsequent preprocessing.

## Quick start

Run commands from the project root. Activate the same Python environment in every project terminal.

### 1. Create a Python environment

Windows PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

macOS / Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
```

If PowerShell blocks activation, use the environment's interpreter directly, such as `.\.venv\Scripts\python.exe -m pip install -r requirements.txt` and `.\.venv\Scripts\python.exe -m pipeline.server`.

### 2. Install dependencies

```bash
npm ci
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

The Python requirements include NumPy, Pillow, Rasterio, PyTorch, Transformers, Hugging Face Hub, and Safetensors. For CUDA, install the PyTorch build appropriate to your platform in this environment.

### 3. Add imagery

Copy `.tif` or `.tiff` files directly into `geotiff/`. Create the folder if it is missing. Keep companion metadata beside its TIFF when available.

The Coordinate viewer also supports uploading TIFFs to this folder. Existing filenames are rejected to prevent overwriting source files.

### 4. Build and start

```bash
npm run build
npm start
```

Open **http://127.0.0.1:8010**. The Python service serves the built frontend and API from this address. Stop it with **Ctrl+C**.

After frontend changes, rebuild and refresh the browser. Restart the server after backend changes.

## Development

Start the API in one terminal

```bash
npm run api
```

Start Vite in another terminal

```bash
npm run dev
```

Open **http://127.0.0.1:5173**. Vite proxies `/api` to port 8010. Keep port 5173 available because the API's development origin allowlist expects it.

`npm run preview` serves the built frontend on Vite's preview port, usually 4173. Preview mode has no configured API proxy. Use `npm start` for the complete built application.

## Using the visualizer

The shared navbar switches between **Virtual tiles** and **Coordinate viewer**, and provides light/dark mode.

### Coordinate viewer

- Choose a local TIFF, upload a file, or load a remote GeoTIFF URL. Remote hosts must allow browser access through CORS and support suitable range requests.
- Drag to pan and scroll to zoom. Horizontal or Shift scrolling pans sideways. Trackpad pinch gestures zoom. The camera stays within the dataset extent.
- Search a WGS84 latitude and longitude with **Find coordinate**. Search moves to at least 5,000% zoom and preserves a closer current zoom.
- Click the map to copy `latitude, longitude` in decimal degrees with six decimal places. Clipboard access requires a supported secure context, such as localhost, and browser permission.
- Select one, two, or three bands in the band picker. One band supports grayscale or red/green/blue display color. Two fill red and green channels in selection order. Three fill red, green, and blue in selection order.
- TIFF metadata supplies band names when available. Missing names currently fall back to Red, Green, Blue, and NIR for bands 1-4 in multispectral sources. Further unnamed bands show **Unspecified** and remain selectable. Check fallback assignments against the provider's band order.
- Define a tile using top-left and bottom-right coordinates, or a center coordinate and dimensions in meters. Select **View** to read that area.
- Reset the map, enter fullscreen, toggle the grid, or export the visible map as PNG using the map controls.

The browser viewer supports EPSG:4326, EPSG:3857, EPSG:4269, and WGS84 UTM zones. A custom PROJ definition can be entered under CRS settings. Rotated rasters require reprojection for this viewer.

Large local TIFFs use server-generated previews and map tiles from source windows. Visible regions load as you zoom. First-time overview generation can take time, especially without overviews in the source TIFF.

### Virtual tiles

1. Choose the reference source.
2. Set **Tile** and **Stride** in source pixels. Tile size supports 64-8192 px. Stride must be between 1 and tile size.
3. Select **Build**. The UI prepares the default model if needed, then creates the index and embeddings. Model choice is handled internally.
4. Scroll through the tiles. Shift + scroll moves sideways. The plus/minus buttons change display size.
5. Hover for coordinates and dimensions, click to pin metadata, or use **Find tile** with a zero-based `row, column` pair.

Overlap updates dynamically. For example, 2048 px tiles with a 1536 px stride give 25% overlap. Display gaps separate tiles visually, and overlapping windows repeat shared imagery.

Virtual tiles are metadata windows into the original image. The pipeline saves previews on demand instead of writing one TIFF per window. Empty source areas can appear black. Panchromatic 16-bit imagery displays as stretched grayscale. Source decoding errors receive diagnostic statuses.

The atlas also opens indexes generated with the CLI's `--index-only` option.

Use the download buttons beside **Tile Studio** to export the active index as CSV or download its embeddings as NPY. The NPY button becomes available after embeddings are saved, including runs that completed with some unreadable windows.

## All npm commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the exact dependencies in `package-lock.json`. |
| `npm install` | Install dependencies and update the lockfile when dependency changes are intended. |
| `npm start` | Run the Python API and serve `dist/` at port 8010. Build first. |
| `npm run api` | Run the same Python service, usually alongside Vite. |
| `npm run dev` | Start Vite at port 5173 with the development API proxy. |
| `npm run build` | Compile the frontend into `dist/`. |
| `npm run preview` | Preview `dist/` through Vite, without an API proxy. |
| `npm run preprocess -- <source> [options]` | Run the Python preprocessing CLI. |
| `npm run model:setup` | Download and prepare the default embedding model. |
| `npm test` | Run the JavaScript tests. |
| `npm run test:python` | Run Python unittest discovery. |

Arguments after `--` pass through to the underlying command. For example, `npm run api -- --port 8020` changes the server port. Adjust the Vite proxy and allowed origins if using custom development ports.

## Python commands

### Server

```bash
python -m pipeline.server
python -m pipeline.server --port 8020
python -m pipeline.server --help
```

The server binds to `127.0.0.1`. The default port is 8010. Run one server instance per port.

### Prepare model weights

```bash
python -m pipeline.preprocess --prepare-model
```

The default model is `facebook/dinov2-small`, producing 384-dimensional normalized embeddings. Weights and recorded model revision are saved in `models/dinov2-small/`.

The CLI also supports `facebook/dinov2-base` (768 dimensions) and `openai/clip-vit-base-patch32` (512 dimensions). Prepare and process with the same model ID.

```bash
python -m pipeline.preprocess --prepare-model --model facebook/dinov2-base
python -m pipeline.preprocess geotiff/map.tif --bands 1 2 3 --model facebook/dinov2-base
```

### Generate tiles and embeddings

Replace `map.tif` with your filename. Quote paths containing spaces.

RGB source

```bash
python -m pipeline.preprocess geotiff/map.tif --tile-size 2048 --stride 1536 --bands 1 2 3
```

Single-band / panchromatic source

```bash
python -m pipeline.preprocess geotiff/map.tif --tile-size 2048 --stride 1536 --bands 1
```

Index only, without model inference or model setup

```bash
python -m pipeline.preprocess geotiff/map.tif --tile-size 2048 --stride 1536 --bands 1 --index-only
```

Equivalent npm command

```bash
npm run preprocess -- geotiff/map.tif --tile-size 2048 --stride 1536 --bands 1 --index-only
```

Preprocessing accepts **one or three 1-based band indices**. Two-band selection is supported in the Coordinate viewer for display.

| Option | Default / behavior |
| --- | --- |
| `source` | TIFF path. Required unless preparing a model only. |
| `--tile-size` | `2048`, in source pixels. |
| `--stride` | `1536`, in source pixels. |
| `--bands` | `1 2 3`. Use `--bands 1` for a single-band source. |
| `--batch-size` | `16`. Reduce for lower inference memory usage. |
| `--device` | `auto`, `cpu`, or `cuda`. Auto uses CUDA when available. |
| `--output` | Custom output directory. For UI discovery use `processed/<source-stem>/<run-name>/`. |
| `--index-only` | Generate manifest and CSV without embeddings. |
| `--prepare-model` | Download weights. May be combined with a source path. |
| `--model` | Supported model ID. Defaults to `facebook/dinov2-small`. |
| `--retry-errors` | Retry source-read failures, preserving successful vectors. |
| `--help` | Print all CLI options. |

Repeat the same command to resume compatible checkpoints. Output locks prevent concurrent writers. Source metadata, processing configuration, and model revision must match. Choose a fresh `--output` directory when changed inputs conflict with an existing run.

### Validate outputs

```bash
python -m pipeline.validate processed/map/2048-1536-b1-2-3
```

Use your actual output directory. Validation requires embeddings and checks CSV/NPY row alignment, dimensions, normalized vectors, and empty/NaN vectors for unreadable or skipped windows.

### Tests and CLI help

```bash
npm test
python -m unittest discover -s tests -p "test_*.py" -v
python -m pipeline.preprocess --help
python -m pipeline.validate --help
```

## Generated output

The default model writes this layout

```text
processed/<source-stem>/<tile-size>-<stride>-b<band-indices>/
  manifest.json       Source metadata, configuration, windows, provenance
  tiles.csv           Coordinates, metadata, statuses, embedding arrays
  status.json         Processing progress
  embeddings.npy      float32 [tile_count, embedding_dimensions]
  completed.npy       Resume markers
  valid_fraction.npy  Sampled valid-image coverage per window
  read_errors.json    Source decoding diagnostics
```

Index-only runs initially create `manifest.json`, `tiles.csv`, and `status.json`. Alternate models append a model suffix to the default directory name.

CSV records include tile ID, source, grid row/column, pixel window, geographic center and bounds, CRS, band selection, stride, affine transform, geographic corners, coverage, embedding status, model provenance, and embedding values. Match records to NPY vectors using `embedding_row`.

Ready vectors are L2-normalized. Skipped NoData and unreadable windows have empty CSV embeddings and NaN NPY vectors. Filter by status and finite values before retrieval. A source read error and a successfully decoded empty region have separate statuses.

Search, clipboard values, and named center fields use WGS84 latitude/longitude. Bounds arrays use `[west, south, east, north]`. Pixel windows begin at the top-left, with y increasing downward.

## Project structure

```text
src/                 React UI, raster reader, camera, tile rendering
pipeline/            Python API, preprocessing, model support, validation
public/fonts/        Local Inter font and its license
tests/              JavaScript and Python tests
geotiff/             Local TIFFs
models/              Downloaded model weights
processed/           Generated indexes and embeddings
tmp/                 Generated previews and temporary files
dist/                Compiled frontend
package.json         npm scripts and frontend dependencies
package-lock.json    Locked frontend dependencies
requirements.txt     Python dependencies
vite.config.js       Development API proxy and Vite configuration
```

## Troubleshooting

| Symptom | Action |
| --- | --- |
| API unavailable | Start `python -m pipeline.server`. Development needs both API and Vite terminals. |
| Missing frontend on port 8010 | Run `npm run build` and refresh. |
| No source in the dropdown | Put a TIFF directly in `geotiff/`, then refresh and select it. Automatic fallback chooses a source up to 10 GiB. Larger files can be selected manually. |
| No virtual tiles | Select a source and Build, or generate a CLI index-only run. |
| First overview or build is slow | Preview generation and model downloads happen on demand. Large rasters and CPU inference take time. |
| Black virtual tiles | Inspect source NoData coverage. The grid includes empty areas within the raster extent. |
| Unspecified band names | Spectral names may be absent from the file. All detected bands remain selectable. |
| CLI reports missing weights | Run `--prepare-model` for the matching `--model`. |
| CUDA unavailable | Install the appropriate CUDA PyTorch build or select `--device cpu`. |
| Source/configuration changed | Use a fresh output directory to avoid incompatible checkpoints. |
| Port already in use | Stop the previous server or use another `--port`. |
| Remote TIFF fails | Check CORS, byte-range support, and projection metadata, or save it locally. |
| Preview caches take up disk space | Stop the app and clear `tmp/map-tiles/` and `tmp/raster-previews/`. Previews regenerate as you browse. |

## Sharing the source

Share the source code, dependency manifests and lockfile, tests, README, and the font license. Recipients install dependencies, run the Python service locally, and provide their own TIFFs. Keep local imagery, model weights, caches, generated outputs, and credentials out of the shared files.
