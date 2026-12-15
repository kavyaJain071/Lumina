import base64
import asyncio
from threading import Event
import io
import sys
from types import SimpleNamespace
from unittest.mock import Mock
import httpx
import pytest
import numpy as np
import torch
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
from app.main import app
from app.services import gemini_vision, sdxl_inpainting
from app.services.inpainting_service import inpainting_service
from app.services.mask_service import prepare_mask
from app.services.model_manager import model_manager
from app.services.preprocessing import decode_base64_image, decode_base64_mask, hash_image
from app.services.provider_manager import ProviderManager
from app.services.vision_service import VisionService
from app import main


def test_timeout_keeps_worker_capacity_until_thread_finishes(monkeypatch):
    async def check():
        semaphore = asyncio.Semaphore(1)
        monkeypatch.setattr(main, "_semaphore", semaphore)
        monkeypatch.setattr(main, "INFERENCE_TIMEOUT_SEC", 0.05)
        release = Event()
        try:
            with pytest.raises(asyncio.TimeoutError):
                await main.run_inference(release.wait, 2)
            assert semaphore.locked()
        finally:
            release.set()
        await asyncio.wait_for(semaphore.acquire(), timeout=1)
    asyncio.run(check())


def test_image_shape_is_part_of_embedding_identity():
    assert hash_image(Image.new("RGB", (4, 2))) != hash_image(Image.new("RGB", (2, 4)))


def test_encoded_dimensions_checked_before_conversion(monkeypatch):
    image = _img_to_b64(Image.new("RGB", (8, 4)))
    monkeypatch.setattr("app.services.preprocessing.MAX_IMAGE_DIM", 4)
    def unexpected_conversion(*args):
        pytest.fail("oversized input reached pixel conversion")
    monkeypatch.setattr(Image.Image, "convert", unexpected_conversion)
    with pytest.raises(ValueError, match="dimensions"):
        decode_base64_image(image)
    # Even when the encoded byte count happens to match the raw-mask length.
    with pytest.raises(ValueError, match="Mask size"):
        decode_base64_mask(image, len(base64.b64decode(image)), 1)

client = TestClient(app)


def _make_test_scene(w: int = 160, h: int = 120) -> tuple[Image.Image, np.ndarray]:
    img = Image.new("RGB", (w, h), (35, 110, 195))
    draw = ImageDraw.Draw(img)
    draw.rectangle([50, 35, 105, 85], fill=(220, 45, 45))
    mask = np.zeros((h, w), dtype=np.uint8)
    mask[35:86, 50:106] = 255
    return img, mask


def _img_to_b64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _mask_to_b64(mask: np.ndarray) -> str:
    buf = io.BytesIO()
    Image.fromarray(mask, mode="L").save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _assert_patch_preserves_unmasked_pixels(data, img, effective_mask):
    patch = Image.open(io.BytesIO(base64.b64decode(data["patchPngBase64"]))).convert("RGBA")
    region = data["region"]
    assert patch.size == (region["width"], region["height"])
    full_patch = Image.new("RGBA", img.size)
    full_patch.paste(patch, (region["x"], region["y"]))
    np.testing.assert_array_equal(np.asarray(full_patch)[:, :, 3], effective_mask)

    original = img.convert("RGBA")
    png = io.BytesIO()
    Image.alpha_composite(original, full_patch).save(png, format="PNG")
    exported = np.asarray(Image.open(png))
    outside_mask = effective_mask == 0
    assert outside_mask.any()
    np.testing.assert_array_equal(exported[outside_mask], np.asarray(original)[outside_mask])
    return patch


def test_health_and_validation():
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"

    bad_seg = client.post("/segment", json={"imageBase64": _img_to_b64(Image.new("RGB", (32, 32)))})
    assert bad_seg.status_code == 400
    image = _img_to_b64(Image.new("RGB", (8, 8)))
    for prompt in [{"points": [[1]]}, {"points": [[2, 2]], "labels": []}, {"box": [3, 3, 1, 1]}]:
        assert client.post("/segment", json={"imageBase64": image, **prompt}).status_code == 400
    assert client.post("/inpaint", json={"imageBase64": image, "maskBase64": image, "feather": -1}).status_code == 422
    assert client.post("/inpaint", json={"imageBase64": image, "maskBase64": image, "mode": "invalid"}).status_code == 422


