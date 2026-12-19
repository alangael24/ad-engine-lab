#!/usr/bin/env python3
"""CreativeRush Reference-Matched Editing Styles Engine (Python / FFmpeg / ASS).

Standalone module ready for direct import by `ad_orchestrator.py`:
  - `EDITING_STYLE_PRESETS`: 8 authentic real-world ad editing presets (1:1 parity with `src/style-modules.js`)
  - `resolve_editing_profile(style_id=None, reference_profile=None) -> dict`
  - `build_styled_ass(segments, editing_profile, width=720, height=1280, hook_banner="") -> str`
  - `build_ffmpeg_color_filter(color_look: str) -> str`
  - `build_ffmpeg_transition_plan(pacing: dict) -> dict`
"""
from __future__ import annotations

import copy
import re
from typing import Any

DEFAULT_EDITING_PRESET_ID = "tiktok_ugc_clean"

VALID_POSITIONS = ("top", "middle", "bottom")
VALID_ANIMATIONS = ("pop", "karaoke", "fade", "none")
VALID_CUT_RHYTHMS = ("fast_hook", "steady_ugc", "cinematic_slow", "hyper_retention")
VALID_TRANSITIONS = ("hard_cut", "punch_zoom", "soft_dissolve")
VALID_COLOR_LOOKS = (
    "natural_iphone",
    "warm_editorial",
    "high_contrast_punch",
    "clean_clinical",
    "dark_luxury",
    "podcast_8k_look",
    "neutral_crisp_8k",
)
VALID_MUSIC_ENERGIES = ("none", "ambient", "upbeat", "dramatic")

_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

