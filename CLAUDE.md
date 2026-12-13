# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

Lumina is an entry for Adobe's Inter IIT "Re-Imagining Photoshop - The AI Editor of 2030" problem statement: a lightweight, **mobile-first** AI photo editor that keeps the human in control and runs on limited compute. Execution requires two AI workflows:

- **Workflow A, Smart Remove**: segmentation (SAM), then inpainting (LaMa or SDXL).
- **Workflow B, Relight & Restyle**: natural-language, region-aware lighting and looks, e.g. "brighten only the left half of the sky", "make this product photo look like morning light".

Judging weights: Execution 35%, Design/UX 25%, Research 15%, Compute efficiency 10%, Presentation 10%, Ethics/transparency 5%. The README must document models, datasets, optimizations and compute profile.

Principles from the team's PRD that should settle design choices:

- Parametric first; use generative models only when pixels must be invented.
- Every AI action produces an Edit Card showing region, method, parameters and cost. Nothing is auto-applied.
- Edits are non-destructive, and pixels outside the mask stay bit-exact.
- Report the engine that actually ran, including fallbacks. Never label a heuristic or fallback result as a model result.
- No face/identity/age edits and no living-artist styles.
- Out of scope: video, RAW, native apps, accounts, training a diffusion model from scratch.

The PRD describes a Next.js/Fastify/`onnxruntime-node` monorepo. The code deliberately differs: Vite + React, Express, and all ML in the Python service. Follow the code, not the PRD's stack or repo layout.

## Commands

There are three independent packages and no root workspace; run commands from each package's directory. Where Node or Python is not installed, run them in containers: `docker compose -f docker-compose.dev.yml run --rm --no-deps <frontend|backend|ai-service> ...` (see README).

```bash
# frontend/ (Vite on :5173, proxies /api and /uploads to :4000)
npm install
npm run dev
npm run build                                    # tsc -b && vite build (this is also the type check)
npm test                                         # vitest run
npx vitest run src/engine/selection.test.ts      # one file
npx vitest run -t "parses lighting presets"      # one test by name
npm run bench:commands                           # everyday and FR-21 parser benchmarks, target 90%

# backend/ (Express on :4000)
npm install
npm run dev
npm run build
npm test

# ai-service/ (FastAPI on :8000; run from ai-service with a Python 3.12 venv active)
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
python -m pytest
python -m pytest tests/test_ai_service.py::test_slm_status_and_schema_validation

# everything, from the repo root
docker compose up --build
```

No linter is configured. The `test_real_*` and health tests in `ai-service` load real SAM and LaMa weights, downloading them on first run. SDXL tests use mocks.

Only Docker Compose reads the root `.env` (template: `.env.example`). For local runs, export the variables in the shell that starts uvicorn. `SLM_ENABLED` defaults to false everywhere: on a CPU the 1.5B model takes over 80 s per request and the 0.5B model answers wrongly, so improve the rule parser (`wording.ts`) before relying on it. `GPU_SERVICE_URL`/`GPU_SERVICE_TOKEN` send SDXL jobs to `app/gpu_worker.py` (`gpu/lumina_gpu.ipynb`). SDXL needs CUDA, `requirements-sdxl.txt` and pre-downloaded weights (`local_files_only=True`); the download commands are in the README.

## Architecture

```
frontend (all editing state, masks, compositing)
   -> backend (session project storage + proxy for /api/ai/*)
      -> ai-service (Grounding DINO, SAM, LaMa, SDXL, SLM, vision; cloud provider routing)
```

**The frontend is the editor.** `frontend/src/engine/` holds the logic as plain functions over a `DocumentTab` (`types.ts`); `App.tsx` owns the React state. The default screen is the photo plus chat (`components/chat/`); Pro tools show the layer editor. The backend never edits images. `backend/src/inpaintEngine.ts` is a legacy fallback for raw-RGBA payloads that the UI does not use.

### AI edits are operations, not pixels

Both workflows append an `AiEditOperation` to `doc.aiOperations`; the layer's source canvas is not modified. `compositor.ts` replays enabled operations in order:

- Smart Remove operations draw an RGBA patch (alpha is the mask) at `op.region`.
- Conversational operations (those with `op.conversational`) recompute parametric effects through `parametricEffects.ts`, once per sub-operation mask.

