"""Finds things in a photo from words: Grounding DINO gives boxes, SAM turns boxes into masks."""

import re
import time

import cv2
import numpy as np
import torch
from PIL import Image
from torchvision.ops import box_iou, nms

from app.config import GROUNDING_MODEL_ID, SAM_MODEL_ID
from app.services.model_manager import model_manager
from app.services.preprocessing import encode_mask_png_base64
from app.services.segmentation_service import segmentation_service

BOX_THRESHOLD = 0.3
TEXT_THRESHOLD = 0.25
MAX_INSTANCES = 8

# Grounding DINO needs concrete nouns, so "the subject" becomes a list of likely ones.
SUBJECT_PROMPT = (
    "person. animal. dog. cat. bird. car. vehicle. product. bottle. shoe. bag. food. flower. statue. building. boat."
)


def normalize_query(query: str) -> str:
    """Grounding DINO expects lowercase phrases that each end in a period."""
    text = re.sub(r"[^a-z0-9 .'\-]+", " ", query.lower())
    phrases = [re.sub(r"\s+", " ", part).strip() for part in text.split(".")]
    phrases = [phrase for phrase in phrases if phrase]
    return ". ".join(phrases) + "." if phrases else ""


def _contained_fraction(inner: torch.Tensor, outer: torch.Tensor) -> float:
    left, top = torch.maximum(inner[:2], outer[:2])
    right, bottom = torch.minimum(inner[2:], outer[2:])
    overlap = max(0.0, float(right - left)) * max(0.0, float(bottom - top))
    area = float((inner[2] - inner[0]) * (inner[3] - inner[1]))
    return overlap / area if area > 0 else 0.0


def select_boxes(boxes: torch.Tensor, scores: torch.Tensor, limit: int) -> list[int]:
    """Drops duplicates and boxes drawn around a whole group of separate detections."""
    if len(boxes) == 0:
        return []
    kept = [int(i) for i in nms(boxes, scores, 0.6)]
    groups = {
        i
        for i in kept
        if sum(1 for j in kept if j != i and _contained_fraction(boxes[j], boxes[i]) > 0.85) >= 2
        and any(scores[j] > scores[i] for j in kept if j != i and _contained_fraction(boxes[j], boxes[i]) > 0.85)
    }
    return [i for i in kept if i not in groups][:limit]


def refine_mask_edges(image_rgb: Image.Image, mask: np.ndarray) -> np.ndarray:
    """Softens a hard SAM mask so its edge follows the photo (guided filter).

    Only a narrow band around the edge changes. Everything else stays exactly 0 or 255,
    so pixels outside the region are still untouched by an edit.
    """
    height, width = mask.shape
    radius = max(2, round(max(height, width) / 350))
    guide = np.asarray(image_rgb.convert("L"), dtype=np.float32) / 255.0
    source = (mask > 127).astype(np.float32)
    size = (2 * radius + 1, 2 * radius + 1)

    mean_guide = cv2.blur(guide, size)
    mean_source = cv2.blur(source, size)
    covariance = cv2.blur(guide * source, size) - mean_guide * mean_source
    variance = cv2.blur(guide * guide, size) - mean_guide * mean_guide
    slope = covariance / (variance + 1e-3)
    offset = mean_source - slope * mean_guide
    soft = cv2.blur(slope, size) * guide + cv2.blur(offset, size)

    soft = np.clip((soft - 0.1) / 0.8, 0.0, 1.0)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, size)
    binary = source.astype(np.uint8)
    band = cv2.dilate(binary, kernel) != cv2.erode(binary, kernel)
    return np.where(band, np.round(soft * 255.0), source * 255.0).astype(np.uint8)


