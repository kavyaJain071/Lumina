import base64
import hashlib
import io
import numpy as np
from PIL import Image, UnidentifiedImageError
from app.config import MAX_IMAGE_DIM


def decode_base64_image(b64: str) -> Image.Image:
    raw = b64.split(",", 1)[1] if "," in b64 else b64
    data = base64.b64decode(raw)
    with Image.open(io.BytesIO(data)) as img:
        if img.width > MAX_IMAGE_DIM or img.height > MAX_IMAGE_DIM:
            raise ValueError(f"Image dimensions {img.width}x{img.height} exceed max {MAX_IMAGE_DIM}px")
        return img.convert("RGBA")


def decode_base64_mask(b64: str, expected_w: int, expected_h: int) -> np.ndarray:
    raw = b64.split(",", 1)[1] if "," in b64 else b64
    data = base64.b64decode(raw)
    # Support either PNG image or raw byte buffer
    try:
        m_img = Image.open(io.BytesIO(data))
    except UnidentifiedImageError:
        arr = np.frombuffer(data, dtype=np.uint8)
        if arr.size != expected_w * expected_h:
            raise ValueError(f"Raw mask byte length {arr.size} does not match {expected_w * expected_h}")
        return arr.reshape((expected_h, expected_w))
    with m_img:
        if m_img.size != (expected_w, expected_h):
            raise ValueError(f"Mask size {m_img.size} does not match image {(expected_w, expected_h)}")
        return np.array(m_img.convert("L"), dtype=np.uint8)


def encode_image_png_base64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def encode_mask_png_base64(mask: np.ndarray) -> str:
    buf = io.BytesIO()
    Image.fromarray(mask.astype(np.uint8), mode="L").save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def hash_image(img: Image.Image) -> str:
    digest = hashlib.sha256(f"{img.mode}:{img.width}x{img.height}:".encode("ascii"))
    digest.update(img.tobytes())
    return digest.hexdigest()


def compute_padded_crop_box(
    mask: np.ndarray, img_w: int, img_h: int, pad: int = 48
) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask > 10)
    if ys.size == 0 or xs.size == 0:
        raise ValueError("Mask is empty")
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(img_w, int(xs.max()) + 1 + pad)
    y1 = min(img_h, int(ys.max()) + 1 + pad)
    return x0, y0, x1, y1
