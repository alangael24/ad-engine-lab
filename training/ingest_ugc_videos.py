#!/usr/bin/env python3
"""CreativeRush AI — 1-Command UGC Video Frame Ingestor for LoRA Datasets.

Takes any folder of real iPhone / TikTok / Reels UGC videos and produces a
clean, deduplicated, crisp, caption-free 9:16 LoRA dataset ready for training:

  1. Scans all video files (.mp4, .mov, .mkv, .webm, .m4v)
  2. Uses ffmpeg hybrid scene-change + interval extraction to sample candidate
     keyframes without dumping thousands of blurry duplicate frames
  3. Optionally applies TikTok/Reels subtitle-safe crop (trims bottom caption
     zone / top hook banner zone) BEFORE QC, OR keeps full frame and lets
     dataset_qc.py reject frames containing burned-in captions/UI
  4. Runs dataset_qc.py (min res >= 768px, Laplacian sharpness filter,
     black-bar removal, collage rejection, dHash/pHash dedup across ALL videos,
     smart face-aware 9:16 crop -> 768x1344 or 1024x1536, gallery.html)
  5. Optionally runs caption_dataset.py to emit matching `.txt` files with
     trigger word `cr_ugc_latam`

Example:
  python3 training/ingest_ugc_videos.py \\
    --videos ~/Downloads/ugc_raw_clips \\
    --output /Users/alan/creativerush-datasets/ugc_latam_iphone_v1 \\
    --caption-mode structured
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Allow running directly from repo root or training/
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from dataset_qc import parse_size, run_qc  # noqa: E402

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}


def find_ffmpeg() -> str:
    for candidate in ("/Users/alan/bin/ffmpeg", shutil.which("ffmpeg")):
        if candidate and Path(candidate).exists():
            return str(candidate)
    raise RuntimeError("ffmpeg binary not found. Expected /Users/alan/bin/ffmpeg or ffmpeg in PATH.")


def find_ffprobe(ffmpeg_bin: str) -> str | None:
    sib = Path(ffmpeg_bin).with_name("ffprobe")
    if sib.exists():
        return str(sib)
    return shutil.which("ffprobe")


def probe_video_dimensions(ffprobe_bin: str | None, video_path: Path) -> tuple[int, int, float]:
    if not ffprobe_bin:
        return (0, 0, 0.0)
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height:format=duration",
        "-of", "json",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        return (0, 0, 0.0)
    try:
        data = json.loads(res.stdout)
        streams = data.get("streams") or [{}]
        w = int(streams[0].get("width") or 0)
        h = int(streams[0].get("height") or 0)
        dur = float((data.get("format") or {}).get("duration") or 0.0)
        return (w, h, dur)
    except Exception:
        return (0, 0, 0.0)


def extract_frames_from_video(
    ffmpeg_bin: str,
    video_path: Path,
    out_dir: Path,
    *,
    scene_threshold: float = 0.24,
    interval_sec: float = 1.5,
    max_frames_per_video: int = 24,
    crop_tiktok_safe: bool = False,
    top_trim_pct: float = 0.11,
    bottom_trim_pct: float = 0.16,
    skip_start_sec: float = 0.4,
    skip_end_sec: float = 0.4,
    duration_sec: float = 0.0,
) -> list[Path]:
    """Extract crisp candidate frames via ffmpeg scene detection + interval fallback."""
    safe_stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in video_path.stem)[:36].strip("_")
    out_pattern = str(out_dir / f"{safe_stem}_f%04d.jpg")

    # Hybrid filter: pick scene cuts OR every N seconds (avoiding static bursts)
    select_expr = (
        f"gt(scene\\,{scene_threshold:.2f})+isnan(prev_selected_t)"
        f"+gte(t-prev_selected_t\\,{interval_sec:.2f})"
    )
    filters = [f"select='{select_expr}'"]
    if crop_tiktok_safe:
        keep_h = max(0.55, 1.0 - top_trim_pct - bottom_trim_pct)
        filters.append(f"crop=iw:ih*{keep_h:.4f}:0:ih*{top_trim_pct:.4f}")

    cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y"]
    if skip_start_sec > 0 and (duration_sec == 0 or duration_sec > skip_start_sec + skip_end_sec + 1.0):
        cmd += ["-ss", f"{skip_start_sec:.2f}"]
    cmd += ["-i", str(video_path)]
    if duration_sec > skip_start_sec + skip_end_sec + 1.0 and skip_end_sec > 0:
        cmd += ["-t", f"{duration_sec - skip_start_sec - skip_end_sec:.2f}"]

    cmd += [
        "-vf", ",".join(filters),
        "-fps_mode", "vfr",
        "-frames:v", str(max_frames_per_video),
        "-q:v", "2",
        out_pattern,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        print(f"[ingest] WARN ffmpeg failed on {video_path.name}: {res.stderr.strip()[:240]}", file=sys.stderr)
        return []
    return sorted(out_dir.glob(f"{safe_stem}_f*.jpg"))


def main() -> None:
    ap = argparse.ArgumentParser(description="CreativeRush 1-Command UGC Video Frame Ingestor")
    ap.add_argument("--videos", "-v", nargs="+", required=True, help="Video files or folders containing UGC clips")
    ap.add_argument("--output", "-o", required=True, help="Output dataset directory (outside git repo!)")
    ap.add_argument("--target-size", default="768x1344", help="Target WxH divisible by 32 (default 768x1344)")
    ap.add_argument("--min-short-side", type=int, default=768, help="Min short side px after optional safe-crop (default 768)")
    ap.add_argument("--min-laplacian", type=float, default=65.0, help="Sharpness threshold for video frames (default 65.0)")
    ap.add_argument("--dedup-hamming", type=int, default=7, help="Perceptual dedup Hamming threshold (default 7)")
    ap.add_argument("--scene-threshold", type=float, default=0.24, help="FFmpeg scene change threshold (default 0.24)")
    ap.add_argument("--interval-sec", type=float, default=1.5, help="Max interval between sampled frames (default 1.5s)")
    ap.add_argument("--max-frames-per-video", type=int, default=24, help="Max candidate frames extracted per video")
    ap.add_argument(
        "--crop-tiktok-safe",
        action="store_true",
        help="Trim top 11%% and bottom 16%% before QC to avoid TikTok/Reels captions & UI overlays",
    )
    ap.add_argument("--max-text-score", type=float, default=0.45, help="Strictness for burned-in subtitle rejection")
    ap.add_argument("--keep-raw-frames", action="store_true", help="Keep temporary raw extracted frames in output/_raw_frames")
    ap.add_argument("--prefix", default="ugc_vid", help="Output filename prefix")
    ap.add_argument(
        "--caption-mode",
        choices=["none", "structured", "gemini"],
        default="structured",
        help="Auto-generate matching .txt captions after QC (default: structured)",
    )
    ap.add_argument("--style", default="ugc_latam", help="Style key for caption_dataset.py (default: ugc_latam)")
    args = ap.parse_args()

    ffmpeg_bin = find_ffmpeg()
    ffprobe_bin = find_ffprobe(ffmpeg_bin)

    video_files: list[Path] = []
    for raw in args.videos:
        p = Path(raw).expanduser().resolve()
        if p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and f.suffix.lower() in VIDEO_EXTS:
                    video_files.append(f)
        elif p.is_file() and p.suffix.lower() in VIDEO_EXTS:
            video_files.append(p)

    if not video_files:
        print("[ingest] No video files found in provided --videos paths.", file=sys.stderr)
        sys.exit(1)

    out_dir = Path(args.output).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    tmp_ctx = None
    if args.keep_raw_frames:
        raw_dir = out_dir / "_raw_frames"
        raw_dir.mkdir(parents=True, exist_ok=True)
    else:
        tmp_ctx = tempfile.TemporaryDirectory(prefix="cr_ugc_ingest_")
        raw_dir = Path(tmp_ctx.name)

    try:
        total_extracted = 0
        print(f"[ingest] Found {len(video_files)} video(s). Extracting crisp candidate frames...", flush=True)
        for idx, vf in enumerate(video_files, start=1):
            w, h, dur = probe_video_dimensions(ffprobe_bin, vf)
            frames = extract_frames_from_video(
                ffmpeg_bin,
                vf,
                raw_dir,
                scene_threshold=args.scene_threshold,
                interval_sec=args.interval_sec,
                max_frames_per_video=args.max_frames_per_video,
                crop_tiktok_safe=args.crop_tiktok_safe,
                duration_sec=dur,
            )
            total_extracted += len(frames)
            print(f"  [{idx}/{len(video_files)}] {vf.name} ({w}x{h}, {dur:.1f}s) -> {len(frames)} frames", flush=True)

        if total_extracted == 0:
            print("[ingest] Zero frames extracted. Check video codecs/paths.", file=sys.stderr)
            sys.exit(1)

        print(f"[ingest] Running strict dataset_qc.py on {total_extracted} extracted frames...", flush=True)
        report = run_qc(
            [raw_dir],
            out_dir,
            min_short_side=args.min_short_side,
            target_size=parse_size(args.target_size),
            min_laplacian=args.min_laplacian,
            max_text_score=args.max_text_score,
            dedup_hamming=args.dedup_hamming,
            prefix=args.prefix,
            title=f"{out_dir.name} (UGC Video Ingest)",
        )
        s = report["summary"]
        print(
            f"[ingest] QC complete: extracted={total_extracted} passed={s['passed']} "
            f"rejected={s['rejected']} avg_score={s['avg_passed_quality_score']} "
            f"breakdown={s['rejection_breakdown']}",
            flush=True,
        )

        if args.caption_mode != "none" and s["passed"] > 0:
            cap_script = SCRIPT_DIR / "caption_dataset.py"
            cap_cmd = [
                sys.executable,
                str(cap_script),
                "--dataset-dir", str(out_dir),
                "--style", args.style,
                "--mode", args.caption_mode,
            ]
            subprocess.run(cap_cmd, check=True)
    finally:
        if tmp_ctx is not None:
            tmp_ctx.cleanup()


if __name__ == "__main__":
    main()
