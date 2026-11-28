import numpy as np
from PIL import Image, ImageFilter


def prepare_mask(
    mask: np.ndarray, dilation: int = 0, feather: int = 0
) -> tuple[np.ndarray, float]:
    """Applies dilation/erosion and feathering to a uint8 (H, W) mask."""
    pil_mask = Image.fromarray(mask.astype(np.uint8), mode="L")

    if dilation > 0:
        size = dilation * 2 + 1
        pil_mask = pil_mask.filter(ImageFilter.MaxFilter(size=size))
    elif dilation < 0:
        size = abs(dilation) * 2 + 1
        pil_mask = pil_mask.filter(ImageFilter.MinFilter(size=size))

    if feather > 0:
        pil_mask = pil_mask.filter(ImageFilter.GaussianBlur(radius=float(feather)))

    out = np.array(pil_mask, dtype=np.uint8)
    area_pct = round(float(np.count_nonzero(out > 10)) / max(1, out.size) * 100.0, 2)
    return out, area_pct
