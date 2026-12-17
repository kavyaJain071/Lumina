import json
import os
import re
import threading
from typing import Any

import torch
from app.config import detect_device
from app.services.cloud_reasoning import try_cloud_reasoning
from app.services.provider_manager import provider_manager

SLM_ENABLED = os.environ.get("SLM_ENABLED", "false").lower() in ("1", "true", "yes")
SLM_PROVIDER = os.environ.get("SLM_PROVIDER", "transformers")  # "transformers" | "ollama"
SLM_MODEL_ID = os.environ.get("SLM_MODEL_ID", "Qwen/Qwen2.5-1.5B-Instruct")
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

ALLOWED_SPATIAL = {
    "left_half",
    "right_half",
    "top_half",
    "bottom_half",
    "center",
    "top_left",
    "top_right",
    "bottom_left",
    "bottom_right",
    "left_third",
    "center_third",
    "right_third",
    "top_third",
    "middle_third",
    "bottom_third",
}

# Operations that change the picture's content rather than its tone.
CONTENT_OPERATIONS = {"remove", "replace", "add", "restyle"}
MODEL_OPERATIONS = ALLOWED_OPERATIONS | CONTENT_OPERATIONS | {"adjust"}

# Must match CONVERSATIONAL_PRESETS in frontend/src/engine/intentParser.ts.
ALLOWED_PRESETS = {
    "golden_hour", "sunset", "morning_light", "overcast", "soft_daylight", "blue_hour",
    "neon_night", "cinematic", "studio_lighting", "warm_indoor", "cool_indoor", "dramatic",
}

LIGHT_DIRECTIONS = {
    "top_left", "top", "top_right", "left", "right", "bottom_left", "bottom", "bottom_right",
}