class GroundingService:
    def detect(self, image_rgb: Image.Image, prompt: str) -> tuple[torch.Tensor, torch.Tensor, list[str]]:
        model, processor = model_manager.get_grounding()
        inputs = processor(images=image_rgb, text=prompt, return_tensors="pt").to(model_manager.device)
        with torch.no_grad():
            outputs = model(**inputs)
        found = processor.post_process_grounded_object_detection(
            outputs,
            inputs.input_ids,
            box_threshold=BOX_THRESHOLD,
            text_threshold=TEXT_THRESHOLD,
            target_sizes=[(image_rgb.height, image_rgb.width)],
        )[0]
        boxes = found["boxes"].cpu()
        if len(boxes):
            boxes[:, 0::2] = boxes[:, 0::2].clamp(0, image_rgb.width)
            boxes[:, 1::2] = boxes[:, 1::2].clamp(0, image_rgb.height)
        return boxes, found["scores"].cpu(), list(found["labels"])

    def has_match(self, image_rgba: Image.Image, query: str, box: list[float]) -> bool:
        """Whether the described thing is still visible at `box` (checks a removal)."""
        boxes, scores, _ = self.detect(image_rgba.convert("RGB"), normalize_query(query))
        if len(boxes) == 0:
            return False
        overlaps = box_iou(boxes, torch.tensor([box], dtype=torch.float32))[:, 0]
        return bool(((overlaps > 0.4) & (scores > 0.35)).any())

    def locate(self, image_rgba: Image.Image, query: str, limit: int = MAX_INSTANCES) -> dict:
        started = time.perf_counter()
        is_subject = query.strip().lower() in ("subject", "main subject")
        prompt = SUBJECT_PROMPT if is_subject else normalize_query(query)
        if not prompt:
            raise ValueError("Describe what to look for")

        image = image_rgba.convert("RGB")
        boxes, scores, labels = self.detect(image, prompt)
        if is_subject and len(boxes) == 0:
            boxes, scores, labels = self.detect(image, "object.")

        chosen = select_boxes(boxes, scores, limit)
        if is_subject:
            chosen = self._most_prominent(boxes, scores, labels, chosen, image.size)

        instances = []
        for index in chosen:
            x0, y0, x1, y1 = (float(v) for v in boxes[index])
            if x1 - x0 < 2 or y1 - y0 < 2:
                continue
            mask = segmentation_service.mask_from_box(image, [x0, y0, x1, y1])
            mask = refine_mask_edges(image, mask)
            if not mask.any():
                continue
            instances.append(
                {
                    "label": labels[index] or query,
                    "confidence": round(float(scores[index]), 4),
                    "box": {
                        "x": round(x0 / image.width, 4),
                        "y": round(y0 / image.height, 4),
                        "width": round((x1 - x0) / image.width, 4),
                        "height": round((y1 - y0) / image.height, 4),
                    },
                    "areaPercent": round(float(np.count_nonzero(mask > 127)) / mask.size * 100, 2),
                    "maskBase64": encode_mask_png_base64(mask),
                }
            )

        return {
            "query": query,
            "modelUsed": f"{GROUNDING_MODEL_ID} + {SAM_MODEL_ID}",
            "device": model_manager.device,
            "processingTimeMs": max(1, round((time.perf_counter() - started) * 1000)),
            "instances": instances,
        }

    @staticmethod
    def _most_prominent(
        boxes: torch.Tensor, scores: torch.Tensor, labels: list[str], chosen: list[int], size: tuple[int, int]
    ) -> list[int]:
        """The largest, most central detection, plus equals of the same kind (a couple, a group)."""
        width, height = size

        def prominence(index: int) -> float:
            x0, y0, x1, y1 = (float(v) for v in boxes[index])
            area = (x1 - x0) * (y1 - y0) / (width * height)
            off_center = abs((x0 + x1) / 2 / width - 0.5) + abs((y0 + y1) / 2 / height - 0.5)
            return float(scores[index]) * area**0.5 * (1 - 0.5 * min(1.0, off_center))

        if not chosen:
            return []
        ranked = sorted(chosen, key=prominence, reverse=True)
        best = ranked[0]
        return [i for i in ranked if i == best or (labels[i] == labels[best] and prominence(i) > 0.6 * prominence(best))]


grounding_service = GroundingService()
