import asyncio
from contextlib import asynccontextmanager
import logging
import threading
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.config import INFERENCE_TIMEOUT_SEC, MAX_CONCURRENT_JOBS
from app.services.grounding_service import grounding_service
from app.services.inpainting_service import GenerationUnavailable, InpaintTask, InpaintMode, RestyleChangedStructure, inpainting_service
from app.services.model_manager import model_manager
from app.services.preprocessing import decode_base64_image, decode_base64_mask
from app.services.segmentation_service import segmentation_service
from app.services.slm_service import REFUSED_PROMPT, slm_service
from app.services.cloud_reasoning import cloud_reader
from app.services.gemini_vision import can_use_gemini_vision, gemini_vision_status
from app.services.provider_manager import provider_manager
from app.services.sdxl_inpainting import remote_gpu_url
from app.services.vision_service import vision_service

logger = logging.getLogger(__name__)


def preload_models() -> None:
    for name, load in (
        ("SAM", model_manager.get_sam),
        ("Grounding DINO", model_manager.get_grounding),
        ("LaMa", model_manager.get_lama),
        ("Language", slm_service.preload),
    ):
        try:
            load()
            logger.info("%s model loaded successfully", name)
        except Exception as e:
            logger.exception("Failed to load %s model: %s", name, e)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # A first run downloads gigabytes, so the service answers while the models load.
    threading.Thread(target=preload_models, daemon=True).start()
    yield


app = FastAPI(title="Lumina AI Inference Service", version="1.0.0", lifespan=lifespan)

# ---------------------------------------------------------------------------
# CORS middleware (allow everything for local dev)
# ---------------------------------------------------------------------------
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------
class SegmentRequest(BaseModel):
    imageBase64: str
    points: list[list[float]] | None = None
    labels: list[int] | None = None
    box: list[float] | None = None
    multimaskOutput: bool = True

class LocateRequest(BaseModel):
    imageBase64: str
    query: str = Field(min_length=1, max_length=120)


class InpaintRequest(BaseModel):
    imageBase64: str
    maskBase64: str
    dilation: int = Field(default=2, ge=-10, le=20)
    feather: int = Field(default=2, ge=0, le=20)
    explicitPaidApproval: bool = False
    preferredProvider: str = "auto"
    mode: InpaintMode = "balanced"
    seed: int = Field(default=0, ge=0, le=2**32 - 1)
    variantIndex: int = Field(default=0, ge=0, le=2)
    task: InpaintTask = "remove"
    prompt: str | None = Field(default=None, max_length=300)
    allowRemoteGpu: bool = False


class ProviderModeRequest(BaseModel):
    mode: str


class ParseIntentRequest(BaseModel):
    command: str
    visualContext: dict | None = None
    history: list[dict] | None = None


class AnalyzeImageRequest(BaseModel):
    imageBase64: str
    documentId: str | None = None

# ---------------------------------------------------------------------------
# Helper semaphore to limit concurrent jobs
# ---------------------------------------------------------------------------
_semaphore = asyncio.Semaphore(MAX_CONCURRENT_JOBS)


async def run_inference(operation, *args):
    await _semaphore.acquire()
    worker = asyncio.create_task(asyncio.to_thread(operation, *args))

    def release_slot(finished):
        _semaphore.release()
        if not finished.cancelled():
            finished.exception()  # Observe failures even if the request timed out.

    worker.add_done_callback(release_slot)
    return await asyncio.wait_for(asyncio.shield(worker), timeout=INFERENCE_TIMEOUT_SEC)


# ---------------------------------------------------------------------------
# Health & readiness endpoints – ensure models are loaded before reporting
# ---------------------------------------------------------------------------
@app.get("/health")
def health():
    try:
        if model_manager._sam_model is None:
            model_manager.get_sam()
        if model_manager._lama is None:
            model_manager.get_lama()
    except Exception as e:  # pragma: no cover – log but continue
        import logging
        logging.exception("Error ensuring models are loaded for health check: %s", e)
    return {"status": "ok", **model_manager.readiness()}