# The same refusals as the app: no face or identity changes, no living artists' styles.
REFUSED_PROMPT = re.compile(
    r"\b(face|eyes?|nose|lips?|mouth|teeth|skin|hair|beard|age|older|younger|smile|weight|nude|naked)\b"
    r"|\b(?:style|manner) of\b"
    r"|\b(?:painting|painted|art|artwork|drawing|drawn|illustration|sketch|anime|style)\s+by\s+(?!a\b|an\b|the\b|hand\b)\w"
    # Must match NAMED_ARTIST in frontend/src/engine/generativeRules.ts.
    r"|\b(picasso|van gogh|monet|banksy|hockney|kusama|warhol|dali|dalí|ghibli|miyazaki|rembrandt|klimt"
    r"|murakami|koons|rutkowski|beeple|shinkai|artgerm)\b",
    re.IGNORECASE,
)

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
        if op_type not in MODEL_OPERATIONS:
            continue
        region = str(item.get("region", "entire_image")).lower().strip()
        if region not in ALLOWED_REGIONS:
            region = "entire_image"
        raw_params = item.get("parameters") or {}
        if not isinstance(raw_params, dict):
            raw_params = {}

        clamped_params: dict[str, float] = {}
        for k, v in raw_params.items():
            if k in PARAM_BOUNDS and isinstance(v, (int, float)) and not isinstance(v, bool):
                lo, hi = PARAM_BOUNDS[k]
                val = round(max(lo, min(hi, float(v))), 2)
                if abs(val) > 1e-6:
                    clamped_params[k] = val

        raw_target = item.get("target")
        target = None
        if isinstance(raw_target, str):
            words = re.sub(r"[^a-z0-9 '-]", "", raw_target.lower()).strip()
            target = words[:60] or None
        raw_prompt = item.get("prompt")
        prompt = raw_prompt.strip()[:200] if isinstance(raw_prompt, str) else None
        preset = item.get("preset") if item.get("preset") in ALLOWED_PRESETS else None
        direction = item.get("lightDirection")
        if direction not in LIGHT_DIRECTIONS:
            direction = None

        if op_type in ("replace", "add", "restyle"):
            if not prompt or REFUSED_PROMPT.search(prompt):
                continue
        elif op_type == "remove":
            if not target and region in ("entire_image", "current_layer"):
                continue
        # Never accept an editing operation with nothing to change
        elif not clamped_params and not preset and not direction:
            continue

        raw_exclude = item.get("exclude")
        if isinstance(raw_exclude, list):
            raw_exclude = raw_exclude[0] if raw_exclude else None
        exclude_str = raw_exclude.lower().strip() if isinstance(raw_exclude, str) else None
        raw_spatial = item.get("spatial")
        spatial = raw_spatial.lower().strip() if isinstance(raw_spatial, str) else None
        validated_ops.append(
            {
                "operationType": op_type,
                "region": region,
                "spatial": spatial if spatial in ALLOWED_SPATIAL else None,
                "exclude": exclude_str if exclude_str in ALLOWED_REGIONS else None,
                "parameters": clamped_params,
                **({"target": target} if target else {}),
                **({"prompt": prompt} if prompt else {}),
                **({"preset": preset} if preset else {}),
                **({"lightDirection": direction} if direction else {}),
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

    def preload(self) -> None:
        """Loads the model before the first request, which would otherwise time out."""
        if SLM_ENABLED and SLM_PROVIDER == "transformers":
            self._ensure_transformers_model()

    def _ensure_transformers_model(self) -> tuple[Any, Any]:
        with self._lock:
            if self._model is None or self._tokenizer is None:
                from transformers import AutoModelForCausalLM, AutoTokenizer

                self._tokenizer = AutoTokenizer.from_pretrained(SLM_MODEL_ID)
                self._model = AutoModelForCausalLM.from_pretrained(
                    SLM_MODEL_ID,
                    # bfloat16 halves CPU memory, so the model fits beside the vision models.
                    torch_dtype=torch.bfloat16 if self.device == "cpu" else torch.float16,
                ).to(self.device)
                self._model.eval()
            return self._model, self._tokenizer

    def parse_intent(
        self, command: str, visual_context: dict | None = None, history: list | None = None
    ) -> dict:
        history_line = ""
        if history:
            past = "; ".join(
                f"'{str(h.get('command', ''))[:80]}' -> {str(h.get('result', ''))[:80]}"
                for h in history[-3:]
                if isinstance(h, dict)
            )
            history_line = f"\nEarlier edits, oldest first: {past}. Use them to understand follow-ups."
        ctx_line = ""
        if isinstance(visual_context, dict) and visual_context:
            scene_summary = visual_context.get("scene_summary", "")
            lighting = visual_context.get("lighting", {})
            subjects = visual_context.get("subjects", [])
            subj_desc = ", ".join(
                f"{s.get('type', 'subject')}({s.get('position_label', 'center')})"
                for s in (subjects[:3] if isinstance(subjects, list) else [])
            )
            ctx_line = (
                f"\nImage context: {scene_summary}. "
                f"Subjects: {subj_desc or 'none detected'}. "
                f"Lighting: {json.dumps(lighting) if lighting else 'unknown'}."
            )

        system_prompt = (
            "You turn a photo editing request into JSON: "
            '{"summary": string, "operations": [{"operationType", "region", "target", "spatial", "exclude", '
            '"parameters", "preset", "lightDirection", "prompt", "label"}]}. '
            "operationType is one of: adjust (change light or color), remove (erase a thing), "
            "replace (swap a thing or the background for something new), add (put a new thing in), "
            "restyle (turn the photo into a painting, sketch or other style). "
            f"region is one of {sorted(ALLOWED_REGIONS)}. "
            "target names any other thing in the photo in one to three words, such as 'red car' or 'lamp'; else null. "
            f"spatial is null or one of {sorted(ALLOWED_SPATIAL)}. It narrows the region or target: "
            "'left half of the sky' is region 'sky' with spatial 'left_half'. "
            "parameters is for adjust: exposure -2..2; brightness, contrast, highlights, shadows, temperature "
            "(positive is warmer), tint, saturation, vibrance -100..100; blur 0..25; sharpen, rain 0..100; vignette -100..100. "
            f"preset is null or one of {sorted(ALLOWED_PRESETS)}. "
            f"lightDirection is null or one of {sorted(LIGHT_DIRECTIONS)}. "
            "prompt describes the new content for replace, add and restyle; else null. "
            "Words about mood mean adjust: 'cozy' is warmer and softer, 'moody' is darker with more contrast. "
            "Examples:\n"
            'Request: the lamp is ugly, lose it\n{"summary":"Remove the lamp","operations":[{"operationType":"remove",'
            '"region":"entire_image","target":"lamp","label":"Remove lamp"}]}\n'
            'Request: make the sky moodier but leave people alone\n{"summary":"Darker, contrasted sky","operations":'
            '[{"operationType":"adjust","region":"sky","exclude":"person","parameters":{"exposure":-0.3,"contrast":15},'
            '"label":"Moody sky"}]}\n'
            'Request: put us on a beach\n{"summary":"Beach background","operations":[{"operationType":"replace",'
            '"region":"background","prompt":"a sandy beach with a calm sea","label":"Beach background"}]}\n'
            "Output only the JSON."
            f"{history_line}{ctx_line}"
        )

        # Try eligible free-tier cloud reasoning first if not in local_only mode
        cloud_res = try_cloud_reasoning(command, system_prompt, validate_slm_plan)
        if cloud_res:
            return cloud_res

        if not SLM_ENABLED:
            return {
                "usedSlm": False,
                "fallbackRequired": True,
                "reason": "SLM_ENABLED is false; using deterministic rule-based planner.",
                **self.status(),
            }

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
            if self._model is None and self._lock.locked():
                return {
                    "usedSlm": False,
                    "fallbackRequired": True,
                    "reason": "The language model is still loading.",
                }
            model, tokenizer = self._ensure_transformers_model()
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": command},
            ]
            text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
            inputs = tokenizer([text], return_tensors="pt").to(self.device)
            with torch.no_grad():
                out_ids = model.generate(**inputs, max_new_tokens=384, do_sample=False)
            gen_ids = out_ids[0][inputs["input_ids"].shape[1] :]
            raw_text = tokenizer.decode(gen_ids, skip_special_tokens=True)

        match = re.search(r"\{.*\}", raw_text, re.DOTALL)
        if not match:
            return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM output was not valid JSON."}

        try:
            parsed_json = json.loads(match.group(0))
        except json.JSONDecodeError:
            return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM output was not valid JSON."}
        validated = validate_slm_plan(parsed_json)
        if not validated:
            return {"usedSlm": False, "fallbackRequired": True, "reason": "SLM plan failed schema validation."}

        provider_manager.record_usage("local", SLM_MODEL_ID, "local")
        return {
            "usedSlm": True,
            "fallbackRequired": False,
            "executionScope": "local",
            "modelId": SLM_MODEL_ID,
            "provider": SLM_PROVIDER,
            "plan": validated,
        }


slm_service = SlmService()