EDITING_STYLE_PRESETS: dict[str, dict[str, Any]] = {
    "hormozi_bold": {
        "presetId": "hormozi_bold",
        "name": "Hormozi / Viral Pop",
        "subtitleStyle": {
            "styleId": "hormozi_bold",
            "font": "Montserrat Black",
            "fontSize": 56,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#FFE600",
            "outlineColor": "#000000",
            "boxOpacity": 0.0,
            "position": "bottom",
            "maxWordsPerChunk": 3,
            "uppercase": True,
            "animation": "pop",
        },
        "pacing": {
            "avgShotSeconds": 2.2,
            "cutRhythm": "fast_hook",
            "transition": "punch_zoom",
        },
        "colorLook": "high_contrast_punch",
        "musicProfile": {
            "energy": "upbeat",
            "duckingDb": -18,
        },
        "hookTreatment": {
            "hasTopBanner": True,
            "bannerStyle": "bold_gold_bar",
            "opensWithFace": True,
            "opensWithProduct": False,
        },
    },
    "tiktok_ugc_clean": {
        "presetId": "tiktok_ugc_clean",
        "name": "TikTok UGC Nativo",
        "subtitleStyle": {
            "styleId": "tiktok_ugc_clean",
            "font": "Montserrat ExtraBold",
            "fontSize": 44,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#FFE600",
            "outlineColor": "#0B0D12",
            "boxOpacity": 0.72,
            "position": "bottom",
            "maxWordsPerChunk": 4,
            "uppercase": False,
            "animation": "pop",
        },
        "pacing": {
            "avgShotSeconds": 3.0,
            "cutRhythm": "steady_ugc",
            "transition": "hard_cut",
        },
        "colorLook": "natural_iphone",
        "musicProfile": {
            "energy": "ambient",
            "duckingDb": -20,
        },
        "hookTreatment": {
            "hasTopBanner": False,
            "bannerStyle": "none",
            "opensWithFace": True,
            "opensWithProduct": False,
        },
    },
    "editorial_minimal": {
        "presetId": "editorial_minimal",
        "name": "Editorial Minimal / Lujo",
        "subtitleStyle": {
            "styleId": "editorial_minimal",
            "font": "DejaVu Serif",
            "fontSize": 32,
            "primaryColor": "#F8F4EC",
            "highlightColor": "#E6D3B3",
            "outlineColor": "#2A2420",
            "boxOpacity": 0.0,
            "position": "bottom",
            "maxWordsPerChunk": 6,
            "uppercase": False,
            "animation": "fade",
        },
        "pacing": {
            "avgShotSeconds": 4.0,
            "cutRhythm": "cinematic_slow",
            "transition": "soft_dissolve",
        },
        "colorLook": "warm_editorial",
        "musicProfile": {
            "energy": "ambient",
            "duckingDb": -18,
        },
        "hookTreatment": {
            "hasTopBanner": False,
            "bannerStyle": "none",
            "opensWithFace": False,
            "opensWithProduct": True,
        },
    },
    "clinical_authority": {
        "presetId": "clinical_authority",
        "name": "Autoridad Clínica / Experto",
        "subtitleStyle": {
            "styleId": "clinical_authority",
            "font": "DejaVu Sans",
            "fontSize": 38,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#00E5FF",
            "outlineColor": "#0A1929",
            "boxOpacity": 0.72,
            "position": "bottom",
            "maxWordsPerChunk": 5,
            "uppercase": False,
            "animation": "karaoke",
        },
        "pacing": {
            "avgShotSeconds": 3.5,
            "cutRhythm": "steady_ugc",
            "transition": "hard_cut",
        },
        "colorLook": "clean_clinical",
        "musicProfile": {
            "energy": "none",
            "duckingDb": -24,
        },
        "hookTreatment": {
            "hasTopBanner": True,
            "bannerStyle": "clinical_bar",
            "opensWithFace": True,
            "opensWithProduct": False,
        },
    },
    "direct_response_dr": {
        "presetId": "direct_response_dr",
        "name": "Respuesta Directa / VSL",
        "subtitleStyle": {
            "styleId": "direct_response_dr",
            "font": "DejaVu Sans",
            "fontSize": 44,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#FFD700",
            "outlineColor": "#000000",
            "boxOpacity": 0.0,
            "position": "bottom",
            "maxWordsPerChunk": 4,
            "uppercase": True,
            "animation": "karaoke",
        },
        "pacing": {
            "avgShotSeconds": 2.5,
            "cutRhythm": "fast_hook",
            "transition": "hard_cut",
        },
        "colorLook": "high_contrast_punch",
        "musicProfile": {
            "energy": "dramatic",
            "duckingDb": -16,
        },
        "hookTreatment": {
            "hasTopBanner": True,
            "bannerStyle": "bold_gold_bar",
            "opensWithFace": True,
            "opensWithProduct": False,
        },
    },
    "split_comparison": {
        "presetId": "split_comparison",
        "name": "Antes / Después y Comparativa",
        "subtitleStyle": {
            "styleId": "split_comparison",
            "font": "DejaVu Sans",
            "fontSize": 40,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#38EF7D",
            "outlineColor": "#0F172A",
            "boxOpacity": 0.78,
            "position": "bottom",
            "maxWordsPerChunk": 4,
            "uppercase": True,
            "animation": "pop",
        },
        "pacing": {
            "avgShotSeconds": 2.8,
            "cutRhythm": "fast_hook",
            "transition": "hard_cut",
        },
        "colorLook": "clean_clinical",
        "musicProfile": {
            "energy": "upbeat",
            "duckingDb": -18,
        },
        "hookTreatment": {
            "hasTopBanner": True,
            "bannerStyle": "comparison_badge",
            "opensWithFace": False,
            "opensWithProduct": True,
        },
    },
    "cinematic_story": {
        "presetId": "cinematic_story",
        "name": "Historia Cinematográfica 35mm",
        "subtitleStyle": {
            "styleId": "cinematic_story",
            "font": "DejaVu Serif",
            "fontSize": 30,
            "primaryColor": "#F4EFE6",
            "highlightColor": "#E8C57A",
            "outlineColor": "#14110F",
            "boxOpacity": 0.0,
            "position": "bottom",
            "maxWordsPerChunk": 6,
            "uppercase": False,
            "animation": "fade",
        },
        "pacing": {
            "avgShotSeconds": 4.4,
            "cutRhythm": "cinematic_slow",
            "transition": "soft_dissolve",
        },
        "colorLook": "dark_luxury",
        "musicProfile": {
            "energy": "dramatic",
            "duckingDb": -15,
        },
        "hookTreatment": {
            "hasTopBanner": False,
            "bannerStyle": "none",
            "opensWithFace": True,
            "opensWithProduct": False,
        },
    },
    "dynamic_product_promo": {
        "presetId": "dynamic_product_promo",
        "name": "Promo Producto E-com Rápida",
        "subtitleStyle": {
            "styleId": "dynamic_product_promo",
            "font": "DejaVu Sans",
            "fontSize": 48,
            "primaryColor": "#FFFFFF",
            "highlightColor": "#FF4D4D",
            "outlineColor": "#000000",
            "boxOpacity": 0.0,
            "position": "middle",
            "maxWordsPerChunk": 2,
            "uppercase": True,
            "animation": "pop",
        },
        "pacing": {
            "avgShotSeconds": 2.1,
            "cutRhythm": "hyper_retention",
            "transition": "punch_zoom",
        },
        "colorLook": "high_contrast_punch",
        "musicProfile": {
            "energy": "upbeat",
            "duckingDb": -14,
        },
        "hookTreatment": {
            "hasTopBanner": True,
            "bannerStyle": "promo_pill",
            "opensWithFace": False,
            "opensWithProduct": True,
        },
    },
}

