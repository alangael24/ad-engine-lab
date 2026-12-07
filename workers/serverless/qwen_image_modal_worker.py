#!/usr/bin/env python3
"""CreativeRush Serverless Image Worker — Qwen-Image-2.1 on Modal L40S / A100-40GB / A10G.

Loads directly from `/models/Qwen-Image-2.1` (already committed on `creativerush-models` Volume)
for fast cold starts and ~$0.04 MXN/image cost, keeping H100 GPUs 100% free for H3 Video.
"""
import base64
import io
import os
import time
from pathlib import Path
from typing import Any, Dict

DEFAULT_IMAGE_DIR = "/models/Qwen-Image-2.1"
DEFAULT_IMAGE_REPO = "Qwen/Qwen-Image-2.1"


def resolve_image_dims(aspect_ratio: str = "9:16") -> tuple[int, int]:
    ratio = str(aspect_ratio or "9:16").strip()
    if ratio == "16:9":
        return (1280, 720)
    if ratio == "1:1":
        return (1024, 1024)
    return (768, 1344)  # Crisp 9:16 vertical divisible by 16


class QwenImageRunner:
    """Warm GPU runner for Qwen-Image-2.1 (T2I + reference-guided product keyframes)."""

    def __init__(self, model_dir: str = DEFAULT_IMAGE_DIR):
        self.model_dir = model_dir
        self.pipe = None

    def start(self) -> None:
        import torch
        from diffusers import DiffusionPipeline

        src = self.model_dir if (Path(self.model_dir) / "model_index.json").exists() else DEFAULT_IMAGE_REPO
        dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
        self.pipe = DiffusionPipeline.from_pretrained(src, torch_dtype=dtype)
        if torch.cuda.is_available():
            vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
            if vram_gb < 65:
                self.pipe.enable_model_cpu_offload()
            else:
                self.pipe.to("cuda")

    def generate(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        prompt = str(payload.get("prompt") or "").strip()
        if not prompt:
            raise ValueError("IMAGE_PROMPT_REQUIRED")
        if self.pipe is None:
            self.start()

        width, height = resolve_image_dims(payload.get("aspectRatio", "9:16"))
        steps = max(4, min(40, int(payload.get("steps") or 14)))
        seed = int(payload.get("seed") or int(time.time() * 1000) % 2_147_483_647)

        import torch
        gen = torch.Generator(device="cpu").manual_seed(seed)

        t0 = time.perf_counter()
        result = self.pipe(
            prompt=prompt,
            width=width,
            height=height,
            num_inference_steps=steps,
            generator=gen,
        )
        img = result.images[0].convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=92)
        elapsed_s = round(time.perf_counter() - t0, 3)

        return {
            "ok": True,
            "engine": "qwen_image_2_1",
            "width": width,
            "height": height,
            "steps": steps,
            "seed": seed,
            "elapsed_s": elapsed_s,
            "image_jpeg_b64": base64.b64encode(buf.getvalue()).decode("ascii"),
        }

    def close(self) -> None:
        self.pipe = None
