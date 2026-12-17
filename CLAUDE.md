# Lumina engineering guidelines

How to work in this repository. It is written for everyone who changes the code, whether a team member or a coding assistant. The README covers setup, models and measurements; this file covers how the code is organised and what must stay true when you change it.

## 1. Project overview and objectives

Lumina is a lightweight, mobile-first AI photo editor built for Adobe's Inter IIT problem "Re-Imagining Photoshop - The AI Editor of 2030". The person stays in control and the app runs on limited compute. Two workflows are required:

- **Smart Remove**: select or name an object, segment it (SAM), then fill the hole (LaMa, or SDXL when a GPU is available).
- **Relight and Restyle**: natural-language, region-aware lighting and looks, for example "brighten only the left half of the sky" or "make this look like morning light".

Design principles that settle disagreements:

- Parametric first. Use a generative model only when pixels have to be invented.
- Every AI action produces an Edit Card (region, method, parameters, cost). Nothing is applied behind the person's back.
- Edits are non-destructive, and pixels outside the mask stay bit-exact.
- Report the engine that actually ran, fallbacks included. Never label a heuristic or fallback result as a model result.
- No face, identity or age edits, and no living-artist styles.
- Out of scope: video, RAW, native apps, accounts, training a diffusion model from scratch.

The original PRD describes a Next.js, Fastify and `onnxruntime-node` monorepo. The code deliberately differs (see below). Follow the code, not the PRD's stack.

## 2. Technology stack

| Part | Stack |
| --- | --- |
| `frontend/` | Vite, React 18, TypeScript, Vitest. The editor itself runs in the browser. |
| `backend/` | Express (ESM, TypeScript, Vitest). Session storage and a proxy for `/api/ai/*`. |
| `ai-service/` | FastAPI on Python 3.12. Grounding DINO, SAM, LaMa, SDXL with LCM-LoRA, an optional small language model, optional cloud reading. |
| `gpu/` | A notebook that runs only SDXL on a borrowed GPU (Kaggle or Colab). |
| Packaging | Docker Compose for the whole app, `docker-compose.dev.yml` for development and tests. |

## 3. Architecture and directory structure

```
frontend (all editing state, masks, compositing)
   -> backend (session project storage + proxy for /api/ai/*)
      -> ai-service (Grounding DINO, SAM, LaMa, SDXL, language model, vision; cloud routing)
```

- `frontend/src/engine/` holds the editing logic as plain functions over a `DocumentTab` (`types.ts`). `App.tsx` owns the React state. `components/chat/` is the default screen (photo plus chat); `components/` holds the Pro tools.
- `frontend/bench/` has the command-parser benchmarks.
- `backend/src/` stores projects and uploads and forwards AI calls. It never edits images. `inpaintEngine.ts` is a legacy fallback for raw-RGBA payloads and is not used by the UI.
- `ai-service/app/services/` has one module per model or concern (`grounding_service`, `segmentation_service`, `inpainting_service`, `sdxl_inpainting`, `fill_matching`, `provider_manager`, and so on). `app/main.py` defines the endpoints; `app/gpu_worker.py` is the SDXL-only service for the borrowed GPU.
- `ai-service/tests/`, `frontend/src/**/*.test.ts` and `backend/src/*.test.ts` hold the tests.

### AI edits are operations, not pixels

Both workflows append an `AiEditOperation` to `doc.aiOperations`; the layer's source canvas is not modified. `compositor.ts` replays the enabled operations in order:

- Smart Remove operations draw an RGBA patch (alpha is the mask) at `op.region`.
- Conversational operations (those with `op.conversational`) recompute parametric effects through `parametricEffects.ts`, once per sub-operation mask.

### Conversational command flow

`hooks/useConversation.ts` holds chat state. `engine/conversation.ts` makes the decisions with no UI state, and `conversationFlow.test.ts` exercises it. `runCommand` goes through these stages:

