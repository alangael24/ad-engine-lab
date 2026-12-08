#!/usr/bin/env python3
"""CreativeRush AI — Strict LoRA Dataset Quality Control (QC) Pipeline.

Filters candidate images for MiniMax-H3-Image LoRA training:
  1. Minimum resolution gate (default: short side >= 768px)
  2. Black-bar / letterbox / pillarbox detection & optional auto-trim
  3. Collage / split-screen / contact-sheet seam detection
  4. Blur / motion-smear rejection (2D Laplacian variance + Tenengrad)
  5. Burned-in subtitle / TikTok UI / watermark zone heuristic rejection
  6. Exposure / clipped-frame rejection (too dark or washed out)
  7. Perceptual deduplication (64-bit dHash + low-freq pHash, keeps sharpest)
  8. Smart aspect-preserving crop (9:16 default: 768x1344 or 1024x1536)
     with face/upper-third saliency anchoring so faces are never distorted or cut
  9. Structured `qc_report.json` + interactive visual `gallery.html`

Zero external paid APIs. Works with Pillow + NumPy (uses OpenCV if available).
"""
from __future__ import annotations

import argparse
import html
import json
import math
import os
import shutil
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

try:
    import cv2  # type: ignore

    HAS_CV2 = True
except Exception:
    cv2 = None
    HAS_CV2 = False

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# Standard MiniMax-H3-Image training buckets (all divisible by 32)
BUCKETS_32 = [
    (768, 1344),   # 9:16 vertical (primary ad format)
    (1024, 1536),  # 2:3 vertical high-res
    (1024, 1024),  # 1:1 square
    (1344, 768),   # 16:9 horizontal
]


@dataclass
class QCRecord:
    source_path: str
    output_path: str | None
    status: str  # "passed" | "rejected"
    reject_reasons: list[str]
    orig_width: int
    orig_height: int
    out_width: int
    out_height: int
    laplacian_var: float
    tenengrad: float
    brightness_mean: float
    contrast_std: float
    border_bar_ratio: float
    seam_score: float
    text_band_score: float
    quality_score: float
    dhash_hex: str
    phash_hex: str
    duplicate_of: str | None = None


def parse_size(spec: str) -> tuple[int, int]:
    parts = spec.lower().replace("×", "x").split("x")
    if len(parts) != 2:
        raise ValueError(f"Invalid size spec '{spec}', expected WxH like 768x1344")
    w, h = int(parts[0]), int(parts[1])
    if w % 32 != 0 or h % 32 != 0:
        raise ValueError(f"Target dimensions {w}x{h} must be divisible by 32 for MiniMax-H3-Image")
    return w, h


def load_rgb_image(path: Path) -> Image.Image:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode != "RGB":
            im = im.convert("RGB")
        return im.copy()


def to_gray_float(arr_rgb: np.ndarray) -> np.ndarray:
    return (
        0.299 * arr_rgb[:, :, 0].astype(np.float32)
        + 0.587 * arr_rgb[:, :, 1].astype(np.float32)
        + 0.114 * arr_rgb[:, :, 2].astype(np.float32)
    )


def compute_sharpness_metrics(gray: np.ndarray) -> tuple[float, float]:
    """Return (laplacian_variance, tenengrad_mean) computed on a normalized 512px scale."""
    h, w = gray.shape
    scale = 512.0 / max(1, min(h, w))
    if scale < 1.0:
        nh = max(64, int(round(h * scale)))
        nw = max(64, int(round(w * scale)))
        pil_g = Image.fromarray(np.clip(gray, 0, 255).astype(np.uint8)).resize((nw, nh), Image.Resampling.BILINEAR)
        g = np.asarray(pil_g, dtype=np.float32)
    else:
        g = gray

    # 3x3 discrete Laplacian kernel [[0,1,0],[1,-4,1],[0,1,0]]
    lap = (
        g[:-2, 1:-1]
        + g[2:, 1:-1]
        + g[1:-1, :-2]
        + g[1:-1, 2:]
        - 4.0 * g[1:-1, 1:-1]
    )
    lap_var = float(np.var(lap))

    # Sobel gradients (Tenengrad)
    gx = (
        -g[:-2, :-2] + g[:-2, 2:]
        - 2.0 * g[1:-1, :-2] + 2.0 * g[1:-1, 2:]
        - g[2:, :-2] + g[2:, 2:]
    )
    gy = (
        -g[:-2, :-2] - 2.0 * g[:-2, 1:-1] - g[:-2, 2:]
        + g[2:, :-2] + 2.0 * g[2:, 1:-1] + g[2:, 2:]
    )
    tenengrad = float(np.mean(gx * gx + gy * gy)) / 1000.0
    return lap_var, tenengrad


