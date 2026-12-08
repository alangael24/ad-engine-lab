"""Fast CPU Reference Video Pacing & Audio Blueprint Extractor for CreativeRush AI.

Extracts exact shot-cut rhythm and audio energy metrics in <2s on CPU using FFprobe + FFmpeg:
  - Video geometry & timing: duration_sec, width, height, fps
  - Exact scene cuts: cut_timestamps (via FFmpeg `select='gt(scene,0.28)'` / `scdet`),
    shot_durations, avg_shot_seconds, hook_duration_sec, cut_rhythm, pacing_curve
  - Audio energy & speech cadence: audio_energy (`none` | `low` | `medium` | `high`),
    integrated_lufs, mean_volume_db, max_volume_db, has_speech_gaps, silence_intervals

Standalone pure-Python standard-library module ready to wire into Modal workers
(`ad_orchestrator.py` / `reference_url_fetcher.py`) with zero GPU or external API cost.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

DEFAULT_SCENE_THRESHOLD = 0.28
DEFAULT_SCDET_THRESHOLD = 12.0
DEFAULT_MIN_CUT_GAP_SEC = 0.40
DEFAULT_SILENCE_NOISE_DB = -35.0
DEFAULT_SILENCE_MIN_DUR_SEC = 0.45

_PTS_TIME_RE = re.compile(r"pts_time:\s*([0-9]+(?:\.[0-9]+)?)")
_SCDET_TIME_RE = re.compile(r"lavfi\.scd\.time:\s*([0-9]+(?:\.[0-9]+)?)")
_EBUR128_INTEGRATED_RE = re.compile(r"I:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*LUFS")
_EBUR128_LRA_RE = re.compile(r"LRA:\s*([0-9]+(?:\.[0-9]+)?)\s*LU")
_MEAN_VOL_RE = re.compile(r"mean_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB")
_MAX_VOL_RE = re.compile(r"max_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB")
_SILENCE_START_RE = re.compile(r"silence_start:\s*([0-9]+(?:\.[0-9]+)?)")
_SILENCE_END_RE = re.compile(
    r"silence_end:\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*silence_duration:\s*([0-9]+(?:\.[0-9]+)?)"
)


def _round2(value: float) -> float:
    return round(float(value), 2)


def _parse_fps(rate_str: str | None) -> float | None:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return None
    if "/" in rate_str:
        num_s, den_s = rate_str.split("/", 1)
        try:
            num, den = float(num_s), float(den_s)
            return round(num / den, 3) if den > 0 else None
        except ValueError:
            return None
    try:
        return round(float(rate_str), 3)
    except ValueError:
        return None


def _resolve_binary(preferred: str | None, name: str) -> str | None:
    if preferred and Path(preferred).is_file():
        return preferred
    found = shutil.which(name)
    if found:
        return found
    for candidate in (f"/Users/alan/bin/{name}", f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}"):
        if Path(candidate).is_file():
            return candidate
    return None


def parse_showinfo_scene_output(stderr_text: str) -> list[float]:
    """Parse FFmpeg `select='gt(scene,...)',showinfo` stderr lines into sorted timestamps."""
    timestamps: list[float] = []
    for line in (stderr_text or "").splitlines():
        if "showinfo" not in line:
            continue
        match = _PTS_TIME_RE.search(line)
        if match:
            try:
                timestamps.append(float(match.group(1)))
            except ValueError:
                continue
    return sorted(timestamps)


def parse_scdet_output(stderr_text: str) -> list[float]:
    """Parse FFmpeg `scdet` stderr lines (`lavfi.scd.time:`) into sorted timestamps."""
    timestamps: list[float] = []
    for line in (stderr_text or "").splitlines():
        match = _SCDET_TIME_RE.search(line)
        if match:
            try:
                timestamps.append(float(match.group(1)))
            except ValueError:
                continue
    return sorted(timestamps)


def parse_ebur128_output(stderr_text: str) -> dict[str, float | None]:
    """Parse FFmpeg `ebur128` summary block for integrated LUFS and loudness range (LRA)."""
    integrated_matches = _EBUR128_INTEGRATED_RE.findall(stderr_text or "")
    lra_matches = _EBUR128_LRA_RE.findall(stderr_text or "")
    return {
        "integrated_lufs": _round2(float(integrated_matches[-1])) if integrated_matches else None,
        "loudness_range_lu": _round2(float(lra_matches[-1])) if lra_matches else None,
    }


def parse_volumedetect_output(stderr_text: str) -> dict[str, float | None]:
    """Parse FFmpeg `volumedetect` stderr lines for mean_volume and max_volume (dB)."""
    mean_match = _MEAN_VOL_RE.search(stderr_text or "")
    max_match = _MAX_VOL_RE.search(stderr_text or "")
    return {
        "mean_volume_db": _round2(float(mean_match.group(1))) if mean_match else None,
        "max_volume_db": _round2(float(max_match.group(1))) if max_match else None,
    }


def parse_silencedetect_output(stderr_text: str, duration_sec: float | None = None) -> list[dict[str, float]]:
    """Parse FFmpeg `silencedetect` stderr lines into structured silence intervals."""
    intervals: list[dict[str, float]] = []
    pending_start: float | None = None
    for line in (stderr_text or "").splitlines():
        start_m = _SILENCE_START_RE.search(line)
        if start_m:
            try:
                pending_start = float(start_m.group(1))
            except ValueError:
                pending_start = None
            continue
        end_m = _SILENCE_END_RE.search(line)
        if end_m:
            try:
                end_t = float(end_m.group(1))
                dur_t = float(end_m.group(2))
                start_t = pending_start if pending_start is not None else max(0.0, end_t - dur_t)
                intervals.append(
                    {
                        "start": _round2(start_t),
                        "end": _round2(end_t),
                        "duration": _round2(dur_t),
                    }
                )
            except ValueError:
                pass
            pending_start = None

    if pending_start is not None and duration_sec is not None and duration_sec > pending_start:
        intervals.append(
            {
                "start": _round2(pending_start),
                "end": _round2(duration_sec),
                "duration": _round2(duration_sec - pending_start),
            }
        )
    return intervals


def sanitize_cut_timestamps(
    raw_timestamps: list[float],
    duration_sec: float,
    min_gap_sec: float = DEFAULT_MIN_CUT_GAP_SEC,
) -> list[float]:
    """Clamp, sort, and deduplicate scene-cut timestamps inside (0.2s, duration - 0.2s)."""
    if duration_sec <= 0.6:
        return []
    cleaned = sorted(
        float(t)
        for t in raw_timestamps
        if isinstance(t, (int, float)) and 0.2 < float(t) < (duration_sec - 0.2)
    )
    deduped: list[float] = []
    for t in cleaned:
        if not deduped or (t - deduped[-1]) >= min_gap_sec:
            deduped.append(_round2(t))
    return deduped


def classify_cut_rhythm(avg_shot_seconds: float, hook_duration_sec: float | None = None) -> str:
    """Match CreativeRush `EDITING_CUT_RHYTHMS` classification in JS (`src/reference-blueprint.js`)."""
    if avg_shot_seconds <= 2.15:
        return "hyper_retention"
    if avg_shot_seconds <= 2.95 or (
        hook_duration_sec is not None and 0 < hook_duration_sec <= 2.25 and avg_shot_seconds <= 3.3
    ):
        return "fast_hook"
    if avg_shot_seconds >= 3.85:
        return "cinematic_slow"
    return "steady_ugc"


def compute_pacing_curve(shot_durations: list[float]) -> str:
    """Compare opening/first-half vs second-half pacing to classify energy curve."""
    if len(shot_durations) < 3:
        return "steady"
    mid = max(1, len(shot_durations) // 2)
    first_half = shot_durations[:mid]
    second_half = shot_durations[mid:]
    avg_a = sum(first_half) / len(first_half)
    avg_b = sum(second_half) / len(second_half)
    if shot_durations[0] <= avg_b * 0.72 and avg_a <= avg_b * 0.9:
        return "front_loaded_fast"
    if avg_b <= avg_a * 0.8:
        return "accelerating"
    if avg_b >= avg_a * 1.25:
        return "decelerating"
    return "steady"


def classify_audio_energy(
    *,
    has_audio: bool,
    integrated_lufs: float | None,
    mean_volume_db: float | None,
) -> str:
    """Classify overall reference audio loudness into `none` | `low` | `medium` | `high`."""
    if not has_audio:
        return "none"
    level = integrated_lufs if integrated_lufs is not None else mean_volume_db
    if level is None or level <= -55.0:
        return "none"
    if level >= -14.5:
        return "high"
    if level >= -23.0:
        return "medium"
    return "low"


def build_pacing_summary(
    *,
    duration_sec: float,
    width: int,
    height: int,
    fps: float | None,
    has_audio: bool,
    raw_cut_timestamps: list[float],
    integrated_lufs: float | None = None,
    loudness_range_lu: float | None = None,
    mean_volume_db: float | None = None,
    max_volume_db: float | None = None,
    silence_intervals: list[dict[str, float]] | None = None,
    min_cut_gap_sec: float = DEFAULT_MIN_CUT_GAP_SEC,
) -> dict[str, Any]:
    """Pure deterministic builder combining probed video metadata + parsed FFmpeg signals."""
    dur = _round2(max(0.1, float(duration_sec)))
    cuts = sanitize_cut_timestamps(raw_cut_timestamps, dur, min_gap_sec=min_cut_gap_sec)
    boundaries = [0.0, *cuts, dur]
    shot_durations = [_round2(max(0.2, boundaries[i + 1] - boundaries[i])) for i in range(len(boundaries) - 1)]
    avg_shot_seconds = _round2(sum(shot_durations) / len(shot_durations)) if shot_durations else dur
    hook_duration_sec = _round2(min(shot_durations[0] if shot_durations else dur, dur))
    cut_rhythm = classify_cut_rhythm(avg_shot_seconds, hook_duration_sec)
    pacing_curve = compute_pacing_curve(shot_durations)
    audio_energy = classify_audio_energy(
        has_audio=has_audio,
        integrated_lufs=integrated_lufs,
        mean_volume_db=mean_volume_db,
    )

    silences = silence_intervals or []
    total_silence = sum(max(0.0, float(item.get("duration", 0.0))) for item in silences)
    silence_ratio = _round2(min(1.0, total_silence / dur)) if dur > 0 else 0.0
    # Internal gaps (pauses between speech segments, excluding pure silent clips)
    internal_gaps = [
        item
        for item in silences
        if float(item.get("start", 0.0)) > 0.15
        and float(item.get("end", dur)) < (dur - 0.15)
        and float(item.get("duration", 0.0)) >= 0.45
    ]
    has_speech_gaps = bool(has_audio and audio_energy != "none" and (len(internal_gaps) >= 1 or 0.08 <= silence_ratio <= 0.85))

    return {
        "ok": True,
        "duration_sec": dur,
        "width": int(width),
        "height": int(height),
        "fps": fps,
        "has_audio": bool(has_audio),
        "cut_timestamps": cuts,
        "shot_durations": shot_durations,
        "shot_count": len(shot_durations),
        "avg_shot_seconds": avg_shot_seconds,
        "hook_duration_sec": hook_duration_sec,
        "cut_rhythm": cut_rhythm,
        "pacing_curve": pacing_curve,
        "audio_energy": audio_energy,
        "has_speech_gaps": has_speech_gaps,
        "audio_metrics": {
            "integrated_lufs": integrated_lufs,
            "loudness_range_lu": loudness_range_lu,
            "mean_volume_db": mean_volume_db,
            "max_volume_db": max_volume_db,
            "silence_intervals": silences,
            "silence_ratio": silence_ratio,
        },
        "blueprint_input": {
            "durationSec": dur,
            "cutTimestamps": cuts,
            "audioProfile": {
                "audioEnergy": audio_energy,
                "hasSpeechGaps": has_speech_gaps,
                "integratedLufs": integrated_lufs,
            },
            "source": {
                "duration": dur,
                "width": int(width),
                "height": int(height),
                "fps": fps,
            },
        },
    }


def probe_video_streams(
    video_path: str | Path,
    *,
    ffprobe_bin: str | None = None,
    timeout_s: int = 15,
) -> dict[str, Any]:
    """Run ffprobe to inspect video geometry, fps, duration, and audio presence."""
    path = Path(video_path)
    if not path.is_file():
        return {"ok": False, "code": "REFERENCE_FILE_MISSING", "error": f"File not found: {path}"}

    exe = _resolve_binary(ffprobe_bin, "ffprobe")
    if not exe:
        return {"ok": False, "code": "FFPROBE_NOT_AVAILABLE", "error": "ffprobe binary not found"}

    cmd = [
        exe,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": "FFPROBE_TIMEOUT", "error": "ffprobe timed out"}
    except OSError as exc:
        return {"ok": False, "code": "FFPROBE_ERROR", "error": str(exc)}

    if proc.returncode != 0:
        return {"ok": False, "code": "REFERENCE_NOT_VIDEO", "error": (proc.stderr or "ffprobe failed").strip()}

    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return {"ok": False, "code": "REFERENCE_NOT_VIDEO", "error": "invalid ffprobe json"}

    streams = data.get("streams") or []
    vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
    astream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not vstream:
        return {"ok": False, "code": "REFERENCE_NOT_VIDEO", "error": "no video stream"}

    fmt = data.get("format") or {}
    raw_dur = fmt.get("duration") or vstream.get("duration")
    try:
        duration_sec = float(raw_dur) if raw_dur is not None else 0.0
    except (TypeError, ValueError):
        duration_sec = 0.0

    width = int(vstream.get("width") or 0)
    height = int(vstream.get("height") or 0)
    if width <= 0 or height <= 0 or duration_sec <= 0:
        return {"ok": False, "code": "REFERENCE_NOT_VIDEO", "error": "invalid video metadata"}

    fps = _parse_fps(vstream.get("avg_frame_rate")) or _parse_fps(vstream.get("r_frame_rate"))
    return {
        "ok": True,
        "duration_sec": _round2(duration_sec),
        "width": width,
        "height": height,
        "fps": fps,
        "has_audio": astream is not None,
    }


def analyze_reference_video(
    video_path: str | Path,
    *,
    scene_threshold: float = DEFAULT_SCENE_THRESHOLD,
    detector: str = "scene_select",
    scdet_threshold: float = DEFAULT_SCDET_THRESHOLD,
    min_cut_gap_sec: float = DEFAULT_MIN_CUT_GAP_SEC,
    silence_noise_db: float = DEFAULT_SILENCE_NOISE_DB,
    silence_min_dur_sec: float = DEFAULT_SILENCE_MIN_DUR_SEC,
    ffmpeg_bin: str | None = None,
    ffprobe_bin: str | None = None,
    timeout_s: int = 20,
) -> dict[str, Any]:
    """Analyze a local video file on CPU (<2s typical) and extract exact pacing & audio DNA."""
    t0 = time.monotonic()
    probe = probe_video_streams(video_path, ffprobe_bin=ffprobe_bin, timeout_s=min(15, timeout_s))
    if not probe.get("ok"):
        return probe

    ffmpeg_exe = _resolve_binary(ffmpeg_bin, "ffmpeg")
    if not ffmpeg_exe:
        return {"ok": False, "code": "FFMPEG_NOT_AVAILABLE", "error": "ffmpeg binary not found"}

    if detector == "scdet":
        vf = f"scale=320:-2,scdet=t={scdet_threshold:.2f}:s=0"
    else:
        vf = f"scale=320:-2,select='gt(scene,{scene_threshold:.2f})',showinfo"

    cmd = [
        ffmpeg_exe,
        "-hide_banner",
        "-nostats",
        "-i",
        str(video_path),
        "-vf",
        vf,
        "-fps_mode",
        "vfr",
    ]
    if probe["has_audio"]:
        af = (
            f"ebur128=framelog=quiet,"
            f"volumedetect,"
            f"silencedetect=noise={silence_noise_db:.1f}dB:d={silence_min_dur_sec:.2f}"
        )
        cmd.extend(["-af", af])
    else:
        cmd.append("-an")
    cmd.extend(["-f", "null", "-"])

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": "FFMPEG_TIMEOUT", "error": "ffmpeg analysis timed out"}
    except OSError as exc:
        return {"ok": False, "code": "FFMPEG_ERROR", "error": str(exc)}

    stderr = proc.stderr or ""
    if proc.returncode != 0 and "showinfo" not in stderr and "lavfi.scd" not in stderr:
        return {"ok": False, "code": "FFMPEG_FAILED", "error": stderr[-400:].strip()}

    raw_cuts = parse_scdet_output(stderr) if detector == "scdet" else parse_showinfo_scene_output(stderr)
    ebur = parse_ebur128_output(stderr) if probe["has_audio"] else {"integrated_lufs": None, "loudness_range_lu": None}
    vol = parse_volumedetect_output(stderr) if probe["has_audio"] else {"mean_volume_db": None, "max_volume_db": None}
    silences = parse_silencedetect_output(stderr, duration_sec=probe["duration_sec"]) if probe["has_audio"] else []

    summary = build_pacing_summary(
        duration_sec=probe["duration_sec"],
        width=probe["width"],
        height=probe["height"],
        fps=probe["fps"],
        has_audio=probe["has_audio"],
        raw_cut_timestamps=raw_cuts,
        integrated_lufs=ebur["integrated_lufs"],
        loudness_range_lu=ebur["loudness_range_lu"],
        mean_volume_db=vol["mean_volume_db"],
        max_volume_db=vol["max_volume_db"],
        silence_intervals=silences,
        min_cut_gap_sec=min_cut_gap_sec,
    )
    summary["detector"] = detector
    summary["analysis_ms"] = int(round((time.monotonic() - t0) * 1000))
    return summary


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Usage: python reference_blueprint.py <video_path>"}))
        sys.exit(2)
    res = analyze_reference_video(sys.argv[1])
    print(json.dumps(res, ensure_ascii=False, indent=2))
    sys.exit(0 if res.get("ok") else 1)