1. Questions about the photo are answered from `visualContext.ts`, with no edit.
2. `aiActionPlanner.ts` handles editor actions (layers, text, transforms, crop) and returns leftover adjustment clauses. Photo wording such as "brighten the center" must not reach it.
3. `operationPlanner.ts` (with `wording.ts`, `intentParser.ts`, `objectWords.ts`, `generativeRules.ts`) builds a rule plan: operations, refinement of the last card, undo or redo, a refusal or a clarifying question.
4. The language model (`slmClient.ts` to `/parse-intent`) reads only what the rules could not. It must never replace a rule plan or a refusal.
5. `regionResolver.ts` turns each `RegionSpec` into a full-document mask (`Uint8Array`, 0-255). Names are found through `locate.ts` (`/locate`: Grounding DINO boxes, SAM masks). Several equal matches ask "Which one?". Nothing found means nothing changes. Never substitute a guessed area (only the sky has an offline approximation).
6. Tone edits apply at once. Removals and generated content show a highlighted area that the person confirms.

### Smart Remove and generation

`runSmartRemovePipeline` in `smartRemove.ts` grows, shadows and feathers the mask in the browser, then sends `dilation: 0, feather: 0` so the service does not repeat it. `inpainting_service.py` crops around the mask and chooses an engine:

- `quality`, or `balanced` with a large or textured hole and a GPU available: SDXL with LCM-LoRA (6 steps), falling back to LaMa with a `fallbackReason`.
- Otherwise LaMa, followed by colour and grain matching (`fill_matching.py`).
- `replace`, `add` and `restyle` are SDXL only and return 503 without a GPU. `replace` runs at full strength and 1024 px, and `add` refills and enlarges the area first, because at lower strength the model keeps what was already there. The response says `barelyChanged` when the area looks almost the same.
- One request is sent per variant. SDXL variants differ by seed. LaMa ignores seeds, so `variantIndex` widens the area hidden from LaMa while the patch alpha stays the same.

### Sessions

Projects and uploads live in backend memory, keyed by the `lumina_session` cookie: 128 MB per session, 30-minute idle expiry, lost on restart. This is intentional (no persistent storage of user images) and requires a single backend process.

## 4. Coding conventions

- TypeScript throughout the frontend and backend. Keep editing logic in `engine/` as plain functions; keep React state in `App.tsx` and hooks.
- Backend relative imports need the `.js` extension (ESM).
- Python: one service module per model or concern, request and response shapes in `main.py`, no model loading at import time (use `model_manager.py`).
- Frontend tests run in plain Node without jsdom. Tests that touch the canvas or `document` use hand-written mocks (see `phase7-integration.test.ts`).
- Name things for what they do, and explain why in a comment when the reason is not obvious from the code.
- Record every new model or adapter in `LICENSES.md`.
- `.gitignore` ignores `*.md` except `README.md` and `LICENSES.md`. A new Markdown file needs an exception, or `git add -f`.
- Commit messages say what changed and why, in the imperative. One logical change per commit.

## 5. Development and testing commands

There are three independent packages and no root workspace. Run commands from each package's directory. Where Node or Python is not installed, use containers: `docker compose -f docker-compose.dev.yml run --rm --no-deps <frontend|backend|ai-service> ...` (see the README).

```bash
# frontend/ (Vite on :5173, proxies /api and /uploads to :4000)
npm install
npm run dev
npm run build                                    # tsc -b && vite build; this is also the type check
npm test                                         # vitest run
npx vitest run src/engine/selection.test.ts      # one file
npx vitest run -t "parses lighting presets"      # one test by name
npm run bench:commands                           # everyday and FR-21 parser benchmarks, target 90%

# backend/ (Express on :4000)
npm install
npm run dev
npm run build
npm test

# ai-service/ (FastAPI on :8000; Python 3.12 virtual environment)
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
python -m pytest
python -m pytest tests/test_ai_service.py::test_slm_status_and_schema_validation

# everything, from the repo root
docker compose up --build
```

