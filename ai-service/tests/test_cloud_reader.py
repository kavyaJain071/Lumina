import json

from app.services import cloud_reasoning
from app.services.provider_manager import provider_manager
from app.services.slm_service import validate_slm_plan


def test_gemini_reads_text_only_and_only_when_allowed(monkeypatch):
    sent = {}

    class Reply:
        status_code = 200

        def json(self):
            plan = {"summary": "Darker sky", "operations": [
                {"operationType": "adjust", "region": "sky", "parameters": {"exposure": -0.3}}]}
            return {"candidates": [{"content": {"parts": [{"text": json.dumps(plan)}]}}]}

    class Client:
        def __init__(self, **_):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def post(self, url, headers, json):
            sent.update(url=url, headers=headers, body=json)
            return Reply()

    monkeypatch.setattr(cloud_reasoning.httpx, "Client", Client)
    monkeypatch.setitem(provider_manager._keys, "gemini", "test-key")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")

    monkeypatch.setattr(provider_manager, "mode", "local_only")
    assert cloud_reasoning.cloud_reader() is None
    assert cloud_reasoning.try_cloud_reasoning("moodier sky", "system", validate_slm_plan) is None
    assert not sent

    monkeypatch.setattr(provider_manager, "mode", "free_cloud")
    assert cloud_reasoning.cloud_reader() == "gemini"
    result = cloud_reasoning.try_cloud_reasoning("moodier sky", "system", validate_slm_plan)
    assert result["usedSlm"] and result["provider"] == "gemini"
    assert result["plan"]["operations"][0]["region"] == "sky"
    assert sent["body"]["contents"] == [{"parts": [{"text": "system\nUser command: moodier sky"}]}]
    assert "test-key" not in sent["url"]