def test_vision_cloud_fallback_and_local_mode_on_same_image(monkeypatch):
    key = "fixture-api-key"
    monkeypatch.setenv("GEMINI_API_KEY", key)
    manager = ProviderManager()
    manager.set_mode("free_cloud")
    monkeypatch.setattr(main, "provider_manager", manager)
    monkeypatch.setattr(main, "vision_service", VisionService())
    monkeypatch.setattr("app.services.vision_service.provider_manager", manager)
    monkeypatch.setattr(gemini_vision, "provider_manager", manager)
    monkeypatch.setattr(gemini_vision, "GEMINI_VISION_ENABLED", True)
    monkeypatch.setattr(gemini_vision, "GEMINI_API_KEY", key)
    requests = []

    def handle_request(request):
        requests.append(request)
        assert request.headers["x-goog-api-key"] == key
        assert key not in str(request.url)
        if len(requests) == 1:
            raise httpx.ReadTimeout(f"Unsafe diagnostic {key}", request=request)
        if len(requests) == 2:
            return httpx.Response(429)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [
            {"text": '{"scene_summary": "A red rectangle against a blue field"}'}
        ]}}]})

    transport = httpx.MockTransport(handle_request)
    monkeypatch.setattr(gemini_vision, "httpx", SimpleNamespace(
        Client=lambda **kwargs: httpx.Client(transport=transport, **kwargs),
    ))
    image, _ = _make_test_scene()
    body = {"imageBase64": _img_to_b64(image)}

    for expected_error in ("ReadTimeout", "HTTP 429"):
        fallback = client.post("/analyze-image", json=body).json()
        assert fallback["visionProvider"] == "local-opencv"
        status = client.get("/providers/status").json()
        assert status["providers"]["gemini"]["lastError"] == expected_error
        assert status["lastExecution"]["fallbackUsed"] is True

    cloud = client.post("/analyze-image", json=body).json()
    assert cloud["visionProvider"].startswith("gemini+opencv")
    assert client.get("/providers/status").json()["lastExecution"]["provider"] == "gemini"
    assert client.post("/analyze-image", json=body).json()["cacheHit"] is True
    assert client.post("/providers/mode", json={"mode": "local_only"}).status_code == 200
    assert client.get("/vision/status").json()["active"] is False
    assert client.post("/analyze-image", json=body).json()["visionProvider"] == "local-opencv"
    fresh_image = {"imageBase64": _img_to_b64(Image.new("RGB", (64, 64), "green"))}
    assert client.post("/analyze-image", json=fresh_image).json()["visionProvider"] == "local-opencv"
    assert len(requests) == 3


def test_real_sam_segmentation_point_box_and_cache():
    img, _ = _make_test_scene(160, 120)
    b64 = _img_to_b64(img)

    # 1. Point-based prompting (positive point on the red box + negative point on background)
    res1 = client.post(
        "/segment",
        json={
            "imageBase64": b64,
            "points": [[77, 60], [10, 10]],
            "labels": [1, 0],
            "multimaskOutput": True,
        },
    )
    assert res1.status_code == 200, res1.text
    data1 = res1.json()
    assert "sam" in data1["modelUsed"].lower()
    assert len(data1["candidates"]) >= 1
    assert data1["candidates"][0]["confidence"] > 0.0
    assert data1["cacheHit"] is False

    # 2. Second request on same image should hit the SAM embedding cache & support box prompt
    res2 = client.post(
        "/segment",
        json={
            "imageBase64": b64,
            "box": [48, 33, 107, 87],
            "multimaskOutput": True,
        },
    )
    assert res2.status_code == 200, res2.text
    data2 = res2.json()
    assert data2["cacheHit"] is True
    assert model_manager.readiness()["samLoaded"] is True


