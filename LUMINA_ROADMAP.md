# LUMINA STUDIO — PRODUCT ROADMAP & V1 TRACKER

**Last Updated:** 2026-11-29  
**Product Vision:** A conversational, non-destructive, human-in-the-loop AI photo editor built with a free/open-source-first architecture, combining conventional Photoshop-style parametric tools (layers, masks, selections, adjustments) with local AI segmentation, inpainting, and natural-language editing.

---

## 1. Progress Dashboard

| Metric | Status |
|---|---|
| **Completed Phases** | Phases 1, 2, 3, 4, 5, 6, 7, 8 |
| **Current Phase** | Phase 8 — Final QA, UX Polish & V1.0 Release Readiness (`Complete`) |
| **Remaining Phases for V1** | **0 phases** (`V1.0 DEVELOPMENT COMPLETE`) |
| **V1 Target** | **V1.0 Release Ready** (all P0 V1 checklist items verified) |

### Audited Phase Statuses

| Phase | Title | Classification | Verification Basis |
|---|---|---|---|
| **Phase 1** | Core Editor (Workspace, Layers, Selections, Masks, Basic Adjustments, History) | `Complete` | Verified in `App.tsx`, `compositor.ts`, `selection.ts`, `masking.ts`, `adjustments.ts`, `history.ts`, and passing Vitest suites. |
| **Phase 2** | Canvas Stability, Coordinate Transforms & Editing Foundation | `Complete` | Verified in `viewport.ts` (`clientToImagePoint`, `zoomAtViewportPoint`), `CanvasViewport.tsx`, and `viewport.test.ts`. |
| **Phase 3** | Smart Remove (SAM Segmentation + LaMa Inpainting + AI Edit Cards) | `Complete` | Verified via `ai-service` (`facebook/sam-vit-base`, `big-lama`), `/api/ai/*` proxy, `SmartRemovePanel.tsx`, and `test_ai_service.py`. |
| **Phase 4** | Conversational AI Relighting & Localized Adjustments | `Complete` | Verified via `intentParser.ts`, `regionResolver.ts`, `parametricEffects.ts`, `ConversationalPanel.tsx`, and `conversational.test.ts`. |
| **Phase 5** | Unified Editing History, AI Transparency, Integration Fixes & Multi-Operation Plans | `Complete` | Verified via `getWorkingLayerCanvas`, `operationPlanner.ts`, grouped Edit Cards, `buildAiDisclosureReport`, and `phase5.test.ts`. |
| **Phase 6** | Smart Remove UX, Precision Mask Refinement, SLM Architecture & Roadmap | `Complete` | Canvas loading pill, `AbortController` cancellation, selection add/subtract brush, feather/reset-to-AI, modular `slm_service.py` + fallback, and `LUMINA_ROADMAP.md`. |
| **Phase 7** | Full-Project Integration, System-Wide Stabilization & End-to-End Experience | `Complete` | `aiOperations` serialization/deserialization in `projectSerializer.ts`, crop mask/region sync, Conversational AI → Smart Remove pipeline, responsive mobile layout (`<= 768px`), and `phase7-integration.test.ts` (45/45 frontend, 3/3 backend). |
| **Phase 8** | Final QA, UX Polish & V1.0 Release Readiness | `Complete` | Full V1 audit, image import error banner & validation, tab-switch state isolation, FastAPI `lifespan` cleanup, backend AI proxy timeouts, `slm_service.py` `exclude` list-handling fix, TopBar responsive wrapping, 45/45 frontend tests, 3/3 backend tests, production builds, and live Docker SAM/LaMa/SLM verification. |

---

## 2. Lumina V1 Finish Line Definition

Lumina V1 is complete when **all P0 requirements** below are verified:
1. **Non-Destructive Core Editor (P0):** Multi-tab documents, layers, blend modes, masks, selections, basic tonal/color adjustments, crop/flip/rotate, zoom/pan, and unified undo/redo. *(Done)*
2. **Human-in-the-Loop Smart Remove (P0):** Local SAM segmentation + LaMa inpainting with immediate loading UX, cancellation, manual boundary brush refinement, and non-destructive Edit Cards. *(Done in Phase 6)*
3. **Conversational Parametric Editing (P0):** Natural-language single & compound commands, region resolution (global/spatial/semantic/exclusions), preview-first workflow, targeted refinements, and modular local SLM + deterministic fallback. *(Done in Phase 6)*
4. **Reliable Project Persistence & Export (P0):** PNG/JPEG/WebP export, optional AI disclosure JSON, project save/load including `aiOperations` serialization, and crash/autosave recovery. *(Done in Phase 7)*
5. **Mobile-First Responsive UX & V1 Release QA (P0):** Touch/mobile layout adaptation for narrow viewports *(Done in Phase 7)*, TopBar responsive wrapping, import error handling, and production deployment verification. *(Done in Phase 8)*

---

## 3. V1.0 Release Status: `V1.0 DEVELOPMENT COMPLETE`

All 8 V1 phases are complete and verified. Remaining items belong to the post-V1 backlog below.

---

## 4. Post-V1 Backlog (Deferred — Not Required for V1)

- **P1:** Curves & Selective Color / HSL per-channel wheels.
- **P1:** Optional local Depth Anything model for 3D depth-aware relighting.
- **P2:** Generative Fill / Background Replacement using local open-weight diffusion (e.g., SDXL-Turbo / Flux-Schnell on GPU).
- **P2:** TIFF export & ICC color profile embedding.
