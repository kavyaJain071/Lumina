from app.services.provider_manager import ProviderManager


def test_provider_manager_billing_and_capability_guards():
    pm = ProviderManager()
    pm._keys = {
        "gemini": "dummy",
        "groq": "dummy",
        "openrouter": "dummy",
        "cloudflare": "dummy",
        "stability": "dummy",
    }

    # Default / free_cloud blocks stability trial credits
    pm.set_mode("free_cloud")
    assert pm.is_provider_allowed("gemini", "reasoning")[0] is True
    assert pm.is_provider_allowed("groq", "reasoning")[0] is True
    assert pm.is_provider_allowed("stability", "inpaint", explicit_paid_approval=True)[0] is False

    # Never route mask-based inpainting to text-to-image-only or reasoning-only providers
    assert pm.is_provider_allowed("cloudflare", "inpaint")[0] is False
    assert pm.is_provider_allowed("groq", "inpaint")[0] is False
    assert pm.is_provider_allowed("openrouter", "inpaint")[0] is False

    # local_only blocks all external cloud providers
    pm.set_mode("local_only")
    assert pm.is_provider_allowed("gemini", "vision")[0] is False
    assert pm.is_provider_allowed("local", "inpaint")[0] is True

    # advanced_cloud still requires explicit_paid_approval for Stability AI
    pm.set_mode("advanced_cloud")
    assert pm.is_provider_allowed("stability", "inpaint", explicit_paid_approval=False)[0] is False
    assert pm.is_provider_allowed("stability", "inpaint", explicit_paid_approval=True)[0] is True

    # Quota exhaustion stops requests
    pm._usage["openrouter"]["requests"] = pm._usage["openrouter"]["dailyLimit"]
    assert pm.is_provider_allowed("openrouter", "reasoning")[0] is False
