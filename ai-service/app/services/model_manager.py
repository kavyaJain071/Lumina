import gc
import threading
import torch
from transformers import AutoModelForZeroShotObjectDetection, AutoProcessor, SamModel, SamProcessor
from simple_lama_inpainting import SimpleLama
from app.config import GROUNDING_MODEL_ID, SAM_MODEL_ID, detect_device


class ModelManager:
    """Singleton manager that loads, caches, and manages the SAM, Grounding DINO and LaMa models."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.device = detect_device()
        self._sam_model: SamModel | None = None
        self._sam_processor: SamProcessor | None = None
        self._grounding_model = None
        self._grounding_processor = None
        self._lama: SimpleLama | None = None

    def get_sam(self) -> tuple[SamModel, SamProcessor]:
        with self._lock:
            if self._sam_model is None or self._sam_processor is None:
                self._sam_processor = SamProcessor.from_pretrained(SAM_MODEL_ID)
                self._sam_model = SamModel.from_pretrained(SAM_MODEL_ID).to(self.device)
                self._sam_model.eval()
            return self._sam_model, self._sam_processor

    def get_grounding(self) -> tuple:
        with self._lock:
            if self._grounding_model is None or self._grounding_processor is None:
                self._grounding_processor = AutoProcessor.from_pretrained(GROUNDING_MODEL_ID)
                self._grounding_model = AutoModelForZeroShotObjectDetection.from_pretrained(GROUNDING_MODEL_ID).to(
                    self.device
                )
                self._grounding_model.eval()
            return self._grounding_model, self._grounding_processor

    def get_lama(self) -> SimpleLama:
        with self._lock:
            if self._lama is None:
                self._lama = SimpleLama(device=torch.device(self.device))
            return self._lama

    def readiness(self) -> dict:
        return {
            "device": self.device,
            "samLoaded": self._sam_model is not None,
            "groundingLoaded": self._grounding_model is not None,
            "lamaLoaded": self._lama is not None,
            "samModelId": SAM_MODEL_ID,
            "groundingModelId": GROUNDING_MODEL_ID,
            "lamaModelId": "big-lama (simple-lama-inpainting)",
        }

    def cleanup_memory(self) -> None:
        gc.collect()
        if self.device == "cuda" and torch.cuda.is_available():
            torch.cuda.empty_cache()


model_manager = ModelManager()
