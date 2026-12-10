import io
import os
import time
import cv2
import httpx
import numpy as np
from PIL import Image, ImageFilter
from app.services.mask_service import prepare_mask
from app.services.model_manager import model_manager
from app.services.preprocessing import compute_padded_crop_box, encode_image_png_base64
from app.services.provider_manager import provider_manager


def _run_lama_capped(
    lama: object, rgb_img: Image.Image, mask_pil: Image.Image, max_dim: int = 768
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
    """Context-aware LaMa (big-lama) inpainting combining global scene + local detail."""

    def inpaint(
        self,
        image_rgba: Image.Image,
        raw_mask: np.ndarray,
        dilation: int = 2,
        feather: int = 2,
        explicit_paid_approval: bool = False,
        preferred_provider: str = "auto",
    ) -> dict:
        t0 = time.perf_counter()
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

        # Optional Stability AI trial inpainting ONLY if Advanced Cloud mode + explicit user approval
        if preferred_provider == "stability":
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
                        patch_arr = np.array(patch_crop, dtype=np.uint8)
                        patch_arr[:, :, 3] = crop_mask
                        patch_out = Image.fromarray(patch_arr, mode="RGBA")
                        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
                        provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", credits=5)
                        return {
                            "modelUsed": "Stability AI v2beta Inpaint (5 trial credits)",
                            "providerUsed": "stability",
                            "executionScope": "cloud-trial",
                            "contextMode": "cloud-full-frame",
                            "isGenerative": True,
                            "device": "cloud",
                            "processingTimeMs": elapsed_ms,
                            "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
                            "maskAreaPercent": area_pct,
                            "patchPngBase64": encode_image_png_base64(patch_out),
                            "aiFootprintEstimate": "Cloud Stability AI (5 trial credits)",
                        }
                    provider_manager.record_usage(
                        "stability", "stable-image-inpaint-v2beta", "cloud-trial", error=f"HTTP {resp.status_code}"
                    )
                except Exception as exc:
                    provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", error=str(exc))
            else:
                provider_manager.record_usage("stability", "stable-image-inpaint-v2beta", "cloud-trial", error=reason)

        # Dilate LaMa's binary mask slightly (+2px) so it never samples anti-aliased object fringe pixels
        lama_bin = Image.fromarray(np.where(crop_mask > 10, 255, 0).astype(np.uint8), mode="L")
        lama_mask_pil = lama_bin.filter(ImageFilter.MaxFilter(size=5))

        lama = model_manager.get_lama()
        orig_w, orig_h = crop_rgb.size
        local_rgb = _run_lama_capped(lama, crop_rgb, lama_mask_pil, max_dim=768)

        # Global + Local Context Pass when crop covers < 85% of full image area
        crop_coverage = (orig_w * orig_h) / float(max(1, image_rgba.width * image_rgba.height))
        context_mode = "local-full-frame"
        if crop_coverage < 0.85 and mask_span >= 48:
            full_rgb = image_rgba.convert("RGB")
            full_mask_bin = Image.fromarray(np.where(prepared_mask > 10, 255, 0).astype(np.uint8), mode="L").filter(
                ImageFilter.MaxFilter(size=5)
            )
            global_full = _run_lama_capped(lama, full_rgb, full_mask_bin, max_dim=512)
            global_crop = global_full.crop((x0, y0, x1, y1))

            # Distance-from-boundary weight: 0 at mask edge (100% local detail), up to 0.45 deep inside hole
            bin_arr = (crop_mask > 10).astype(np.uint8)
            dist = cv2.distanceTransform(bin_arr, cv2.DIST_L2, 5)
            max_dist = max(1.0, float(np.max(dist)))
            alpha_global = np.clip((dist / max_dist) * 0.45, 0.0, 0.45)[:, :, None]

            local_arr = np.array(local_rgb, dtype=np.float32)
            global_arr = np.array(global_crop, dtype=np.float32)
            blended = np.clip(local_arr * (1.0 - alpha_global) + global_arr * alpha_global, 0, 255).astype(np.uint8)
            inpainted_rgb = Image.fromarray(blended, mode="RGB")
            context_mode = "global+local"
        else:
            inpainted_rgb = local_rgb

        # Construct non-destructive RGBA patch where alpha == prepared_mask
        # Pixels outside the mask have alpha=0 so source pixels are 100% preserved!
        patch_rgba = inpainted_rgb.convert("RGBA")
        patch_arr = np.array(patch_rgba, dtype=np.uint8)
        patch_arr[:, :, 3] = crop_mask
        patch_out = Image.fromarray(patch_arr, mode="RGBA")

        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
        model_manager.cleanup_memory()
        provider_manager.record_usage(
            "local",
            f"big-lama ({context_mode})",
            "local",
            fallback_used=(preferred_provider == "stability"),
        )

        return {
            "modelUsed": f"LaMa (big-lama on {model_manager.device.upper()}, {context_mode})",
            "providerUsed": "local",
            "executionScope": "local",
            "contextMode": context_mode,
            "isGenerative": True,
            "device": model_manager.device,
            "processingTimeMs": elapsed_ms,
            "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
            "maskAreaPercent": area_pct,
            "patchPngBase64": encode_image_png_base64(patch_out),
            "aiFootprintEstimate": f"~0.015 g CO2eq (Local {model_manager.device.upper()} LaMa)",
        }


inpainting_service = InpaintingService()
