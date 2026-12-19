"""Production Ideogram 4.6 Dev GPU Runner for CreativeRush (Modal H100).

Empirically validated across 175+ production ad benchmarks:
  - 9.3B single-stream DiT + Qwen3-VL-8B text encoder, 12 steps, no CFG
  - ~35.7-36.7 GB VRAM in full BF16 on H100 (2.7x faster & 25% cheaper than L40S!)
  - ~4.3s-5.0s per 768x1344 image (~$0.10 MXN/img) | ~6-10s per 1088x1920 HD product (~$0.16 MXN/img)
  - Native multi-reference compositing (`reference_images`) + zero-drift `snapback` editing
  - Strict license scope (LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL Sec. 1(i) & 2(b)):
    Used exclusively inside CreativeRush's Web UI (`AdPipelineWorker`), never exposed as
    a public third-party Model Service / MCP raw inference API.
"""
from __future__ import annotations

import base64
import io
import math
import os
import re
import sys
import time
from pathlib import Path
from typing import Any


# Prompt guardrails empirically learned from 150-image + 21-image Raw UGC audits
_PHONE_FRAME_RE = re.compile(
    r"\b(iphone|smartphone|phone|mobile)\s+(ugc\s+)?(frame|screen\s+frame|mockup\s+frame|border)\b",
    re.IGNORECASE,
)
_CAMERA_OF_SUBJECT_RE = re.compile(
    r"\b(sony\s+fx3|canon\s+r5|arri|red\s+komodo)\s+(photo|shot|portrait|picture)\s+of\b",
    re.IGNORECASE,
)
_TEXT_OR_POSE_EDIT_RE = re.compile(
    r"\b(text|texto|letra|letras|etiqueta|label|typo|ortograf|reescrib|rewrite|sharpen|n[ií]tid|"
    r"corrige|fix\s+text|reprint|background|fondo|escenario|pose|postura|cabeza|head\s+tilt|"
    r"angle|[aá]ngulo|mano|hand|agarr|holding|grip|recolor|color|estilo|style|quitar\s+mancha|remove)\b",
    re.IGNORECASE,
)


def resolve_dimensions(aspect_ratio: str = "9:16", high_res: bool = False) -> tuple[int, int]:
    """Return (width, height) multiples of 32 tuned for Ideogram 4.6 speed + crisp micro-text."""
    ar = str(aspect_ratio or "9:16").strip()
    if ar == "1:1":
        return (1280, 1280) if high_res else (1024, 1024)
    if ar == "16:9":
        return (1920, 1088) if high_res else (1344, 768)
    if ar == "4:5":
        return (1088, 1344) if high_res else (832, 1024)
    # Default 9:16 vertical ad canvas
    return (1088, 1920) if high_res else (768, 1344)


def sanitize_ideogram_prompt(
    prompt: str,
    *,
    style_module: str = "",
    has_product_ref: bool = False,
    is_edit: bool = False,
    crop_character_ref: bool = False,
) -> str:
    """Apply empirically verified prompt guardrails to maximize first-shot pass rate (~95%+)."""
    clean = str(prompt or "").strip()
    if not clean:
        return clean

    # 1. Prevent black iPhone bezel borders around UGC selfies
    clean = _PHONE_FRAME_RE.sub("full-bleed candid smartphone photo", clean)

    # 2. Prevent subject holding a Sony FX3 camera when specifying camera look
    clean = _CAMERA_OF_SUBJECT_RE.sub("candid photo of", clean)

    style = str(style_module or "").strip().lower()

    # 3. Lock Pixar 3D against drifting into photorealism
    if style == "pixar_3d" and not is_edit and "not photorealistic" not in clean.lower():
        clean = f"{clean} Stylized 3D animated Pixar movie character look, NOT photorealistic."

    # 4. Prevent transparent PNG checkerboard bleed on product packshots
    if has_product_ref and not is_edit and not any(
        tok in clean.lower() for tok in ("background", "backdrop", "wall", "room", "kitchen", "bathroom", "marble", "studio", "table", "desk", "outdoor", "fondo")
    ):
        clean = f"{clean} Set in a real solid environment with a clean natural background, zero checkerboard or transparency."

    # 5. Prevent phone border on UGC selfies
    if style == "ugc_realista" and not is_edit and "no phone border" not in clean.lower():
        clean = f"{clean} Full-bleed vertical photo, no phone border or bezel."

    # 6. Break Ideogram 4.6 frontal pose-lock when using a 1:1 cropped character face ref
    if crop_character_ref and not is_edit and "zero frontal mugshot framing" not in clean.lower():
        clean = (
            f"{clean} Use ONLY the face, head, eyes, and character design from the square reference headshot — "
            "completely new dynamic body pose and cinematic camera angle, zero frontal mugshot framing."
        )

    return clean.strip()


