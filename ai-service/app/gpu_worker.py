"""
The only thing that runs on a borrowed GPU (Kaggle or Colab): SDXL behind a secret.

Run with GPU_SERVICE_TOKEN set:  python -m uvicorn app.gpu_worker:app --port 8100
"""
import base64
import hmac
import io
import os
import time

import torch
from fastapi import FastAPI, Header, HTTPException
from PIL import Image
from pydantic import BaseModel, Field

from app.services.preprocessing import encode_image_png_base64
from app.services.sdxl_inpainting import SdxlDeadlineExceeded, SdxlPipeline, SdxlUnavailable, sdxl_inpainting

MAX_PIXELS = 4096 * 4096

app = FastAPI(title="Lumina GPU worker", docs_url=None, redoc_url=None, openapi_url=None)


class SdxlRequest(BaseModel):
    imageBase64: str = Field(max_length=40_000_000)
    maskBase64: str = Field(max_length=40_000_000)
    seed: int = Field(default=0, ge=0, le=2**32 - 1)
    prompt: str | None = Field(default=None, max_length=300)
    strength: float = Field(default=0.99, gt=0, le=1.0)
    guidance: float = Field(default=1.0, ge=0, le=3)
    pipeline: SdxlPipeline = "inpaint"


def _require_token(authorization: str | None) -> None:
    token = os.environ.get("GPU_SERVICE_TOKEN", "").strip()
    supplied = (authorization or "").removeprefix("Bearer ").strip()
    # With no token configured nothing is accepted: this address is public.
    if not token or not hmac.compare_digest(supplied.encode(), token.encode()):
        raise HTTPException(status_code=401, detail="Missing or wrong GPU service token")


def _energy_counter() -> int | None:
    """Total energy the GPU has used, in millijoules, where the card reports it."""
    try:
        import pynvml

        pynvml.nvmlInit()
        return pynvml.nvmlDeviceGetTotalEnergyConsumption(pynvml.nvmlDeviceGetHandleByIndex(0))
    except Exception:
        return None


def _decode(data: str, mode: str) -> Image.Image:
    image = Image.open(io.BytesIO(base64.b64decode(data.split(",", 1)[-1])))
    if image.width * image.height > MAX_PIXELS:
        raise HTTPException(status_code=413, detail="Image is too large")
    return image.convert(mode)


@app.get("/health")
def health(authorization: str | None = Header(default=None)):
    _require_token(authorization)
    return {
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
    }


# A plain function runs in a worker thread, and the pipeline's lock takes one job at a time.
@app.post("/sdxl")
def sdxl(req: SdxlRequest, authorization: str | None = Header(default=None)):
    _require_token(authorization)
    image = _decode(req.imageBase64, "RGB")
    mask = _decode(req.maskBase64, "L")
    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    energy_before = _energy_counter()
    try:
        result, size = sdxl_inpainting.inpaint(
            image, mask, req.seed, time.monotonic() + 150, req.prompt, req.strength, req.guidance,
            pipeline=req.pipeline,
        )
    except (SdxlUnavailable, SdxlDeadlineExceeded) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except torch.cuda.OutOfMemoryError as exc:
        torch.cuda.empty_cache()
        raise HTTPException(status_code=503, detail="SDXL ran out of GPU memory") from exc
    energy_after = _energy_counter()
    return {
        "imageBase64": encode_image_png_base64(result),
        "width": size[0],
        "height": size[1],
        "pipeline": req.pipeline,
        "gpuSeconds": round(time.perf_counter() - started, 2),
        "peakVramMb": round(torch.cuda.max_memory_allocated() / 1e6) if torch.cuda.is_available() else None,
        # millijoules to watt-hours
        "energyWh": None if energy_before is None or energy_after is None
        else round((energy_after - energy_before) / 3_600_000, 5),
    }