- No linter is configured, so `npm run build` and the tests are the checks. Run the frontend tests and build for any frontend change, and `pytest` for any `ai-service` change. A change that touches the command parser should also pass `npm run bench:commands`.
- The `test_real_*` and health tests in `ai-service` load real SAM and LaMa weights and download them on first run. SDXL tests use mocks.
- Only Docker Compose reads the root `.env` (template: `.env.example`). For local runs, export the variables in the shell that starts uvicorn. Some tests behave differently when a Gemini key or GPU address is set, so run them without those variables.
- `SLM_ENABLED` defaults to false everywhere. On a CPU the 1.5B model takes over 80 s per request and the 0.5B model answers wrongly, so improve the rule parser (`wording.ts`) before relying on the language model.
- `GPU_SERVICE_URL` and `GPU_SERVICE_TOKEN` send SDXL jobs to `app/gpu_worker.py` (`gpu/lumina_gpu.ipynb`). SDXL needs CUDA, `requirements-sdxl.txt` and pre-downloaded weights (`local_files_only=True`). The download commands are in the README.

## 6. Security and privacy requirements

- Photos stay on the person's computer by default (`LUMINA_AI_MODE=local_only`). Anything that sends image data elsewhere must be opt-in and visible in the interface.
- Every cloud call goes through `provider_manager.py` (`is_provider_allowed` and `record_usage`). Modes are `local_only`, `free_cloud` and `advanced_cloud`; a call depends on the mode, an API key and the daily quota. In `free_cloud` the text of a request may go to Gemini; the image goes only if `GEMINI_VISION_ENABLED=true`. Stability inpainting needs `advanced_cloud` and approval for each call.
- A borrowed GPU is separate from those modes. The app asks in the chat before the first generated edit and remembers the answer for the browser tab only. The GPU worker accepts requests only with the shared token and refuses everything when no token is set.
- Never commit secrets. `.env` is ignored; keys, tokens and tunnel addresses do not belong in code, logs, issues or pull requests.
- Refuse face, identity and age edits and living-artist styles, in both the rule parser and the service.
- Do not store user images. Sessions are memory-only by design.
- Validate input at the service boundary (sizes, mask dimensions, allowed operation names). Anything the language model returns is checked against an allow-list before it is used.

## 7. Rules for modifying existing code

- `compositeDocument` (display and export) and `getWorkingLayerCanvas` (input for later AI steps) replay the same operations. Change both together. Unaccepted previews (`isPreview`) are left out of the working canvas, history snapshots, saved files and exports.
- Adding a field to `AiEditOperation` or `Layer` means also updating the clone functions in `history.ts` and both directions in `projectSerializer.ts` (`.lumina` files).
- Document geometry changes (crop, resize, rotate, flip) must remap operation masks, regions, patches and light direction. See `remapAiOperations` in `editorActions.ts`; the two crop paths, there and in `App.tsx`, do their own. A mask whose length no longer matches the document is treated as "no mask", so the effect then covers the whole image.
- A new region, parameter or operation goes into the rule parser, `slmClient.ts` and the allow-lists in `slm_service.py` (presets are listed in both places).
- The command benchmark covers only the rule planner. Do not let a change lower the benchmark scores.
- Keep behaviour that people rely on: pixels outside a mask stay bit-exact, and a result is labelled with the engine that produced it.
- Change one thing at a time and add or update a test with each behaviour change. If a test has to change, say why in the commit message.
- Do not rewrite shared history. Work on a branch and open a pull request.

## 8. Dependencies and scope

- Prefer the standard library and what the project already uses. A new dependency needs a reason that a short function cannot meet. Check its licence and add models to `LICENSES.md`.
- The frontend has very few runtime dependencies on purpose. Do not add a state library, UI kit or utility library for a problem a small function solves.
- No new service, queue, database or abstraction layer for a single caller. Add structure when a second use appears, not before.
- Keep compute low: work on a crop around the edit, load models when needed, and use a model only where a calculation will not do.
- Do not add features outside the scope in section 1 without discussing them first.