_THIN_STYLES = {"editorial_minimal", "cinematic_story"}

_BANNER_PALETTES: dict[str, tuple[str, str]] = {
    # (text_hex, box_hex)
    "bold_gold_bar": ("#000000", "#FFD700"),
    "clinical_bar": ("#FFFFFF", "#0A2540"),
    "comparison_badge": ("#0F172A", "#38EF7D"),
    "promo_pill": ("#FFFFFF", "#E11D48"),
}

_COLOR_LOOK_FILTERS: dict[str, str] = {
    # Zero extra CPU overhead when raw authentic iPhone footage is desired
    "natural_iphone": "",
    "warm_editorial": (
        "eq=contrast=1.05:brightness=0.0:saturation=1.05:gamma=0.99,"
        "colorbalance=rs=0.015:gs=0.005:bs=-0.01"
    ),
    "high_contrast_punch": (
        "eq=contrast=1.14:brightness=0.01:saturation=1.18:gamma=0.98,"
        "unsharp=5:5:0.55:3:3:0.0"
    ),
    "clean_clinical": (
        "eq=contrast=1.06:brightness=0.03:saturation=0.96:gamma=1.01,"
        "colorbalance=rs=-0.02:gs=0.01:bs=0.04,"
        "unsharp=5:5:0.45:3:3:0.0"
    ),
    "dark_luxury": (
        "eq=contrast=1.16:brightness=-0.04:saturation=0.88:gamma=0.94,"
        "colorbalance=rs=0.02:bs=-0.03:rm=-0.01:bm=0.02"
    ),
    "podcast_8k_look": (
        "eq=contrast=1.10:brightness=-0.01:saturation=1.12:gamma=0.96,"
        "colorbalance=rs=0.02:bs=-0.01:rm=0.01,"
        "unsharp=5:5:0.60:3:3:0.0,"
        "noise=alls=3:allf=t+u"
    ),
    "neutral_crisp_8k": (
        "eq=contrast=1.08:brightness=-0.01:saturation=0.98:gamma=0.98,"
        "unsharp=5:5:0.60:3:3:0.0,"
        "noise=alls=2:allf=t+u"
    ),
}

_RHYTHM_CLAMPS: dict[str, tuple[float, float]] = {
    "hyper_retention": (1.5, 2.6),
    "fast_hook": (1.8, 3.2),
    "steady_ugc": (2.4, 4.2),
    "cinematic_slow": (3.4, 5.5),
}


def _pick(d: dict[str, Any], *keys: str) -> Any:
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


def _clamp_float(val: Any, lo: float, hi: float, fallback: float) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return fallback
    if n != n:  # NaN guard
        return fallback
    return max(lo, min(hi, n))


def _clamp_int(val: Any, lo: int, hi: int, fallback: int) -> int:
    try:
        n = int(round(float(val)))
    except (TypeError, ValueError):
        return fallback
    return max(lo, min(hi, n))


def _clean_hex(val: Any, fallback: str) -> str:
    if not isinstance(val, str):
        return fallback
    s = val.strip()
    return s.upper() if _HEX_RE.match(s) else fallback


def _clean_enum(val: Any, allowed: tuple[str, ...], fallback: str) -> str:
    return val if isinstance(val, str) and val in allowed else fallback


def _clean_font(val: Any, fallback: str) -> str:
    if not isinstance(val, str):
        return fallback
    cleaned = re.sub(r"[,\r\n{}]", "", val).strip()[:64]
    return cleaned or fallback