def test_real_lama_inpainting_and_unmasked_preservation():
    img, mask = _make_test_scene(160, 120)
    res = client.post(
        "/inpaint",
        json={
            "imageBase64": _img_to_b64(img),
            "maskBase64": _mask_to_b64(mask),
            "dilation": 2,
            "feather": 2,
        },
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["route"] == "lama"
    assert "lama" in data["modelUsed"].lower()
    assert data["isGenerative"] is True
    assert model_manager.readiness()["lamaLoaded"] is True

    expected_mask, _ = prepare_mask(mask, dilation=2, feather=2)
    patch = _assert_patch_preserves_unmasked_pixels(data, img, expected_mask)
    arr = np.array(patch)

    # Inside mask center: alpha > 200 and reconstructed toward blue background (B > R)
    cy = patch.height // 2
    cx = patch.width // 2
    assert arr[cy, cx, 3] > 200
    assert int(arr[cy, cx, 2]) > int(arr[cy, cx, 0])


def test_quality_inpainting_uses_sdxl_and_preserves_patch(monkeypatch):
    img, mask = _make_test_scene(640, 480)
    model = sdxl_inpainting.SdxlInpainting()
    monkeypatch.setattr("app.services.inpainting_service.sdxl_inpainting", model)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)

    def generate(**kwargs):
        assert kwargs["generator"].initial_seed() == 123
        assert set(kwargs["mask_image"].getdata()) == {0, 255}
        assert kwargs["num_inference_steps"] == 6
        assert kwargs["callback_on_step_end"](None, 0, None, {}) == {}
        return SimpleNamespace(images=[Image.new("RGB", kwargs["image"].size, (35, 110, 195))])

    pipeline = Mock(side_effect=generate)
    load_pipeline = Mock(return_value=pipeline)
    monkeypatch.setitem(sys.modules, "diffusers", SimpleNamespace(
        LCMScheduler=SimpleNamespace(from_config=Mock()),
        StableDiffusionXLInpaintPipeline=SimpleNamespace(from_pretrained=load_pipeline),
    ))
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(img), "maskBase64": _mask_to_b64(mask), "mode": "quality", "seed": 123,
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["route"] == "sdxl"
    assert result["device"] == "cuda"
    assert result["inferenceSteps"] == 6
    load_pipeline.assert_called_once_with(
        sdxl_inpainting.SDXL_MODEL_ID, torch_dtype=torch.float16, variant="fp16",
        use_safetensors=True, local_files_only=True,
    )
    pipeline.load_lora_weights.assert_called_once_with(
        sdxl_inpainting.SDXL_LORA_ID, weight_name="pytorch_lora_weights.safetensors",
        use_safetensors=True, local_files_only=True,
    )
    pipeline.enable_model_cpu_offload.assert_called_once()
    assert pipeline.call_count == 1
    assert result["inferenceResolution"]["width"] == pipeline.call_args.kwargs["width"]
    assert result["region"]["width"] < img.width
    effective_mask, _ = prepare_mask(mask, dilation=2, feather=2)
    _assert_patch_preserves_unmasked_pixels(result, img, effective_mask)


def test_restyle_pipeline_conditions_on_the_whole_source_photo(monkeypatch):
    model = sdxl_inpainting.SdxlInpainting()
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    source = Image.new("RGB", (128, 96), (114, 151, 205))
    mask = Image.new("L", source.size, 255)

    def transform(**kwargs):
        assert kwargs["image"].getpixel((200, 200)) == (114, 151, 205)
        assert {"mask_image", "width", "height"}.isdisjoint(kwargs)
        assert kwargs["strength"] == 0.35
        assert kwargs["num_inference_steps"] == sdxl_inpainting.RESTYLE_STEPS
        return SimpleNamespace(images=[kwargs["image"]])

    pipeline = Mock(side_effect=transform)
    load_pipeline = Mock(return_value=pipeline)
    monkeypatch.setitem(sys.modules, "diffusers", SimpleNamespace(
        LCMScheduler=SimpleNamespace(from_config=Mock()),
        StableDiffusionXLImg2ImgPipeline=SimpleNamespace(from_pretrained=load_pipeline),
    ))
    result, inference_size = model.inpaint(
        source, mask, 42, sdxl_inpainting.monotonic() + 30, "watercolor", 0.35, pipeline="img2img",
    )
    load_pipeline.assert_called_once_with(
        sdxl_inpainting.SDXL_RESTYLE_MODEL_ID, torch_dtype=torch.float16, variant="fp16",
        use_safetensors=True, local_files_only=True,
    )
    pipeline.enable_model_cpu_offload.assert_called_once()
    assert result.size == source.size
    assert inference_size == (768, 576)


@pytest.mark.parametrize("failure, reason", [
    ("unavailable", "SDXL requires CUDA"),
    ("deadline", "SDXL timed out"),
    ("memory", "SDXL ran out of GPU memory"),
])
def test_quality_inpainting_falls_back_once(monkeypatch, failure, reason):
    img, mask = _make_test_scene()
    model = sdxl_inpainting.SdxlInpainting()
    monkeypatch.setattr("app.services.inpainting_service.sdxl_inpainting", model)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: failure != "unavailable")
    fallback_calls = []

    def pipeline(**kwargs):
        if failure == "memory":
            raise torch.cuda.OutOfMemoryError("fixture")
        monkeypatch.setattr(sdxl_inpainting, "monotonic", lambda: float("inf"))
        kwargs["callback_on_step_end"](None, 0, None, {})
        pytest.fail("expired SDXL job continued")

    def lama(_image, _prepared_mask, crop, *_args):
        assert model._pipeline is None
        assert not model._lock.locked()
        fallback_calls.append(crop.size)
        return crop, "local-full-frame"

    monkeypatch.setattr(sdxl_inpainting, "_load_pipeline", lambda _kind: pipeline)
    monkeypatch.setattr(inpainting_service, "_inpaint_lama", lama)
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(img), "maskBase64": _mask_to_b64(mask), "mode": "quality",
    })
    assert response.status_code == 200, response.text
    assert response.json()["route"] == "lama"
    assert response.json()["fallbackReason"] == reason
    assert len(fallback_calls) == 1


