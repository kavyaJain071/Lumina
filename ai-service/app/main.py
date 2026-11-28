import asyncio
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from app.config import INFERENCE_TIMEOUT_SEC, MAX_CONCURRENT_JOBS
from app.services.inpainting_service import inpainting_service
from app.services.model_manager import model_manager
from app.services.preprocessing import decode_base64_image, decode_base64_mask
from app.services.segmentation_service import segmentation_service

app = FastAPI(title="Lumina AI Inference Service", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_semaphore = asyncio.Semaphore(MAX_CONCURRENT_JOBS)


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


@app.get("/health")
def health():
    return {"status": "ok", **model_manager.readiness()}


@app.get("/ready")
def ready():
    return model_manager.readiness()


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
