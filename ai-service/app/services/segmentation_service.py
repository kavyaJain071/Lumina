from collections import OrderedDict
import time
from threading import Lock
import cv2
import numpy as np
import torch
from PIL import Image
from app.config import EMBEDDING_CACHE_SIZE, SAM_MODEL_ID
from app.services.model_manager import model_manager
from app.services.preprocessing import encode_mask_png_base64, hash_image


def _corner_fill(mask: np.ndarray, box: list[float]) -> float:
    """How much of the four corners of `box` the mask covers, from 0 to 1."""
    x0, y0, x1, y1 = (int(round(v)) for v in box)
    width, height = max(1, (x1 - x0) // 7), max(1, (y1 - y0) // 7)
    corners = [
        mask[top : top + height, left : left + width]
        for top in (y0, max(y0, y1 - height))
        for left in (x0, max(x0, x1 - width))
    ]
    return float(np.mean([corner.mean() if corner.size else 0.0 for corner in corners]))


def choose_box_mask(masks: list[np.ndarray], scores: np.ndarray, box: list[float]) -> int:
    """Picks the candidate that is the object in `box` rather than what is behind it.

    A detection box fits its object tightly, so an object rarely fills the corners of
    the box while the wall or window behind a thin object does.
    """
    values = [float(score) - 0.3 * _corner_fill(mask, box) for mask, score in zip(masks, scores)]
    return int(np.argmax([value if mask.any() else -np.inf for value, mask in zip(values, masks)]))


def remove_specks(mask: np.ndarray) -> np.ndarray:
    """Drops stray islands and fills pinholes in a 0/255 mask."""
    count, labels, stats, _ = cv2.connectedComponentsWithStats((mask > 0).astype(np.uint8), connectivity=8)
    if count <= 1:
        return mask
    areas = stats[1:, cv2.CC_STAT_AREA]
    kept = 1 + np.flatnonzero(areas >= max(4, 0.03 * areas.max()))
    result = np.isin(labels, kept).astype(np.uint8)

    holes, hole_labels, hole_stats, _ = cv2.connectedComponentsWithStats(1 - result, connectivity=4)
    pinhole = max(4, 0.005 * result.sum())
    for hole in range(1, holes):
        if hole_stats[hole, cv2.CC_STAT_AREA] <= pinhole:
            result[hole_labels == hole] = 1
    return result * 255


class SegmentationService:
    """Real SAM (Segment Anything) object segmentation with cached image embeddings."""

    def __init__(self) -> None:
        self._embedding_cache: OrderedDict[str, torch.Tensor] = OrderedDict()
        self._cache_lock = Lock()

    def _get_embeddings(self, img_rgb: Image.Image, cache_key: str) -> tuple[torch.Tensor, dict]:
        sam_model, processor = model_manager.get_sam()
        inputs = processor(images=img_rgb, return_tensors="pt")
        original_sizes = inputs["original_sizes"]
        reshaped_input_sizes = inputs["reshaped_input_sizes"]

        with self._cache_lock:
            cached = self._embedding_cache.get(cache_key)
            if cached is not None:
                self._embedding_cache.move_to_end(cache_key)
        if cached is not None:
            return cached, {
                "original_sizes": original_sizes,
                "reshaped_input_sizes": reshaped_input_sizes,
                "cacheHit": True,
            }

        pixel_values = inputs["pixel_values"].to(model_manager.device)
        with torch.no_grad():
            image_embeddings = sam_model.get_image_embeddings(pixel_values)

        with self._cache_lock:
            self._embedding_cache[cache_key] = image_embeddings
            if len(self._embedding_cache) > EMBEDDING_CACHE_SIZE:
                self._embedding_cache.popitem(last=False)

        return image_embeddings, {
            "original_sizes": original_sizes,
            "reshaped_input_sizes": reshaped_input_sizes,
            "cacheHit": False,
        }

    def mask_from_box(self, img_rgb: Image.Image, box: list[float]) -> np.ndarray:
        """Best single mask for the object inside `box`, as a uint8 (H, W) array of 0 and 255."""
        sam_model, processor = model_manager.get_sam()
        image_embeddings, meta = self._get_embeddings(img_rgb, hash_image(img_rgb))
        boxes = processor(images=img_rgb, input_boxes=[[box]], return_tensors="pt")["input_boxes"]
        with torch.no_grad():
            outputs = sam_model(
                image_embeddings=image_embeddings,
                input_boxes=boxes.to(model_manager.device),
                multimask_output=True,
            )
        masks = processor.image_processor.post_process_masks(
            outputs.pred_masks.cpu(), meta["original_sizes"], meta["reshaped_input_sizes"]
        )[0][0]
        candidates = [mask.numpy() > 0 for mask in masks]
        best = choose_box_mask(candidates, outputs.iou_scores.cpu().numpy()[0][0], box)
        return remove_specks(candidates[best].astype(np.uint8) * 255)

    def segment(
        self,
        image_rgba: Image.Image,
        points: list[list[float]] | None = None,
        labels: list[int] | None = None,
        box: list[float] | None = None,
        multimask_output: bool = True,
    ) -> dict:
        t0 = time.perf_counter()
        img_rgb = image_rgba.convert("RGB")
        cache_key = hash_image(img_rgb)

        sam_model, processor = model_manager.get_sam()
        image_embeddings, meta = self._get_embeddings(img_rgb, cache_key)

        input_points = [points] if points else None
        input_labels = [labels] if labels else None
        input_boxes = [[box]] if box else None

        prompt_inputs = processor(
            images=img_rgb,
            input_points=input_points,
            input_labels=input_labels,
            input_boxes=input_boxes,
            return_tensors="pt",
        )

        kwargs = {
            "image_embeddings": image_embeddings,
            "multimask_output": multimask_output,
        }
        if "input_points" in prompt_inputs:
            kwargs["input_points"] = prompt_inputs["input_points"].to(model_manager.device)
        if "input_labels" in prompt_inputs:
            kwargs["input_labels"] = prompt_inputs["input_labels"].to(model_manager.device)
        if "input_boxes" in prompt_inputs:
            kwargs["input_boxes"] = prompt_inputs["input_boxes"].to(model_manager.device)

        with torch.no_grad():
            outputs = sam_model(**kwargs)

        masks = processor.image_processor.post_process_masks(
            outputs.pred_masks.cpu(),
            meta["original_sizes"],
            meta["reshaped_input_sizes"],
        )[0][0]  # shape: (num_masks, H, W)

        scores = outputs.iou_scores.cpu().numpy()[0][0]  # shape: (num_masks,)
        order = np.argsort(-scores)

        candidates = []
        for idx in order:
            m_bool = masks[int(idx)].numpy() > 0.0
            m_u8 = (m_bool.astype(np.uint8)) * 255
            ys, xs = np.where(m_u8 > 0)
            bounds = (
                {
                    "x": int(xs.min()),
                    "y": int(ys.min()),
                    "width": int(xs.max() - xs.min() + 1),
                    "height": int(ys.max() - ys.min() + 1),
                }
                if ys.size > 0
                else {"x": 0, "y": 0, "width": 0, "height": 0}
            )
            candidates.append(
                {
                    "maskBase64": encode_mask_png_base64(m_u8),
                    "confidence": round(float(scores[int(idx)]), 4),
                    "bounds": bounds,
                }
            )

        elapsed_ms = max(1, round((time.perf_counter() - t0) * 1000))
        return {
            "modelUsed": SAM_MODEL_ID,
            "device": model_manager.device,
            "cacheHit": meta["cacheHit"],
            "processingTimeMs": elapsed_ms,
            "candidates": candidates,
        }


segmentation_service = SegmentationService()
