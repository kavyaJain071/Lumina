from math import ceil
from threading import Lock
from time import monotonic

import torch
from PIL import Image


SDXL_MODEL_ID = "diffusers/stable-diffusion-xl-1.0-inpainting-0.1"
SDXL_LORA_ID = "latent-consistency/lcm-lora-sdxl"
SDXL_STEPS = 6


class SdxlUnavailable(RuntimeError):
    pass


class SdxlDeadlineExceeded(TimeoutError):
    pass


def _load_pipeline():
    from diffusers import LCMScheduler, StableDiffusionXLInpaintPipeline

    pipeline = StableDiffusionXLInpaintPipeline.from_pretrained(
        SDXL_MODEL_ID,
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


class SdxlInpainting:
    def __init__(self) -> None:
        self._pipeline = None
        self._lock = Lock()

    def inpaint(
        self, image: Image.Image, mask: Image.Image, seed: int, deadline: float
    ) -> tuple[Image.Image, tuple[int, int]]:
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
            if self._pipeline is None:
                try:
                    self._pipeline = _load_pipeline()
                except torch.cuda.OutOfMemoryError:
                    raise
                except (ImportError, OSError, ValueError, RuntimeError) as exc:
                    raise SdxlUnavailable("SDXL dependencies or cached weights could not be loaded") from exc
            check_deadline()

            longest_side = max(image.size)
            scale = min(1024, max(512, longest_side)) / longest_side
            width, height = (max(64, ceil(side * scale / 8) * 8) for side in image.size)
            result = self._pipeline(
                prompt="Clean natural background, seamless continuation of the surrounding textures, no objects",
                image=image.resize((width, height), Image.Resampling.LANCZOS),
                mask_image=mask.resize((width, height), Image.Resampling.NEAREST),
                width=width,
                height=height,
                strength=1.0,
                guidance_scale=1.0,
                num_inference_steps=SDXL_STEPS,
                generator=torch.Generator(device="cpu").manual_seed(seed),
                callback_on_step_end=on_step_end,
                callback_on_step_end_tensor_inputs=[],
            ).images[0]
            check_deadline()
            return result.convert("RGB").resize(image.size, Image.Resampling.LANCZOS), (width, height)
        except (torch.cuda.OutOfMemoryError, SdxlDeadlineExceeded):
            self._pipeline = None
            raise
        finally:
            self._lock.release()


sdxl_inpainting = SdxlInpainting()
