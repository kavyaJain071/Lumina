import json
import os
import re
from typing import Any

import httpx

from app.services.provider_manager import provider_manager


def _extract_json(text: str) -> dict | None:
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        return None
    try:
        obj = json.loads(match.group(0))
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def cloud_reader() -> str | None:
    """The cloud provider that would read a request now, if any."""
    for provider in ("gemini", "groq", "openrouter"):
        if provider_manager.is_provider_allowed(provider, "reasoning")[0]:
            return provider
    return None


def try_cloud_reasoning(
    command: str,
    system_prompt: str,
    validator: Any,
) -> dict[str, Any] | None:
    """
    Tries eligible free-tier cloud reasoning providers in priority order:
    Gemini (gemini-3.5-flash-lite) -> Groq (llama-3.3-70b-versatile) -> OpenRouter (:free).
    Never runs in local_only mode or when quota is exhausted.
    """
    # 1. Google Gemini free tier
    allowed, _ = provider_manager.is_provider_allowed("gemini", "reasoning")
    if allowed:
        key = os.environ.get("GEMINI_API_KEY", "").strip()
        model_id = provider_manager.models["gemini"]
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
        payload = {
            "contents": [{"parts": [{"text": f"{system_prompt}\nUser command: {command}"}]}],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": 800,
                "responseMimeType": "application/json",
            },
        }
        try:
            with httpx.Client(timeout=12.0) as client:
                r = client.post(url, headers={"x-goog-api-key": key}, json=payload)
                if r.status_code == 200:
                    txt = r.json().get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
                    validated = validator(_extract_json(txt))
                    if validated:
                        provider_manager.record_usage("gemini", model_id, "cloud-free")
                        return {
                            "usedSlm": True,
                            "fallbackRequired": False,
                            "provider": "gemini",
                            "executionScope": "cloud-free",
                            "modelId": model_id,
                            "plan": validated,
                        }
                else:
                    provider_manager.record_usage("gemini", model_id, "cloud-free", error=f"HTTP {r.status_code}")
        except Exception as exc:
            provider_manager.record_usage("gemini", model_id, "cloud-free", error=type(exc).__name__)

    # 2. GroqCloud free tier
    allowed, _ = provider_manager.is_provider_allowed("groq", "reasoning")
    if allowed:
        key = os.environ.get("GROQ_API_KEY", "").strip()
        model_id = provider_manager.models["groq"]
        try:
            with httpx.Client(timeout=10.0) as client:
                r = client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                    json={
                        "model": model_id,
                        "temperature": 0.1,
                        "max_tokens": 450,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": command},
                        ],
                    },
                )
                if r.status_code == 200:
                    data = r.json()
                    txt = data.get("choices", [{}])[0].get("message", {}).get("content", "")
                    tokens = data.get("usage", {}).get("total_tokens", 0)
                    validated = validator(_extract_json(txt))
                    if validated:
                        provider_manager.record_usage("groq", model_id, "cloud-free", tokens=tokens)
                        return {
                            "usedSlm": True,
                            "fallbackRequired": False,
                            "provider": "groq",
                            "executionScope": "cloud-free",
                            "modelId": model_id,
                            "plan": validated,
                        }
                else:
                    provider_manager.record_usage("groq", model_id, "cloud-free", error=f"HTTP {r.status_code}")
        except Exception as exc:
            provider_manager.record_usage("groq", model_id, "cloud-free", error=str(exc))

    # 3. OpenRouter :free tier
    allowed, _ = provider_manager.is_provider_allowed("openrouter", "reasoning")
    if allowed:
        key = os.environ.get("OPENROUTER_API_KEY", "").strip()
        model_id = provider_manager.models["openrouter"]
        try:
            with httpx.Client(timeout=12.0) as client:
                r = client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                    json={
                        "model": model_id,
                        "temperature": 0.1,
                        "max_tokens": 450,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": command},
                        ],
                    },
                )
                if r.status_code == 200:
                    data = r.json()
                    txt = data.get("choices", [{}])[0].get("message", {}).get("content", "")
                    validated = validator(_extract_json(txt))
                    if validated:
                        provider_manager.record_usage("openrouter", model_id, "cloud-free")
                        return {
                            "usedSlm": True,
                            "fallbackRequired": False,
                            "provider": "openrouter",
                            "executionScope": "cloud-free",
                            "modelId": model_id,
                            "plan": validated,
                        }
                else:
                    provider_manager.record_usage("openrouter", model_id, "cloud-free", error=f"HTTP {r.status_code}")
        except Exception as exc:
            provider_manager.record_usage("openrouter", model_id, "cloud-free", error=str(exc))

    return None
