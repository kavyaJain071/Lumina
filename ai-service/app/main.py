import asyncio
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.config import INFERENCE_TIMEOUT_SEC, MAX_CONCURRENT_JOBS
from app.services.inpainting_service import inpainting_service
from app.services.model_manager import model_manager
from app.services.preprocessing import decode_base64_image, decode_base64_mask
from app.services.segmentation_service import segmentation_service
from app.services.slm_service import slm_service

app = FastAPI(title="Lumina AI Inference Service", version="1.0.0")

# ---------------------------------------------------------------------------
# FastAPI app definition
# ---------------------------------------------------------------------------
app = FastAPI(title="Lumina AI Inference Service", version="1.0.0")

# ---------------------------------------------------------------------------
# Startup – preload SAM and LaMa models
# ---------------------------------------------------------------------------
@app.on_event("startup")
async def preload_models() -> None:
    import logging
    logger = logging.getLogger(__name__)
    try:
        model_manager.get_sam()
        logger.info("SAM model loaded successfully")
    except Exception as e:
        logger.exception("Failed to load SAM model: %s", e)
    try:
        model_manager.get_lama()
        logger.info("LaMa model loaded successfully")
    except Exception as e:
        logger.exception("Failed to load LaMa model: %s", e)
    try:
        model_manager.get_sam()
        model_manager.get_lama()
    except Exception as e:  # pragma: no cover – log but continue
        import logging
        logging.exception("Failed to preload models on startup: %s", e)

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

class InpaintRequest(BaseModel):
    imageBase64: str
    maskBase64: str
    dilation: int = 2
    feather: int = 2


class ParseIntentRequest(BaseModel):
    command: str

# ---------------------------------------------------------------------------
# Helper semaphore to limit concurrent jobs
# ---------------------------------------------------------------------------
_semaphore = asyncio.Semaphore(MAX_CONCURRENT_JOBS)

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


@app.post("/parse-intent")
async def parse_intent_endpoint(req: ParseIntentRequest):
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(slm_service.parse_intent, req.command),
            timeout=60.0,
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
    try:
        img = decode_base64_image(req.imageBase64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image: {exc}") from exc
    async with _semaphore:
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    segmentation_service.segment,
                    img,
                    req.points,
                    req.labels,
                    req.box,
                    req.multimaskOutput,
                ),
                timeout=INFERENCE_TIMEOUT_SEC,
            )
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=504, detail="SAM segmentation timed out") from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Segmentation failed: {exc}") from exc

# ---------------------------------------------------------------------------
# Inpainting endpoint
# ---------------------------------------------------------------------------
@app.post("/inpaint")
async def inpaint_endpoint(req: InpaintRequest):
    try:
        img = decode_base64_image(req.imageBase64)
        mask = decode_base64_mask(req.maskBase64, img.width, img.height)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image or mask: {exc}") from exc
    async with _semaphore:
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    inpainting_service.inpaint,
                    img,
                    mask,
                    req.dilation,
                    req.feather,
                ),
                timeout=INFERENCE_TIMEOUT_SEC,
            )
        except asyncio.TimeoutError as exc:
            raise HTTPException(status_code=504, detail="LaMa inpainting timed out") from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Inpainting failed: {exc}") from exc