def should_use_snapback(instruction: str, explicit_snapback: Any = None) -> bool:
    """Choose snapback=True for localized pixel-locked edits, snapback=False for text/label/pose/bg fixes."""
    if explicit_snapback is not None:
        return bool(explicit_snapback)
    if _TEXT_OR_POSE_EDIT_RE.search(str(instruction or "")):
        return False
    return True


def _decode_b64_image(raw_b64: str, max_pixels: int = 1600 * 1600):
    from PIL import Image, ImageOps

    s = str(raw_b64 or "").strip()
    if "," in s and s.lower().startswith("data:"):
        s = s.split(",", 1)[1]
    blob = base64.b64decode(s)
    raw = Image.open(io.BytesIO(blob))
    if raw.mode in ("P", "LA", "RGBA"):
        bg = Image.new("RGB", raw.size, (255, 255, 255))
        rgba = raw.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = ImageOps.exif_transpose(bg)
    else:
        img = ImageOps.exif_transpose(raw).convert("RGB")
    if max_pixels:
        w, h = img.size
        scale = min(1.0, math.sqrt(max_pixels / float(w * h)))
        nw = max(256, int(w * scale) // 32 * 32)
        nh = max(256, int(h * scale) // 32 * 32)
        if (nw, nh) != (w, h):
            img = img.resize((nw, nh), Image.LANCZOS)
    return img


def _crop_face_square_img(img, *, top_frac: float = 0.04, size_frac: float = 0.40):
    """Crop tight 1:1 head/face square (512x512) from a vertical character hero sheet so Ideogram 4.6
    locks 100% facial identity without copying the 9:16 standing frontal mugshot pose."""
    from PIL import Image

    w, h = img.size
    # If already roughly square, just normalize to 512x512
    if abs(w - h) <= max(w, h) * 0.15:
        return img.resize((512, 512), Image.LANCZOS)
    side = max(128, int(min(w, h * size_frac)))
    cx = w // 2
    cy = int(h * top_frac + side * 0.5)
    x0 = max(0, min(w - side, cx - side // 2))
    y0 = max(0, min(h - side, cy - side // 2))
    return img.crop((x0, y0, x0 + side, y0 + side)).resize((512, 512), Image.LANCZOS)


class Ideogram46Runner:
    """In-memory BF16 Ideogram 4.6 Dev pipeline runner for Modal H100."""

    def __init__(self, model_dir: str = "/models/ideogram-4.6-dev"):
        self.model_dir = str(model_dir)
        self.pipe = None
        self.gpu_name: str | None = None
        self.load_seconds: float | None = None
        self.vram_alloc_gb: float | None = None
        self.vram_reserved_gb: float | None = None
        self.boot_ts: float | None = None
        self._ref_decode_cache: dict[str, Any] = {}

    def start(self) -> None:
        import gc
        import torch
        from diffusers import Ideogram46Pipeline

        os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
        t0 = time.perf_counter()
        if not (Path(self.model_dir) / "model_index.json").exists():
            raise FileNotFoundError(f"IDEOGRAM46_WEIGHTS_MISSING:{self.model_dir}")

        self.pipe = Ideogram46Pipeline.from_pretrained(
            self.model_dir,
            torch_dtype=torch.bfloat16,
            local_files_only=True,
        ).to("cuda")
        if os.environ.get("IDEOGRAM46_USE_COMPILE", "false").strip().lower() == "true":
            try:
                cache_root = Path(os.environ.get("IDEOGRAM46_COMPILE_CACHE_DIR", "/models/torch_compile_cache/h100_ideogram46"))
                cache_root.mkdir(parents=True, exist_ok=True)
                os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", str(cache_root))
                os.environ.setdefault("TORCHINDUCTOR_FX_GRAPH_CACHE", "1")
                self.pipe.transformer = torch.compile(self.pipe.transformer, mode="default")
            except Exception as comp_err:
                print(f"[ideogram46] torch.compile skipped: {comp_err}", flush=True)
        self.load_seconds = round(time.perf_counter() - t0, 2)
        self.boot_ts = round(time.time(), 2)
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
            self.gpu_name = torch.cuda.get_device_name(0)
            self.vram_alloc_gb = round(torch.cuda.memory_allocated() / (1024**3), 2)
            self.vram_reserved_gb = round(torch.cuda.memory_reserved() / (1024**3), 2)
        print(
            f"[ideogram46] loaded BF16 on {self.gpu_name} in {self.load_seconds}s "
            f"(vram={self.vram_alloc_gb}GB, reserved={self.vram_reserved_gb}GB)",
            flush=True,
        )

    def close(self) -> None:
        self.pipe = None
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    def _collect_refs(self, payload: dict[str, Any], *, max_pixels: int = 1280 * 1280) -> list[Any]:
        import hashlib

        raw_refs: list[str] = []
        if isinstance(payload.get("referenceImagesB64"), list):
            for r in payload["referenceImagesB64"]:
                if isinstance(r, str) and r.strip():
                    raw_refs.append(r.strip())
        single = payload.get("referenceImageB64") or payload.get("sourceImageB64")
        if isinstance(single, str) and single.strip() and single.strip() not in raw_refs:
            raw_refs.insert(0, single.strip())
        decoded = []
        for r in raw_refs[:4]:
            key = f"{max_pixels}:{hashlib.sha256(r.encode('ascii', 'ignore')).hexdigest()[:20]}"
            img = self._ref_decode_cache.get(key)
            if img is None:
                img = _decode_b64_image(r, max_pixels=max_pixels)
                if len(self._ref_decode_cache) >= 24:
                    self._ref_decode_cache.clear()
                self._ref_decode_cache[key] = img
            decoded.append(img.copy())
        return decoded

    def generate(self, payload: dict[str, Any]) -> dict[str, Any]:
        import torch

        if self.pipe is None:
            self.start()

        prompt_raw = str(payload.get("prompt") or "").strip()
        if not prompt_raw:
            raise ValueError("IDEOGRAM46_PROMPT_REQUIRED")

        aspect_ratio = str(payload.get("aspectRatio") or "9:16").strip()
        high_res = bool(payload.get("highRes") or payload.get("isProduct"))
        style_module = str(payload.get("styleModule") or "")
        is_edit = bool(payload.get("isEdit"))
        steps = max(4, min(24, int(payload.get("steps") or 12)))
        seed = int(payload.get("seed") or 42)
        snapback = bool(payload.get("snapback", False))

        refs = self._collect_refs(payload, max_pixels=1600 * 1600 if high_res else 1280 * 1280)
        crop_char_ref = bool(payload.get("cropCharacterRef")) and bool(refs) and not is_edit
        if crop_char_ref:
            refs[0] = _crop_face_square_img(refs[0])
        prompt = sanitize_ideogram_prompt(
            prompt_raw,
            style_module=style_module,
            has_product_ref=bool(refs and payload.get("isProduct")),
            is_edit=is_edit,
            crop_character_ref=crop_char_ref,
        )

        w, h = resolve_dimensions(aspect_ratio, high_res=high_res)
        if payload.get("width") and payload.get("height"):
            w = max(256, int(payload["width"]) // 32 * 32)
            h = max(256, int(payload["height"]) // 32 * 32)

        kwargs: dict[str, Any] = {
            "prompt": prompt,
            "num_inference_steps": steps,
            "generator": torch.Generator(device="cuda").manual_seed(seed),
            "snapback": snapback,
        }
        if refs:
            kwargs["reference_images"] = [refs]
            if not is_edit or (payload.get("width") and payload.get("height")):
                kwargs["width"] = w
                kwargs["height"] = h
        else:
            kwargs["width"] = w
            kwargs["height"] = h

        t0 = time.perf_counter()
        vram_peak_gb: float | None = None
        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()

        _worker_dir = str(Path(__file__).resolve().parent)
        if _worker_dir not in sys.path:
            sys.path.insert(0, _worker_dir)
        from spectral_tracing_image import (
            resolve_ideogram46_st_options,
            run_ideogram46_with_spectral_tracing,
        )

        st_opts = resolve_ideogram46_st_options(payload=payload, env=dict(os.environ))
        stage_schedule: list[dict[str, Any]] = []
        if st_opts["enabled"] or bool(payload.get("recordStageSchedule", False)):
            out_img, stage_schedule = run_ideogram46_with_spectral_tracing(
                self.pipe,
                prompt=prompt,
                width=w,
                height=h,
                num_inference_steps=steps,
                seed=seed,
                reference_images=refs or None,
                snapback=snapback,
                options=st_opts,
            )
        else:
            out_img = self.pipe(**kwargs).images[0]
        dt = round(time.perf_counter() - t0, 2)
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            vram_peak_gb = round(torch.cuda.max_memory_allocated() / 1e9, 2)

        buf = io.BytesIO()
        out_img.save(buf, format="JPEG", quality=94, subsampling=0)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return {
            "ok": True,
            "engine": "ideogram_4_6_dev_bf16",
            "provider": "modal_ideogram46",
            "width": out_img.size[0],
            "height": out_img.size[1],
            "steps": steps,
            "snapback": snapback,
            "ref_count": len(refs),
            "elapsed_s": dt,
            "vramPeakGb": vram_peak_gb,
            "spectralTracingEnabled": bool(st_opts["enabled"]),
            "spectralTracingMode": str(st_opts["mode"]),
            "stageSchedule": stage_schedule,
            "image_jpeg_b64": b64,
        }

    def calibrate_spectral_tracing(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self.pipe is None:
            self.start()
        _worker_dir = str(Path(__file__).resolve().parent)
        if _worker_dir not in sys.path:
            sys.path.insert(0, _worker_dir)
        from spectral_tracing_image import calibrate_ideogram46_on_pipe

        return calibrate_ideogram46_on_pipe(
            self.pipe,
            prompts=list(payload.get("prompts") or []),
            width=int(payload.get("width", 1088)),
            height=int(payload.get("height", 1920)),
            start_short_side=int(payload.get("startShortSide", 40)),
            step_delta=int(payload.get("stepDelta", 8)),
            delta=float(payload.get("delta", 0.01)),
            base_seed=int(payload.get("baseSeed", 3000)),
        )

    def _prepare_item(self, payload: dict[str, Any]) -> dict[str, Any]:
        prompt_raw = str(payload.get("prompt") or "").strip()
        if not prompt_raw:
            raise ValueError("IDEOGRAM46_PROMPT_REQUIRED")

        aspect_ratio = str(payload.get("aspectRatio") or "9:16").strip()
        high_res = bool(payload.get("highRes") or payload.get("isProduct"))
        style_module = str(payload.get("styleModule") or "")
        is_edit = bool(payload.get("isEdit"))
        steps = max(4, min(24, int(payload.get("steps") or 12)))
        seed = int(payload.get("seed") or 42)
        snapback = bool(payload.get("snapback", False))

        refs = self._collect_refs(payload, max_pixels=1600 * 1600 if high_res else 1280 * 1280)
        crop_char_ref = bool(payload.get("cropCharacterRef")) and bool(refs) and not is_edit
        if crop_char_ref:
            refs[0] = _crop_face_square_img(refs[0])
        prompt = sanitize_ideogram_prompt(
            prompt_raw,
            style_module=style_module,
            has_product_ref=bool(refs and payload.get("isProduct")),
            is_edit=is_edit,
            crop_character_ref=crop_char_ref,
        )

        w, h = resolve_dimensions(aspect_ratio, high_res=high_res)
        explicit_dims = bool(payload.get("width") and payload.get("height"))
        if explicit_dims:
            w = max(256, int(payload["width"]) // 32 * 32)
            h = max(256, int(payload["height"]) // 32 * 32)

        return {
            "prompt": prompt,
            "w": w,
            "h": h,
            "steps": steps,
            "seed": seed,
            "snapback": snapback,
            "refs": refs,
            "is_edit": is_edit,
            "explicit_dims": explicit_dims,
            "payload": payload,
        }

    @staticmethod
    def _encode_jpeg_b64(out_img) -> str:
        buf = io.BytesIO()
        out_img.save(buf, format="JPEG", quality=94, subsampling=0)
        return base64.b64encode(buf.getvalue()).decode("ascii")

    def _run_true_batch(self, prepared_chunk: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Run a micro-batch of geometry-compatible prompts in ONE H100 forward pass (up to 3.5x faster!)."""
        import concurrent.futures
        import torch

        first = prepared_chunk[0]
        w, h = first["w"], first["h"]
        steps = first["steps"]
        snapback = first["snapback"]
        has_refs = bool(first["refs"])
        pass_dims = (not has_refs) or (not first["is_edit"]) or first["explicit_dims"]

        kwargs: dict[str, Any] = {
            "prompt": [p["prompt"] for p in prepared_chunk],
            "num_inference_steps": steps,
            "generator": [torch.Generator(device="cuda").manual_seed(p["seed"]) for p in prepared_chunk],
            "snapback": snapback,
        }
        if has_refs:
            kwargs["reference_images"] = [p["refs"] for p in prepared_chunk]
        if pass_dims:
            kwargs["width"] = w
            kwargs["height"] = h

        t0 = time.perf_counter()
        vram_peak_gb: float | None = None
        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
        images = self.pipe(**kwargs).images
        if len(images) != len(prepared_chunk):
            raise RuntimeError(f"IDEOGRAM46_BATCH_MISMATCH:{len(images)}!={len(prepared_chunk)}")
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            vram_peak_gb = round(torch.cuda.max_memory_allocated() / 1e9, 2)
        dt_total = time.perf_counter() - t0
        dt_per_img = round(dt_total / max(1, len(prepared_chunk)), 2)

        if len(images) > 1:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, len(images))) as enc_pool:
                b64_list = list(enc_pool.map(self._encode_jpeg_b64, images))
        else:
            b64_list = [self._encode_jpeg_b64(images[0])]

        results: list[dict[str, Any]] = []
        for p, out_img, b64 in zip(prepared_chunk, images, b64_list):
            results.append({
                "ok": True,
                "engine": "ideogram_4_6_dev_bf16",
                "provider": "modal_ideogram46",
                "width": out_img.size[0],
                "height": out_img.size[1],
                "steps": steps,
                "snapback": snapback,
                "ref_count": len(p["refs"]),
                "elapsed_s": dt_per_img,
                "batch_elapsed_s": round(dt_total, 2),
                "batch_size": len(prepared_chunk),
                "batched": len(prepared_chunk) > 1,
                "vramPeakGb": vram_peak_gb,
                "spectralTracingEnabled": False,
                "spectralTracingMode": "off",
                "stageSchedule": [],
                "image_jpeg_b64": b64,
            })
        return results

    def generate_batch(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if self.pipe is None:
            self.start()
        items = list(items or [])
        if not items:
            return []

        max_bs = max(1, min(8, int(os.environ.get("IDEOGRAM46_BATCH_SIZE", "4"))))
        if max_bs <= 1 or len(items) == 1:
            out: list[dict[str, Any]] = []
            for idx, item in enumerate(items):
                try:
                    out.append(self.generate(item))
                except Exception as err:
                    out.append({"ok": False, "index": idx, "error": f"IDEOGRAM46_ITEM_FAILED:{type(err).__name__}:{err}"})
            return out

        _worker_dir = str(Path(__file__).resolve().parent)
        if _worker_dir not in sys.path:
            sys.path.insert(0, _worker_dir)
        from spectral_tracing_image import resolve_ideogram46_st_options

        env_snapshot = dict(os.environ)
        results: list[dict[str, Any] | None] = [None] * len(items)
        # Group compatible items by (w, h, steps, snapback, has_refs, is_edit_auto) while preserving index mapping.
        groups: dict[tuple[Any, ...], list[tuple[int, dict[str, Any]]]] = {}
        sequential_indices: list[int] = []

        for idx, item in enumerate(items):
            try:
                st_opts = resolve_ideogram46_st_options(payload=item, env=env_snapshot)
                if st_opts["enabled"] or bool(item.get("recordStageSchedule", False)):
                    sequential_indices.append(idx)
                    continue
                prep = self._prepare_item(item)
                has_refs = bool(prep["refs"])
                # Note: batching only groups matching geometry & ref presence; edit-without-dims runs solo.
                if prep["is_edit"] and not prep["explicit_dims"]:
                    sequential_indices.append(idx)
                    continue
                # Group identical ref_count too so reference_images tensors align cleanly in diffusers.
                gkey = (prep["w"], prep["h"], prep["steps"], prep["snapback"], has_refs, len(prep["refs"]))
                groups.setdefault(gkey, []).append((idx, prep))
            except Exception as err:
                results[idx] = {"ok": False, "index": idx, "error": f"IDEOGRAM46_ITEM_FAILED:{type(err).__name__}:{err}"}

        for _gkey, entries in groups.items():
            # Cap HD (1088x1920) batches at 2 to stay safely inside 80GB H100 VRAM headroom.
            first_w, first_h = entries[0][1]["w"], entries[0][1]["h"]
            chunk_bs = min(max_bs, 2) if (first_w * first_h >= 1_800_000) else max_bs
            for start in range(0, len(entries), chunk_bs):
                chunk = entries[start : start + chunk_bs]
                if len(chunk) == 1:
                    idx0, _p0 = chunk[0]
                    try:
                        results[idx0] = self.generate(items[idx0])
                    except Exception as err:
                        results[idx0] = {"ok": False, "index": idx0, "error": f"IDEOGRAM46_ITEM_FAILED:{type(err).__name__}:{err}"}
                    continue
                try:
                    batch_out = self._run_true_batch([p for _i, p in chunk])
                    for (idx_i, _p_i), res_i in zip(chunk, batch_out):
                        results[idx_i] = res_i
                except Exception as batch_err:
                    print(f"[ideogram46] GPU micro-batch (n={len(chunk)}) fallback to solo: {batch_err}", flush=True)
                    for idx_i, _p_i in chunk:
                        try:
                            results[idx_i] = self.generate(items[idx_i])
                        except Exception as err:
                            results[idx_i] = {"ok": False, "index": idx_i, "error": f"IDEOGRAM46_ITEM_FAILED:{type(err).__name__}:{err}"}

        for idx in sequential_indices:
            try:
                results[idx] = self.generate(items[idx])
            except Exception as err:
                results[idx] = {"ok": False, "index": idx, "error": f"IDEOGRAM46_ITEM_FAILED:{type(err).__name__}:{err}"}

        return [r if r is not None else {"ok": False, "index": i, "error": "IDEOGRAM46_MISSING_RESULT"} for i, r in enumerate(results)]

    def edit_still(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Edit an existing scene still in-place using Ideogram 4.6 smart snapback."""
        instruction = str(payload.get("instruction") or payload.get("prompt") or "").strip()
        if not instruction:
            raise ValueError("EDIT_INSTRUCTION_REQUIRED")
        source_b64 = str(payload.get("sourceImageB64") or payload.get("referenceImageB64") or "").strip()
        if not source_b64:
            raise ValueError("EDIT_SOURCE_IMAGE_REQUIRED")

        refs: list[str] = [source_b64]
        for extra in (payload.get("extraReferenceImagesB64") or []):
            if isinstance(extra, str) and extra.strip() and extra.strip() not in refs:
                refs.append(extra.strip())
        if payload.get("productImageB64"):
            pb = str(payload["productImageB64"]).strip()
            if pb and pb not in refs:
                refs.append(pb)

        snap = should_use_snapback(instruction, payload.get("snapback"))
        ocr_prefix = str(payload.get("ocrPromptInjection") or "").strip()
        full_prompt = (
            f"Edit the first image following this exact instruction while keeping all unmentioned elements, "
            f"person identity, and natural photographic realism consistent: {instruction}"
        )
        if ocr_prefix:
            full_prompt = f"{full_prompt} {ocr_prefix}"

        edit_payload = {
            **payload,
            "prompt": full_prompt,
            "referenceImagesB64": refs,
            "referenceImageB64": None,
            "sourceImageB64": None,
            "isEdit": True,
            "snapback": snap,
            "highRes": bool(payload.get("highRes", False)),
        }
        return self.generate(edit_payload)
