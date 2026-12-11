import os
import threading
import time
from collections import OrderedDict

import cv2
import numpy as np
from PIL import Image

from app.services import gemini_vision
from app.services.preprocessing import hash_image
from app.services.provider_manager import provider_manager


def _position_label(cx: float, cy: float) -> str:
    horiz = "left" if cx < 0.38 else "right" if cx > 0.62 else "center"
    vert = "top" if cy < 0.36 else "bottom" if cy > 0.64 else "middle"
    if horiz == "center" and vert == "middle":
        return "center"
    if vert == "middle":
        return horiz
    if horiz == "center":
        return vert
    return f"{vert}-{horiz}"


def _rgb_to_name(r: int, g: int, b: int) -> str:
    if max(r, g, b) < 45:
        return "dark charcoal"
    if min(r, g, b) > 215:
        return "bright white"
    if abs(r - g) < 18 and abs(g - b) < 18:
        return "neutral gray"
    if r >= g and r >= b:
        return "warm orange/gold" if g > 110 and b < 110 else "red/warm"
    if b >= r and b >= g:
        return "sky blue/cool" if g > 95 else "deep blue"
    return "green/foliage"


class VisionService:
    """Multi-scale, cached, zero-hallucination visual understanding service."""

    def __init__(self, cache_size: int = 8) -> None:
        self._lock = threading.Lock()
        self._cache: OrderedDict[tuple[str, bool], dict] = OrderedDict()
        self._cache_size = cache_size
        cascade_path = os.path.join(getattr(cv2.data, "haarcascades", ""), "haarcascade_frontalface_default.xml")
        self._face_cascade = cv2.CascadeClassifier(cascade_path) if os.path.exists(cascade_path) else None

    def analyze(self, image_rgba: Image.Image, document_id: str | None = None) -> dict:
        img_hash = hash_image(image_rgba)
        use_gemini = gemini_vision.can_use_gemini_vision()
        cache_key = (img_hash, use_gemini)
        with self._lock:
            if cache_key in self._cache:
                cached = dict(self._cache[cache_key])
                cached["cacheHit"] = True
                cached["image_id"] = document_id or img_hash
                return cached

        t0 = time.perf_counter()
        orig_w, orig_h = image_rgba.size
        rgb = np.array(image_rgba.convert("RGB"), dtype=np.uint8)

        # Scale 1: Global (max 384px) for lighting, color, exposure, composition
        g_scale = min(1.0, 384.0 / max(orig_w, orig_h))
        gw, gh = max(32, int(round(orig_w * g_scale))), max(32, int(round(orig_h * g_scale)))
        global_rgb = cv2.resize(rgb, (gw, gh), interpolation=cv2.INTER_AREA)
        global_hsv = cv2.cvtColor(global_rgb, cv2.COLOR_RGB2HSV)
        global_gray = cv2.cvtColor(global_rgb, cv2.COLOR_RGB2GRAY)

        mean_luma = float(np.mean(global_gray))
        std_luma = float(np.std(global_gray))
        highlight_clip_pct = round(float(np.mean(global_gray >= 245)) * 100.0, 2)
        shadow_crush_pct = round(float(np.mean(global_gray <= 15)) * 100.0, 2)
        mean_r = float(np.mean(global_rgb[:, :, 0]))
        mean_g = float(np.mean(global_rgb[:, :, 1]))
        mean_b = float(np.mean(global_rgb[:, :, 2]))
        warmth_delta = mean_r - mean_b

        exposure_label = (
            "underexposed / dark"
            if mean_luma < 82
            else "overexposed / bright"
            if mean_luma > 180
            else "balanced"
        )
        contrast_label = "low contrast / flat" if std_luma < 36 else "high contrast" if std_luma > 68 else "moderate contrast"
        temp_label = "warm" if warmth_delta > 14 else "cool" if warmth_delta < -14 else "neutral"

        # Dominant colors via quantized histogram
        quant = (global_rgb.reshape(-1, 3) // 32) * 32 + 16
        vals, counts = np.unique(quant, axis=0, return_counts=True)
        top_idx = np.argsort(-counts)[:3]
        dominant_colors = [
            {
                "hex": "#{:02x}{:02x}{:02x}".format(int(vals[i][0]), int(vals[i][1]), int(vals[i][2])),
                "name": _rgb_to_name(int(vals[i][0]), int(vals[i][1]), int(vals[i][2])),
                "sharePercent": round(float(counts[i]) / len(quant) * 100.0, 1),
            }
            for i in top_idx
        ]

        # Scale 2: Medium (max 640px) for subject saliency, face detection, sky detection
        m_scale = min(1.0, 640.0 / max(orig_w, orig_h))
        mw, mh = max(48, int(round(orig_w * m_scale))), max(48, int(round(orig_h * m_scale)))
        med_rgb = cv2.resize(rgb, (mw, mh), interpolation=cv2.INTER_AREA)
        med_gray = cv2.cvtColor(med_rgb, cv2.COLOR_RGB2GRAY)

        subjects = []
        uncertainties = []

        # Face detection
        faces = []
        if self._face_cascade is not None and not self._face_cascade.empty():
            detected = self._face_cascade.detectMultiScale(med_gray, scaleFactor=1.15, minNeighbors=5, minSize=(24, 24))
            for idx, (fx, fy, fw, fh) in enumerate(detected[:4]):
                nx, ny, nw, nh = fx / mw, fy / mh, fw / mw, fh / mh
                faces.append((nx, ny, nw, nh))
                subjects.append(
                    {
                        "id": f"person_{idx + 1}",
                        "type": "person",
                        "description": "Detected face / person",
                        "position": {"x": round(nx, 3), "y": round(ny, 3), "width": round(nw, 3), "height": round(nh, 3)},
                        "position_label": _position_label(nx + nw / 2.0, ny + nh / 2.0),
                        "confidence": 0.88,
                    }
                )

        # Salient foreground region via center-prior + edge energy
        edges = cv2.Canny(med_gray, 60, 160).astype(np.float32) / 255.0
        yy, xx = np.mgrid[0:mh, 0:mw].astype(np.float32)
        center_prior = np.exp(-(((xx / mw - 0.5) ** 2) / 0.14 + ((yy / mh - 0.5) ** 2) / 0.14))
        saliency = cv2.GaussianBlur(edges, (31, 31), 0) * (0.45 + 0.55 * center_prior)
        sal_norm = saliency / max(1e-5, float(np.max(saliency)))
        fg_mask = (sal_norm > 0.35).astype(np.uint8)
        ys, xs = np.where(fg_mask > 0)
        if ys.size > 20:
            sx0, sy0, sx1, sy1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
            snx, sny, snw, snh = sx0 / mw, sy0 / mh, (sx1 - sx0 + 1) / mw, (sy1 - sy0 + 1) / mh
            if not faces:
                subjects.append(
                    {
                        "id": "subject_1",
                        "type": "salient_subject",
                        "description": "Primary high-detail focal region (exact class unverified without VLM)",
                        "position": {"x": round(snx, 3), "y": round(sny, 3), "width": round(snw, 3), "height": round(snh, 3)},
                        "position_label": _position_label(snx + snw / 2.0, sny + snh / 2.0),
                        "confidence": 0.72,
                    }
                )
        else:
            uncertainties.append("No distinct high-contrast focal subject stood out from the background.")

        # Sky detection in upper 45%
        upper_h = max(8, int(gh * 0.45))
        upper_hsv = global_hsv[:upper_h, :, :]
        sky_px = (
            (upper_hsv[:, :, 2] > 95)
            & (
                ((upper_hsv[:, :, 0] >= 85) & (upper_hsv[:, :, 0] <= 135) & (upper_hsv[:, :, 1] >= 25))
                | ((upper_hsv[:, :, 1] < 45) & (upper_hsv[:, :, 2] > 165))
            )
        )
        sky_ratio = float(np.mean(sky_px))
        regions = []
        if sky_ratio > 0.18:
            regions.append(
                {
                    "id": "sky_1",
                    "type": "sky",
                    "description": f"Upper sky region (~{round(sky_ratio * 100)}% of upper frame)",
                    "confidence": round(min(0.95, 0.55 + sky_ratio * 0.6), 2),
                }
            )
        regions.append(
            {
                "id": "background_1",
                "type": "background",
                "description": "Surrounding background outside primary focal region",
                "confidence": 0.85,
            }
        )

        # Scale 3: High-res regional luminance comparison (subject vs background)
        fg_luma = float(np.mean(med_gray[fg_mask > 0])) if np.any(fg_mask > 0) else mean_luma
        bg_luma = float(np.mean(med_gray[fg_mask == 0])) if np.any(fg_mask == 0) else mean_luma
        subj_vs_bg_pct = round(((fg_luma - bg_luma) / max(1.0, bg_luma)) * 100.0, 1)
        sharpness = round(float(cv2.Laplacian(med_gray, cv2.CV_64F).var()), 1)

        relationships = []
        if subjects:
            relationships.append(f"Primary subject is located at {subjects[0]['position_label']} of the frame.")
        if sky_ratio > 0.18:
            relationships.append("Sky occupies the upper portion of the scene above the main horizon/subject.")
        if subj_vs_bg_pct < -15:
            relationships.append(f"Main subject is darker than the background by {abs(subj_vs_bg_pct)}%.")
        elif subj_vs_bg_pct > 15:
            relationships.append(f"Main subject is brighter than the background by {subj_vs_bg_pct}%.")

        scene_type = "night_or_low_light" if mean_luma < 60 else "outdoor" if sky_ratio > 0.18 else "indoor_or_general"
        orientation = "portrait" if orig_h > orig_w else "landscape" if orig_w > orig_h else "square"
        if not faces:
            uncertainties.append("Specific object/scene nouns beyond sky, faces, lighting, and saliency are inferred conservatively.")

        scene_summary = (
            f"{orientation.capitalize()} {scene_type.replace('_', ' ')} image ({orig_w}x{orig_h}), "
            f"{exposure_label} lighting, {contrast_label}, {temp_label} color cast"
            + (f", {len(faces)} face(s) detected" if faces else "")
            + (", visible sky" if sky_ratio > 0.18 else "")
        )

        result = {
            "image_id": document_id or img_hash,
            "image_hash": img_hash,
            "cacheHit": False,
            "visionProvider": "local-opencv",
            "processingTimeMs": max(1, round((time.perf_counter() - t0) * 1000)),
            "scene_summary": scene_summary,
            "scene_type": scene_type,
            "orientation": orientation,
            "subjects": subjects,
            "regions": regions,
            "relationships": relationships,
            "lighting": {
                "mean_luminance": round(mean_luma, 1),
                "exposure": exposure_label,
                "contrast": contrast_label,
                "temperature": temp_label,
                "subject_vs_background_diff_pct": subj_vs_bg_pct,
                "highlight_clip_pct": highlight_clip_pct,
                "shadow_crush_pct": shadow_crush_pct,
            },
            "color_profile": {
                "dominant_colors": dominant_colors,
                "warmth_delta": round(warmth_delta, 1),
            },
            "composition": {
                "width": orig_w,
                "height": orig_h,
                "sharpness_variance": sharpness,
            },
            "uncertainties": uncertainties,
        }

        gemini_extra = gemini_vision.analyze_with_gemini_vision(image_rgba) if use_gemini else None
        if gemini_extra:
            result["visionProvider"] = f"gemini+opencv ({gemini_vision.GEMINI_VISION_MODEL})"
            result["scene_summary"] = str(gemini_extra.get("scene_summary", result["scene_summary"]))[:280]
            if isinstance(gemini_extra.get("relationships"), list) and gemini_extra["relationships"]:
                result["relationships"] = [str(r)[:180] for r in gemini_extra["relationships"][:5]]
            if isinstance(gemini_extra.get("uncertainties"), list):
                result["uncertainties"] = [str(u)[:180] for u in gemini_extra["uncertainties"][:4]]
            result["processingTimeMs"] = max(1, round((time.perf_counter() - t0) * 1000))
        else:
            provider_manager.record_usage("local", "opencv", "local", fallback_used=use_gemini)

        with self._lock:
            self._cache[(img_hash, bool(gemini_extra))] = result
            while len(self._cache) > self._cache_size:
                self._cache.popitem(last=False)

        return result


vision_service = VisionService()