This replay logic exists twice, in `compositeDocument` (display/export) and `getWorkingLayerCanvas` (input for later AI steps); change both together. The working canvas leaves out unaccepted previews (`isPreview`), as do history snapshots, saved files and exports.

When adding a field to `AiEditOperation` or `Layer`, also update the clone functions in `history.ts` and both directions in `projectSerializer.ts` (`.lumina` files). Document geometry changes must remap operation masks, regions, patches and light direction (`remapAiOperations` in `editorActions.ts`; the two crop paths, there and in `App.tsx`, do their own). A mask whose length no longer matches the document is treated as "no mask", so the effect applies to the whole image.

### Conversational command flow

`hooks/useConversation.ts` holds chat state and applies results; `engine/conversation.ts` decides, with no UI state, and is what `conversationFlow.test.ts` exercises. `runCommand` runs these stages:

1. Visual questions are answered from `visualContext.ts` without editing.
2. `aiActionPlanner.ts` handles editor actions (layers, text, transforms, crop) and returns leftover adjustment clauses. Photo wording such as "brighten the center" must not reach it.
3. `operationPlanner.ts` (with `wording.ts`, `intentParser.ts`, `objectWords.ts`, `generativeRules.ts`) builds a rule plan: operations, refinement of the last card, undo/redo, refusal or clarification.
4. The SLM (`slmClient.ts` to `/parse-intent`) reads only what the rules could not (`allowSlmFallback` or `unparsed` clauses). It must never replace a rule plan or a refusal.
5. `regionResolver.ts` turns each `RegionSpec` into a full-document `Uint8Array` mask (0-255), finding names through `locate.ts` (`/locate`: Grounding DINO boxes, SAM masks). Several equal matches ask "Which one?"; nothing found changes nothing. Never substitute a guessed area (only the sky has an offline approximation).
6. Tone edits apply at once. Removals and generated content return a highlighted area that the user confirms.

`RegionSpec` is recursive (`combined` with intersect/union/exclude) and includes `object` queries. For countable things a spatial limit picks an instance; for sky and background it is measured within that region. The command benchmark covers only the rule planner. A new region, parameter or operation must be added to the rule parser, `slmClient.ts`, and the allow-lists in `slm_service.py` (presets are listed in both).

### Smart Remove

`runSmartRemovePipeline` in `smartRemove.ts` dilates, adds shadows and feathers the mask client-side, then sends `dilation: 0, feather: 0` so the service does not repeat it. `inpainting_service.py` crops around the mask and routes: `quality`, and `balanced` with a large or textured hole when a GPU exists, use SDXL + LCM-LoRA (6 steps) and fall back to LaMa with a `fallbackReason`; otherwise LaMa, followed by colour and grain matching (`fill_matching.py`). The `replace`, `add` and `restyle` tasks are SDXL only and return 503 without a GPU. The client sends one request per variant. SDXL variants differ by seed; LaMa ignores seeds, so `variantIndex` widens the area hidden from LaMa while the patch alpha stays the same.

### Provider routing and privacy

`provider_manager.py` decides every cloud call by mode (`local_only`, `free_cloud`, `advanced_cloud`), API key and daily quota. New cloud calls must go through `is_provider_allowed` and `record_usage`. The default is `local_only`; in `free_cloud` with a key, Gemini reads the text of requests the rules cannot (`cloud_reasoning.py`; `textReader` in `/providers/status`), and receives the image only if `GEMINI_VISION_ENABLED=true` (off by default). A borrowed GPU (`GPU_SERVICE_URL`) is separate from these modes: the app asks before the first generated edit. Stability inpainting also requires `advanced_cloud` and explicit per-call approval.

### Sessions

Projects and uploads live in backend memory, keyed by the `lumina_session` cookie: 128 MB per session, 30-minute idle expiry, lost on restart. This is intentional (no persistent storage of user images) and requires a single backend process.

## Conventions

- Frontend tests run in plain Node without jsdom; tests that touch canvas or `document` use hand-written mocks (see `phase7-integration.test.ts`).
- Backend relative imports need the `.js` extension (ESM).
- Record any new model or adapter in `LICENSES.md`.
- `.gitignore` ignores `*.md` except `README.md` and `LICENSES.md`; new Markdown files need an exception or `git add -f`.