@app.get("/ready")
def ready():
    return model_manager.readiness()


@app.get("/slm/status")
def slm_status():
    return slm_service.status()


@app.get("/vision/status")
def vision_status():
    return gemini_vision_status()


@app.get("/providers/status")
def providers_status():
    return {
        **provider_manager.status(),
        "remoteGpu": bool(remote_gpu_url()),
        "textReader": cloud_reader(),
        "cloudVision": can_use_gemini_vision(),
    }


@app.post("/providers/mode")
def set_providers_mode(req: ProviderModeRequest):
    try:
        return provider_manager.set_mode(req.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/analyze-image")
async def analyze_image_endpoint(req: AnalyzeImageRequest):
    try:
        img = decode_base64_image(req.imageBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(vision_service.analyze, img, req.documentId),
            timeout=30.0,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Image analysis failed: {exc}") from exc


@app.post("/parse-intent")
async def parse_intent_endpoint(req: ParseIntentRequest):
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(slm_service.parse_intent, req.command, req.visualContext, req.history),
            timeout=90.0,
        )
    except asyncio.TimeoutError:
        return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM inference timed out"}
    except Exception as exc:
        return {"usedSlm": False, "fallbackRequired": True, "reason": f"SLM error: {exc}"}

# ---------------------------------------------------------------------------
# Segmentation endpoint
# ---------------------------------------------------------------------------
@app.post("/segment")
async def segment_endpoint(req: SegmentRequest):
    if not req.points and not req.box:
        raise HTTPException(status_code=400, detail="Either points or box prompt is required")
    if any(len(point) != 2 for point in req.points or []):
        raise HTTPException(status_code=400, detail="Each point needs two coordinates")
    if req.labels is not None and (len(req.labels) != len(req.points or []) or any(label not in (0, 1) for label in req.labels)):
        raise HTTPException(status_code=400, detail="Each point needs one binary label")
    if req.box is not None and (len(req.box) != 4 or req.box[0] >= req.box[2] or req.box[1] >= req.box[3]):
        raise HTTPException(status_code=400, detail="Expected a nonempty box with four ordered coordinates")
    try:
        img = decode_base64_image(req.imageBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc
    try:
        return await run_inference(segmentation_service.segment, img, req.points, req.labels, req.box, req.multimaskOutput)
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="SAM segmentation timed out") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Segmentation failed: {exc}") from exc

# ---------------------------------------------------------------------------
# Finding things by name
# ---------------------------------------------------------------------------
@app.post("/locate")
async def locate_endpoint(req: LocateRequest):
    try:
        img = decode_base64_image(req.imageBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc
    try:
        return await run_inference(grounding_service.locate, img, req.query)
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Finding the object timed out") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Finding the object failed: {exc}") from exc

# ---------------------------------------------------------------------------
# Inpainting endpoint
# ---------------------------------------------------------------------------
@app.post("/inpaint")
async def inpaint_endpoint(req: InpaintRequest):
    if req.prompt and REFUSED_PROMPT.search(req.prompt):
        raise HTTPException(status_code=400, detail="Lumina does not change faces or identity, or copy a living artist's style.")
    try:
        img = decode_base64_image(req.imageBase64)
        mask = decode_base64_mask(req.maskBase64, img.width, img.height)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image or mask: {exc}") from exc
    try:
        return await run_inference(
            inpainting_service.inpaint,
            img,
            mask,
            req.dilation,
            req.feather,
            req.explicitPaidApproval,
            req.preferredProvider,
            req.mode,
            req.seed,
            req.variantIndex,
            req.task,
            req.prompt,
            req.allowRemoteGpu,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Inpainting timed out") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except GenerationUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RestyleChangedStructure as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Inpainting failed: {exc}") from exc