def detect_uniform_borders(arr_rgb: np.ndarray) -> tuple[float, tuple[int, int, int, int]]:
    """Detect uniform black/white letterbox or pillarbox bars.

    Returns (max_bar_ratio, (top, bottom, left, right) trim pixels).
    """
    h, w, _ = arr_rgb.shape
    gray = to_gray_float(arr_rgb)
    row_std = gray.std(axis=1)
    row_mean = gray.mean(axis=1)
    col_std = gray.std(axis=0)
    col_mean = gray.mean(axis=0)

    def is_bar_line(mean_v: float, std_v: float) -> bool:
        return std_v < 6.0 and (mean_v < 16.0 or mean_v > 242.0)

    top = 0
    while top < h // 3 and is_bar_line(float(row_mean[top]), float(row_std[top])):
        top += 1

    bottom = 0
    while bottom < h // 3 and is_bar_line(float(row_mean[h - 1 - bottom]), float(row_std[h - 1 - bottom])):
        bottom += 1

    left = 0
    while left < w // 3 and is_bar_line(float(col_mean[left]), float(col_std[left])):
        left += 1

    right = 0
    while right < w // 3 and is_bar_line(float(col_mean[w - 1 - right]), float(col_std[w - 1 - right])):
        right += 1

    max_ratio = max((top + bottom) / max(1, h), (left + right) / max(1, w))
    return float(max_ratio), (top, bottom, left, right)


def detect_collage_seam_score(gray: np.ndarray) -> float:
    """Detect split-screen / multi-panel collages & contact sheets.

    Looks for unnaturally straight full-span high-gradient lines or uniform
    solid divider bands across the middle 20%..80% of the frame.
    """
    pil_g = Image.fromarray(np.clip(gray, 0, 255).astype(np.uint8)).resize((256, 256), Image.Resampling.BILINEAR)
    g = np.asarray(pil_g, dtype=np.float32)

    # Check sharp straight horizontal & vertical step edges spanning >=85% of width/height
    v_diff = np.abs(g[:, 1:] - g[:, :-1])
    h_diff = np.abs(g[1:, :] - g[:-1, :])

    best = 0.0
    for c in range(45, 210):
        col_strong = float(np.mean(v_diff[:, c] > 28.0))
        # Also check uniform solid gutter (white/black divider bar)
        col_gutter = float(g[:, c].std() < 4.0 and (g[:, c].mean() < 15.0 or g[:, c].mean() > 240.0))
        score = max(col_strong, 0.96 if col_gutter else 0.0)
        if score > best:
            best = score

    for r in range(45, 210):
        row_strong = float(np.mean(h_diff[r, :] > 28.0))
        row_gutter = float(g[r, :].std() < 4.0 and (g[r, :].mean() < 15.0 or g[r, :].mean() > 240.0))
        score = max(row_strong, 0.96 if row_gutter else 0.0)
        if score > best:
            best = score

    return round(best, 4)


