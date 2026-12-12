# Lumina Studio — Web-Based Photo Editor (Phase 1)

A modular, non-destructive browser-based photo editor inspired by Photoshop, built with **React + TypeScript** (frontend) and **Node.js + TypeScript** (backend).

## Phase 1 Scope
- **Workspace**: Dark-themed Photoshop-inspired UI with central canvas, left vertical toolbar, top contextual options bar, right sidebar (Layers, Properties/Adjustments, History, Color), zoom/pan/fit-to-screen, rulers/grid/snapping, drag-and-drop image upload, multiple document tabs, keyboard shortcuts, and project save/autosave.
- **Layers**: Create, delete, duplicate, rename, reorder, group/ungroup, lock/hide, opacity, blend modes (Normal, Multiply, Screen, Overlay, Soft Light, Hard Light, Color Dodge, Color Burn, Linear Dodge, Linear Burn, Darken, Lighten, Difference, Exclusion, Hue, Saturation, Color, Luminosity), layer thumbnails, merge/flatten, and non-destructive adjustment layers.
- **Selections**: Rectangular & Elliptical Marquee, Lasso, Polygonal Lasso, Magic Wand (tolerance, contiguous), Select All/Deselect/Invert, Add/Subtract/Intersect modes, Feathering, and marching-ants overlay.
- **Masking**: Layer masks (reveal all / hide all / from selection), paint on masks (black/white/gray brush with size, hardness, opacity, flow), mask inversion, mask overlay visualization (rubylith), mask density & feathering, and enable/disable mask.
- **Basic Adjustments**: Non-destructive per-layer & adjustment-layer pixel pipeline for Brightness, Contrast, Exposure, Highlights, Shadows, Saturation, Vibrance, Temperature, Tint, Hue, Gamma, and Levels (black/mid/white points), plus Before/After preview.
- **Undo / Redo**: Reliable command/snapshot history stack with History panel and `Ctrl+Z` / `Ctrl+Shift+Z` shortcuts.

## Quick Start (Local Development)

### Backend
```bash
cd backend
npm install
npm run dev
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

### Docker
```bash
docker compose up --build
```

### Verify command accuracy

Run `npm run bench:commands` from `frontend` after installing dependencies. It scores the rule planner on the original 30-command set and a PRD §11.1 set with five ambiguous and five invalid commands. Both sets share the 20 Appendix A commands. The command exits with an error if either score falls below 90%. Browser workflows and the optional SLM have separate acceptance checks.

### Verify cloud vision

Set `GEMINI_API_KEY` and `GEMINI_VISION_MODEL` in the AI service environment. Use a model available to the test account and set `LUMINA_AI_MODE=free_cloud`. Start Uvicorn from `ai-service` with `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000` in the project's Python environment.

With the service running, use PowerShell to send a synthetic or licensed PNG fixture.

```powershell
$fixture = (Resolve-Path './fixture.png').Path
$body = @{ imageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($fixture)) } | ConvertTo-Json
Invoke-RestMethod 'http://127.0.0.1:8000/analyze-image' -Method Post -ContentType 'application/json' -Body $body |
  Select-Object visionProvider, cacheHit
```

Expect `visionProvider` to start with `gemini+opencv` on a successful live request. `/providers/status` reports the provider status and last execution. To repeat in **Local Only**, change the **AI Privacy & Billing Mode** in the editor's **AI** sidebar and expect `local-opencv` for the same fixture.

### Enable local Quality inpainting

On the 16 GB demo GPU, use the AI service's Python environment with the CUDA builds of the Torch and torchvision pair in `ai-service/requirements.txt`. Run the setup from `ai-service` with that environment active. The model downloads are a one-time step.

```bash
python -m pip install -r requirements-sdxl.txt
python -c 'import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name())'
huggingface-cli download diffusers/stable-diffusion-xl-1.0-inpainting-0.1 \
  --include '*.json' '*.txt' '*.model' '*.fp16.safetensors'
huggingface-cli download latent-consistency/lcm-lora-sdxl \
  --include 'pytorch_lora_weights.safetensors'
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Use the same `HF_HOME` for download and serving if you set a custom cache. In the editor, select a region with **Smart Remove**, choose **Quality (HQ Diffusion)**, and apply the removal. The Edit Card shows the engine that ran. If CUDA or the cached weights are unavailable, or if SDXL hits its inference deadline or runs out of GPU memory, the card reports LaMa and the fallback reason. See the [model license register](LICENSES.md).

### Record Smart Remove and Relight benchmarks

From `backend`, set `$env:LUMINA_BENCHMARK_LOG = 'storage/smart-remove.jsonl'` in PowerShell before running `npm run dev`. With all services running, perform Smart Remove in the editor. Each successful inpainting response appends a JSON line to the specified local file. Use `Get-Content storage/smart-remove.jsonl -Tail 1 | ConvertFrom-Json` to inspect the latest result. The requested mode and actual route appear alongside model metadata, fallback reason, inference-service and gateway timing, patch dimensions, and available compute measurements. The patch dimensions describe the returned patch. Internal inference dimensions, energy and peak VRAM are `null` when the inference service has no measurement. The log contains only benchmark metadata and is disabled unless the path is set.

The same file receives a `relight` record when you apply a rendered conversational preview or confirm a rendered mask refinement. `processingTimeMs` measures the browser reading, adjusting and writing the pixels for that operation at `renderResolution`. `executionType` indicates whether the edit used AI-assisted masking. Energy and peak VRAM are `null` for this browser path.

## Project files and demo sessions

**Save** downloads a portable `.lumina` file containing the layers and accepted Edit Cards. **Open File** restores it. Legacy project JSON files from a local `backend/storage/projects` directory can also be opened this way.

**Projects** lists copies for the current browser session. Projects and uploads are held in backend memory and cleared by **End session and clear copies**, after 30 minutes of inactivity, or when the backend restarts. An open editor tab keeps its local document. The demo uses a single backend process.

For a command such as “Remove the cables and the sign”, select and refine the first object's mask, confirm it, then select the second object. Review the combined mask before clicking **Remove Selected Object**. Undo restores the previous image.
