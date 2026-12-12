"""Makes a filled hole match its surroundings in color and grain."""
import cv2
import numpy as np

MAX_COLOR_SHIFT = 12.0
MAX_GRAIN = 8.0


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
