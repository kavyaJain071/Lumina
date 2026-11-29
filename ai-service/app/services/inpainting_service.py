import time
import numpy as np
from PIL import Image, ImageFilter
from app.services.mask_service import prepare_mask
from app.services.model_manager import model_manager
from app.services.preprocessing import compute_padded_crop_box, encode_image_png_base64


class InpaintingService:
    """Real LaMa (big-lama) inpainting on cropped regions, preserving unmasked pixels."""

    def inpaint(
        self,
        image_rgba: Image.Image,
        raw_mask: np.ndarray,
        dilation: int = 2,
        feather: int = 2,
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

        # Dilate LaMa's binary mask slightly (+2px) so it never samples anti-aliased object fringe pixels
        lama_bin = Image.fromarray(np.where(crop_mask > 10, 255, 0).astype(np.uint8), mode="L")
        lama_mask_pil = lama_bin.filter(ImageFilter.MaxFilter(size=5))

        lama = model_manager.get_lama()
        inpainted_rgb = lama(crop_rgb, lama_mask_pil)

        # Ensure exact crop dimensions (SimpleLama pads internally to mod 8, verify size matches)
        if inpainted_rgb.size != crop_rgb.size:
            inpainted_rgb = inpainted_rgb.crop((0, 0, crop_rgb.width, crop_rgb.height))

        # Construct non-destructive RGBA patch where alpha == prepared_mask
        # Pixels outside the mask have alpha=0 so source pixels are 100% preserved!
        patch_rgba = inpainted_rgb.convert("RGBA")
        patch_arr = np.array(patch_rgba, dtype=np.uint8)
        patch_arr[:, :, 3] = crop_mask
        patch_out = Image.fromarray(patch_arr, mode="RGBA")

        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
        model_manager.cleanup_memory()

        return {
            "modelUsed": f"LaMa (big-lama on {model_manager.device.upper()})",
            "isGenerative": True,
            "device": model_manager.device,
            "processingTimeMs": elapsed_ms,
            "region": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
            "maskAreaPercent": area_pct,
            "patchPngBase64": encode_image_png_base64(patch_out),
            "aiFootprintEstimate": f"~0.015 g CO2eq (Local {model_manager.device.upper()} LaMa)",
        }


inpainting_service = InpaintingService()
