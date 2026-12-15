# Lumina: edit photos by asking

A lightweight, mobile-first AI photo editor that keeps you in control. Type or say what you want
("brighten only the left half of the sky", "remove the lamp", "make this product photo look like
morning light"). Built with React + TypeScript, an Express gateway and a FastAPI model service.

## How it works

- **Ask.** Tone and lighting edits apply at once, with Undo, Less, More and Adjust on every reply.
- **Areas are found by name.** Grounding DINO locates "the red car"; SAM outlines it. When two things
  match, Lumina asks which one. When nothing matches, it changes nothing.
- **Pixels are only invented after you confirm.** Removal and generated content highlight the area first.
- **Nothing is destructive.** Every edit is a card that can be changed or removed, pixels outside the
  area are left exactly as they were, and each reply records the model used, or that none was.
- **Pro tools** hold the full layer editor: layers, masks, selections, adjustments and history.

## Run it

Only Docker is needed.

```bash
docker compose up --build
```

Open http://localhost:5173. The first run downloads about 5 GB of models. Photos stay on your computer:
the default mode is `local_only`.

To develop, with reload on save:

```bash
docker compose -f docker-compose.dev.yml up
```

### Tests

```bash
docker compose -f docker-compose.dev.yml run --rm --no-deps frontend sh -c "npm ci && npx vitest run && npm run bench:commands && npm run build"
docker compose -f docker-compose.dev.yml run --rm --no-deps backend sh -c "npm ci && npm test && npm run build"
docker compose -f docker-compose.dev.yml run --rm --no-deps -e SLM_ENABLED=false ai-service python -m pytest -q
```

## Models

| Task | Model | Where it runs |
| --- | --- | --- |
| Find things by name | Grounding DINO tiny | Your computer |
| Outline them | SAM ViT-B | Your computer |
| Read requests the rules can't (optional, off by default) | Qwen2.5-1.5B-Instruct | Your computer |
| Remove objects | Big-LaMa | Your computer |
| Large or textured removals and new content | SDXL Inpainting + LCM-LoRA (6 scheduled steps) | GPU only |
| Watercolor restyling | Edge-aware color washes and paper texture | Local CPU |
| Other restyling | SDXL Base image-to-image + LCM-LoRA | GPU only |

Licenses are listed in [LICENSES.md](LICENSES.md). No model was trained or fine-tuned for this project.

## Keeping compute low

- Tone, color and light are calculations in the browser, with no model and no invented pixels.
- A rule-based parser handles requests. The language model is optional and reads only what the parser can't.
- Models work on a crop around the edit, not the whole photo.
- LaMa removes small objects on a CPU; diffusion is used only where it makes a visible difference.
- SDXL takes 6 steps with LCM-LoRA, in half precision, one job at a time.

## Measured on a laptop without a GPU

AMD Ryzen 7 7730U, 16 GB RAM, Docker with 8 GB, sample photos about 1280 × 850. These are single runs, not averages.

| Step | Time |
| --- | --- |
| Tone, color, light and presets | Applied in the browser with no model |
| Find an object by name, first time on a photo | 19 to 24 s |
| Find another object on the same photo | 10 to 13 s |
| Remove a lamp (7% of the photo) with LaMa | 12 s, about 180 J (estimated at 15 W) |

The AI service used about 2 GB of memory with Grounding DINO, SAM and LaMa loaded.

**Why the language model is off.** On this hardware Qwen2.5-1.5B took over 80 seconds per request (and about 6.7 GB at peak in int8). Qwen2.5-0.5B answered in 7 to 11 seconds but often wrongly, for example darkening a sky the request asked to liven up. Set `SLM_ENABLED=true` to try it on a stronger machine.

**On a borrowed GPU** (Kaggle Tesla T4, SDXL inpainting with LCM-LoRA, 6 steps), one run each on the sample photos:

| Edit | Total | On the GPU | Peak GPU memory | Energy | Result |
| --- | --- | --- | --- | --- | --- |
| Replace the sky (first run, loads the model) | 65 s | 59 s | 5.7 GB | 0.29 Wh | Weak: a pale lavender dusk |
| Watercolor restyle | 14 s | 8 s | 5.7 GB | 0.10 Wh | Works, loses fine detail |
| Add a coffee mug (1.7% of the photo) | 8 s | 6 s | 5.5 GB | 0.07 Wh | Failed: no mug appeared |
| Remove a lamp (10% of the photo) | 13 s | 8 s | 5.6 GB | 0.11 Wh | Lamp gone, a plate-like disc left at its base |

The mug failed because SDXL keeps much of what it is handed. For added objects the area is
now refilled with its surroundings plus noise and enlarged to 1024 px: four tries of four drew a
cup or glass (not always a mug), at about 11 s and 0.18 Wh each on the GPU. If the model leaves
an area nearly unchanged, the reply says so instead of "Done".

Replacements now run at full strength (at 0.99 the first of the six steps is skipped and the old
content shows through), at about 8 to 10 s and 0.11 to 0.14 Wh. Sunset skies and a potted plant
swapped for a vase of flowers came out well. Limits seen: night and storm skies stay plain
gradients, and "a blue curtain" came out olive.

## Gemini for unusual wording (optional)

The built-in rules read every request first. Gemini can read what they cannot, without loading a
language model on your computer.

1. Create a key at https://aistudio.google.com/apikey.
2. In `.env` (copy `.env.example` first) set `LUMINA_AI_MODE=free_cloud` and `GEMINI_API_KEY`.
3. Restart the AI service: `docker compose up -d ai-service` (add `-f docker-compose.dev.yml` in
   development), then reload the page.

Sent to Google: the text you type, your last three edit requests and a short description of the photo
(scene, subjects, lighting). The photo itself is sent only if you also set
`GEMINI_VISION_ENABLED=true`. Google may use free-tier content to improve its products; check the
current terms. Edits read this way name the model under Details. Tested with `gemini-3.5-flash-lite`.

## Borrowed GPU (optional)

On CPU, removals use LaMa and watercolor uses a local filter. Add, replace, and other generative styles require a GPU.

1. Push your branch to GitHub, or upload the `ai-service` folder to the notebook.
2. Run [gpu/lumina_gpu.ipynb](gpu/lumina_gpu.ipynb) on a T4.
3. Put the two printed lines in `.env` (copy `.env.example` first) and run
   `docker compose up -d ai-service`.

The part of the photo being edited is sent to the notebook, and the app asks before the first time.
Check the service's current terms first: we have not confirmed that Kaggle or Colab permits a
temporary public address, and Colab's FAQ restricts web interfaces for content generation on its free
tier. On your own NVIDIA GPU, no notebook is needed (see below).

### Verify command accuracy

Run `npm run bench:commands` from `frontend`. It scores the rule planner on the original 30-command set and a PRD §11.1 set with five ambiguous and five invalid commands. Both sets share the 20 Appendix A commands. The command exits with an error if either score falls below 90%. Browser workflows and the optional SLM have separate acceptance checks.

### Verify cloud vision

Set `GEMINI_API_KEY`, `GEMINI_VISION_MODEL` and `GEMINI_VISION_ENABLED=true` in the AI service environment. Use a model available to the test account and set `LUMINA_AI_MODE=free_cloud`. Start Uvicorn from `ai-service` with `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000` in the project's Python environment.

With the service running, use PowerShell to send a synthetic or licensed PNG fixture.

```powershell
$fixture = (Resolve-Path './fixture.png').Path
$body = @{ imageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($fixture)) } | ConvertTo-Json
Invoke-RestMethod 'http://127.0.0.1:8000/analyze-image' -Method Post -ContentType 'application/json' -Body $body |
  Select-Object visionProvider, cacheHit
```

Expect `visionProvider` to start with `gemini+opencv` on a successful live request. `/providers/status` reports the provider status and last execution. To repeat in **Local Only**, change the **AI Privacy & Billing Mode** in **Pro tools → AI** and expect `local-opencv` for the same fixture.

### SDXL on your own GPU

On the 16 GB demo GPU, use the AI service's Python environment with the CUDA builds of the Torch and torchvision pair in `ai-service/requirements.txt`. Run the setup from `ai-service` with that environment active. The model downloads are a one-time step.

```bash
python -m pip install -r requirements-sdxl.txt
python -c 'import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name())'
huggingface-cli download diffusers/stable-diffusion-xl-1.0-inpainting-0.1 \
  --include '*.json' '*.txt' '*.model' '*.fp16.safetensors'
huggingface-cli download stabilityai/stable-diffusion-xl-base-1.0 \
  --include '*.json' '*.txt' '*.model' '*.fp16.safetensors'
huggingface-cli download latent-consistency/lcm-lora-sdxl \
  --include 'pytorch_lora_weights.safetensors'
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Use the same `HF_HOME` for download and serving if you set a custom cache. If CUDA or the cached weights are unavailable, or SDXL times out or runs out of memory, a removal falls back to LaMa and its card says why. New content is never made by LaMa. See the [model license register](LICENSES.md).

For Smart Remove in chat, review the highlighted area, then use Paint, Erase, Grow or Shrink to cover the object and its edges. The removal uses the reviewed mask. Quality mode fills the masked part of the source crop from its surroundings before SDXL runs. Watercolor applies edge-aware color smoothing and paper texture directly to the source pixels on CPU. Its strength can be adjusted after applying it. For other restyles, SDXL starts from the source image and the edge check can request one softer attempt. Review the result before exporting.

### Record Smart Remove and Relight benchmarks

From `backend`, set `$env:LUMINA_BENCHMARK_LOG = 'storage/smart-remove.jsonl'` in PowerShell before running `npm run dev`. With all services running, perform Smart Remove in the editor. Each successful inpainting response appends a JSON line to the specified local file. Use `Get-Content storage/smart-remove.jsonl -Tail 1 | ConvertFrom-Json` to inspect the latest result. The requested mode and actual route appear alongside model metadata, fallback reason, inference-service and gateway timing, patch dimensions, and available compute measurements. The patch dimensions describe the returned patch. Internal inference dimensions, energy and peak VRAM are `null` when the inference service has no measurement. The log contains only benchmark metadata and is disabled unless the path is set.

The same file receives a `relight` record when you apply a rendered conversational preview or confirm a rendered mask refinement. `processingTimeMs` measures the browser reading, adjusting and writing the pixels for that operation at `renderResolution`. `executionType` indicates whether the edit used AI-assisted masking. Energy and peak VRAM are `null` for this browser path.

## Project files and demo sessions

**Save** downloads a portable `.lumina` file containing the layers and accepted Edit Cards. **Open File** restores it. Legacy project JSON files from a local `backend/storage/projects` directory can also be opened this way.

**Projects** lists copies for the current browser session. Projects and uploads are held in backend memory and cleared by **End session and clear copies**, after 30 minutes of inactivity, or when the backend restarts. An open editor tab keeps its local document. The demo uses a single backend process.

## Limits

- No face, identity or age changes, and no living-artist styles.
- Finding things by name can miss small, unusual or partly hidden objects. Tap or paint them instead.
- SDXL on a borrowed GPU, and its time and memory, have not been tested.
- A removal can leave part of an object behind, such as a lamp's base. Paint it and remove it again.
