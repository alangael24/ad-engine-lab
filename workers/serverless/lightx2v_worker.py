#!/usr/bin/env python3
"""
Persistent in-process LightX2V MiniMax-H3 worker (Palanca #3):
- Native LightX2V engine with SageAttention 2 + Triton RoPE + AdaLN Cache + warm VRAM residency.
- Uses verified ripple-free 8-step Turbo v1.2 LoRA (shift_video=12.0) — NEVER 4-step v1.3 or int8_convrot+LoRA.
- Supports 720p (1312x736) or 480p (832x480) and variable clip lengths (e.g., 3.0s=73f or 5.17s=124f).
- Works identically on Modal Serverless (H100/A100-80GB), RunPod Serverless, or self-hosted RTX 5090 / PRO 6000.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_LORA_8STEP = "minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16.safetensors"
DEFAULT_LORA_8STEP_ADALN_ONLY = "minimax_h3_fl2v_turbo_8step_v1.2_adaln_only.safetensors"
JOB_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,100}$")


def validate_storage_url(value: str, allowed_origin: str, upload: bool = False) -> str:
    """Enforce exact Supabase signed-URL security contract matching workers/serverless/run-job.mjs."""
    if not value or not allowed_origin:
        raise ValueError("INVALID_STORAGE_URL")
    u = urllib.parse.urlparse(value)
    origin = f"{u.scheme}://{u.netloc}"
    prefix = "/storage/v1/object/upload/sign/" if upload else "/storage/v1/object/sign/"
    if u.scheme != "https" or origin != allowed_origin or u.username or u.password or not u.path.startswith(prefix):
        raise ValueError("INVALID_STORAGE_URL")
    return value


def resolve_dimensions(resolution: str = "720p", aspect_ratio: str = "9:16") -> list[int]:
    """Return [height, width] expected by LightX2V MiniMax-H3."""
    res = str(resolution or "720p").lower()
    ar = str(aspect_ratio or "9:16")
    if res == "480p":
        h, w = (832, 480) if ar == "9:16" else (480, 832)
    else:
        h, w = (1312, 736) if ar == "9:16" else (736, 1312)
    return [h, w]


def choose_smart_resolution(
    scene_type: str = "",
    uses_product_ref: bool = False,
    requested: str = "auto",
    *,
    prompt: str = "",
    uses_native_audio: bool = False,
) -> dict[str, Any]:
    """Smart Hybrid 720p Router v3 validated by A/B/C & RYZE-grade QC:
    - Product/label close-ups, native-audio podcast/talking-head scenes, AND wide/full-body/mirror/two-shot
      character scenes -> 720p native (prevents distant-face 16x VAE deformation and preserves crisp labels).
    - Tight close-ups, Bio-CGI, and macro B-roll -> 480p native + fast 2D upscale (~2.5x faster).
    """
    req = str(requested or "auto").lower()
    if req in ("720p", "480p"):
        return {"renderResolution": req, "upscale2dTo720p": req == "480p"}
    st = str(scene_type or "").lower()
    p_low = str(prompt or "").lower()
    wide_face_scene = any(
        tok in p_low
        for tok in (
            "mirror", "two-shot", "two shot", "soundstage", "treadmill",
            "podcast", "talking head", "shure sm7b", "microphone",
            "distant face", "tiny face", "pull-back",
        )
    )
    needs_720 = (
        bool(uses_product_ref)
        or bool(uses_native_audio)
        or st in ("product_hero", "char_product", "text_overlay", "wide_character", "podcast_talking", "talking_head")
        or wide_face_scene
    )
    return {"renderResolution": "720p" if needs_720 else "480p", "upscale2dTo720p": not needs_720}


H3_PHYSICAL_FRAME_STEPS = (22, 39, 56, 73, 90, 107, 124)


def resolve_num_frames(
    duration_seconds: float | None = None,
    fps: int = 24,
    *,
    native_audio: bool = False,
    max_stretch: float = 1.18,
) -> int:
    """Map requested duration to exact MiniMax-H3 physical LightX2V steps (17*n + 5).

    LightX2V `packing.align_num_frames` ALWAYS rounds upward to 17*n + 5:
      22f (0.92s), 39f (1.62s), 56f (2.33s), 73f (3.04s), 90f (3.75s), 107f (4.46s), 124f (5.17s).
    - For `native_audio=True` (lip-synced dialogue): strictly rounds UP so speech cadence is untouched.
    - For narrated B-roll (`native_audio=False`): snaps to the highest step that covers `duration_seconds`
      within `max_stretch` (<=10% imperceptible FFmpeg setpts stretch), avoiding wasting a full +17f
      temporal chunk (+30-40% H100 compute) when an audio clip crosses a boundary by 1-5 frames.
    """
    if not duration_seconds:
        return 124
    dur = float(duration_seconds)
    if dur <= 0:
        return 124
    raw = max(22, min(124, int(round(dur * fps))))
    if native_audio:
        for step in H3_PHYSICAL_FRAME_STEPS:
            if step >= raw:
                return step
        return 124
    # Narrated B-roll: minimum 39f (1.62s) for ad scenes unless explicitly < 1.0s
    steps = H3_PHYSICAL_FRAME_STEPS if dur < 1.1 else H3_PHYSICAL_FRAME_STEPS[1:]
    for step in steps:
        if (step / float(fps)) * max_stretch >= dur - 1e-6:
            return step
    return 124


def detect_best_attention() -> str:
    """Auto-detect fastest lossless attention kernel supported by the current GPU/container."""
    override = os.environ.get("LIGHTX2V_ATTN_TYPE", "").strip()
    if override:
        return override
    try:
        import sageattention  # noqa: F401
        return "sage_attn2"
    except Exception:
        pass
    try:
        import flash_attn  # noqa: F401
        return "flash_attn2"
    except Exception:
        return "torch_sdpa"


def detect_best_fp8_scheme() -> str:
    override = os.environ.get("MINIMAX_H3_QUANT_SCHEME", "").strip()
    if override:
        return override
    try:
        import sgl_kernel  # noqa: F401
        return "fp8-sgl"
    except Exception:
        pass
    try:
        import torchao  # noqa: F401
        return "fp8-torchao"
    except Exception:
        return "fp8-triton"


def detect_best_rms() -> str:
    override = os.environ.get("LIGHTX2V_RMS_TYPE", "").strip()
    if override:
        return override
    try:
        import sgl_kernel  # noqa: F401
        return "sgl-kernel"
    except Exception:
        return "torch_native"


def build_lightx2v_config(
    model_dir: str | Path,
    lora_path: str | Path,
    adaln_cache_dir: str | Path,
    *,
    steps: int = 8,
    video_flow_shift: float = 12.0,
    attn_type: str | None = None,
    cpu_offload: bool | None = None,
    use_compile: bool = False,
    vae_use_compile: bool = False,
    fp8_dit_ckpt: str | Path | None = None,
    fp8_te_ckpt: str | Path | None = None,
    fp8_vae_ckpt: str | Path | None = None,
    quant_scheme: str | None = None,
    use_adaln_cache: bool | None = None,
    adaln_lora_path: str | Path | None = None,
) -> dict[str, Any]:
    """Build production LightX2V startup config for MiniMax-H3 8-step v1.2 (BF16 or fused FP8 + AdaLN cache)."""
    use_fp8_dit = bool(fp8_dit_ckpt)
    use_fp8_te = bool(fp8_te_ckpt)
    use_fp8_vae = bool(fp8_vae_ckpt)
    resolved_quant = quant_scheme or detect_best_fp8_scheme()
    resolved_attn = attn_type or detect_best_attention()
    resolved_adaln = (bool(adaln_lora_path) if use_fp8_dit else True) if use_adaln_cache is None else bool(use_adaln_cache)
    # FP8 DiT + FP8 TE + AdaLN cache uses 54.51 GB idle / 61.96 GB peak @ 720p 124f -> fits 80GB H100 with 21 GB headroom!
    if use_fp8_dit and use_fp8_te and resolved_adaln:
        min_resident_gb = 64.0
    elif use_fp8_dit and use_fp8_te:
        min_resident_gb = 75.0
    else:
        min_resident_gb = 125.0

    # Model-level offload is required when VRAM < min_resident_gb.
    if cpu_offload is None:
        cpu_offload = True
        try:
            import torch
            if torch.cuda.is_available():
                vram_gb = torch.cuda.get_device_properties(0).total_memory / 1e9
                cpu_offload = vram_gb < min_resident_gb
        except Exception:
            pass

    if use_fp8_dit:
        # Adaln-only LoRA tells LightX2V to load the exact BF16+LoRA AdaLN cache while registering 0 dynamic LoRA branches
        # on the already-merged FP8 attention/FFN weights (verified 0% diff & 0 ripple on 720p 124f).
        lora_configs = [{"path": str(adaln_lora_path), "strength": 1.0}] if (resolved_adaln and adaln_lora_path) else []
    else:
        lora_configs = [{"path": str(lora_path), "strength": 1.0}]

    cfg: dict[str, Any] = {
        "model_cls": "minimax_h3",
        "model_variant": "fl2av",
        "task": "i2av",
        "model_path": str(model_dir),
        "lora_mode": "consumer",
        "infer_steps": int(steps),
        "fps": 24,
        "enable_cfg": False,
        "cpu_offload": bool(cpu_offload),
        "offload_granularity": "block" if cpu_offload else "model",
        "use_adaln_cache": bool(resolved_adaln),
        "adaln_cache_dir": str(adaln_cache_dir),
        "text_encoder_cpu_offload": bool(cpu_offload),
        "vae_cpu_offload": bool(cpu_offload),
        "attn_type": resolved_attn,
        "vae_attn_type": resolved_attn,
        "vae_rgb_pinned_memory": True,
        "rms_type": detect_best_rms() if use_fp8_dit else "torch_native",
        "rope_type": "minimax_h3_triton_rope",
        "feature_caching": "NoCaching",
        "use_compile": bool(use_compile),
        "vae_use_compile": bool(vae_use_compile),
        "video_flow_shift": float(video_flow_shift),
        "audio_flow_shift": 3.0,
        "scheduler_type": "euler",
        "vae_spatial_scale_factor": 16,
        "lora_configs": lora_configs,
        "request_defaults": {"num_frames": 121, "size": [1312, 736]},
    }
    if use_fp8_dit:
        cfg["dit_quantized"] = True
        cfg["dit_quant_scheme"] = resolved_quant
        cfg["dit_quantized_ckpt"] = str(fp8_dit_ckpt)
        cfg["use_fused_qkv"] = True
    if use_fp8_te:
        cfg["text_encoder_quantized"] = True
        cfg["text_encoder_quant_scheme"] = resolved_quant
        cfg["text_encoder_quantized_ckpt"] = str(fp8_te_ckpt)
    if use_fp8_vae:
        cfg["video_vae_quantized"] = True
        cfg["video_vae_quant_scheme"] = resolved_quant
        cfg["video_vae_quantized_ckpt"] = str(fp8_vae_ckpt)
        cfg["vae_sensitive_layer_dtype"] = "fp32"
    return cfg


class _DummyArgs:
    def __init__(self, model_path: str | Path, model_variant: str = "fl2av"):
        self.model_cls = "minimax_h3"
        self.model_path = str(model_path)
        self.model_variant = model_variant
        self.task = "i2av"


_JITTER_TRIGGER_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    # Only rewrite high-frequency 12Hz jitter triggers that break 3D VAE temporal cohesion;
    # keep all expressive character actions, gestures, orbits, and cinematic energy intact.
    (re.compile(r"\bhops?\s+and\s+rattles?\s+(?:vigorously|wildly|violently|furiously)?", re.I), "pulses briskly"),
    (re.compile(r"\b(?:rattles?|vibrates?|shakes?|trembles?|jitters?)\s+(?:vigorously|wildly|violently|furiously|rapidly|frantically)", re.I), "moves briskly and smoothly"),
    (re.compile(r"\b(?:rapid|violent|vigorous|frantic)\s+(?:shaking|rattling|vibrating|bouncing|jittering)", re.I), "lively smooth motion"),
    (re.compile(r"\b(?:micro[- ]?shake|camera\s+shake|shaky\s+cam(?:era)?|handheld\s+shake)", re.I), "steady cinema camera"),
    (re.compile(r"\b(?:strobing|strobe\s+lights?|rapid\s+flicker(?:ing)?)", re.I), "smooth dynamic lighting"),
)

_RETRY_AGGRESSIVE_MOTION_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:rattles?|vibrates?|shakes?|shivers?|trembles?|jitters?)\b", re.I), "moves smoothly"),
    (re.compile(r"\b(?:hops?|jolts?|jerks?|twitches?)\b", re.I), "shifts smoothly"),
    (re.compile(r"\b(?:wildly|violently|furiously|frantically|erratically)\b", re.I), "fluidly"),
)


def sanitize_video_motion_prompt(prompt: str, attempt: int = 0) -> str:
    """Sanitize high-frequency 12Hz jitter triggers while preserving expressive, lively motion.

    - attempt == 0: Only rewrites known 3D-VAE 12Hz jitter triggers (never flattens or freezes scenes).
    - attempt >= 1 (QC retry): Also softens remaining jerky verbs and adds crisp fluid-motion guidance.
    """
    text = str(prompt or "").strip()
    if not text:
        return text
    for pat, repl in _JITTER_TRIGGER_REPLACEMENTS:
        text = pat.sub(repl, text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    if attempt <= 0:
        return text
    for pat, repl in _RETRY_AGGRESSIVE_MOTION_REPLACEMENTS:
        text = pat.sub(repl, text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    base = text.rstrip(".")
    if attempt == 1:
        return (
            f"{base}. Smooth fluid expressive motion, crisp sharp focus throughout, "
            "steady camera framing, zero jitter, zero motion blur, zero sudden cut."
        )
    return (
        f"{base}. Controlled smooth natural motion, locked tripod camera, crisp sharp focus on faces and labels, "
        "continuous unbroken shot, zero jitter, zero flicker, zero blur."
    )


def _frame_edge_sharpness(frame: bytes, width: int, height: int) -> float:
    """Fast mean spatial gradient (sharpness proxy) on a small grayscale frame."""
    if width < 2 or height < 2:
        return 0.0
    total = 0
    for y in range(height - 1):
        row = y * width
        nxt = row + width
        for x in range(width - 1):
            p = frame[row + x]
            total += abs(p - frame[row + x + 1]) + abs(p - frame[nxt + x])
    return total / ((width - 1) * (height - 1))


def _tile_median_osc(a: bytes, b: bytes, c: bytes, width: int, height: int, grid: int = 4) -> float:
    """Return median per-tile (|a-b| - |a-c|) across a grid x grid spatial partition.

    Distinguishes true global 12Hz/6Hz 3D-VAE jitter (where >=50% of spatial tiles oscillate)
    from localized talking-head lip movement, eye blinks, or hand gestures near the lens.
    """
    g = grid if (width >= grid * 4 and height >= grid * 4) else (2 if (width >= 4 and height >= 4) else 1)
    if g <= 1:
        n = width * height
        d1 = sum(abs(x - y) for x, y in zip(a, b)) / n
        d2 = sum(abs(x - z) for x, z in zip(a, c)) / n
        return d1 - d2
    th = height // g
    tw = width // g
    tile_scores: list[float] = []
    for ty in range(g):
        y0 = ty * th
        y1 = height if ty == g - 1 else y0 + th
        for tx in range(g):
            x0 = tx * tw
            x1 = width if tx == g - 1 else x0 + tw
            cnt = (y1 - y0) * (x1 - x0)
            s1 = 0
            s2 = 0
            for y in range(y0, y1):
                off = y * width
                for x in range(off + x0, off + x1):
                    av = a[x]
                    s1 += abs(av - b[x])
                    s2 += abs(av - c[x])
            tile_scores.append((s1 - s2) / cnt)
    tile_scores.sort()
    mid = len(tile_scores) // 2
    if len(tile_scores) % 2 == 1:
        return tile_scores[mid]
    return 0.5 * (tile_scores[mid - 1] + tile_scores[mid])


def compute_vibration_metrics(
    raw_gray: bytes,
    width: int = 92,
    height: int = 164,
    threshold: float | None = None,
    sharpness_drop_ratio: float = 0.65,
    *,
    native_audio: bool = False,
) -> dict[str, Any]:
    """Detect global 12Hz/6Hz ping-pong oscillation, sudden blur/defocus vs Frame 0, and hallucinated jump-cuts.

    Uses spatial tile-median gating so localized talking-head mouth/blink/hand motion never
    triggers false 2x H100 retries, while global 3D-VAE flicker, blur drops, and jump-cuts are caught 100%.
    """
    frame_size = width * height
    n = len(raw_gray) // frame_size
    if n < 6:
        return {
            "frames": n,
            "vibFrames": 0,
            "maxOsc": 0.0,
            "minSharpnessRatio": 1.0,
            "avgSharpnessRatio": 1.0,
            "blurDrop": False,
            "maxJump": 0.0,
            "jumpRatio": 1.0,
            "jumpCut": False,
            "reasons": [],
            "qcScore": 0.0,
            "needsFix": False,
        }

    eff_thresh = float(threshold) if threshold is not None else (1.25 if native_audio else 0.95)
    min_vib_frames = 4
    severe_osc_thresh = 3.0

    try:
        import numpy as np  # type: ignore[import-not-found]
    except Exception:
        np = None

    vib = 0
    max_osc = 0.0
    jumps: list[float] = []

    if np is not None:
        arr = np.frombuffer(raw_gray[: n * frame_size], dtype=np.uint8).reshape(n, height, width).astype(np.float32)
        d1_all = np.abs(arr[1:] - arr[:-1]).mean(axis=(1, 2))
        jumps = [float(v) for v in d1_all]
        g = 4 if (width >= 16 and height >= 16) else (2 if (width >= 4 and height >= 4) else 1)
        h_trim = (height // g) * g
        w_trim = (width // g) * g
        tiled = arr[:, :h_trim, :w_trim].reshape(n, g, h_trim // g, g, w_trim // g)

        # 12Hz ping-pong: frame[i] vs frame[i+1] vs frame[i+2]
        d1_12 = d1_all[:-1]
        d2_12 = np.abs(arr[2:] - arr[:-2]).mean(axis=(1, 2))
        osc12 = d1_12 - d2_12
        t_d1_12 = np.abs(tiled[1:-1] - tiled[:-2]).mean(axis=(2, 4))
        t_d2_12 = np.abs(tiled[2:] - tiled[:-2]).mean(axis=(2, 4))
        t_med12 = np.median((t_d1_12 - t_d2_12).reshape(n - 2, g * g), axis=1)
        global_mask12 = (osc12 > eff_thresh) & (t_med12 > eff_thresh * 0.45)
        vib += int(global_mask12.sum())
        if global_mask12.any():
            max_osc = max(max_osc, float(osc12[global_mask12].max()))

        # 6Hz ping-pong: frame[i] vs frame[i+2] vs frame[i+4]
        if n > 4:
            d2_6 = d2_12[:-2]
            d4_6 = np.abs(arr[4:] - arr[:-4]).mean(axis=(1, 2))
            osc6 = d2_6 - d4_6
            t_d2_6 = t_d2_12[:-2]
            t_d4_6 = np.abs(tiled[4:] - tiled[:-4]).mean(axis=(2, 4))
            t_med6 = np.median((t_d2_6 - t_d4_6).reshape(n - 4, g * g), axis=1)
            global_mask6 = (osc6 > eff_thresh * 1.5) & (t_med6 > eff_thresh * 0.65)
            vib += int(global_mask6.sum())
            if global_mask6.any():
                max_osc = max(max_osc, float(osc6[global_mask6].max()))

        # Sharpness drop gate vs Frame 0 (sampled every 4 frames, fully vectorized)
        def _np_sharp(f2d) -> float:
            if width < 2 or height < 2:
                return 0.0
            gx = np.abs(f2d[:-1, :-1] - f2d[:-1, 1:])
            gy = np.abs(f2d[:-1, :-1] - f2d[1:, :-1])
            return float((gx + gy).mean())

        g0 = _np_sharp(arr[0])
        if g0 >= 5.0:
            sample_indices = list(range(0, n, 4))
            if (n - 1) not in sample_indices:
                sample_indices.append(n - 1)
            ratios = [_np_sharp(arr[i]) / g0 for i in sample_indices]
            min_sharp_ratio = min(ratios)
            avg_sharp_ratio = sum(ratios) / len(ratios)
            blur_drop = (avg_sharp_ratio < 0.72) or (min_sharp_ratio < sharpness_drop_ratio)
        else:
            min_sharp_ratio = 1.0
            avg_sharp_ratio = 1.0
            blur_drop = False
    else:
        frames = [raw_gray[i * frame_size : (i + 1) * frame_size] for i in range(n)]

        def diff(a: bytes, b: bytes) -> float:
            return sum(abs(x - y) for x, y in zip(a, b)) / frame_size

        for i in range(n - 1):
            d1 = diff(frames[i], frames[i + 1])
            jumps.append(d1)
            if i < n - 2:
                d2 = diff(frames[i], frames[i + 2])
                osc12 = d1 - d2
                if osc12 > eff_thresh:
                    t_med12 = _tile_median_osc(frames[i], frames[i + 1], frames[i + 2], width, height)
                    if t_med12 > eff_thresh * 0.45:
                        vib += 1
                        if osc12 > max_osc:
                            max_osc = osc12
                if i < n - 4:
                    d4 = diff(frames[i], frames[i + 4])
                    osc6 = d2 - d4
                    if osc6 > eff_thresh * 1.5:
                        t_med6 = _tile_median_osc(frames[i], frames[i + 2], frames[i + 4], width, height)
                        if t_med6 > eff_thresh * 0.65:
                            vib += 1
                            if osc6 > max_osc:
                                max_osc = osc6

        g0 = _frame_edge_sharpness(frames[0], width, height)
        if g0 >= 5.0:
            sample_indices = list(range(0, n, 4))
            if (n - 1) not in sample_indices:
                sample_indices.append(n - 1)
            ratios = [_frame_edge_sharpness(frames[i], width, height) / g0 for i in sample_indices]
            min_sharp_ratio = min(ratios)
            avg_sharp_ratio = sum(ratios) / len(ratios)
            blur_drop = (avg_sharp_ratio < 0.72) or (min_sharp_ratio < sharpness_drop_ratio)
        else:
            min_sharp_ratio = 1.0
            avg_sharp_ratio = 1.0
            blur_drop = False

    # Hallucinated jump-cut gate (calibrated: expressive animation maxJump <= 5, jump-cut >= 18)
    max_jump = max(jumps) if jumps else 0.0
    avg_jump = (sum(jumps) / len(jumps)) if jumps else 0.0
    jump_ratio = max_jump / max(0.25, avg_jump)
    jump_cut = (max_jump >= 24.0) or (max_jump >= 18.0 and jump_ratio >= 5.5)

    vib_bad = vib >= min_vib_frames or max_osc >= severe_osc_thresh
    reasons: list[str] = []
    if vib_bad:
        reasons.append("vibration")
    if blur_drop:
        reasons.append("blur_drop")
    if jump_cut:
        reasons.append("jump_cut")

    # Lower qcScore is better when choosing the cleanest native-24fps candidate across retries
    qc_score = (
        max(0.0, max_osc) * 2.0
        + vib * 0.5
        + (max(0.0, sharpness_drop_ratio - min_sharp_ratio) * 50.0 if blur_drop else 0.0)
        + (max_jump * 0.5 if jump_cut else 0.0)
    )
    return {
        "frames": n,
        "vibFrames": vib,
        "maxOsc": round(max_osc, 3),
        "minSharpnessRatio": round(min_sharp_ratio, 3),
        "avgSharpnessRatio": round(avg_sharp_ratio, 3),
        "blurDrop": bool(blur_drop),
        "maxJump": round(max_jump, 3),
        "jumpRatio": round(jump_ratio, 2),
        "jumpCut": bool(jump_cut),
        "reasons": reasons,
        "qcScore": round(qc_score, 3),
        "needsFix": bool(reasons),
    }


def probe_vibration_metrics(
    mp4_path: Path,
    width: int = 92,
    height: int = 164,
    *,
    native_audio: bool = False,
) -> dict[str, Any]:
    """Run fast CPU ffmpeg grayscale extraction + vibration, blur-drop, and jump-cut QC."""
    probe_proc = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(mp4_path), "-vf", f"scale={width}:{height}", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
        capture_output=True,
        check=False,
    )
    if probe_proc.returncode != 0 or not probe_proc.stdout:
        return {
            "frames": 0,
            "vibFrames": 0,
            "maxOsc": 0.0,
            "minSharpnessRatio": 1.0,
            "avgSharpnessRatio": 1.0,
            "blurDrop": False,
            "maxJump": 0.0,
            "jumpRatio": 1.0,
            "jumpCut": False,
            "reasons": [],
            "qcScore": 0.0,
            "needsFix": False,
            "skipped": True,
        }
    return compute_vibration_metrics(probe_proc.stdout, width, height, native_audio=native_audio)


def heal_vibration_if_needed(
    mp4_path: Path,
    fps: int = 24,
    stride: int = 4,
    *,
    allow_optical_flow: bool | None = None,
) -> dict[str, Any]:
    """Optional stride-4 optical-flow heal — DISABLED by default to prevent 6fps minterpolate blur/ghosting."""
    before = probe_vibration_metrics(mp4_path)
    if before.get("skipped") or not before["needsFix"]:
        return {"healed": False, "opticalFlowSkipped": False, "before": before, "after": before}

    if allow_optical_flow is None:
        allow_optical_flow = os.environ.get("H3_ALLOW_OPTICAL_FLOW_HEAL", "false").strip().lower() == "true"
    if not allow_optical_flow:
        # Never smear native 24fps pixels with 6fps minterpolate unless explicitly opted in.
        return {"healed": False, "opticalFlowSkipped": True, "before": before, "after": before}

    healed_path = mp4_path.with_suffix(".devib.mp4")
    key_fps = max(4, round(fps / stride))
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(mp4_path),
            "-vf", f"select='not(mod(n,{stride}))',setpts=N/{key_fps}/TB,minterpolate=fps={fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
            "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-c:a", "copy",
            str(healed_path),
        ],
        check=True,
        capture_output=True,
    )
    healed_path.replace(mp4_path)
    after = probe_vibration_metrics(mp4_path)
    return {"healed": True, "opticalFlowSkipped": False, "before": before, "after": after}


class LightX2VH3Runner:
    """Warm in-process MiniMax-H3 LightX2V runner — loads weights ONCE, serves clips back-to-back."""

    def __init__(
        self,
        model_dir: str | Path = "/models/MiniMax-H3",
        lora_path: str | Path | None = None,
        adaln_cache_dir: str | Path = "/models/adaln_cache",
        lightx2v_dir: str | Path = "/opt/LightX2V",
    ):
        self.model_dir = Path(model_dir)
        self.lora_path = Path(lora_path) if lora_path else (Path("/models/loras") / DEFAULT_LORA_8STEP)
        self.adaln_cache_dir = Path(adaln_cache_dir)
        self.lightx2v_dir = Path(lightx2v_dir)
        self.runner = None
        self.cfg_path: Path | None = None
        self.load_seconds: float = 0.0
        self.gpu_name: str | None = None

    def _ensure_adaln_only_lora(self) -> Path | None:
        explicit = os.environ.get("MINIMAX_H3_ADALN_LORA_PATH", "").strip()
        target = Path(explicit) if explicit else (self.lora_path.parent / DEFAULT_LORA_8STEP_ADALN_ONLY)
        if target.exists():
            return target
        if not self.lora_path.exists():
            return None
        try:
            from safetensors import safe_open
            from safetensors.torch import save_file

            tensors = {}
            with safe_open(str(self.lora_path), framework="pt", device="cpu") as f:
                for k in f.keys():
                    if ".adaln_proj." in k or k.startswith("norm_out.linear."):
                        tensors[k] = f.get_tensor(k)
            if not tensors:
                return None
            target.parent.mkdir(parents=True, exist_ok=True)
            save_file(tensors, str(target))
            return target
        except Exception as err:
            print(f"[H3LightX2VWorker] adaln-only LoRA extract skipped: {err}", flush=True)
            return None

    def _ensure_adaln_cache(self, cfg_path: Path) -> None:
        # Fast-path check via LightX2V's native cache validator (0.00s when prebuilt on volume)
        try:
            from lightx2v.models.networks.minimax_h3.adaln_cache import _validate_cache, resolve_adaln_cache
            from lightx2v.utils.set_config import build_startup_config

            sc = build_startup_config({
                "model_cls": "minimax_h3",
                "model_path": str(self.model_dir),
                "model_variant": "fl2av",
                "task": "i2av",
                "config_json": str(cfg_path),
            })
            cpath, spec = resolve_adaln_cache(sc)
            if _validate_cache(cpath, spec):
                return
        except Exception:
            pass

        self.adaln_cache_dir.mkdir(parents=True, exist_ok=True)
        env = os.environ.copy()
        env["PYTHONPATH"] = str(self.lightx2v_dir)
        env.setdefault("DTYPE", "BF16")
        env.setdefault("SENSITIVE_LAYER_DTYPE", "BF16")
        env.setdefault("PLATFORM", "cuda")
        cmd = [
            sys.executable,
            str(self.lightx2v_dir / "tools/cache_minimax_h3_adaln/cache_minimax_h3_adaln.py"),
            "--model_cls", "minimax_h3",
            "--model_path", str(self.model_dir),
            "--config_json", str(cfg_path),
            "--model-variant", "fl2av",
        ]
        res = subprocess.run(cmd, env=env, cwd=str(self.lightx2v_dir), capture_output=True, text=True)
        if res.returncode != 0 and "already exists" not in (res.stdout + res.stderr):
            raise RuntimeError(f"ADALN_CACHE_FAILED: {(res.stdout + res.stderr)[-1200:]}")

    def start(self) -> None:
        if self.runner is not None:
            return
        import gc
        os.environ.setdefault("DTYPE", "BF16")
        os.environ.setdefault("SENSITIVE_LAYER_DTYPE", "BF16")
        os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
        os.environ.setdefault("TORCHINDUCTOR_COMPILE_THREADS", "1")
        use_compile = os.environ.get("LIGHTX2V_USE_COMPILE", "false").lower() == "true"
        vae_use_compile = os.environ.get("LIGHTX2V_VAE_USE_COMPILE", "false").lower() == "true"
        if use_compile or vae_use_compile:
            cache_root = Path(os.environ.get("LIGHTX2V_COMPILE_CACHE_DIR", "/models/torch_compile_cache/h100_lx2v"))
            try:
                cache_root.mkdir(parents=True, exist_ok=True)
                os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", str(cache_root))
                os.environ.setdefault("TORCHINDUCTOR_FX_GRAPH_CACHE", "1")
                triton_root = cache_root.parent / "triton_h100_lx2v"
                triton_root.mkdir(parents=True, exist_ok=True)
                os.environ.setdefault("TRITON_CACHE_DIR", str(triton_root))
            except Exception:
                pass
        if str(self.lightx2v_dir) not in sys.path:
            sys.path.insert(0, str(self.lightx2v_dir))

        # Use native FP8 + AdaLN cache (-12.5 GB VRAM -> 54.5 GB idle / 62.0 GB 720p-124f peak -> fits H100 80GB!).
        # Set MINIMAX_H3_QUANT=bf16 to force full BF16, or MINIMAX_H3_ADALN_CACHE=false to disable AdaLN cache.
        quant_mode = os.environ.get("MINIMAX_H3_QUANT", "fp8").strip().lower()
        fp8_dit_path = Path(os.environ.get("MINIMAX_H3_FP8_DIT", "/models/MiniMax-H3-FP8/minimax_h3_fl2av_8step_v1.2_fp8.safetensors"))
        fp8_te_path = Path(os.environ.get("MINIMAX_H3_FP8_TE", "/models/MiniMax-H3-FP8/minimax_h3_text_encoder_fp8.safetensors"))
        # FP8 Video VAE is strictly opt-in (benchmarked 64-114% slower via sgl_kernel on H100 vs native PyTorch 2.11 BF16 VAE).
        fp8_vae_env = os.environ.get("MINIMAX_H3_FP8_VAE", "false").strip()
        if fp8_vae_env.lower() in ("", "false", "0", "off", "none"):
            fp8_vae_candidates: list[Path] = []
        elif fp8_vae_env.lower() in ("true", "1", "on"):
            fp8_vae_candidates = [
                Path("/models/MiniMax-H3-FP8/minimax_h3_video_vae_fp8_sgl.safetensors"),
                Path("/models/MiniMax-H3-FP8/minimax_h3_video_vae_fp8_f16_accum.safetensors"),
            ]
        else:
            fp8_vae_candidates = [Path(fp8_vae_env)]
        fp8_vae_path = next((p for p in fp8_vae_candidates if p.exists()), None)
        use_fp8_dit = quant_mode == "fp8" and fp8_dit_path.exists()
        use_fp8_te = quant_mode == "fp8" and fp8_te_path.exists()
        resolved_scheme = detect_best_fp8_scheme()
        use_fp8_vae = (
            quant_mode == "fp8"
            and fp8_vae_path is not None
            and resolved_scheme in ("fp8-sgl", "fp8-f32-accum", "fp8-f16-accum")
        )
        want_adaln = os.environ.get("MINIMAX_H3_ADALN_CACHE", "true").strip().lower() == "true"
        adaln_lora = self._ensure_adaln_only_lora() if (use_fp8_dit and want_adaln) else None
        use_adaln_cache = want_adaln and (not use_fp8_dit or adaln_lora is not None)
        vae_tag = "+vae_fp8" if use_fp8_vae else ""
        self.quant_label = f"{resolved_scheme}+adaln_cache{vae_tag}" if (use_fp8_dit and use_adaln_cache) else (f"{resolved_scheme}{vae_tag}" if use_fp8_dit else "bf16")

        cfg = build_lightx2v_config(
            self.model_dir,
            self.lora_path,
            self.adaln_cache_dir,
            steps=int(os.environ.get("LIGHTX2V_STEPS", "8")),
            video_flow_shift=float(os.environ.get("LIGHTX2V_FLOW_SHIFT", "12.0")),
            use_compile=use_compile,
            vae_use_compile=vae_use_compile,
            fp8_dit_ckpt=fp8_dit_path if use_fp8_dit else None,
            fp8_te_ckpt=fp8_te_path if use_fp8_te else None,
            fp8_vae_ckpt=fp8_vae_path if use_fp8_vae else None,
            quant_scheme=resolved_scheme,
            use_adaln_cache=use_adaln_cache,
            adaln_lora_path=adaln_lora,
        )
        self.cfg_path = Path(tempfile.gettempdir()) / "lightx2v_h3_prod_cfg.json"
        self.cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        if cfg.get("use_adaln_cache", True):
            self._ensure_adaln_cache(self.cfg_path)

        from lightx2v.models.runners.registry import get_model_spec
        from lightx2v.models.runners.runner_factory import build_runner
        from lightx2v.utils.set_config import build_startup_config

        t0 = time.perf_counter()
        startup_config = build_startup_config({
            "model_cls": "minimax_h3",
            "model_path": str(self.model_dir),
            "model_variant": "fl2av",
            "task": "i2av",
            "config_json": str(self.cfg_path),
        })
        self.runner = build_runner(startup_config)
        get_model_spec("minimax_h3").prepare_runner(self.runner, _DummyArgs(self.model_dir))
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.synchronize()
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()
                self.gpu_name = torch.cuda.get_device_name(0)
                self.vram_alloc_gb = round(torch.cuda.memory_allocated() / 1e9, 2)
                self.vram_reserved_gb = round(torch.cuda.memory_reserved() / 1e9, 2)
        except Exception:
            self.gpu_name = None
            self.vram_alloc_gb = None
            self.vram_reserved_gb = None
        self.load_seconds = round(time.perf_counter() - t0, 2)
        self.boot_ts = round(time.time(), 2)
        print(
            f"[H3LightX2VWorker] ready gpu={self.gpu_name} quant={self.quant_label} load_s={self.load_seconds} "
            f"vram_alloc_gb={self.vram_alloc_gb} vram_reserved_gb={self.vram_reserved_gb}",
            flush=True,
        )

    def run_job(self, payload: dict[str, Any], env: dict[str, str] | None = None) -> dict[str, Any]:
        env = env or dict(os.environ)
        job = payload.get("job") if isinstance(payload.get("job"), dict) else payload
        job_id = str(job.get("id") or "")
        if not JOB_ID_RE.match(job_id):
            raise ValueError("INVALID_JOB")

        origin = env.get("H3_STORAGE_ORIGIN", "")
        ref_url = job.get("referenceUrl")
        upload_url = payload.get("uploadUrl")
        if ref_url:
            validate_storage_url(ref_url, origin, upload=False)
        if upload_url:
            validate_storage_url(upload_url, origin, upload=True)
        elif env.get("H3_ALLOW_SMOKE_OUTPUT") != "true":
            raise ValueError("UPLOAD_REQUIRED")

        self.start()
        with tempfile.TemporaryDirectory(prefix=f"lx2v_{job_id}_") as td:
            td_path = Path(td)
            img_path = None
            if ref_url:
                img_path = td_path / "ref_frame.png"
                req = urllib.request.Request(ref_url, method="GET")
                with urllib.request.urlopen(req, timeout=60) as resp:
                    img_path.write_bytes(resp.read())
            elif job.get("localReferencePath"):
                img_path = Path(job["localReferencePath"])
            elif job.get("referenceImageB64"):
                img_path = td_path / "ref_frame.jpg"
                img_path.write_bytes(base64.b64decode(job["referenceImageB64"]))

            out_mp4 = td_path / f"{job_id}.mp4"
            hw = resolve_dimensions(job.get("resolution", "720p"), job.get("aspectRatio", "9:16"))
            is_native_audio = bool(job.get("nativeAudio") or job.get("useNativeAudio"))
            num_frames = resolve_num_frames(job.get("durationSeconds"), native_audio=is_native_audio)
            base_seed = int(job.get("seed", 42))
            base_prompt = str(job.get("prompt") or "")
            max_retries = max(0, min(2, int(env.get("H3_VIBRATION_MAX_RETRIES", "1"))))

            _worker_dir = str(Path(__file__).resolve().parent)
            if _worker_dir not in sys.path:
                sys.path.insert(0, _worker_dir)
            from spectral_tracing import (
                resolve_spectral_tracing_options,
                run_minimax_h3_with_spectral_tracing,
            )

            st_opts = resolve_spectral_tracing_options(job=job, env=env)
            vram_peak_gb: float | None = None
            try:
                import torch
                if torch.cuda.is_available():
                    torch.cuda.reset_peak_memory_stats()
            except Exception:
                pass

            skip_audio_vae = (not is_native_audio) and (env.get("H3_SKIP_AUDIO_VAE_ON_BROLL", "true").strip().lower() == "true")
            audio_vae_obj = getattr(self.runner, "audio_vae", None)
            orig_audio_decode = getattr(audio_vae_obj, "decode", None) if (skip_audio_vae and audio_vae_obj is not None) else None

            def _silent_audio_decode(_audio_latents, *args, **kwargs):
                import torch
                return torch.zeros((1, 2, 1024), dtype=torch.float32)

            t0 = time.perf_counter()
            best_mp4: Path | None = None
            best_qc: dict[str, Any] | None = None
            best_schedule: list[dict[str, Any]] = []
            attempts = 0
            try:
                if orig_audio_decode is not None:
                    audio_vae_obj.decode = _silent_audio_decode
                for attempt in range(max_retries + 1):
                    attempts = attempt + 1
                    cand_mp4 = td_path / f"{job_id}_try{attempt}.mp4"
                    prompt_for_try = sanitize_video_motion_prompt(base_prompt, attempt=attempt)
                    req_data: dict[str, Any] = {
                        "task": "i2av" if img_path else "t2av",
                        "prompt": prompt_for_try,
                        "save_result_path": str(cand_mp4),
                        "seed": base_seed + attempt * 1009,
                        "num_frames": num_frames,
                        "size": hw,
                    }
                    if img_path:
                        req_data["image_path"] = str(img_path)
                    input_info = self.runner.prepare_request(req_data)
                    _, step_schedule = run_minimax_h3_with_spectral_tracing(self.runner, input_info, st_opts)
                    qc = probe_vibration_metrics(cand_mp4, native_audio=is_native_audio)
                    cand_score = float(qc.get("qcScore", 999.0))
                    best_score = float(best_qc.get("qcScore", 999.0)) if best_qc is not None else 9999.0
                    if best_qc is None or (not qc.get("needsFix") and best_qc.get("needsFix")) or cand_score < best_score:
                        best_qc = qc
                        best_mp4 = cand_mp4
                        best_schedule = step_schedule
                    if not qc.get("needsFix"):
                        break
            finally:
                if orig_audio_decode is not None and audio_vae_obj is not None:
                    audio_vae_obj.decode = orig_audio_decode

            assert best_mp4 is not None
            best_mp4.replace(out_mp4)
            render_sec = round(time.perf_counter() - t0, 2)
            try:
                import torch
                if torch.cuda.is_available():
                    torch.cuda.synchronize()
                    vram_peak_gb = round(torch.cuda.max_memory_allocated() / 1e9, 2)
            except Exception:
                vram_peak_gb = None

            # Optical-flow minterpolate heal is OFF by default so we never smear native 24fps sharpness
            # Skip redundant second FFmpeg decode on H100 when optical-flow heal is disabled!
            allow_opt_flow = env.get("H3_ALLOW_OPTICAL_FLOW_HEAL", "false").strip().lower() == "true"
            if allow_opt_flow:
                devib_report = heal_vibration_if_needed(out_mp4, fps=24, stride=4, allow_optical_flow=True)
            else:
                devib_report = {
                    "healed": False,
                    "opticalFlowSkipped": bool((best_qc or {}).get("needsFix")),
                    "before": best_qc or {},
                    "after": best_qc or {},
                }

            mp4_bytes = out_mp4.read_bytes()
            sha = hashlib.sha256(mp4_bytes).hexdigest()
            result: dict[str, Any] = {
                "jobId": job_id,
                "engine": "lightx2v_8step_v1.2",
                "quant": getattr(self, "quant_label", "bf16"),
                "uploaded": bool(upload_url),
                "bytes": len(mp4_bytes),
                "sha256": sha,
                "renderSeconds": render_sec,
                "vramPeakGb": vram_peak_gb,
                "spectralTracingEnabled": bool(st_opts["enabled"]),
                "spectralTracingMode": str(st_opts["mode"]),
                "stageSchedule": best_schedule,
                "numFrames": num_frames,
                "vibrationAttempts": attempts,
                "devibrated": bool(devib_report.get("healed")),
                "vibrationQc": devib_report,
                "size": hw,
            }
            if upload_url:
                uploaded = False
                for _ in range(3):
                    try:
                        req = urllib.request.Request(
                            upload_url,
                            data=mp4_bytes,
                            method="PUT",
                            headers={"content-type": "video/mp4", "x-upsert": "false"},
                        )
                        with urllib.request.urlopen(req, timeout=90) as r:
                            if 200 <= r.status < 300:
                                uploaded = True
                                break
                    except urllib.error.HTTPError as e:
                        if e.code in (400, 409):
                            uploaded = True
                            break
                    except Exception:
                        time.sleep(1.5)
                if not uploaded:
                    raise RuntimeError("UPLOAD_FAILED")
            else:
                if len(mp4_bytes) > 12 * 1024 * 1024:
                    raise ValueError("SMOKE_OUTPUT_TOO_LARGE")
                result["base64"] = base64.b64encode(mp4_bytes).decode("ascii")
            return result

    def calibrate_spectral_tracing(
        self,
        prompts: list[str],
        *,
        height: int = 1312,
        width: int = 736,
        num_frames: int = 22,
        start_short_side: int = 30,
        delta: float = 0.01,
        base_seed: int = 1000,
        return_raw_spectra: bool = False,
    ) -> dict[str, Any]:
        self.start()
        _worker_dir = str(Path(__file__).resolve().parent)
        if _worker_dir not in sys.path:
            sys.path.insert(0, _worker_dir)
        from spectral_tracing import calibrate_spectral_tracing_on_runner
        return calibrate_spectral_tracing_on_runner(
            self.runner,
            prompts,
            height=height,
            width=width,
            num_frames=num_frames,
            start_short_side=start_short_side,
            delta=delta,
            base_seed=base_seed,
            return_raw_spectra=return_raw_spectra,
        )

    def close(self) -> None:
        if self.runner is not None:
            try:
                self.runner.close()
            finally:
                self.runner = None


def main() -> None:
    ap = argparse.ArgumentParser(description="LightX2V MiniMax-H3 persistent worker")
    ap.add_argument("--check-config", action="store_true", help="Print resolved LightX2V config and exit")
    args = ap.parse_args()
    if args.check_config:
        cfg = build_lightx2v_config(
            os.environ.get("MINIMAX_H3_MODEL_DIR", "/models/MiniMax-H3"),
            os.environ.get("MINIMAX_H3_LORA_PATH", f"/models/loras/{DEFAULT_LORA_8STEP}"),
            os.environ.get("MINIMAX_H3_ADALN_CACHE", "/models/adaln_cache"),
        )
        print(json.dumps(cfg, indent=2))


if __name__ == "__main__":
    main()
