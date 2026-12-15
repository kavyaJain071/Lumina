import base64
import io
import os
from math import ceil
from threading import Lock, local
from time import monotonic
from typing import Literal

import httpx
import torch
from PIL import Image


SDXL_MODEL_ID = "diffusers/stable-diffusion-xl-1.0-inpainting-0.1"
SDXL_RESTYLE_MODEL_ID = "stabilityai/stable-diffusion-xl-base-1.0"
SDXL_LORA_ID = "latent-consistency/lcm-lora-sdxl"
SDXL_STEPS = 6
RESTYLE_STEPS = 12
SdxlPipeline = Literal["inpaint", "img2img"]
REMOVAL_PROMPT = "Clean natural background, seamless continuation of the surrounding textures, no objects"


def remote_gpu_url() -> str:
    return os.environ.get("GPU_SERVICE_URL", "").strip().rstrip("/")


class SdxlUnavailable(RuntimeError):
    pass


class SdxlDeadlineExceeded(TimeoutError):
    pass


def _load_pipeline(kind: SdxlPipeline):
    from diffusers import LCMScheduler

    if kind == "img2img":
        from diffusers import StableDiffusionXLImg2ImgPipeline

        pipeline_class, model_id = StableDiffusionXLImg2ImgPipeline, SDXL_RESTYLE_MODEL_ID
    else:
        from diffusers import StableDiffusionXLInpaintPipeline

        pipeline_class, model_id = StableDiffusionXLInpaintPipeline, SDXL_MODEL_ID
    pipeline = pipeline_class.from_pretrained(
        model_id,
        torch_dtype=torch.float16,
        variant="fp16",
        use_safetensors=True,
        local_files_only=True,
    )
    pipeline.scheduler = LCMScheduler.from_config(pipeline.scheduler.config)
    pipeline.load_lora_weights(
        SDXL_LORA_ID,
        weight_name="pytorch_lora_weights.safetensors",
        use_safetensors=True,
        local_files_only=True,
    )
    pipeline.fuse_lora()
    pipeline.unload_lora_weights()
    pipeline.enable_model_cpu_offload()
    return pipeline


def _png(image: Image.Image) -> str:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode()


class SdxlInpainting:
    def __init__(self) -> None:
        self._pipeline = None
        self._pipeline_kind: SdxlPipeline | None = None
        self._lock = Lock()
        self._remote = local()

    @property
    def last_remote_stats(self) -> dict:
        return getattr(self._remote, "stats", {})

    def available(self, allow_remote: bool = False) -> bool:
        return (allow_remote and bool(remote_gpu_url())) or torch.cuda.is_available()

    def _inpaint_remote(
        self, image: Image.Image, mask: Image.Image, seed: int, deadline: float,
        prompt: str | None, strength: float, guidance: float, kind: SdxlPipeline,
    ) -> tuple[Image.Image, tuple[int, int]]:
        try:
            response = httpx.post(
                f"{remote_gpu_url()}/sdxl",
                headers={"Authorization": f"Bearer {os.environ.get('GPU_SERVICE_TOKEN', '').strip()}"},
                json={
                    "imageBase64": _png(image), "maskBase64": _png(mask), "seed": seed,
                    "prompt": prompt, "strength": strength, "guidance": guidance, "pipeline": kind,
                },
                timeout=max(5.0, deadline - monotonic()),
            )
            response.raise_for_status()
            data = response.json()
            if kind == "img2img" and data.get("pipeline") != kind:
                raise SdxlUnavailable("The GPU worker needs the updated image-to-image restyle support")
            result = Image.open(io.BytesIO(base64.b64decode(data["imageBase64"]))).convert("RGB")
        except httpx.TimeoutException as exc:
            raise SdxlDeadlineExceeded("The GPU service took too long") from exc
        except (httpx.HTTPError, KeyError, ValueError, OSError) as exc:
            raise SdxlUnavailable("The GPU service could not be reached or refused the request") from exc
        self._remote.stats = {k: data.get(k) for k in ("gpuSeconds", "peakVramMb", "energyWh")}
        return result.resize(image.size, Image.Resampling.LANCZOS), (data["width"], data["height"])

    def inpaint(
        self, image: Image.Image, mask: Image.Image, seed: int, deadline: float,
        prompt: str | None = None, strength: float = 0.99, guidance: float = 1.0,
        allow_remote: bool = False, *, pipeline: SdxlPipeline = "inpaint",
    ) -> tuple[Image.Image, tuple[int, int]]:
        # The photo leaves this machine only when the request says the person agreed.
        if allow_remote and remote_gpu_url():
            return self._inpaint_remote(image, mask, seed, deadline, prompt, strength, guidance, pipeline)
        if not torch.cuda.is_available():
            raise SdxlUnavailable("SDXL requires CUDA")
        if not self._lock.acquire(timeout=max(0.0, deadline - monotonic())):
            raise SdxlDeadlineExceeded("SDXL timed out waiting for the inference pipeline")

        def check_deadline() -> None:
            if monotonic() >= deadline:
                raise SdxlDeadlineExceeded("SDXL reached its inference deadline")

        def on_step_end(_pipeline, _step, _timestep, callback_kwargs):
            check_deadline()
            return callback_kwargs

        try:
            check_deadline()
            if self._pipeline is None or self._pipeline_kind != pipeline:
                if self._pipeline is not None:
                    self._pipeline = None
                    torch.cuda.empty_cache()
                try:
                    self._pipeline = _load_pipeline(pipeline)
                    self._pipeline_kind = pipeline
                except torch.cuda.OutOfMemoryError:
                    raise
                except (ImportError, OSError, ValueError, RuntimeError) as exc:
                    name = "SDXL image-to-image" if pipeline == "img2img" else "SDXL"
                    raise SdxlUnavailable(f"{name} dependencies or cached weights could not be loaded") from exc
            check_deadline()

            longest_side = max(image.size)
            minimum_side = 768 if pipeline == "img2img" else 512
            scale = min(1024, max(minimum_side, longest_side)) / longest_side
            width, height = (max(64, ceil(side * scale / 8) * 8) for side in image.size)
            conditioning = {}
            if pipeline == "inpaint":
                conditioning = {
                    "mask_image": mask.resize((width, height), Image.Resampling.NEAREST),
                    "width": width,
                    "height": height,
                }
            result = self._pipeline(
                prompt=prompt or REMOVAL_PROMPT,
                image=image.resize((width, height), Image.Resampling.LANCZOS),
                strength=strength,
                guidance_scale=guidance,
                num_inference_steps=RESTYLE_STEPS if pipeline == "img2img" else SDXL_STEPS,
                generator=torch.Generator(device="cpu").manual_seed(seed),
                callback_on_step_end=on_step_end,
                callback_on_step_end_tensor_inputs=[],
                **conditioning,
            ).images[0]
            check_deadline()
            return result.convert("RGB").resize(image.size, Image.Resampling.LANCZOS), (width, height)
        except (torch.cuda.OutOfMemoryError, SdxlDeadlineExceeded):
            self._pipeline = None
            raise
        finally:
            self._lock.release()


sdxl_inpainting = SdxlInpainting()
