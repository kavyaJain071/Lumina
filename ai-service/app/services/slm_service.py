import json
import os
import re
import threading
from typing import Any

import torch
from app.config import detect_device

SLM_ENABLED = os.environ.get("SLM_ENABLED", "false").lower() in ("1", "true", "yes")
SLM_PROVIDER = os.environ.get("SLM_PROVIDER", "transformers")  # "transformers" | "ollama"
SLM_MODEL_ID = os.environ.get("SLM_MODEL_ID", "Qwen/Qwen2.5-0.5B-Instruct")
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://host.docker.internal:11434")

ALLOWED_OPERATIONS = {
    "exposure",
    "brightness",
    "contrast",
    "highlights",
    "shadows",
    "temperature",
    "tint",
    "saturation",
    "vibrance",
    "blur",
    "sharpen",
    "vignette",
    "rain",
    "directional_light",
    "preset",
}

ALLOWED_REGIONS = {
    "entire_image",
    "current_selection",
    "sky",
    "subject",
    "background",
    "person",
    "face",
    "left_half",
    "right_half",
    "top_half",
    "bottom_half",
    "center",
}

PARAM_BOUNDS: dict[str, tuple[float, float]] = {
    "exposure": (-2.0, 2.0),
    "brightness": (-100.0, 100.0),
    "contrast": (-100.0, 100.0),
    "highlights": (-100.0, 100.0),
    "shadows": (-100.0, 100.0),
    "temperature": (-100.0, 100.0),
    "tint": (-100.0, 100.0),
    "saturation": (-100.0, 100.0),
    "vibrance": (-100.0, 100.0),
    "blur": (0.0, 25.0),
    "sharpen": (0.0, 100.0),
    "vignette": (-100.0, 100.0),
    "rain": (0.0, 100.0),
}


def validate_slm_plan(raw_obj: Any) -> dict | None:
    """Strictly validates and clamps structured JSON output from an SLM."""
    if not isinstance(raw_obj, dict):
        return None
    ops = raw_obj.get("operations")
    if not isinstance(ops, list) or len(ops) == 0:
        return None

    validated_ops = []
    for item in ops[:8]:
        if not isinstance(item, dict):
            continue
        op_type = str(item.get("operationType", "")).lower().strip()
        if op_type not in ALLOWED_OPERATIONS:
            continue
        region = str(item.get("region", "entire_image")).lower().strip()
        if region not in ALLOWED_REGIONS:
            region = "entire_image"
        raw_params = item.get("parameters") or {}
        if not isinstance(raw_params, dict):
            raw_params = {}

        clamped_params: dict[str, float] = {}
        for k, v in raw_params.items():
            if k in PARAM_BOUNDS and isinstance(v, (int, float)):
                lo, hi = PARAM_BOUNDS[k]
                clamped_params[k] = round(max(lo, min(hi, float(v))), 2)

        raw_exclude = item.get("exclude")
        if isinstance(raw_exclude, list):
            raw_exclude = raw_exclude[0] if raw_exclude else None
        exclude_str = raw_exclude.lower().strip() if isinstance(raw_exclude, str) else None
        validated_ops.append(
            {
                "operationType": op_type,
                "region": region,
                "exclude": exclude_str if exclude_str in ALLOWED_REGIONS else None,
                "parameters": clamped_params,
                "label": str(item.get("label", f"{op_type} on {region}"))[:120],
            }
        )

    if not validated_ops:
        return None
    return {
        "operations": validated_ops,
        "summary": str(raw_obj.get("summary", "SLM-planned edit"))[:200],
    }


class SlmService:
    """Modular Small Language Model service for structured photo-editing intent parsing."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.device = detect_device()
        self._tokenizer = None
        self._model = None

    def status(self) -> dict:
        return {
            "enabled": SLM_ENABLED,
            "loaded": self._model is not None,
            "provider": SLM_PROVIDER,
            "modelId": SLM_MODEL_ID,
            "device": self.device,
            "license": "Apache-2.0" if "qwen" in SLM_MODEL_ID.lower() else "open-weights",
            "fallbackActive": not SLM_ENABLED,
        }

    def _ensure_transformers_model(self) -> tuple[Any, Any]:
        with self._lock:
            if self._model is None or self._tokenizer is None:
                from transformers import AutoModelForCausalLM, AutoTokenizer

                self._tokenizer = AutoTokenizer.from_pretrained(SLM_MODEL_ID)
                self._model = AutoModelForCausalLM.from_pretrained(
                    SLM_MODEL_ID,
                    torch_dtype=torch.float32 if self.device == "cpu" else torch.float16,
                ).to(self.device)
                self._model.eval()
            return self._model, self._tokenizer

    def parse_intent(self, command: str) -> dict:
        if not SLM_ENABLED:
            return {
                "usedSlm": False,
                "fallbackRequired": True,
                "reason": "SLM_ENABLED is false; using deterministic rule-based planner.",
                **self.status(),
            }

        system_prompt = (
            "Convert the photo editing command into strict JSON with keys: "
            "'summary' (string) and 'operations' (list of {operationType, region, exclude, parameters, label}). "
            f"Allowed operationType: {sorted(ALLOWED_OPERATIONS)}. "
            f"Allowed region: {sorted(ALLOWED_REGIONS)}. "
            "Output ONLY valid JSON."
        )

        if SLM_PROVIDER == "ollama":
            import urllib.request

            req_body = json.dumps(
                {
                    "model": SLM_MODEL_ID,
                    "prompt": f"{system_prompt}\nCommand: {command}\nJSON:",
                    "stream": False,
                    "format": "json",
                }
            ).encode("utf-8")
            req = urllib.request.Request(
                f"{OLLAMA_URL}/api/generate",
                data=req_body,
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            raw_text = data.get("response", "")
        else:
            model, tokenizer = self._ensure_transformers_model()
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": command},
            ]
            text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
            inputs = tokenizer([text], return_tensors="pt").to(self.device)
            with torch.no_grad():
                out_ids = model.generate(**inputs, max_new_tokens=256, do_sample=False)
            gen_ids = out_ids[0][inputs["input_ids"].shape[1] :]
            raw_text = tokenizer.decode(gen_ids, skip_special_tokens=True)

        match = re.search(r"\{.*\}", raw_text, re.DOTALL)
        if not match:
            return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM output was not valid JSON."}

        parsed_json = json.loads(match.group(0))
        validated = validate_slm_plan(parsed_json)
        if not validated:
            return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM plan failed schema validation."}

        return {
            "usedSlm": True,
            "fallbackRequired": False,
            "modelId": SLM_MODEL_ID,
            "provider": SLM_PROVIDER,
            "plan": validated,
        }


slm_service = SlmService()