def _clean_ass_text(text: str) -> str:
    return re.sub(r"[\r\n]+", " ", str(text or "")).replace("{", "").replace("}", "").replace("\\", "").strip()


def fmt_ass_time(sec: float) -> str:
    """Format seconds into ASS timestamp H:MM:SS.cc with safe centisecond rounding."""
    total_cs = max(0, int(round(float(sec) * 100.0)))
    h = total_cs // 360000
    rem = total_cs % 360000
    m = rem // 6000
    rem = rem % 6000
    s = rem // 100
    cs = rem % 100
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def hex_to_ass_color(hex_color: str, opacity: float = 1.0) -> str:
    """Convert #RRGGBB + opacity (1.0=opaque, 0.0=transparent) to ASS &HAABBGGRR."""
    clean = _clean_hex(hex_color, "#FFFFFF")
    r = clean[1:3]
    g = clean[3:5]
    b = clean[5:7]
    alpha_int = _clamp_int((1.0 - _clamp_float(opacity, 0.0, 1.0, 1.0)) * 255.0, 0, 255, 0)
    return f"&H{alpha_int:02X}{b}{g}{r}"


def resolve_editing_profile(
    style_id: str | None = None,
    reference_profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Resolve and sanitize a complete editing profile from a preset ID and/or reference profile."""
    ref = reference_profile if isinstance(reference_profile, dict) else None
    ref_preset_id = _pick(ref, "presetId", "preset_id") if ref else None

    if isinstance(style_id, str) and style_id in EDITING_STYLE_PRESETS:
        chosen_id = style_id
    elif isinstance(ref_preset_id, str) and ref_preset_id in EDITING_STYLE_PRESETS:
        chosen_id = ref_preset_id
    else:
        chosen_id = DEFAULT_EDITING_PRESET_ID

    profile = copy.deepcopy(EDITING_STYLE_PRESETS[chosen_id])
    if not ref:
        return profile

    sub_in = _pick(ref, "subtitleStyle", "subtitle_style")
    if isinstance(sub_in, dict):
        sub = profile["subtitleStyle"]
        sid = _pick(sub_in, "styleId", "style_id")
        if isinstance(sid, str) and sid.strip():
            sub["styleId"] = sid.strip()[:48]
        sub["font"] = _clean_font(_pick(sub_in, "font"), sub["font"])
        sub["fontSize"] = _clamp_int(_pick(sub_in, "fontSize", "font_size"), 20, 84, sub["fontSize"])
        sub["primaryColor"] = _clean_hex(_pick(sub_in, "primaryColor", "primary_color"), sub["primaryColor"])
        sub["highlightColor"] = _clean_hex(_pick(sub_in, "highlightColor", "highlight_color"), sub["highlightColor"])
        sub["outlineColor"] = _clean_hex(_pick(sub_in, "outlineColor", "outline_color"), sub["outlineColor"])
        sub["boxOpacity"] = round(_clamp_float(_pick(sub_in, "boxOpacity", "box_opacity"), 0.0, 1.0, sub["boxOpacity"]), 2)
        sub["position"] = _clean_enum(_pick(sub_in, "position"), VALID_POSITIONS, sub["position"])
        sub["maxWordsPerChunk"] = _clamp_int(
            _pick(sub_in, "maxWordsPerChunk", "max_words_per_chunk"), 1, 8, sub["maxWordsPerChunk"]
        )
        up = _pick(sub_in, "uppercase")
        if isinstance(up, bool):
            sub["uppercase"] = up
        sub["animation"] = _clean_enum(_pick(sub_in, "animation"), VALID_ANIMATIONS, sub["animation"])

    pac_in = _pick(ref, "pacing")
    if isinstance(pac_in, dict):
        pac = profile["pacing"]
        pac["avgShotSeconds"] = round(
            _clamp_float(_pick(pac_in, "avgShotSeconds", "avg_shot_seconds"), 1.0, 10.0, pac["avgShotSeconds"]), 2
        )
        pac["cutRhythm"] = _clean_enum(_pick(pac_in, "cutRhythm", "cut_rhythm"), VALID_CUT_RHYTHMS, pac["cutRhythm"])
        pac["transition"] = _clean_enum(_pick(pac_in, "transition"), VALID_TRANSITIONS, pac["transition"])

    color_in = _pick(ref, "colorLook", "color_look")
    if color_in is not None:
        profile["colorLook"] = _clean_enum(color_in, VALID_COLOR_LOOKS, profile["colorLook"])

    music_in = _pick(ref, "musicProfile", "music_profile")
    if isinstance(music_in, dict):
        music = profile["musicProfile"]
        music["energy"] = _clean_enum(_pick(music_in, "energy"), VALID_MUSIC_ENERGIES, music["energy"])
        music["duckingDb"] = _clamp_int(_pick(music_in, "duckingDb", "ducking_db"), -36, -6, music["duckingDb"])

    hook_in = _pick(ref, "hookTreatment", "hook_treatment")
    if isinstance(hook_in, dict):
        hook = profile["hookTreatment"]
        htb = _pick(hook_in, "hasTopBanner", "has_top_banner")
        if isinstance(htb, bool):
            hook["hasTopBanner"] = htb
        bstyle = _pick(hook_in, "bannerStyle", "banner_style")
        if isinstance(bstyle, str) and bstyle.strip():
            hook["bannerStyle"] = re.sub(r"[^a-zA-Z0-9_-]", "", bstyle.strip())[:40] or hook["bannerStyle"]
        owf = _pick(hook_in, "opensWithFace", "opens_with_face")
        if isinstance(owf, bool):
            hook["opensWithFace"] = owf
        owp = _pick(hook_in, "opensWithProduct", "opens_with_product")
        if isinstance(owp, bool):
            hook["opensWithProduct"] = owp
        btext = _pick(hook_in, "bannerText", "banner_text")
        if isinstance(btext, str) and btext.strip():
            hook["bannerText"] = btext.strip()[:60]

    return profile


def _normalize_segments(segments: list[Any]) -> list[tuple[float, float, str]]:
    """Normalize dict or tuple segments (matching `ad_orchestrator.py`) into (start, end, text)."""
    out: list[tuple[float, float, str]] = []
    cursor = 0.0
    for seg in segments or []:
        if isinstance(seg, dict):
            text = str(seg.get("text") or "").strip()
            if seg.get("start") is not None and seg.get("end") is not None:
                start = max(0.0, float(seg["start"]))
                end = max(start + 0.05, float(seg["end"]))
                cursor = max(cursor, end)
            else:
                dur = max(0.1, float(seg.get("duration") or seg.get("actual_dur") or 2.5))
                start = cursor
                end = cursor + dur
                cursor = end
            out.append((start, end, text))
        elif isinstance(seg, (tuple, list)) and len(seg) >= 4:
            # Matches ad_orchestrator.py's `(idx, seg_out, actual_dur, text)` tuples
            dur = max(0.1, float(seg[2]))
            text = str(seg[3] or "").strip()
            out.append((cursor, cursor + dur, text))
            cursor += dur
        elif isinstance(seg, (tuple, list)) and len(seg) == 3:
            start = max(0.0, float(seg[0]))
            end = max(start + 0.05, float(seg[1]))
            out.append((start, end, str(seg[2] or "").strip()))
            cursor = max(cursor, end)
    return out


def _chunk_words(words: list[str], max_words: int, max_chars: int) -> list[list[str]]:
    chunks: list[list[str]] = []
    cur: list[str] = []
    for wd in words:
        cand = " ".join(cur + [wd])
        if cur and (len(cur) >= max_words or len(cand) > max_chars):
            chunks.append(cur)
            cur = [wd]
        else:
            cur.append(wd)
    if cur:
        chunks.append(cur)
    return chunks


def build_styled_ass(
    segments: list[Any],
    editing_profile: dict[str, Any] | str | None,
    width: int = 720,
    height: int = 1280,
    hook_banner: str = "",
) -> str:
    """Generate a valid, zero-clipping `.ass` subtitle script styled to `editing_profile`."""
    if isinstance(editing_profile, str):
        profile = resolve_editing_profile(style_id=editing_profile)
    elif isinstance(editing_profile, dict):
        profile = resolve_editing_profile(reference_profile=editing_profile)
    else:
        profile = resolve_editing_profile()

    w = max(240, int(width))
    h = max(240, int(height))
    sub = profile["subtitleStyle"]
    hook = profile["hookTreatment"]

    is_vertical = h > w

    # Official Meta Reels / Stories 9:16 Safe Zone (centered symmetrically):
    #   - Left / Right: symmetric >= 8% (>=64px @ 720w, safer than Meta's 6% spec, perfectly centered)
    #   - Top unsafe: 14% -> Hook banners start at 15%
    #   - Bottom unsafe: CTA + caption bar -> Bottom captions sit cleanly at 28% from bottom
    margin_l = max(64, round(w * 0.08))
    margin_r = margin_l
    usable_width = max(120, w - margin_l - margin_r)

    # Scale font proportionally to width/720 and cap so glyphs never overflow usable_width
    raw_fs = round(sub["fontSize"] * (w / 720.0))
    min_mobile_fs = 36 if is_vertical else 26
    scaled_fs = max(min_mobile_fs, min(raw_fs, round(usable_width / 7.8)))

    uppercase = bool(sub["uppercase"])
    font_name = _clean_font(sub["font"], "Montserrat ExtraBold")
    if font_name.lower() in ("dejavu sans", "arial", "helvetica"):
        font_name = "Montserrat Black" if uppercase else "Montserrat ExtraBold"
    max_words = _clamp_int(sub["maxWordsPerChunk"], 1, 8, 4)
    animation = _clean_enum(sub["animation"], VALID_ANIMATIONS, "none")
    position = _clean_enum(sub["position"], VALID_POSITIONS, "bottom")
    box_opacity = _clamp_float(sub["boxOpacity"], 0.0, 1.0, 0.0)

    # Safe character budget per chunk from actual pixel width
    char_advance = scaled_fs * (0.62 if uppercase else 0.54)
    max_chars = max(10, min(36, int(usable_width / max(8.0, char_advance))))

    banner_text = _clean_ass_text(hook_banner or hook.get("bannerText") or "")
    show_banner = bool(hook.get("hasTopBanner")) and bool(banner_text)

    if position == "top":
        alignment = 8
        margin_v = round(h * ((0.23 if show_banner else 0.15) if is_vertical else (0.18 if show_banner else 0.10)))
    elif position == "middle":
        alignment = 5
        margin_v = 0
    else:
        alignment = 2
        margin_v = round(h * (0.28 if is_vertical else 0.14))

    is_thin = False
    bold_flag = -1

    primary_ass = hex_to_ass_color(sub["primaryColor"], 1.0)
    highlight_ass = hex_to_ass_color(sub["highlightColor"], 1.0)
    outline_solid_ass = hex_to_ass_color(sub["outlineColor"], 1.0)

    if box_opacity > 0.05:
        border_style = 3
        outline_width = max(10, round(scaled_fs * 0.28))
        shadow_depth = 0
        box_ass = hex_to_ass_color(sub["outlineColor"], box_opacity)
        style_outline_color = box_ass
        style_back_color = box_ass
    else:
        border_style = 1
        outline_width = max(5, round(scaled_fs * 0.11))
        shadow_depth = 3
        style_outline_color = outline_solid_ass
        style_back_color = hex_to_ass_color("#000000", 0.72)

    # For native ASS \k karaoke, text starts in SecondaryColour and sweeps to PrimaryColour
    if animation == "karaoke":
        cap_primary = highlight_ass
        cap_secondary = primary_ass
    else:
        cap_primary = primary_ass
        cap_secondary = highlight_ass

    # Hook banner style (Layer 1, symmetric >=64px sides, strictly inside Meta top safe zone >=15%)
    banner_style_key = str(hook.get("bannerStyle") or "bold_gold_bar")
    banner_fg_hex, banner_bg_hex = _BANNER_PALETTES.get(banner_style_key, ("#000000", "#FFD700"))
    banner_fs = max(18, min(round(w * 0.046), round(usable_width / 10.5)))
    banner_margin_v = round(h * (0.15 if is_vertical else 0.08))
    banner_fg_ass = hex_to_ass_color(banner_fg_hex, 1.0)
    banner_bg_ass = hex_to_ass_color(banner_bg_hex, 0.94)

    norm_segs = _normalize_segments(segments)
    total_duration = max((end for _, end, _ in norm_segs), default=0.0)

    dialogue_lines: list[str] = []
    if show_banner:
        banner_end = min(3.60, total_duration) if total_duration > 0.2 else 3.60
        banner_payload = banner_text.upper() if banner_style_key != "clinical_bar" else banner_text
        dialogue_lines.append(
            f"Dialogue: 1,{fmt_ass_time(0.0)},{fmt_ass_time(banner_end)},Hook,,0,0,0,,{banner_payload}"
        )

    for seg_start, seg_end, raw_text in norm_segs:
        clean_text = _clean_ass_text(raw_text)
        if not clean_text:
            continue
        display_text = clean_text.upper() if uppercase else clean_text
        words = display_text.split()
        if not words:
            continue

        chunks = _chunk_words(words, max_words=max_words, max_chars=max_chars)
        weights = [max(4, len(" ".join(c)) + 2) for c in chunks]
        total_w = float(sum(weights))
        seg_dur = max(0.05, seg_end - seg_start)
        t_cur = seg_start

        for ci, chunk_words in enumerate(chunks):
            chunk_dur = seg_dur * (weights[ci] / total_w)
            c_start = t_cur
            c_end = min(seg_end, t_cur + chunk_dur) if ci < len(chunks) - 1 else seg_end
            t_cur = c_end

            if animation == "karaoke":
                w_weights = [max(2, len(wd) + 1) for wd in chunk_words]
                w_total = float(sum(w_weights))
                total_cs = max(len(chunk_words), int(round((c_end - c_start) * 100.0)))
                parts: list[str] = []
                remaining_cs = total_cs
                for wi, wd in enumerate(chunk_words):
                    if wi == len(chunk_words) - 1:
                        cs = max(1, remaining_cs)
                    else:
                        cs = max(1, int(round(total_cs * (w_weights[wi] / w_total))))
                        remaining_cs = max(1, remaining_cs - cs)
                    parts.append(f"{{\\k{cs}}}{wd}")
                payload = " ".join(parts)
                dialogue_lines.append(
                    f"Dialogue: 0,{fmt_ass_time(c_start)},{fmt_ass_time(c_end)},Cap,,0,0,0,,{payload}"
                )
            elif animation == "pop":
                use_active_highlight = sub["highlightColor"].upper() != sub["primaryColor"].upper() and len(chunk_words) > 1
                if use_active_highlight:
                    w_weights = [max(2, len(wd) + 1) for wd in chunk_words]
                    w_total = float(sum(w_weights))
                    wt_cur = c_start
                    for wi, wd in enumerate(chunk_words):
                        w_dur = (c_end - c_start) * (w_weights[wi] / w_total)
                        w_end = min(c_end, wt_cur + w_dur) if wi < len(chunk_words) - 1 else c_end
                        rendered = []
                        for j, token in enumerate(chunk_words):
                            if j == wi:
                                rendered.append(
                                    f"{{\\c{highlight_ass}\\fscx112\\fscy112\\t(0,110,\\fscx100\\fscy100)}}{token}{{\\r}}"
                                )
                            else:
                                rendered.append(token)
                        dialogue_lines.append(
                            f"Dialogue: 0,{fmt_ass_time(wt_cur)},{fmt_ass_time(w_end)},Cap,,0,0,0,,{' '.join(rendered)}"
                        )
                        wt_cur = w_end
                else:
                    pop_prefix = "{\\fscx112\\fscy112\\t(0,110,\\fscx100\\fscy100)}"
                    if sub["highlightColor"].upper() != sub["primaryColor"].upper():
                        pop_prefix = f"{{\\c{highlight_ass}\\fscx112\\fscy112\\t(0,110,\\fscx100\\fscy100)}}"
                    dialogue_lines.append(
                        f"Dialogue: 0,{fmt_ass_time(c_start)},{fmt_ass_time(c_end)},Cap,,0,0,0,,{pop_prefix}{' '.join(chunk_words)}"
                    )
            elif animation == "fade":
                dialogue_lines.append(
                    f"Dialogue: 0,{fmt_ass_time(c_start)},{fmt_ass_time(c_end)},Cap,,0,0,0,,{{\\fad(140,120)}}{' '.join(chunk_words)}"
                )
            else:
                dialogue_lines.append(
                    f"Dialogue: 0,{fmt_ass_time(c_start)},{fmt_ass_time(c_end)},Cap,,0,0,0,,{' '.join(chunk_words)}"
                )

    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        f"PlayResX: {w}\n"
        f"PlayResY: {h}\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n"
        "\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Cap,{font_name},{scaled_fs},{cap_primary},{cap_secondary},{style_outline_color},{style_back_color},"
        f"{bold_flag},0,0,0,100,100,0,0,{border_style},{outline_width},{shadow_depth},{alignment},"
        f"{margin_l},{margin_r},{margin_v},1\n"
        f"Style: Hook,DejaVu Sans,{banner_fs},{banner_fg_ass},{banner_fg_ass},{banner_bg_ass},{banner_bg_ass},"
        f"-1,0,0,0,100,100,0,0,3,12,0,8,{margin_l},{margin_r},{banner_margin_v},1\n"
        "\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    return header + "\n".join(dialogue_lines) + ("\n" if dialogue_lines else "")


def build_ffmpeg_color_filter(color_look: str) -> str:
    """Return a fast, CPU-safe FFmpeg color-grading filter string (empty for `natural_iphone`)."""
    if not isinstance(color_look, str):
        return ""
    return _COLOR_LOOK_FILTERS.get(color_look.strip(), "")


def build_punch_zoom_filter(width: int, height: int, scale: float = 1.08) -> str:
    """Return a fast CPU-safe subtle punch-in scale+crop FFmpeg filter for retention cuts."""
    s = _clamp_float(scale, 1.02, 1.25, 1.08)
    w = max(240, int(width))
    h = max(240, int(height))
    sw = int(round(w * s))
    sh = int(round(h * s))
    # Ensure even dimensions for yuv420p
    sw += sw % 2
    sh += sh % 2
    return f"scale={sw}:{sh}:flags=lanczos,crop={w}:{h}"


def build_ffmpeg_transition_plan(
    pacing: dict[str, Any] | None,
    *,
    width: int = 720,
    height: int = 1280,
) -> dict[str, Any]:
    """Build exact shot duration clamping and FFmpeg transition config from a pacing dict or editing profile."""
    raw = pacing if isinstance(pacing, dict) else {}
    if isinstance(raw.get("pacing"), dict):
        raw = raw["pacing"]

    cut_rhythm = _clean_enum(_pick(raw, "cutRhythm", "cut_rhythm"), VALID_CUT_RHYTHMS, "steady_ugc")
    transition = _clean_enum(_pick(raw, "transition"), VALID_TRANSITIONS, "hard_cut")
    lo_default, hi_default = _RHYTHM_CLAMPS[cut_rhythm]
    avg_default = round((lo_default + hi_default) / 2.0, 2)
    avg_shot = round(_clamp_float(_pick(raw, "avgShotSeconds", "avg_shot_seconds"), 1.0, 10.0, avg_default), 2)

    min_shot = round(max(1.2, min(lo_default, avg_shot * 0.78)), 2)
    max_shot = round(min(6.5, max(hi_default, avg_shot * 1.28)), 2)

    if transition == "soft_dissolve":
        xfade_transition: str | None = "fade"
        xfade_duration = 0.28
        punch_zoom_scale = 1.0
        punch_zoom_every_n = 0
        punch_zoom_filter = ""
    elif transition == "punch_zoom":
        xfade_transition = None
        xfade_duration = 0.0
        punch_zoom_scale = 1.08
        punch_zoom_every_n = 2
        punch_zoom_filter = build_punch_zoom_filter(width, height, punch_zoom_scale)
    else:
        xfade_transition = None
        xfade_duration = 0.0
        punch_zoom_scale = 1.0
        punch_zoom_every_n = 0
        punch_zoom_filter = ""

    return {
        "cutRhythm": cut_rhythm,
        "transition": transition,
        "avgShotSeconds": avg_shot,
        "minShotSeconds": min_shot,
        "maxShotSeconds": max_shot,
        "xfadeTransition": xfade_transition,
        "xfadeDuration": xfade_duration,
        "punchZoomScale": punch_zoom_scale,
        "punchZoomEveryN": punch_zoom_every_n,
        "punchZoomFilter": punch_zoom_filter,
    }


__all__ = [
    "DEFAULT_EDITING_PRESET_ID",
    "EDITING_STYLE_PRESETS",
    "VALID_ANIMATIONS",
    "VALID_COLOR_LOOKS",
    "VALID_CUT_RHYTHMS",
    "VALID_MUSIC_ENERGIES",
    "VALID_POSITIONS",
    "VALID_TRANSITIONS",
    "build_ffmpeg_color_filter",
    "build_ffmpeg_transition_plan",
    "build_punch_zoom_filter",
    "build_styled_ass",
    "fmt_ass_time",
    "hex_to_ass_color",
    "resolve_editing_profile",
]
