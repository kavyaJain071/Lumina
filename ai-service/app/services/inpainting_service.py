import io
import os
import time
from typing import Literal
import cv2
import httpx
import numpy as np
import torch
from PIL import Image
from app.config import INFERENCE_TIMEOUT_SEC
from app.services.fill_matching import (
    barely_changed,
    enlarge_for_generation,
    is_hard_fill,
    match_surroundings,
    prepare_new_object,
    prepare_removal,
    preserves_style_structure,
)
from app.services.mask_service import prepare_mask
from app.services.model_manager import model_manager
from app.services.preprocessing import compute_padded_crop_box, encode_image_png_base64
from app.services.provider_manager import provider_manager
from app.services.sdxl_inpainting import (
    RESTYLE_STEPS,
    SDXL_LORA_ID,
    SDXL_MODEL_ID,
    SDXL_RESTYLE_MODEL_ID,
    SDXL_STEPS,
    SdxlDeadlineExceeded,
    SdxlUnavailable,
    remote_gpu_url,
    sdxl_inpainting,
)
from app.services.watercolor import is_watercolor, render_watercolor


InpaintMode = Literal["fast", "balanced", "quality"]
InpaintTask = Literal["remove", "replace", "add", "restyle"]

# Typical draw of the reference laptop CPU (Ryzen 7 7730U), used only for estimates.
CPU_WATTS = 15


GENERATION_STYLE = ", photorealistic photograph, natural lighting, sharp detail"

class GenerationUnavailable(RuntimeError):
    """New content was asked for and no diffusion model can make it."""


class RestyleChangedStructure(RuntimeError):
    """Both restyle attempts moved or removed prominent edges."""


def _gpu_usage(attempts: list[dict]) -> dict:
    usage = {}
    for field, combine in (("gpuSeconds", sum), ("peakVramMb", max), ("energyWh", sum)):
        values = [attempt.get(field) for attempt in attempts]
        usage[field] = round(combine(values), 5) if values and all(value is not None for value in values) else None
    return usage


def _dilate(mask: Image.Image, radius: int) -> Image.Image:
    size = radius * 2 + 1
    return Image.fromarray(cv2.dilate(np.asarray(mask), np.ones((size, size), np.uint8)), mode="L")


def _encode_masked_patch(image: Image.Image, mask: np.ndarray) -> str:
    patch = image.convert("RGBA")
    patch.putalpha(Image.fromarray(mask))
    return encode_image_png_base64(patch)


def _run_lama_capped(
    lama: object, rgb_img: Image.Image, mask_pil: Image.Image, max_dim: int = 1024
) -> Image.Image:
    orig_w, orig_h = rgb_img.size
    if max(orig_w, orig_h) > max_dim:
        scale = max_dim / float(max(orig_w, orig_h))
        inf_w = max(8, int(round(orig_w * scale)))
        inf_h = max(8, int(round(orig_h * scale)))
        inf_rgb = rgb_img.resize((inf_w, inf_h), Image.Resampling.LANCZOS)
        inf_mask = mask_pil.resize((inf_w, inf_h), Image.Resampling.NEAREST)
        inpainted_small = lama(inf_rgb, inf_mask)
        if inpainted_small.size != (inf_w, inf_h):
            inpainted_small = inpainted_small.crop((0, 0, inf_w, inf_h))
        return inpainted_small.resize((orig_w, orig_h), Image.Resampling.LANCZOS)

    out = lama(rgb_img, mask_pil)
    if out.size != (orig_w, orig_h):
        out = out.crop((0, 0, orig_w, orig_h))
    return out