def detect_burned_text_score(arr_rgb: np.ndarray) -> float:
    """Estimate burned-in subtitle / TikTok caption / UI overlay density.

    Inspects top hook banner band (0..18%) and lower subtitle band (68..96%)
    for dense clusters of high-contrast horizontal strokes characteristic of
    burned-in captions, pill boxes, or watermarks.
    """
    h, w, _ = arr_rgb.shape
    gray = to_gray_float(arr_rgb)
    # Resize to standard width 360 for consistent stroke scale
    scale = 360.0 / max(1, w)
    nh = max(64, int(round(h * scale)))
    pil_g = Image.fromarray(np.clip(gray, 0, 255).astype(np.uint8)).resize((360, nh), Image.Resampling.BILINEAR)
    g = np.asarray(pil_g, dtype=np.float32)

    # Strong bi-directional micro-edges (glyph strokes have rapid dark<->bright transitions)
    dx = np.abs(g[:, 2:] - g[:, :-2])
    dy = np.abs(g[2:, :] - g[:-2, :])
    micro_edges = ((dx[1:-1, :] > 55.0) & (dy[:, 1:-1] > 40.0)).astype(np.float32)

    # Also check extreme-brightness pixels (white/yellow caption fills with black outline)
    bright_mask = (g[1:-1, 1:-1] > 235.0).astype(np.float32)
    dark_mask = (g[1:-1, 1:-1] < 25.0).astype(np.float32)
    # Local contrast stroke: bright pixel adjacent to dark pixel within 3px
    outline_hit = (
        bright_mask
        * (
            np.roll(dark_mask, 2, axis=1)
            + np.roll(dark_mask, -2, axis=1)
            + np.roll(dark_mask, 2, axis=0)
            + np.roll(dark_mask, -2, axis=0)
            > 0
        )
    ).astype(np.float32)

    # Also detect white/bright caption glyphs over darker lower-third gradient (TikTok/Reels subtitles)
    mid_bright = (g[1:-1, 1:-1] > 210.0).astype(np.float32)
    mid_dark = (g[1:-1, 1:-1] < 95.0).astype(np.float32)
    sub_stroke = (
        mid_bright
        * (
            np.roll(mid_dark, 2, axis=1)
            + np.roll(mid_dark, -2, axis=1)
            + np.roll(mid_dark, 2, axis=0)
            + np.roll(mid_dark, -2, axis=0)
            > 0
        )
    ).astype(np.float32)

    eh = micro_edges.shape[0]
    top_band = micro_edges[: int(eh * 0.20), :]
    bot_band = micro_edges[int(eh * 0.68) : int(eh * 0.96), :]
    mid_band = micro_edges[int(eh * 0.28) : int(eh * 0.62), :]

    top_outline = float(outline_hit[: int(eh * 0.20), :].mean())
    bot_outline = float(outline_hit[int(eh * 0.68) : int(eh * 0.96), :].mean())
    bot_sub = float(sub_stroke[int(eh * 0.72) : int(eh * 0.96), :].mean())
    mid_sub = float(sub_stroke[int(eh * 0.28) : int(eh * 0.62), :].mean()) + 1e-4

    # Compare band stroke density against middle content to avoid penalizing busy natural textures
    mid_density = float(mid_band.mean()) + 1e-4
    top_ratio = float(top_band.mean()) / max(0.015, mid_density)
    bot_ratio = float(bot_band.mean()) / max(0.015, mid_density)
    sub_spike = max(0.0, (bot_sub / max(0.008, mid_sub) - 2.6) * 0.28) if bot_sub > 0.018 else 0.0

    # Combine outline-stroke signal (strongest indicator of white-on-black TikTok subs) with band spikes
    score = max(
        top_outline * 18.0,
        bot_outline * 18.0,
        sub_spike,
        (top_ratio - 2.2) * 0.35 if float(top_band.mean()) > 0.045 else 0.0,
        (bot_ratio - 2.2) * 0.35 if float(bot_band.mean()) > 0.045 else 0.0,
    )
    return round(float(max(0.0, min(1.0, score))), 4)


def compute_dhash(im: Image.Image, hash_size: int = 8) -> int:
    gray = im.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    arr = np.asarray(gray, dtype=np.int16)
    diff = arr[:, 1:] > arr[:, :-1]
    bits = 0
    for b in diff.flatten():
        bits = (bits << 1) | int(bool(b))
    return bits


def compute_phash(im: Image.Image) -> int:
    """64-bit low-frequency perceptual hash (2D DCT via matrix multiply, no scipy needed)."""
    gray = im.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
    arr = np.asarray(gray, dtype=np.float32)
    n = 32
    k = np.arange(n, dtype=np.float32)[:, None]
    i = np.arange(n, dtype=np.float32)[None, :]
    dct_mat = np.cos(math.pi * (2.0 * i + 1.0) * k / (2.0 * n))
    dct = dct_mat @ arr @ dct_mat.T
    low = dct[:8, :8].flatten()
    med = float(np.median(low[1:]))  # skip DC component
    bits = 0
    for v in low:
        bits = (bits << 1) | int(v > med)
    return bits


