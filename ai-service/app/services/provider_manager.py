import os
import threading
from datetime import datetime, timezone
from typing import Any, Literal

BillingMode = Literal["local_only", "free_cloud", "advanced_cloud"]


def _utc_today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class ProviderManager:
    """
    Centralized provider registry, daily quota tracker (00:00 UTC reset),
    and billing protection router for Lumina AI.
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        default_mode = os.environ.get("LUMINA_AI_MODE", "local_only").strip().lower()
        self.mode: BillingMode = (
            default_mode if default_mode in ("local_only", "free_cloud", "advanced_cloud") else "local_only"
        )  # type: ignore[assignment]
        self._quota_date = _utc_today()

        self._keys = {
            "gemini": os.environ.get("GEMINI_API_KEY", "").strip(),
            "groq": os.environ.get("GROQ_API_KEY", "").strip(),
            "openrouter": os.environ.get("OPENROUTER_API_KEY", "").strip(),
            "cloudflare": (
                os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
                and os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
            ),
            "stability": os.environ.get("STABILITY_API_KEY", "").strip(),
        }

        self.models = {
            "gemini": os.environ.get("GEMINI_VISION_MODEL", "gemini-3.5-flash-lite").strip(),
            "groq": os.environ.get("GROQ_MODEL_ID", "llama-3.3-70b-versatile").strip(),
            "openrouter": os.environ.get("OPENROUTER_MODEL_ID", "openrouter/free").strip(),
            "cloudflare": "@cf/black-forest-labs/flux-1-schnell",
            "stability": "stable-image-inpaint-v2beta",
        }

        self._usage: dict[str, dict[str, Any]] = {
            "local": {"requests": 0, "fallbacks": 0, "lastError": None},
            "gemini": {"requests": 0, "dailyLimit": 250, "tokens": 0, "lastError": None},
            "groq": {"requests": 0, "dailyLimit": 900, "tokens": 0, "lastError": None},
            "openrouter": {"requests": 0, "dailyLimit": 45, "tokens": 0, "lastError": None},
            "cloudflare": {"requests": 0, "neurons": 0, "dailyNeuronLimit": 10000, "lastError": None},
            "stability": {"requests": 0, "creditsUsed": 0, "trialCreditsTotal": 25, "creditsPerCall": 5, "lastError": None},
        }
        self.last_execution: dict[str, Any] = {
            "provider": "local",
            "modelId": "local-stack",
            "executionScope": "local",
            "fallbackUsed": False,
        }

    def _reset_if_new_utc_day(self) -> None:
        today = _utc_today()
        if today != self._quota_date:
            self._quota_date = today
            for k in ("local", "gemini", "groq", "openrouter", "cloudflare"):
                self._usage[k]["requests"] = 0
                self._usage[k]["lastError"] = None
                if "tokens" in self._usage[k]:
                    self._usage[k]["tokens"] = 0
                if "neurons" in self._usage[k]:
                    self._usage[k]["neurons"] = 0

    def set_mode(self, mode: str) -> dict[str, Any]:
        if mode not in ("local_only", "free_cloud", "advanced_cloud"):
            raise ValueError(f"Unsupported AI mode: {mode}")
        with self._lock:
            self.mode = mode  # type: ignore[assignment]
            return self.status()

    def is_provider_allowed(
        self,
        provider: str,
        capability: str,
        explicit_paid_approval: bool = False,
    ) -> tuple[bool, str]:
        with self._lock:
            self._reset_if_new_utc_day()
            if provider == "local":
                return True, "Local inference allowed"
            if self.mode == "local_only":
                return False, "Blocked by Local-Only privacy mode"

            # Capability safety check: never route inpainting to text-to-image-only models
            if capability == "inpaint" and provider in ("cloudflare", "groq", "openrouter", "pollinations"):
                return False, f"{provider} does not support mask-based inpainting"

            if not self._keys.get(provider):
                return False, f"{provider} API key not configured"

            if provider == "stability":
                if self.mode != "advanced_cloud":
                    return False, "Stability AI uses one-time trial credits; switch to Advanced Cloud mode to allow"
                if not explicit_paid_approval:
                    return False, "Stability AI requires explicit user approval (5 credits / call)"
                rem = self._usage["stability"]["trialCreditsTotal"] - self._usage["stability"]["creditsUsed"]
                if rem < self._usage["stability"]["creditsPerCall"]:
                    return False, "Stability AI trial credits exhausted"
                return True, f"Approved ({rem} trial credits remaining)"

            if provider == "cloudflare":
                if self._usage["cloudflare"]["neurons"] >= self._usage["cloudflare"]["dailyNeuronLimit"]:
                    return False, "Cloudflare daily 10,000 Neuron free quota exhausted"
                return True, "Free daily Neurons available"

            u = self._usage.get(provider)
            if u and u["requests"] >= u["dailyLimit"]:
                return False, f"{provider} conservative daily free limit ({u['dailyLimit']}) reached"
            return True, "Free tier available"

    def record_usage(
        self,
        provider: str,
        model_id: str,
        execution_scope: str,
        tokens: int = 0,
        neurons: int = 0,
        credits: int = 0,
        fallback_used: bool = False,
        error: str | None = None,
    ) -> None:
        with self._lock:
            self._reset_if_new_utc_day()
            u = self._usage.get(provider)
            if u is not None:
                if error:
                    u["lastError"] = error
                else:
                    u["requests"] += 1
                    u["lastError"] = None
                    if "tokens" in u:
                        u["tokens"] += max(0, int(tokens))
                    if "neurons" in u:
                        u["neurons"] += max(0, int(neurons))
                    if "creditsUsed" in u:
                        u["creditsUsed"] += max(0, int(credits))
            if fallback_used:
                self._usage["local"]["fallbacks"] += 1
            if not error:
                self.last_execution = {
                    "provider": provider,
                    "modelId": model_id,
                    "executionScope": execution_scope,
                    "fallbackUsed": fallback_used,
                }

    def status(self) -> dict[str, Any]:
        with self._lock:
            self._reset_if_new_utc_day()
            stab = self._usage["stability"]
            cf = self._usage["cloudflare"]
            return {
                "mode": self.mode,
                "quotaDateUtc": self._quota_date,
                "resetSchedule": "00:00 UTC",
                "lastExecution": dict(self.last_execution),
                "providers": {
                    "local": {
                        "name": "Local Stack (SAM + LaMa + Qwen + OpenCV)",
                        "freeTier": True,
                        "configured": True,
                        "capabilities": ["segment", "inpaint", "vision", "reasoning"],
                        "requestsToday": self._usage["local"]["requests"],
                        "fallbacksToday": self._usage["local"]["fallbacks"],
                    },
                    "gemini": {
                        "name": "Google Gemini Developer API",
                        "modelId": self.models["gemini"],
                        "freeTier": True,
                        "configured": bool(self._keys["gemini"]),
                        "capabilities": ["vision", "reasoning"],
                        "requestsToday": self._usage["gemini"]["requests"],
                        "dailyLimit": self._usage["gemini"]["dailyLimit"],
                        "remainingEstimate": max(0, self._usage["gemini"]["dailyLimit"] - self._usage["gemini"]["requests"]),
                        "lastError": self._usage["gemini"]["lastError"],
                    },
                    "groq": {
                        "name": "GroqCloud",
                        "modelId": self.models["groq"],
                        "freeTier": True,
                        "configured": bool(self._keys["groq"]),
                        "capabilities": ["reasoning"],
                        "requestsToday": self._usage["groq"]["requests"],
                        "dailyLimit": self._usage["groq"]["dailyLimit"],
                        "remainingEstimate": max(0, self._usage["groq"]["dailyLimit"] - self._usage["groq"]["requests"]),
                        "lastError": self._usage["groq"]["lastError"],
                    },
                    "openrouter": {
                        "name": "OpenRouter (:free)",
                        "modelId": self.models["openrouter"],
                        "freeTier": True,
                        "configured": bool(self._keys["openrouter"]),
                        "capabilities": ["reasoning"],
                        "requestsToday": self._usage["openrouter"]["requests"],
                        "dailyLimit": self._usage["openrouter"]["dailyLimit"],
                        "remainingEstimate": max(0, self._usage["openrouter"]["dailyLimit"] - self._usage["openrouter"]["requests"]),
                        "lastError": self._usage["openrouter"]["lastError"],
                    },
                    "cloudflare": {
                        "name": "Cloudflare Workers AI",
                        "modelId": self.models["cloudflare"],
                        "freeTier": True,
                        "configured": bool(self._keys["cloudflare"]),
                        "capabilities": ["text_to_image"],
                        "supportsInpainting": False,
                        "neuronsToday": cf["neurons"],
                        "dailyNeuronLimit": cf["dailyNeuronLimit"],
                        "remainingNeurons": max(0, cf["dailyNeuronLimit"] - cf["neurons"]),
                        "lastError": cf["lastError"],
                    },
                    "stability": {
                        "name": "Stability AI (Trial / Paid)",
                        "modelId": self.models["stability"],
                        "freeTier": False,
                        "trialOnly": True,
                        "configured": bool(self._keys["stability"]),
                        "capabilities": ["inpaint"],
                        "creditsPerCall": stab["creditsPerCall"],
                        "creditsRemainingEstimate": max(0, stab["trialCreditsTotal"] - stab["creditsUsed"]),
                        "lastError": stab["lastError"],
                    },
                },
            }


provider_manager = ProviderManager()
