import re

import cv2
import numpy as np


_WATERCOLOR = re.compile(r"\bwater[ -]?colou?r\b", re.IGNORECASE)


def is_watercolor(prompt: str) -> bool:
    return _WATERCOLOR.search(prompt) is not None


def render_watercolor(source: np.ndarray) -> np.ndarray:
    """Apply color washes and paper grain at the source pixel positions."""
    height, width = source.shape[:2]
    scale = min(1.0, 960 / max(width, height))
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    working = source if size == (width, height) else cv2.resize(source, size, interpolation=cv2.INTER_AREA)

    # Smooth color within surfaces while keeping the original contours as a guide.
    wash = cv2.bilateralFilter(working, 11, 36, 5)
    wash = cv2.bilateralFilter(wash, 11, 36, 5)
    wash = cv2.addWeighted(wash, 0.85, working, 0.15, 0)
    levels = np.arange(256, dtype=np.float32)
    paper_tone = np.clip(255 * (levels / 255) ** 0.9 + (255 - levels) * 0.05, 0, 255).astype(np.uint8)
    pigment = cv2.LUT(wash, paper_tone).astype(np.float32)

    gray = cv2.cvtColor(working, cv2.COLOR_RGB2GRAY).astype(np.float32)
    pigment_edges = np.clip(cv2.GaussianBlur(gray, (0, 0), 1.1) - gray, 0, 16) * 0.35
    rng = np.random.default_rng(13)
    paper = rng.normal(0, 1.55, ((size[1] + 3) // 4, (size[0] + 3) // 4)).astype(np.float32)
    texture = cv2.resize(paper, size, interpolation=cv2.INTER_CUBIC)
    texture += rng.normal(0, 1.15, (size[1], size[0])).astype(np.float32)
    painted = np.clip(pigment + (texture - pigment_edges)[:, :, None], 0, 255).astype(np.uint8)

    if size == (width, height):
        return painted
    expanded = cv2.resize(painted, (width, height), interpolation=cv2.INTER_CUBIC)
    return cv2.addWeighted(expanded, 0.8, source, 0.2, 0)
