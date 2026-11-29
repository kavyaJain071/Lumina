import base64
import io
import numpy as np
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
from app.main import app
from app.services.model_manager import model_manager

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

    # Outside mask (corner 0,0 of padded region): alpha must be 0 so original pixels are preserved 100%
    assert arr[0, 0, 3] == 0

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
