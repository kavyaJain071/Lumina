"""Object finding, removal clean-up, generated edits and the GPU worker."""
import numpy as np
import torch
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.gpu_worker import app as gpu_app
from app.main import app
from app.services import sdxl_inpainting as sdxl_module
from app.services.fill_matching import is_hard_fill, match_surroundings
from app.services.grounding_service import normalize_query, refine_mask_edges, select_boxes
from app.services.segmentation_service import choose_box_mask, remove_specks
from app.services.slm_service import validate_slm_plan
from tests.test_ai_service import _img_to_b64, _make_test_scene, _mask_to_b64

client = TestClient(app)


def test_queries_are_phrased_the_way_the_detector_expects():
    assert normalize_query("  Red CAR!  ") == "red car."
    assert normalize_query("person. dog") == "person. dog."
    assert normalize_query("!!!") == ""


def test_group_and_duplicate_boxes_are_dropped():
    boxes = torch.tensor([
        [0.0, 0, 100, 50],   # one box around both
        [0.0, 0, 40, 50],
        [60.0, 0, 100, 50],
        [1.0, 0, 41, 50],    # same thing as the second
    ])
    scores = torch.tensor([0.5, 0.9, 0.8, 0.4])
    assert sorted(select_boxes(boxes, scores, 8)) == [1, 2]


def test_edge_softening_leaves_everything_away_from_the_edge_alone():
    image = Image.new("RGB", (200, 200), (20, 20, 20))
    ImageDraw.Draw(image).rectangle([50, 50, 149, 149], fill=(230, 230, 230))
    mask = np.zeros((200, 200), np.uint8)
    mask[50:150, 50:150] = 255
    refined = refine_mask_edges(image, mask)
    assert (refined[:44] == 0).all()
    assert (refined[60:140, 60:140] == 255).all()


def test_colour_matching_changes_only_the_hole():
    original = np.full((80, 80, 3), 120, np.uint8)
    filled = np.full((80, 80, 3), 110, np.uint8)
    mask = np.zeros((80, 80), np.uint8)
    mask[30:50, 30:50] = 255
    out = match_surroundings(original, filled, mask)
    assert (out[mask == 0] == filled[mask == 0]).all()
    assert (out[mask > 0] == 120).all()


def test_large_or_busy_holes_are_sent_to_the_better_model():
    plain = np.full((300, 300, 3), 120, np.uint8)
    small = np.zeros((300, 300), np.uint8)
    small[10:40, 10:40] = 255
    large = np.zeros((300, 300), np.uint8)
    large[50:200, 50:200] = 255
    assert not is_hard_fill(plain, small)
    assert is_hard_fill(plain, large)


def test_new_content_is_never_made_by_the_fill_model(monkeypatch):
    monkeypatch.delenv("GPU_SERVICE_URL", raising=False)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    image, mask = _make_test_scene()
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(image), "maskBase64": _mask_to_b64(mask),
        "task": "replace", "prompt": "a wooden bench",
    })
    assert response.status_code == 503, response.text
    assert "GPU" in response.json()["detail"]


def test_face_and_identity_prompts_are_refused():
    image, mask = _make_test_scene()
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(image), "maskBase64": _mask_to_b64(mask),
        "task": "replace", "prompt": "a younger face",
    })
    assert response.status_code == 400


def test_model_plans_may_name_objects_but_not_change_faces():
    plan = validate_slm_plan({"operations": [
        {"operationType": "remove", "target": "Lamp!", "region": "entire_image"},
        {"operationType": "remove", "region": "entire_image"},
        {"operationType": "replace", "target": "sky", "prompt": "a sunset"},
        {"operationType": "replace", "target": "person", "prompt": "an older face"},
        {"operationType": "adjust", "region": "sky", "preset": "golden_hour"},
        {"operationType": "adjust", "region": "sky"},
    ]})
    assert [(o["operationType"], o.get("target"), o.get("preset")) for o in plan["operations"]] == [
        ("remove", "lamp", None),
        ("replace", "sky", None),
        ("adjust", None, "golden_hour"),
    ]


def test_gpu_worker_needs_the_secret(monkeypatch):
    worker = TestClient(gpu_app)
    monkeypatch.delenv("GPU_SERVICE_TOKEN", raising=False)
    assert worker.get("/health", headers={"Authorization": "Bearer "}).status_code == 401
    monkeypatch.setenv("GPU_SERVICE_TOKEN", "test-secret")
    assert worker.get("/health").status_code == 401
    assert worker.get("/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert worker.get("/health", headers={"Authorization": "Bearer test-secret"}).status_code == 200


def test_unreachable_gpu_falls_back_to_the_local_fill(monkeypatch):
    monkeypatch.setenv("GPU_SERVICE_URL", "http://127.0.0.1:9")

    def lama(_image, _mask, crop, *_args):
        return crop, "local-crop"

    monkeypatch.setattr("app.services.inpainting_service.inpainting_service._inpaint_lama", lama)
    monkeypatch.setattr("app.services.inpainting_service.sdxl_inpainting", sdxl_module.SdxlInpainting())
    image, mask = _make_test_scene()
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(image), "maskBase64": _mask_to_b64(mask), "mode": "quality",
        "allowRemoteGpu": True,
    })
    assert response.status_code == 200, response.text
    assert response.json()["route"] == "lama"
    assert "GPU service" in response.json()["fallbackReason"]


def test_nothing_is_sent_to_the_gpu_service_without_consent(monkeypatch):
    monkeypatch.setenv("GPU_SERVICE_URL", "http://127.0.0.1:9")
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)

    def unexpected(*_args, **_kwargs):
        raise AssertionError("the photo was sent without consent")

    monkeypatch.setattr(sdxl_module.httpx, "post", unexpected)
    image, mask = _make_test_scene()
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(image), "maskBase64": _mask_to_b64(mask),
        "task": "replace", "prompt": "a wooden bench",
    })
    assert response.status_code == 503


def test_box_mask_prefers_the_thin_object_over_the_wall_behind_it():
    box = [10.0, 10.0, 90.0, 90.0]
    thin = np.zeros((100, 100), dtype=bool)
    thin[10:90, 48:53] = True
    behind = np.zeros((100, 100), dtype=bool)
    behind[10:90, 10:90] = True
    behind[thin] = False
    assert choose_box_mask([behind, thin], np.array([0.74, 0.66]), box) == 1


def test_remove_specks_keeps_the_object_and_fills_pinholes():
    mask = np.zeros((100, 100), dtype=np.uint8)
    mask[20:60, 20:60] = 255
    mask[40, 40] = 0
    mask[90, 90] = 255
    cleaned = remove_specks(mask)
    assert cleaned[40, 40] == 255 and cleaned[90, 90] == 0
