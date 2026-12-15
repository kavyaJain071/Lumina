"""Prepares holes for the fill models and checks what comes back."""
import cv2
import numpy as np

MAX_COLOR_SHIFT = 12.0
MAX_GRAIN = 8.0
GENERATION_SIDE = 1024


def _ring(hole: np.ndarray) -> np.ndarray:
    """Untouched pixels just outside the hole."""
    radius = int(np.clip(np.sqrt(np.count_nonzero(hole)) * 0.15, 6, 40))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius * 2 + 1, radius * 2 + 1))
    return (cv2.dilate(hole.astype(np.uint8), kernel) > 0) & ~hole


def _grain(image: np.ndarray, where: np.ndarray) -> float:
    """Noise level. The median ignores the few large differences that real edges make."""
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY).astype(np.float32)
    detail = gray - cv2.GaussianBlur(gray, (0, 0), 1.0)
    return float(1.4826 * np.median(np.abs(detail[where])))


def match_surroundings(original: np.ndarray, filled: np.ndarray, mask: np.ndarray, seed: int = 0) -> np.ndarray:
    """
    `original` and `filled` are (H, W, 3) uint8; `mask` marks the hole. Only pixels
    inside the hole are changed.
    """
    hole = mask > 10
    if not hole.any():
        return filled
    ring = _ring(hole)
    if np.count_nonzero(ring) < 32:
        return filled

    # Compare both images where they should agree: the fill model also rebuilds the ring.
    shift = np.median(original[ring].astype(np.float32), axis=0) - np.median(filled[ring].astype(np.float32), axis=0)
    out = filled.astype(np.float32)
    out[hole] += np.clip(shift, -MAX_COLOR_SHIFT, MAX_COLOR_SHIFT)

    missing = _grain(original, ring) ** 2 - _grain(filled, hole) ** 2
    if missing > 1.0:
        sigma = min(MAX_GRAIN, float(np.sqrt(missing)))
        noise = np.random.default_rng(seed).normal(0.0, sigma, size=mask.shape).astype(np.float32)
        out[hole] += noise[hole][:, None]

    return np.clip(out, 0, 255).astype(np.uint8)


def enlarge_for_generation(rgb: np.ndarray, mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """SDXL draws best near 1024 px. Returns the resized image and a 0/255 mask of the same size."""
    height, width = mask.shape
    scale = GENERATION_SIDE / max(width, height)
    size = (max(64, round(width * scale / 8) * 8), max(64, round(height * scale / 8) * 8))
    image = cv2.resize(rgb, size, interpolation=cv2.INTER_LANCZOS4)
    hole = cv2.resize(np.where(mask > 10, 255, 0).astype(np.uint8), size, interpolation=cv2.INTER_NEAREST)
    return image, hole


def _continue_surroundings(image: np.ndarray, hole: np.ndarray) -> np.ndarray:
    height, width = hole.shape
    scale = min(1.0, 256 / max(width, height))
    small_size = (max(1, round(width * scale)), max(1, round(height * scale)))
    small = cv2.resize(image, small_size, interpolation=cv2.INTER_AREA)
    # Keep thin mask features when downsampling so their original pixels cannot seed the fill.
    small_hole = cv2.resize(hole.astype(np.float32), small_size, interpolation=cv2.INTER_AREA)
    small_hole = (small_hole > 0).astype(np.uint8) * 255
    if small_hole.all():
        return np.full_like(image, 128)
    filled = cv2.inpaint(small, small_hole, 5, cv2.INPAINT_TELEA)
    return cv2.resize(filled, (width, height), interpolation=cv2.INTER_CUBIC)


def prepare_removal(rgb: np.ndarray, hole: np.ndarray) -> np.ndarray:
    """Remove the old object's pixels from SDXL's starting image."""
    image = rgb.copy()
    inside = hole > 0
    image[inside] = _continue_surroundings(rgb, hole)[inside]
    return image


def prepare_new_object(rgb: np.ndarray, mask: np.ndarray, seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """
    Input for drawing a new object. SDXL keeps much of what it is handed, so the
    original pixels come back and no object appears. The hole is refilled from its
    surroundings plus noise, and the crop enlarged so a small object gets enough
    pixels.
    """
    image, hole = enlarge_for_generation(rgb, mask)
    size = (hole.shape[1], hole.shape[0])

    base = _continue_surroundings(image, hole).astype(np.float32)

    rng = np.random.default_rng(seed)
    coarse = rng.normal(0.0, 1.0, (size[1] // 8 + 2, size[0] // 8 + 2, 3)).astype(np.float32)
    noisy = base + cv2.resize(coarse, size, interpolation=cv2.INTER_CUBIC) * 55.0
    image[hole > 0] = np.clip(noisy, 0, 255).astype(np.uint8)[hole > 0]
    return image, hole


def barely_changed(original: np.ndarray, result: np.ndarray, mask: np.ndarray) -> bool:
    """True when under 1% of the area differs visibly, so nothing new was likely drawn."""
    hole = mask > 10
    if not hole.any():
        return False
    difference = np.abs(
        cv2.GaussianBlur(original.astype(np.float32), (0, 0), 2.0)
        - cv2.GaussianBlur(result.astype(np.float32), (0, 0), 2.0)
    ).max(axis=2)
    return float(np.mean(difference[hole] > 30.0)) < 0.01


def preserves_style_structure(original: np.ndarray, result: np.ndarray, mask: np.ndarray) -> bool:
    """Compare prominent edges with a small tolerance for softer paint boundaries."""
    height, width = mask.shape
    scale = min(1.0, 384 / max(width, height))
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    area = cv2.resize(mask, size, interpolation=cv2.INTER_NEAREST) > 10

    def edges(image: np.ndarray) -> np.ndarray:
        gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
        gray = cv2.resize(gray, size, interpolation=cv2.INTER_AREA)
        return (cv2.Canny(cv2.GaussianBlur(gray, (5, 5), 1.0), 35, 90) > 0) & area

    before, after = edges(original), edges(result)
    before_count, after_count = np.count_nonzero(before), np.count_nonzero(after)
    if before_count < 16:
        return after_count <= max(16, 0.035 * np.count_nonzero(area))
    tolerance = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    near_before = cv2.dilate(before.astype(np.uint8), tolerance) > 0
    near_after = cv2.dilate(after.astype(np.uint8), tolerance) > 0
    matched = np.count_nonzero(before & near_after) + np.count_nonzero(after & near_before)
    return matched / (before_count + after_count) >= 0.70


def is_hard_fill(original: np.ndarray, mask: np.ndarray) -> bool:
    """Large holes and busy surroundings are where the small fill model smears."""
    hole = mask > 10
    if np.count_nonzero(hole) > 96 * 96:
        return True
    ring = _ring(hole)
    if np.count_nonzero(ring) < 32:
        return False
    gray = cv2.cvtColor(original, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gradient = np.hypot(cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1))
    return float(np.median(gradient[ring])) > 40.0