class InpaintingService:
    """Routes inpainting and returns a masked, non-destructive patch."""

    def inpaint(
        self,
        image_rgba: Image.Image,
        raw_mask: np.ndarray,
        dilation: int = 2,
        feather: int = 2,
        explicit_paid_approval: bool = False,
        preferred_provider: str = "auto",
        mode: InpaintMode = "balanced",
        seed: int = 0,
        variant_index: int = 0,
        task: InpaintTask = "remove",
        prompt: str | None = None,
        allow_remote: bool = False,
    ) -> dict:
        if task != "remove" and not (prompt or "").strip():
            raise ValueError("Describe what to create")
        t0 = time.perf_counter()
        sdxl_deadline = time.monotonic() + min(60.0 if task == "remove" else 150.0, INFERENCE_TIMEOUT_SEC * 0.75)
        prepared_mask, area_pct = prepare_mask(raw_mask, dilation=dilation, feather=feather)

        # Dynamic context padding so LaMa sees enough surrounding background texture
        ys, xs = np.where(prepared_mask > 10)
        if ys.size == 0 or xs.size == 0:
            raise ValueError("Mask is empty")
        mask_span = max(int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1))
        dynamic_pad = max(128, min(384, int(mask_span * 0.65)))
        x0, y0, x1, y1 = compute_padded_crop_box(prepared_mask, image_rgba.width, image_rgba.height, pad=dynamic_pad)

        crop_rgb = image_rgba.crop((x0, y0, x1, y1)).convert("RGB")
        crop_mask = prepared_mask[y0:y1, x0:x1]
        restyling = task == "restyle"
        if restyling and is_watercolor(prompt or ""):
            styled = Image.fromarray(render_watercolor(np.asarray(crop_rgb)))
            return {
                "route": "watercolor",
                "modelUsed": "Watercolor filter (CPU)",
                "providerUsed": "local",
                "executionScope": "local",
                "contextMode": "local-crop",
                "isGenerative": False,
                "device": "cpu",
                "processingTimeMs": max(1, round((time.perf_counter() - t0) * 1000)),
                "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
                "maskAreaPercent": area_pct,
                "patchPngBase64": _encode_masked_patch(styled, crop_mask),
                "aiFootprintEstimate": "Local CPU filter (0 generative pixels)",
            }

        binary_mask = Image.fromarray(np.where(crop_mask > 10, 255, 0).astype(np.uint8), mode="L")
        remote = allow_remote and bool(remote_gpu_url())
        gpu_attempts: list[dict] = []
        if preferred_provider == "stability" and not restyling:
            allowed, reason = provider_manager.is_provider_allowed(
                "stability", "inpaint", explicit_paid_approval=explicit_paid_approval
            )
            if allowed:
                try:
                    stab_key = os.environ.get("STABILITY_API_KEY", "").strip()
                    img_buf = io.BytesIO()
                    image_rgba.convert("RGB").save(img_buf, format="PNG")
                    mask_buf = io.BytesIO()
                    Image.fromarray(np.where(prepared_mask > 10, 255, 0).astype(np.uint8), mode="L").save(
                        mask_buf, format="PNG"
                    )
                    with httpx.Client(timeout=35.0) as client:
                        resp = client.post(
                            "https://api.stability.ai/v2beta/stable-image/edit/inpaint",
                            headers={"Authorization": f"Bearer {stab_key}", "Accept": "image/*"},
                            files={
                                "image": ("image.png", img_buf.getvalue(), "image/png"),
                                "mask": ("mask.png", mask_buf.getvalue(), "image/png"),
                            },
                            data={"prompt": "clean natural background continuation", "output_format": "png"},
                        )
                    if resp.status_code == 200:
                        full_out = Image.open(io.BytesIO(resp.content)).convert("RGBA")
                        if full_out.size != image_rgba.size:
                            full_out = full_out.resize(image_rgba.size, Image.Resampling.LANCZOS)
                        patch_crop = full_out.crop((x0, y0, x1, y1))
                        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
                        provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", credits=5)
                        return {
                            "route": "stability",
                            "modelUsed": "Stability AI v2beta Inpaint (5 trial credits)",
                            "providerUsed": "stability",
                            "executionScope": "cloud-trial",
                            "contextMode": "cloud-full-frame",
                            "isGenerative": True,
                            "device": "cloud",
                            "processingTimeMs": elapsed_ms,
                            "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
                            "maskAreaPercent": area_pct,
                            "patchPngBase64": _encode_masked_patch(patch_crop, crop_mask),
                            "aiFootprintEstimate": "Cloud Stability AI (5 trial credits)",
                        }
                    provider_manager.record_usage(
                        "stability", "stable-image-inpaint-v2beta", "cloud-trial", error=f"HTTP {resp.status_code}"
                    )
                except Exception as exc:
                    provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", error=type(exc).__name__)
            else:
                provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", error=reason)

        sdxl_size = None
        fallback_reason = None
        original = np.asarray(crop_rgb)
        use_sdxl = (
            task != "remove"
            or mode == "quality"
            or (mode == "balanced" and sdxl_inpainting.available(allow_remote) and is_hard_fill(original, crop_mask))
        )
        if use_sdxl and (preferred_provider != "stability" or restyling):
            sdxl_image, sdxl_mask = crop_rgb, binary_mask
            text = None if task == "remove" else prompt.strip()
            guidance = 1.0 if task == "remove" else 1.8
            strength = 0.99
            if task == "remove":
                sdxl_image = Image.fromarray(prepare_removal(original, np.asarray(binary_mask)), mode="RGB")
            elif task in ("add", "replace"):
                if task == "add":
                    filled, hole = prepare_new_object(original, crop_mask, seed)
                    guidance = 2.0
                else:
                    filled, hole = enlarge_for_generation(original, crop_mask)
                    # Below full strength the first step is skipped and what is being
                    # replaced shows through.
                    strength, guidance = 1.0, 3.0
                sdxl_image, sdxl_mask = Image.fromarray(filled, mode="RGB"), Image.fromarray(hole, mode="L")
                text = text[: 300 - len(GENERATION_STYLE)] + GENERATION_STYLE
            try:
                if restyling:
                    for strength in (0.35, 0.25):
                        inpainted_rgb, sdxl_size = sdxl_inpainting.inpaint(
                            crop_rgb, binary_mask, seed, sdxl_deadline, text, strength, guidance,
                            allow_remote, pipeline="img2img",
                        )
                        if remote:
                            gpu_attempts.append(sdxl_inpainting.last_remote_stats)
                        if preserves_style_structure(original, np.asarray(inpainted_rgb), crop_mask):
                            break
                    else:
                        raise RestyleChangedStructure("This style moved too much of the scene. Try a softer style.")
                else:
                    inpainted_rgb, sdxl_size = sdxl_inpainting.inpaint(
                        sdxl_image, sdxl_mask, seed, sdxl_deadline, text, strength, guidance, allow_remote,
                    )
                    if remote:
                        gpu_attempts.append(sdxl_inpainting.last_remote_stats)
                    if inpainted_rgb.size != crop_rgb.size:
                        inpainted_rgb = inpainted_rgb.resize(crop_rgb.size, Image.Resampling.LANCZOS)
                    if task == "remove":
                        inpainted_rgb = Image.fromarray(
                            match_surroundings(original, np.asarray(inpainted_rgb), crop_mask, seed), mode="RGB"
                        )
            except SdxlUnavailable as exc:
                fallback_reason = str(exc)
                sdxl_size = None
            except SdxlDeadlineExceeded:
                fallback_reason = "SDXL timed out"
                sdxl_size = None
            except torch.cuda.OutOfMemoryError:
                fallback_reason = "SDXL ran out of GPU memory"
                sdxl_size = None

        # LaMa cannot follow a description, so it never stands in for new content.
        if task != "remove" and sdxl_size is None:
            if restyling:
                raise GenerationUnavailable(f"Restyle could not run: {fallback_reason or 'SDXL image-to-image is unavailable'}.")
            raise GenerationUnavailable(
                f"Creating new content needs a GPU, and none is available ({fallback_reason or 'SDXL was not used'}). "
                "Start the GPU notebook and set GPU_SERVICE_URL, then try again."
            )

        if sdxl_size is None:
            if fallback_reason:
                model_manager.cleanup_memory()
            inpainted_rgb, context_mode = self._inpaint_lama(
                image_rgba, prepared_mask, crop_rgb, binary_mask, (x0, y0, x1, y1), mask_span, variant_index
            )
            inpainted_rgb = Image.fromarray(
                match_surroundings(original, np.asarray(inpainted_rgb.convert("RGB")), crop_mask, seed), mode="RGB"
            )
            route = "lama"
            device = model_manager.device
            model_id = f"big-lama ({context_mode})"
            model_used = f"LaMa (big-lama on {device.upper()}, {context_mode})"
            seconds = time.perf_counter() - t0
            footprint = (
                f"Local CPU, about {max(1, round(seconds * CPU_WATTS))} J (estimate at {CPU_WATTS} W)"
                if device == "cpu"
                else f"Local {device.upper()} LaMa (energy not measured)"
            )
        else:
            route = "sdxl"
            context_mode = "local-crop"
            device = "remote-gpu" if remote else "cuda"
            model_id = SDXL_RESTYLE_MODEL_ID if restyling else SDXL_MODEL_ID
            label = "SDXL Image-to-Image" if restyling else "SDXL Inpaint"
            step_label = f"{RESTYLE_STEPS} scheduled steps" if restyling else f"{SDXL_STEPS} steps"
            model_used = f"{label} + LCM-LoRA ({step_label}, {'remote GPU' if remote else 'CUDA'})"
            stats = _gpu_usage(gpu_attempts)
            gpu_seconds, peak, energy = (stats[key] for key in ("gpuSeconds", "peakVramMb", "energyWh"))
            footprint = (
                ", ".join([
                    "Remote GPU",
                    f"{gpu_seconds} s" if gpu_seconds is not None else "time unavailable",
                    f"peak {peak} MB" if peak is not None else "peak memory unavailable",
                    f"{energy} Wh" if energy is not None else "energy not measured",
                ])
                if remote
                else "Local SDXL (energy not measured)"
            )

        patch_base64 = _encode_masked_patch(inpainted_rgb, crop_mask)
        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
        model_manager.cleanup_memory()
        provider_manager.record_usage(
            "local", model_id, "local", fallback_used=bool(fallback_reason or preferred_provider == "stability")
        )
        result = {
            "route": route,
            "modelUsed": model_used,
            "providerUsed": "remote-gpu" if device == "remote-gpu" else "local",
            "executionScope": "remote-gpu" if device == "remote-gpu" else "local",
            "contextMode": context_mode,
            "isGenerative": True,
            "device": device,
            "processingTimeMs": elapsed_ms,
            "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
            "maskAreaPercent": area_pct,
            "patchPngBase64": patch_base64,
            "aiFootprintEstimate": footprint,
        }
        if fallback_reason:
            result["fallbackReason"] = fallback_reason
        if task != "remove" and barely_changed(original, np.asarray(inpainted_rgb.convert("RGB")), crop_mask):
            result["barelyChanged"] = True
        if route == "sdxl" and device == "remote-gpu":
            result.update({key: stats[key] for key in ("peakVramMb", "energyWh")})
        if sdxl_size is not None:
            result.update({
                "inferenceResolution": {"width": sdxl_size[0], "height": sdxl_size[1]},
                "inferenceSteps": RESTYLE_STEPS if restyling else SDXL_STEPS,
                "modelId": model_id,
                "adapterId": SDXL_LORA_ID,
            })
            if restyling:
                result["styleStrength"] = strength
                result["styleAttempts"] = 2 if strength == 0.25 else 1
        return result

    def _inpaint_lama(
        self,
        image_rgba: Image.Image,
        prepared_mask: np.ndarray,
        crop_rgb: Image.Image,
        binary_mask: Image.Image,
        crop_box: tuple[int, int, int, int],
        mask_span: int,
        variant_index: int = 0,
    ) -> tuple[Image.Image, str]:
        # Give LaMa two extra pixels of context around the mask's antialiased edge.
        # LaMa ignores seeds, so variants hide a wider ring to change the fill. The
        # returned patch still uses the original mask as its alpha.
        lama_mask_pil = _dilate(binary_mask, 2 + 6 * variant_index)
        # One pass over the padded crop. Averaging it with a low-resolution pass
        # over the whole photo smeared the detail.
        return _run_lama_capped(model_manager.get_lama(), crop_rgb, lama_mask_pil, max_dim=1024), "local-crop"


inpainting_service = InpaintingService()