def hamming_distance(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def detect_face_center(arr_rgb: np.ndarray) -> tuple[float, float] | None:
    """Return normalized (cx, cy) of largest face if OpenCV Haar cascade is available."""
    if not HAS_CV2:
        return None
    try:
        cascade_path = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
        if not cascade_path.exists():
            return None
        clf = cv2.CascadeClassifier(str(cascade_path))
        h, w, _ = arr_rgb.shape
        scale = min(1.0, 480.0 / max(h, w))
        small = cv2.resize(arr_rgb, (int(w * scale), int(h * scale)))
        gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)
        faces = clf.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(36, 36))
        if len(faces) == 0:
            return None
        # Pick largest face
        fx, fy, fw, fh = max(faces, key=lambda f: f[2] * f[3])
        cx = (fx + fw * 0.5) / small.shape[1]
        cy = (fy + fh * 0.42) / small.shape[0]
        return (float(cx), float(cy))
    except Exception:
        return None


def smart_crop_and_resize(
    im: Image.Image,
    target_w: int,
    target_h: int,
    *,
    trim_bars: tuple[int, int, int, int] = (0, 0, 0, 0),
    keep_aspect_buckets: bool = False,
) -> Image.Image:
    """Aspect-preserving smart crop with face/upper-third anchoring. Never stretches."""
    w, h = im.size
    top, bottom, left, right = trim_bars
    if top + bottom < h // 2 and left + right < w // 2 and any(trim_bars):
        im = im.crop((left, top, w - right, h - bottom))
        w, h = im.size

    if keep_aspect_buckets:
        ar = w / max(1, h)
        target_w, target_h = min(BUCKETS_32, key=lambda b: abs((b[0] / b[1]) - ar))

    target_ar = target_w / target_h
    src_ar = w / max(1, h)

    arr = np.asarray(im)
    face_pt = detect_face_center(arr)

    if abs(src_ar - target_ar) > 0.015:
        if src_ar > target_ar:
            # Too wide: crop horizontally around face_x or saliency center
            new_w = int(round(h * target_ar))
            if face_pt is not None:
                cx = int(round(face_pt[0] * w))
            else:
                # Edge-energy horizontal saliency center
                g = to_gray_float(arr)
                col_energy = np.abs(np.diff(g, axis=1)).mean(axis=0)
                idx = np.arange(len(col_energy), dtype=np.float32)
                cx = int(round(float((col_energy * idx).sum() / (col_energy.sum() + 1e-6))))
                # Dampen toward center so framing stays balanced
                cx = int(round(0.6 * (w * 0.5) + 0.4 * cx))
            x0 = max(0, min(w - new_w, cx - new_w // 2))
            im = im.crop((x0, 0, x0 + new_w, h))
        else:
            # Too tall: crop vertically preserving face / upper-third headroom (35% anchor)
            new_h = int(round(w / target_ar))
            if face_pt is not None:
                cy = int(round(face_pt[1] * h))
                y0 = max(0, min(h - new_h, cy - int(new_h * 0.35)))
            else:
                y0 = max(0, min(h - new_h, int((h - new_h) * 0.28)))
            im = im.crop((0, y0, w, y0 + new_h))

    if im.size != (target_w, target_h):
        im = im.resize((target_w, target_h), Image.Resampling.LANCZOS)
    return im


def compute_quality_score(
    orig_w: int,
    orig_h: int,
    lap_var: float,
    contrast_std: float,
    border_ratio: float,
    seam_score: float,
    text_score: float,
) -> float:
    short_side = min(orig_w, orig_h)
    res_pts = min(25.0, 25.0 * (short_side / 1024.0))
    sharp_pts = min(35.0, 35.0 * (math.log1p(max(0.0, lap_var)) / math.log1p(600.0)))
    contrast_pts = min(15.0, 15.0 * min(1.0, contrast_std / 55.0))
    clean_pts = (
        10.0 * max(0.0, 1.0 - border_ratio * 8.0)
        + 7.5 * max(0.0, 1.0 - max(0.0, seam_score - 0.5) * 2.5)
        + 7.5 * max(0.0, 1.0 - text_score * 1.5)
    )
    return round(float(max(0.0, min(100.0, res_pts + sharp_pts + contrast_pts + clean_pts))), 1)


def render_gallery_html(
    report: dict[str, Any],
    out_dir: Path,
    title: str,
) -> Path:
    passed = [r for r in report["records"] if r["status"] == "passed"]
    rejected = [r for r in report["records"] if r["status"] == "rejected"]

    def make_card(rec: dict[str, Any], is_passed: bool) -> str:
        img_path = Path(rec["output_path"] if (is_passed and rec["output_path"]) else rec["source_path"])
        try:
            rel_src = os.path.relpath(img_path, out_dir)
        except ValueError:
            rel_src = f"file://{img_path}"

        caption_preview = ""
        if is_passed and rec["output_path"]:
            txt_p = Path(rec["output_path"]).with_suffix(".txt")
            if txt_p.exists():
                caption_preview = txt_p.read_text(encoding="utf-8", errors="ignore").strip()[:220]

        reasons_html = ""
        if rec["reject_reasons"]:
            badges = "".join(
                f'<span class="badge bad">{html.escape(r)}</span>' for r in rec["reject_reasons"]
            )
            reasons_html = f'<div class="badges">{badges}</div>'

        cap_html = (
            f'<div class="caption">{html.escape(caption_preview)}</div>' if caption_preview else ""
        )
        return f"""
        <div class="card {'ok' if is_passed else 'rej'}">
          <div class="thumb"><img loading="lazy" src="{html.escape(rel_src)}" alt="{html.escape(img_path.name)}"></div>
          <div class="meta">
            <div class="fname" title="{html.escape(rec['source_path'])}">{html.escape(img_path.name)}</div>
            <div class="stats">
              <span>Score <b>{rec['quality_score']}</b></span>
              <span>{rec['orig_width']}×{rec['orig_height']} → {rec['out_width']}×{rec['out_height']}</span>
              <span>Lap {rec['laplacian_var']:.0f}</span>
              <span>Txt {rec['text_band_score']:.2f}</span>
            </div>
            {reasons_html}
            {cap_html}
          </div>
        </div>"""

    passed_cards = "\n".join(make_card(r, True) for r in passed)
    rejected_cards = "\n".join(make_card(r, False) for r in rejected)
    s = report["summary"]
    reasons_summary = ", ".join(f"{k}: {v}" for k, v in s["rejection_breakdown"].items()) or "none"

    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{html.escape(title)} — Dataset QC Gallery</title>
<style>
  :root {{ --bg:#0d1117; --card:#161b22; --border:#30363d; --text:#e6edf3; --muted:#8b949e; --ok:#2ea043; --bad:#f85149; --accent:#58a6ff; }}
  body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); padding:24px; }}
  header {{ display:flex; flex-wrap:wrap; gap:16px; justify-content:space-between; align-items:center; border-bottom:1px solid var(--border); padding-bottom:16px; margin-bottom:20px; }}
  h1 {{ margin:0; font-size:22px; }}
  .kpis {{ display:flex; flex-wrap:wrap; gap:10px; }}
  .kpi {{ background:var(--card); border:1px solid var(--border); border-radius:8px; padding:8px 14px; font-size:13px; }}
  .kpi b {{ color:var(--accent); font-size:15px; }}
  .tabs {{ display:flex; gap:10px; margin-bottom:18px; }}
  .tab {{ background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:8px 16px; cursor:pointer; font-weight:600; }}
  .tab.active {{ border-color:var(--accent); color:var(--accent); }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:16px; }}
  .card {{ background:var(--card); border:1px solid var(--border); border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }}
  .card.rej {{ border-color:rgba(248,81,73,0.45); opacity:0.86; }}
  .thumb {{ aspect-ratio:9/16; background:#000; display:flex; align-items:center; justify-content:center; overflow:hidden; }}
  .thumb img {{ width:100%; height:100%; object-fit:cover; }}
  .meta {{ padding:10px 12px; font-size:12px; display:flex; flex-direction:column; gap:6px; }}
  .fname {{ font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
  .stats {{ color:var(--muted); display:flex; flex-wrap:wrap; gap:8px; }}
  .badges {{ display:flex; flex-wrap:wrap; gap:4px; }}
  .badge.bad {{ background:rgba(248,81,73,0.16); color:#ff7b72; border:1px solid rgba(248,81,73,0.4); border-radius:5px; padding:2px 6px; font-size:11px; }}
  .caption {{ color:#c9d1d9; font-size:11px; line-height:1.35; border-top:1px solid var(--border); padding-top:6px; }}
  .hidden {{ display:none; }}
</style>
</head>
<body>
<header>
  <div>
    <h1>{html.escape(title)} — LoRA Dataset QC Gallery</h1>
    <div style="color:var(--muted);font-size:13px;margin-top:4px;">Rejections: {html.escape(reasons_summary)}</div>
  </div>
  <div class="kpis">
    <div class="kpi">Scanned: <b>{s['total_scanned']}</b></div>
    <div class="kpi">Passed: <b style="color:var(--ok)">{s['passed']}</b></div>
    <div class="kpi">Rejected: <b style="color:var(--bad)">{s['rejected']}</b></div>
    <div class="kpi">Avg Score: <b>{s['avg_passed_quality_score']}</b></div>
    <div class="kpi">Target: <b>{html.escape(s['target_size'])}</b></div>
  </div>
</header>
<div class="tabs">
  <button class="tab active" onclick="showTab('passed', this)">Passed ({len(passed)})</button>
  <button class="tab" onclick="showTab('rejected', this)">Rejected ({len(rejected)})</button>
</div>
<div id="tab-passed" class="grid">{passed_cards}</div>
<div id="tab-rejected" class="grid hidden">{rejected_cards}</div>
<script>
function showTab(name, btn) {{
  document.getElementById('tab-passed').classList.toggle('hidden', name !== 'passed');
  document.getElementById('tab-rejected').classList.toggle('hidden', name !== 'rejected');
  document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}}
</script>
</body>
</html>"""
    gallery_path = out_dir / "gallery.html"
    gallery_path.write_text(doc, encoding="utf-8")
    return gallery_path


def run_qc(
    input_paths: list[Path],
    output_dir: Path,
    *,
    min_short_side: int = 768,
    target_size: tuple[int, int] = (768, 1344),
    keep_aspect_buckets: bool = False,
    min_laplacian: float = 55.0,
    max_border_ratio: float = 0.08,
    max_seam_score: float = 0.88,
    max_text_score: float = 0.52,
    dedup_hamming: int = 6,
    auto_trim_bars: bool = True,
    jpeg_quality: int = 95,
    flat_output: bool = True,
    prefix: str = "img",
    title: str | None = None,
    copy_existing_captions: bool = True,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    output_dir.mkdir(parents=True, exist_ok=True)
    img_out_dir = output_dir if flat_output else (output_dir / "images")
    img_out_dir.mkdir(parents=True, exist_ok=True)

    # Expand directories cleanly
    files: list[Path] = []
    for p in input_paths:
        if p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and f.suffix.lower() in IMAGE_EXTS:
                    files.append(f)
        elif p.is_file() and p.suffix.lower() in IMAGE_EXTS:
            files.append(p)

    # First pass: evaluate metrics on every candidate
    prelim: list[tuple[Path, Image.Image | None, QCRecord, int, int, tuple[int, int, int, int]]] = []
    for fpath in files:
        reasons: list[str] = []
        try:
            im = load_rgb_image(fpath)
        except Exception as err:
            rec = QCRecord(
                source_path=str(fpath),
                output_path=None,
                status="rejected",
                reject_reasons=[f"unreadable:{type(err).__name__}"],
                orig_width=0,
                orig_height=0,
                out_width=0,
                out_height=0,
                laplacian_var=0.0,
                tenengrad=0.0,
                brightness_mean=0.0,
                contrast_std=0.0,
                border_bar_ratio=0.0,
                seam_score=0.0,
                text_band_score=0.0,
                quality_score=0.0,
                dhash_hex="",
                phash_hex="",
            )
            prelim.append((fpath, None, rec, 0, 0, (0, 0, 0, 0)))
            continue

        orig_w, orig_h = im.size
        arr = np.asarray(im)
        gray = to_gray_float(arr)

        lap_var, tenengrad = compute_sharpness_metrics(gray)
        bright_mean = float(gray.mean())
        contrast_std = float(gray.std())
        border_ratio, trim_bars = detect_uniform_borders(arr)
        seam_score = detect_collage_seam_score(gray)
        text_score = detect_burned_text_score(arr)
        dh = compute_dhash(im)
        ph = compute_phash(im)

        eff_w = orig_w - (trim_bars[2] + trim_bars[3] if auto_trim_bars else 0)
        eff_h = orig_h - (trim_bars[0] + trim_bars[1] if auto_trim_bars else 0)

        if min(eff_w, eff_h) < min_short_side:
            reasons.append(f"low_res:{min(eff_w, eff_h)}px<{min_short_side}px")
        if lap_var < min_laplacian:
            reasons.append(f"blur:lap={lap_var:.1f}<{min_laplacian}")
        if bright_mean < 18.0 or bright_mean > 244.0 or contrast_std < 14.0:
            reasons.append(f"bad_exposure:mean={bright_mean:.1f},std={contrast_std:.1f}")
        if not auto_trim_bars and border_ratio > max_border_ratio:
            reasons.append(f"black_bars:{border_ratio:.2f}")
        elif border_ratio > 0.22:
            reasons.append(f"heavy_letterbox:{border_ratio:.2f}")
        if seam_score > max_seam_score:
            reasons.append(f"collage_or_split:seam={seam_score:.2f}")
        if text_score > max_text_score:
            reasons.append(f"burned_text_or_ui:score={text_score:.2f}")

        q_score = compute_quality_score(
            eff_w, eff_h, lap_var, contrast_std, border_ratio, seam_score, text_score
        )

        rec = QCRecord(
            source_path=str(fpath),
            output_path=None,
            status="rejected" if reasons else "passed",
            reject_reasons=reasons,
            orig_width=orig_w,
            orig_height=orig_h,
            out_width=0,
            out_height=0,
            laplacian_var=round(lap_var, 2),
            tenengrad=round(tenengrad, 2),
            brightness_mean=round(bright_mean, 1),
            contrast_std=round(contrast_std, 1),
            border_bar_ratio=round(border_ratio, 4),
            seam_score=seam_score,
            text_band_score=text_score,
            quality_score=q_score,
            dhash_hex=f"{dh:016x}",
            phash_hex=f"{ph:016x}",
        )
        prelim.append((fpath, im, rec, dh, ph, trim_bars))

    # Second pass: perceptual deduplication (sort passing candidates by quality_score desc so we keep the sharpest!)
    kept_hashes: list[tuple[int, int, str]] = []
    passing_indices = [i for i, item in enumerate(prelim) if item[2].status == "passed"]
    passing_indices.sort(key=lambda i: prelim[i][2].quality_score, reverse=True)

    final_kept_indices: list[int] = []
    for idx in passing_indices:
        fpath, im, rec, dh, ph, trim_bars = prelim[idx]
        dup_of = None
        for k_dh, k_ph, k_src in kept_hashes:
            if hamming_distance(dh, k_dh) <= dedup_hamming or hamming_distance(ph, k_ph) <= max(2, dedup_hamming - 1):
                dup_of = k_src
                break
        if dup_of is not None:
            rec.status = "rejected"
            rec.reject_reasons.append("perceptual_duplicate")
            rec.duplicate_of = dup_of
        else:
            kept_hashes.append((dh, ph, str(fpath)))
            final_kept_indices.append(idx)

    # Restore deterministic source filename order for clean numbered outputs
    final_kept_indices.sort(key=lambda i: prelim[i][0].name)

    for seq, idx in enumerate(final_kept_indices, start=1):
        fpath, im, rec, dh, ph, trim_bars = prelim[idx]
        assert im is not None
        cropped = smart_crop_and_resize(
            im,
            target_size[0],
            target_size[1],
            trim_bars=trim_bars if auto_trim_bars else (0, 0, 0, 0),
            keep_aspect_buckets=keep_aspect_buckets,
        )
        safe_stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in fpath.stem)[:48].strip("_")
        out_name = f"{prefix}_{seq:04d}_{safe_stem}.jpg"
        out_path = img_out_dir / out_name
        cropped.save(out_path, format="JPEG", quality=jpeg_quality, subsampling=0)
        rec.output_path = str(out_path)
        rec.out_width, rec.out_height = cropped.size

        if copy_existing_captions:
            src_txt = fpath.with_suffix(".txt")
            if src_txt.exists():
                shutil.copy2(src_txt, out_path.with_suffix(".txt"))

    records = [asdict(item[2]) for item in prelim]
    breakdown: dict[str, int] = {}
    passed_scores = []
    for r in records:
        if r["status"] == "passed":
            passed_scores.append(r["quality_score"])
        else:
            for reason in r["reject_reasons"]:
                key = reason.split(":")[0]
                breakdown[key] = breakdown.get(key, 0) + 1

    report = {
        "summary": {
            "dataset": title or output_dir.name,
            "total_scanned": len(records),
            "passed": len(passed_scores),
            "rejected": len(records) - len(passed_scores),
            "pass_rate_pct": round(100.0 * len(passed_scores) / max(1, len(records)), 1),
            "avg_passed_quality_score": round(sum(passed_scores) / max(1, len(passed_scores)), 1),
            "min_passed_quality_score": round(min(passed_scores), 1) if passed_scores else 0.0,
            "target_size": "aspect_buckets_32" if keep_aspect_buckets else f"{target_size[0]}x{target_size[1]}",
            "min_short_side": min_short_side,
            "min_laplacian": min_laplacian,
            "dedup_hamming": dedup_hamming,
            "has_opencv_face_anchor": HAS_CV2,
            "rejection_breakdown": breakdown,
            "elapsed_s": round(time.perf_counter() - t0, 2),
        },
        "records": records,
    }

    (output_dir / "qc_report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    gallery_path = render_gallery_html(report, output_dir, title or output_dir.name)
    report["gallery_html"] = str(gallery_path)
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="CreativeRush LoRA Dataset QC Pipeline")
    ap.add_argument("--input", "-i", nargs="+", required=True, help="Input image files or directories")
    ap.add_argument("--output", "-o", required=True, help="Output directory for clean dataset + reports")
    ap.add_argument("--min-short-side", type=int, default=768, help="Minimum short side in pixels (default 768)")
    ap.add_argument("--target-size", default="768x1344", help="Target WxH divisible by 32 (e.g. 768x1344 or 1024x1536)")
    ap.add_argument("--keep-aspect-buckets", action="store_true", help="Snap each image to nearest 32-aligned LoRA bucket")
    ap.add_argument("--min-laplacian", type=float, default=55.0, help="Minimum Laplacian variance sharpness threshold")
    ap.add_argument("--max-border-ratio", type=float, default=0.08, help="Max letterbox bar fraction when auto-trim disabled")
    ap.add_argument("--max-seam-score", type=float, default=0.88, help="Max collage/split-screen straight-seam score")
    ap.add_argument("--max-text-score", type=float, default=0.52, help="Max burned-in subtitle/UI score")
    ap.add_argument("--dedup-hamming", type=int, default=6, help="Max dHash/pHash Hamming distance treated as duplicate")
    ap.add_argument("--no-auto-trim-bars", action="store_true", help="Reject black bars instead of trimming thin ones")
    ap.add_argument("--prefix", default="img", help="Filename prefix for passing images")
    ap.add_argument("--title", default=None, help="Human-readable dataset title for gallery.html")
    ap.add_argument("--subfolders", action="store_true", help="Put images inside output/images/ instead of flat output/")
    args = ap.parse_args()

    report = run_qc(
        [Path(p).expanduser().resolve() for p in args.input],
        Path(args.output).expanduser().resolve(),
        min_short_side=args.min_short_side,
        target_size=parse_size(args.target_size),
        keep_aspect_buckets=args.keep_aspect_buckets,
        min_laplacian=args.min_laplacian,
        max_border_ratio=args.max_border_ratio,
        max_seam_score=args.max_seam_score,
        max_text_score=args.max_text_score,
        dedup_hamming=args.dedup_hamming,
        auto_trim_bars=not args.no_auto_trim_bars,
        flat_output=not args.subfolders,
        prefix=args.prefix,
        title=args.title,
    )
    s = report["summary"]
    print(
        f"[QC] {s['dataset']}: scanned={s['total_scanned']} passed={s['passed']} "
        f"rejected={s['rejected']} ({s['pass_rate_pct']}%) avg_score={s['avg_passed_quality_score']} "
        f"breakdown={s['rejection_breakdown']} gallery={report['gallery_html']}"
    )


if __name__ == "__main__":
    main()
