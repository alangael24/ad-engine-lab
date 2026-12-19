#!/usr/bin/env python3
"""CreativeRush — Native TikTok & Google AI Overview PIL Overlays ($0 GPU, CPU-only).

Renders crisp RGBA PNGs with rounded corners and soft shadows for FFmpeg compositing:
  - `google_ai_overview`: Authentic Google "AI Overview" card (blue Gemini sparkle + #D3E3FD highlight)
  - `comment_reply`:      Authentic TikTok white Comment Reply speech bubble with tail + avatar
  - `red_pill_hook`:      TikTok native red rounded-box hook banner
  - `timestamp_label`:    Clean native TikTok timestamp / no-cuts header ("25 minutos después...", "Sin cortes ni filtros")
  - `pip_photo`:          Rounded-corner white-framed PiP evidence snapshot
  - `red_arrow`:          Vivid TikTok red downward CTA arrow
"""
from __future__ import annotations

import base64
import io
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ASSETS_FONTS_DIR = Path(__file__).resolve().parent / "assets" / "fonts"

_BOLD_FONT_CANDIDATES = (
    str(ASSETS_FONTS_DIR / "Montserrat-Bold.ttf"),
    str(ASSETS_FONTS_DIR / "Montserrat-ExtraBold.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
)
_REG_FONT_CANDIDATES = (
    str(ASSETS_FONTS_DIR / "Montserrat-SemiBold.ttf"),
    str(ASSETS_FONTS_DIR / "Montserrat-Regular.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
)


def _load_font(size: int, *, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = _BOLD_FONT_CANDIDATES if bold else _REG_FONT_CANDIDATES
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def _strip_unsafe_glyphs(text: str) -> str:
    """Strip emojis/non-BMP chars unsupported by DejaVu/Montserrat so PIL never draws boxes."""
    return "".join(ch for ch in str(text or "") if ord(ch) <= 0xFFFF and not (0x2600 <= ord(ch) <= 0x27BF)).strip()


def _wrap_lines(draw: ImageDraw.ImageDraw, text: str, font: Any, max_w: int) -> list[str]:
    words = _strip_unsafe_glyphs(text).split()
    lines: list[str] = []
    cur = ""
    for w in words:
        test = f"{cur} {w}".strip()
        if draw.textlength(test, font=font) <= max_w or not cur:
            cur = test
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def _add_drop_shadow(
    img: Image.Image,
    *,
    offset: tuple[int, int] = (0, 8),
    radius: int = 12,
    shadow_alpha: int = 95,
) -> Image.Image:
    pad = radius * 2 + max(abs(offset[0]), abs(offset[1]))
    bg = Image.new("RGBA", (img.width + pad * 2, img.height + pad * 2), (0, 0, 0, 0))
    alpha = img.split()[-1]
    shadow = Image.new("RGBA", img.size, (10, 14, 24, shadow_alpha))
    shadow.putalpha(alpha.point(lambda p: int(p * shadow_alpha / 255)))
    bg.paste(shadow, (pad + offset[0], pad + offset[1]), shadow)
    bg = bg.filter(ImageFilter.GaussianBlur(radius))
    bg.paste(img, (pad, pad), img)
    return bg


def make_google_ai_overview_card(
    lead_text: str,
    highlight_text: str,
    out_png: Path,
    *,
    header_text: str = "AI Overview",
    footer_source: str = "MedlinePlus · PubMed · Revisión clínica",
    width: int = 610,
) -> Path:
    """Authentic Google 'AI Overview' card with Gemini sparkle and #D3E3FD soft-blue highlight."""
    header = _strip_unsafe_glyphs(header_text) or "AI Overview"
    lead = _strip_unsafe_glyphs(lead_text)
    highlight = _strip_unsafe_glyphs(highlight_text)
    footer = _strip_unsafe_glyphs(footer_source)

    f_hdr = _load_font(21, bold=True)
    f_body = _load_font(21, bold=False)
    f_foot = _load_font(15, bold=False)
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))

    lead_lines = _wrap_lines(tmp, lead, f_body, width - 48) if lead else []
    hl_lines = _wrap_lines(tmp, highlight, f_body, width - 52) if highlight else []
    line_h = 30
    body_h = len(lead_lines) * line_h + len(hl_lines) * (line_h + 4)
    h = max(130, 62 + body_h + (44 if footer else 22))

    card = Image.new("RGBA", (width, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle(
        [(0, 0), (width - 1, h - 1)],
        radius=20,
        fill=(255, 255, 255, 250),
        outline=(226, 232, 240, 255),
        width=2,
    )

    # Authentic Google Gemini 4-point blue sparkle
    cx, cy = 34, 32
    d.polygon(
        [
            (cx, cy - 12), (cx + 4, cy - 4), (cx + 12, cy), (cx + 4, cy + 4),
            (cx, cy + 12), (cx - 4, cy + 4), (cx - 12, cy), (cx - 4, cy - 4),
        ],
        fill=(66, 133, 244, 255),
    )
    d.text((54, 19), header, fill=(31, 41, 55, 255), font=f_hdr)

    y = 58
    for line in lead_lines:
        d.text((24, y), line, fill=(31, 41, 55, 255), font=f_body)
        y += line_h

    if hl_lines:
        y += 2
        for line in hl_lines:
            lw = d.textlength(line, font=f_body)
            d.rounded_rectangle(
                [(20, y - 3), (min(width - 16, 28 + lw), y + line_h - 3)],
                radius=6,
                fill=(211, 227, 253, 255),
            )
            d.text((24, y), line, fill=(15, 23, 42, 255), font=f_body)
            y += line_h + 4

    if footer:
        d.text((24, h - 30), footer, fill=(100, 116, 139, 255), font=f_foot)

    final = _add_drop_shadow(card, offset=(0, 8), radius=12, shadow_alpha=105)
    final.save(out_png)
    return out_png


def make_tiktok_comment_sticker(
    username: str,
    question: str,
    out_png: Path,
    *,
    width: int = 460,
) -> Path:
    """Authentic TikTok white rounded Comment Reply bubble with bottom-left tail and avatar."""
    user = _strip_unsafe_glyphs(username).lstrip("@") or "usuario.mx"
    q_clean = _strip_unsafe_glyphs(question) or "¿De verdad funciona?"
    f_sub = _load_font(18, bold=False)
    f_q = _load_font(24, bold=True)
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    q_lines = _wrap_lines(tmp, q_clean, f_q, width - 92)
    h = 56 + len(q_lines) * 32 + 22
    tail_h = 18

    card = Image.new("RGBA", (width, h + tail_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle([(0, 0), (width - 1, h - 1)], radius=20, fill=(255, 255, 255, 248))
    d.polygon([(26, h - 2), (52, h - 2), (22, h + tail_h - 2)], fill=(255, 255, 255, 248))

    av_x, av_y, av_r = 18, 22, 22
    d.ellipse([(av_x, av_y), (av_x + av_r * 2, av_y + av_r * 2)], fill=(236, 72, 118, 255))
    f_av = _load_font(20, bold=True)
    init = user[0].upper()
    tw = d.textlength(init, font=f_av)
    d.text((av_x + av_r - tw / 2, av_y + 10), init, fill=(255, 255, 255, 255), font=f_av)

    d.text((74, 18), f"Responder al comentario de {user}", fill=(107, 114, 128, 255), font=f_sub)
    y = 46
    for line in q_lines:
        d.text((74, y), line, fill=(17, 24, 39, 255), font=f_q)
        y += 32

    final = _add_drop_shadow(card, offset=(0, 6), radius=10, shadow_alpha=90)
    final.save(out_png)
    return out_png


def make_tiktok_red_pill(lines: list[str], out_png: Path) -> Path:
    """Native TikTok rounded red hook banner."""
    clean_lines = [_strip_unsafe_glyphs(l) for l in lines if _strip_unsafe_glyphs(l)] or ["Lo que nadie te dice"]
    f = _load_font(29, bold=True)
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    widths = [int(tmp.textlength(l, font=f)) + 36 for l in clean_lines]
    w = max(widths) + 20
    row_h = 46
    h = len(clean_lines) * row_h + 12

    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    for i, line in enumerate(clean_lines):
        bw = widths[i]
        x0 = (w - bw) // 2
        y0 = 4 + i * (row_h - 4)
        d.rounded_rectangle([(x0, y0), (x0 + bw, y0 + row_h)], radius=12, fill=(225, 29, 72, 245))
        tw = d.textlength(line, font=f)
        d.text(((w - tw) / 2, y0 + 7), line, fill=(255, 255, 255, 255), font=f)

    final = _add_drop_shadow(canvas, offset=(0, 4), radius=8, shadow_alpha=85)
    final.save(out_png)
    return out_png


def make_timestamp_pill(text: str, out_png: Path, *, dark: bool = False) -> Path:
    """Clean native TikTok timestamp / 'Sin cortes ni filtros' pill header."""
    clean = _strip_unsafe_glyphs(text) or "25 minutos después..."
    f = _load_font(27, bold=True)
    tmp = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    lines = _wrap_lines(tmp, clean, f, 580)
    widths = [int(tmp.textlength(l, font=f)) + 34 for l in lines]
    w = max(widths) + 16
    row_h = 44
    h = len(lines) * row_h + 12
    fill_bg = (15, 23, 42, 230) if dark else (255, 255, 255, 244)
    fill_fg = (255, 255, 255, 255) if dark else (15, 23, 42, 255)

    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    for i, line in enumerate(lines):
        bw = widths[i]
        x0 = (w - bw) // 2
        y0 = 4 + i * (row_h - 4)
        d.rounded_rectangle([(x0, y0), (x0 + bw, y0 + row_h)], radius=11, fill=fill_bg)
        tw = d.textlength(line, font=f)
        d.text(((w - tw) / 2, y0 + 7), line, fill=fill_fg, font=f)

    final = _add_drop_shadow(canvas, offset=(0, 4), radius=8, shadow_alpha=90)
    final.save(out_png)
    return out_png


def make_rounded_pip_photo(src_img_or_b64: Path | str, out_png: Path, *, size: int = 228) -> Path:
    """Rounded-corner white-framed PiP evidence snapshot."""
    if isinstance(src_img_or_b64, Path) or (isinstance(src_img_or_b64, str) and Path(src_img_or_b64).exists()):
        im = Image.open(src_img_or_b64).convert("RGBA")
    else:
        raw_s = str(src_img_or_b64 or "").strip()
        if "," in raw_s and raw_s.startswith("data:"):
            raw_s = raw_s.split(",", 1)[1]
        im = Image.open(io.BytesIO(base64.b64decode(raw_s))).convert("RGBA")

    side = min(im.width, im.height)
    x0 = (im.width - side) // 2
    y0 = (im.height - side) // 2
    im = im.crop((x0, y0, x0 + side, y0 + side)).resize((size, size), Image.LANCZOS)

    bw = 5
    full = size + bw * 2
    framed = Image.new("RGBA", (full, full), (0, 0, 0, 0))
    bd = ImageDraw.Draw(framed)
    bd.rounded_rectangle([(0, 0), (full - 1, full - 1)], radius=24, fill=(255, 255, 255, 245))

    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([(0, 0), (size - 1, size - 1)], radius=20, fill=255)
    framed.paste(im, (bw, bw), mask)

    final = _add_drop_shadow(framed, offset=(0, 6), radius=10, shadow_alpha=110)
    final.save(out_png)
    return out_png


def make_editorial_product_pip(
    src_img_or_b64: Path | str,
    title: str,
    subtitle: str,
    out_png: Path,
    *,
    width: int = 186,
    height: int = 232,
) -> Path:
    """Sleek Diary-of-a-CEO floating white rounded product PiP card (top-right corner during podcast dialogue)."""
    if isinstance(src_img_or_b64, Path) or (isinstance(src_img_or_b64, str) and Path(src_img_or_b64).exists()):
        im = Image.open(src_img_or_b64).convert("RGBA")
    else:
        raw_s = str(src_img_or_b64 or "").strip()
        if "," in raw_s and raw_s.startswith("data:"):
            raw_s = raw_s.split(",", 1)[1]
        im = Image.open(io.BytesIO(base64.b64decode(raw_s))).convert("RGBA")

    card = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    dr = ImageDraw.Draw(card)
    dr.rounded_rectangle(
        [(0, 0), (width - 1, height - 1)],
        radius=20,
        fill=(255, 255, 255, 245),
        outline=(226, 232, 240, 255),
        width=2,
    )
    thumb_sz = width - 24
    side = min(im.width, im.height)
    im = im.crop(((im.width - side) // 2, (im.height - side) // 2, (im.width + side) // 2, (im.height + side) // 2)).resize(
        (thumb_sz, thumb_sz), Image.LANCZOS
    )
    mask = Image.new("L", (thumb_sz, thumb_sz), 0)
    ImageDraw.Draw(mask).rounded_rectangle([(0, 0), (thumb_sz - 1, thumb_sz - 1)], radius=14, fill=255)
    card.paste(im, (12, 12), mask)

    t1 = _strip_unsafe_glyphs(title)[:20]
    t2 = _strip_unsafe_glyphs(subtitle)[:26]
    f1 = _load_font(18, bold=True)
    f2 = _load_font(13, bold=False)
    if t1:
        dr.text(((width - dr.textlength(t1, font=f1)) / 2, thumb_sz + 18), t1, fill=(15, 23, 42, 255), font=f1)
    if t2:
        dr.text(((width - dr.textlength(t2, font=f2)) / 2, thumb_sz + 42), t2, fill=(71, 85, 105, 255), font=f2)

    final = _add_drop_shadow(card, offset=(0, 6), radius=10, shadow_alpha=110)
    final.save(out_png)
    return out_png


def make_red_down_arrow(out_png: Path) -> Path:
    """Vivid TikTok red downward CTA arrow with crisp white outline."""
    w, h = 90, 110
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    pts = [(33, 12), (57, 12), (57, 56), (76, 56), (45, 96), (14, 56), (33, 56)]
    d.polygon(pts, fill=(239, 35, 60, 255), outline=(255, 255, 255, 255))
    for i in range(len(pts)):
        d.line([pts[i], pts[(i + 1) % len(pts)]], fill=(255, 255, 255, 255), width=4)
    d.polygon([(36, 15), (54, 15), (54, 59), (70, 59), (45, 91), (20, 59), (36, 59)], fill=(239, 35, 60, 255))
    final = _add_drop_shadow(im, offset=(0, 4), radius=6, shadow_alpha=110)
    final.save(out_png)
    return out_png


def render_scene_native_overlay(
    spec: dict[str, Any],
    out_dir: Path,
    *,
    tag: str = "ov",
    frame_w: int = 736,
    frame_h: int = 1312,
) -> dict[str, Any] | None:
    """Render a scene's structured `nativeOverlay` spec into a PNG + FFmpeg placement descriptor."""
    if not isinstance(spec, dict):
        return None
    ov_type = str(spec.get("type") or "").strip().lower()
    if not ov_type:
        return None

    out_png = out_dir / f"{tag}_{ov_type}.png"
    play_pop = bool(spec.get("popSfx", True))

    if ov_type == "google_ai_overview":
        lead = str(spec.get("leadText") or spec.get("lead") or "").strip()
        hl = str(spec.get("highlightText") or spec.get("highlight") or spec.get("text") or "").strip()
        if not lead and not hl:
            return None
        make_google_ai_overview_card(
            lead,
            hl,
            out_png,
            header_text=str(spec.get("header") or "AI Overview"),
            footer_source=str(spec.get("source") or spec.get("footer") or "MedlinePlus · PubMed · Revisión clínica"),
            width=min(620, max(440, int(frame_w * 0.83))),
        )
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "(W-w)/2"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.56))),
            "start_offset_s": float(spec.get("startOffset") or 0.25),
            "end_margin_s": float(spec.get("endMargin") or 0.10),
            "pop_sfx": play_pop,
        }

    if ov_type == "comment_reply":
        user = str(spec.get("username") or spec.get("user") or "fer.mx")
        question = str(spec.get("question") or spec.get("text") or "").strip()
        if not question:
            return None
        make_tiktok_comment_sticker(user, question, out_png, width=min(470, int(frame_w * 0.64)))
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "18"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.10))),
            "start_offset_s": float(spec.get("startOffset") or 0.15),
            "end_margin_s": float(spec.get("endMargin") or 0.10),
            "pop_sfx": play_pop,
        }

    if ov_type == "red_pill_hook":
        raw_lines = spec.get("lines")
        if isinstance(raw_lines, list) and raw_lines:
            lines = [str(x) for x in raw_lines if str(x).strip()]
        else:
            txt = str(spec.get("text") or "").strip()
            if not txt:
                return None
            words = txt.split()
            mid = max(1, len(words) // 2)
            lines = [" ".join(words[:mid]), " ".join(words[mid:])] if len(words) >= 4 else [txt]
        make_tiktok_red_pill(lines, out_png)
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "(W-w)/2"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.10))),
            "start_offset_s": float(spec.get("startOffset") or 0.15),
            "end_margin_s": float(spec.get("endMargin") or 0.10),
            "pop_sfx": bool(spec.get("popSfx", False)),
        }

    if ov_type == "timestamp_label":
        txt = str(spec.get("text") or "").strip()
        if not txt:
            return None
        make_timestamp_pill(txt, out_png, dark=bool(spec.get("dark", False)))
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "(W-w)/2"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.11))),
            "start_offset_s": float(spec.get("startOffset") or 0.10),
            "end_margin_s": float(spec.get("endMargin") or 0.10),
            "pop_sfx": bool(spec.get("popSfx", True)),
        }

    if ov_type == "pip_photo":
        img_src = spec.get("imagePath") or spec.get("imageB64")
        if not img_src:
            return None
        make_rounded_pip_photo(img_src, out_png, size=int(spec.get("size") or 228))
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "24"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.10))),
            "start_offset_s": float(spec.get("startOffset") or 0.25),
            "end_margin_s": float(spec.get("endMargin") or 0.10),
            "pop_sfx": play_pop,
        }

    if ov_type == "editorial_pip":
        img_src = spec.get("imagePath") or spec.get("imageB64")
        if not img_src:
            return None
        make_editorial_product_pip(
            img_src,
            str(spec.get("title") or ""),
            str(spec.get("subtitle") or ""),
            out_png,
        )
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "W-w-16"),
            "y_expr": str(spec.get("y") or str(int(frame_h * 0.19))),
            "start_offset_s": float(spec.get("startOffset") or 0.30),
            "end_margin_s": float(spec.get("endMargin") or 0.05),
            "pop_sfx": play_pop,
        }

    if ov_type == "red_arrow":
        make_red_down_arrow(out_png)
        y_base = int(frame_h * 0.74)
        return {
            "png_path": out_png,
            "x_expr": str(spec.get("x") or "85"),
            "y_expr": str(spec.get("y") or f"{y_base}+12*sin(2*PI*t*2)"),
            "start_offset_s": float(spec.get("startOffset") or 0.40),
            "end_margin_s": float(spec.get("endMargin") or 0.05),
            "pop_sfx": play_pop,
        }

    return None
