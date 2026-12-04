import base64
import asyncio
from threading import Event
import io
import pytest
import numpy as np
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
from app.main import app
from app.services.mask_service import prepare_mask
from app.services.model_manager import model_manager
from app.services.preprocessing import decode_base64_image, decode_base64_mask, hash_image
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
    assert "lama" in data["modelUsed"].lower()
    assert data["isGenerative"] is True
    assert model_manager.readiness()["lamaLoaded"] is True

    patch_bytes = base64.b64decode(data["patchPngBase64"])
    patch = Image.open(io.BytesIO(patch_bytes)).convert("RGBA")
    arr = np.array(patch)

    # Verify patch dimensions match returned region
    assert patch.width == data["region"]["width"]
    assert patch.height == data["region"]["height"]

    y, x = data["region"]["y"], data["region"]["x"]
    expected_mask, _ = prepare_mask(mask, dilation=2, feather=2)
    full_patch = Image.new("RGBA", img.size)
    full_patch.paste(patch, (x, y))
    np.testing.assert_array_equal(np.asarray(full_patch)[:, :, 3], expected_mask)

    original = img.convert("RGBA")
    composited = Image.alpha_composite(original, full_patch)
    png = io.BytesIO()
    composited.save(png, format="PNG")
    exported = np.asarray(Image.open(png))
    outside_mask = expected_mask == 0
    assert outside_mask.any()
    np.testing.assert_array_equal(exported[outside_mask], np.asarray(original)[outside_mask])

    # Inside mask center: alpha > 200 and reconstructed toward blue background (B > R)
    cy = patch.height // 2
    cx = patch.width // 2
    assert arr[cy, cx, 3] > 200
    assert int(arr[cy, cx, 2]) > int(arr[cy, cx, 0])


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