def test_lama_variants_change_the_fill_inside_the_same_mask(monkeypatch):
    img, mask = _make_test_scene()
    hidden = []

    def lama(crop, lama_mask):
        hidden.append(int(np.count_nonzero(np.array(lama_mask))))
        return crop

    monkeypatch.setattr(model_manager, "get_lama", lambda: lama)
    results = []
    pixels_hidden = []
    for index in range(3):
        hidden.clear()
        response = client.post("/inpaint", json={
            "imageBase64": _img_to_b64(img), "maskBase64": _mask_to_b64(mask),
            "dilation": 0, "feather": 0, "variantIndex": index,
        })
        assert response.status_code == 200, response.text
        results.append(response.json())
        pixels_hidden.append(hidden[0])

    assert pixels_hidden[0] < pixels_hidden[1] < pixels_hidden[2]
    for result in results:
        assert result["region"] == results[0]["region"]
        _assert_patch_preserves_unmasked_pixels(result, img, mask)


def test_slm_plan_keeps_spatial_scope():
    from app.services.slm_service import validate_slm_plan

    operation = {"operationType": "exposure", "region": "sky", "parameters": {"exposure": 0.6}}
    plan = validate_slm_plan({"operations": [
        {**operation, "spatial": "left_half"}, {**operation, "spatial": "nowhere"}, operation,
    ]})
    assert [op["spatial"] for op in plan["operations"]] == ["left_half", None, None]


def test_slm_status_and_schema_validation():
    from app.services.slm_service import validate_slm_plan

    status_res = client.get("/slm/status")
    assert status_res.status_code == 200
    assert "enabled" in status_res.json()
    assert "modelId" in status_res.json()

    parse_res = client.post("/parse-intent", json={"command": "Brighten the sky"})
    assert parse_res.status_code == 200
    assert parse_res.json()["usedSlm"] is False
    assert parse_res.json()["fallbackRequired"] is True

    valid = validate_slm_plan({
        "summary": "Test plan",
        "operations": [
            {"operationType": "exposure", "region": "sky", "parameters": {"exposure": 5.0}},
            {"operationType": "arbitrary_exec", "region": "sky", "parameters": {}},
        ],
    })
    assert valid is not None
    assert len(valid["operations"]) == 1
    assert valid["operations"][0]["parameters"]["exposure"] == 2.0  # clamped safely


def test_new_object_gets_a_refilled_enlarged_input():
    from app.services.fill_matching import prepare_new_object

    rgb = np.full((200, 300, 3), 180, dtype=np.uint8)
    mask = np.zeros((200, 300), dtype=np.uint8)
    mask[80:140, 100:160] = 255
    image, hole = prepare_new_object(rgb, mask, seed=1)
    assert image.shape[:2] == hole.shape and max(hole.shape) == 1024
    # Noise where the object goes, the original everywhere else.
    assert image[hole > 0].std() > 15
    assert np.abs(image[hole == 0].astype(int) - 180).max() <= 1


def test_barely_changed_spots_an_area_the_model_left_alone():
    from app.services.fill_matching import barely_changed

    original = np.full((100, 100, 3), 120, dtype=np.uint8)
    mask = np.full((100, 100), 255, dtype=np.uint8)
    faint = original + 8
    drawn = original.copy()
    drawn[40:60, 40:60] = 250
    assert barely_changed(original, faint, mask)
    assert not barely_changed(original, drawn, mask)


def test_replacement_runs_at_full_strength_on_an_enlarged_crop(monkeypatch):
    img, mask = _make_test_scene(640, 480)
    seen = {}

    def inpaint(image, hole, seed, deadline, prompt, strength, guidance, allow_remote):
        seen.update(side=max(image.size), prompt=prompt, strength=strength, guidance=guidance)
        return Image.new("RGB", image.size, (35, 110, 195)), image.size

    monkeypatch.setattr("app.services.inpainting_service.sdxl_inpainting",
                        SimpleNamespace(inpaint=inpaint, available=lambda allow_remote: True))
    response = client.post("/inpaint", json={
        "imageBase64": _img_to_b64(img), "maskBase64": _mask_to_b64(mask),
        "task": "replace", "prompt": "a sunset",
    })
    assert response.status_code == 200, response.text
    assert seen["side"] == 1024 and seen["strength"] == 1.0 and seen["guidance"] == 3.0
    assert seen["prompt"].startswith("a sunset, photorealistic")
    # The patch comes back at the size of the crop, not the size it was drawn at.
    result = response.json()
    patch = Image.open(io.BytesIO(base64.b64decode(result["patchPngBase64"].split(",")[-1])))
    assert patch.size == (result["region"]["width"], result["region"]["height"])
