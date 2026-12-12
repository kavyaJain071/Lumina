import os
import torch

SAM_MODEL_ID = os.environ.get("SAM_MODEL_ID", "facebook/sam-vit-base")
GROUNDING_MODEL_ID = os.environ.get("GROUNDING_MODEL_ID", "IDEA-Research/grounding-dino-tiny")
MAX_IMAGE_DIM = int(os.environ.get("MAX_IMAGE_DIM", "4096"))
INFERENCE_TIMEOUT_SEC = float(os.environ.get("INFERENCE_TIMEOUT_SEC", "180"))
MAX_CONCURRENT_JOBS = int(os.environ.get("MAX_CONCURRENT_JOBS", "2"))
EMBEDDING_CACHE_SIZE = int(os.environ.get("EMBEDDING_CACHE_SIZE", "4"))


def detect_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"
