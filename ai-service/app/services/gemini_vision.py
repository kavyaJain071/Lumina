import base64
import io
import json
import os
import re
from typing import Any

import httpx
from PIL import Image

from app.services.provider_manager import provider_manager

GEMINI_VISION_ENABLED = os.environ.get("GEMINI_VISION_ENABLED", "false").lower() in ("1", "true", "yes")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_VISION_MODEL = os.environ.get("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite").strip()


def can_use_gemini_vision() -> bool:
    if not GEMINI_VISION_ENABLED or not GEMINI_API_KEY:
        return False
    allowed, _ = provider_manager.is_provider_allowed("gemini", "vision")
    return allowed


def gemini_vision_status() -> dict[str, Any]:
    configured = bool(GEMINI_API_KEY)
    active = can_use_gemini_vision()
    return {
        "externalVisionEnabled": GEMINI_VISION_ENABLED,
        "externalVisionConfigured": configured,
        "active": active,
        "provider": "gemini" if active else "local-opencv",
        "modelId": GEMINI_VISION_MODEL if active else "OpenCV Multi-Scale Analyzer",
        "freeTier": True if active else None,
        "privacyNote": (
            "External Gemini vision is enabled for resized (<=512px) analysis images."
            if active
            else "Local-only OpenCV analysis active; no images leave this machine."
        ),
    }


def analyze_with_gemini_vision(image_rgba: Image.Image) -> dict[str, Any] | None:
    """
    Optional Gemini Developer API free-tier vision enrichment.
    Sends a <=512px JPEG and requests strict JSON scene/subject/lighting metadata.
    Returns None on any error, timeout, or quota limit so local OpenCV fallback takes over cleanly.
    """
    if not can_use_gemini_vision():
        return None

    scale = min(1.0, 512.0 / max(1, image_rgba.width, image_rgba.height))
    w = max(32, int(round(image_rgba.width * scale)))
    h = max(32, int(round(image_rgba.height * scale)))
    small = image_rgba.convert("RGB").resize((w, h), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    small.save(buf, format="JPEG", quality=82)
    b64_jpeg = base64.b64encode(buf.getvalue()).decode("ascii")

    prompt = (
        "Analyze this photograph concisely for a non-destructive photo editor. "
        "Return ONLY valid JSON with keys: "
        '"scene_summary" (string), '
        '"scene_type" ("outdoor"|"indoor"|"night"|"portrait"|"landscape"), '
        '"subjects" (array of {type, description, position_label}), '
        '"regions" (array of {type, description}), '
        '"relationships" (array of short strings), '
        '"uncertainties" (array of short strings if anything is unclear).'
    )

    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{GEMINI_VISION_MODEL}:generateContent"
    )
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": "image/jpeg", "data": b64_jpeg}},
                ]
            }
        ],
        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 400},
    }

    try:
        with httpx.Client(timeout=12.0) as client:
            resp = client.post(url, headers={"x-goog-api-key": GEMINI_API_KEY}, json=payload)
            if resp.status_code != 200:
                provider_manager.record_usage("gemini", GEMINI_VISION_MODEL, "cloud-free", error=f"HTTP {resp.status_code}")
                return None
            data = resp.json()
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            )
            match = re.search(r"\{.*\}", text, re.DOTALL)
            if not match:
                return None
            parsed = json.loads(match.group(0))
            if not isinstance(parsed, dict) or not parsed.get("scene_summary"):
                return None
            provider_manager.record_usage("gemini", GEMINI_VISION_MODEL, "cloud-free")
            return parsed
    except Exception as exc:
        provider_manager.record_usage("gemini", GEMINI_VISION_MODEL, "cloud-free", error=type(exc).__name__)
        return None
