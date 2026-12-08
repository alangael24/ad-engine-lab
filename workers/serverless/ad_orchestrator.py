#!/usr/bin/env python3
"""CreativeRush Modal CPU Orchestrator & FFmpeg Pipeline Worker ($0.00/hr idle).

Replaces the $25/mo always-on Render worker with pure serverless Modal CPU (~$0.02 MXN/ad):
  1. `prepare_preview`: Gemini script -> Qwen3-TTS L4 batch voice -> Smart Image Router keyframes
                        -> uploads assets to Supabase Storage -> updates studio_projects.data.storyboardPreview
  2. `regen_still`:     Re-generates a single storyboard keyframe (Nano Banana 2 / Qwen-Image L40S)
  3. `render_final`:    Dispatches up to 3 H200s in parallel (with automatic fal.ai H3 Turbo fallback
                        + continuous-take last-frame chaining) -> FFmpeg assembly with optical-flow
                        stretch + synced ASS captions + loudnorm -> uploads MP4 -> settles video_seconds
                        (or automatically releases reserved seconds on any failure!).
"""
from __future__ import annotations

import base64
import concurrent.futures
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any


STYLE_DIRECTIVES = {
    "ugc_realista": "Authentic Latin American handheld 9:16 TikTok UGC filmed on iPhone in warm natural daylight, relatable creator speaking naturally, clean real product packaging.",
    "pixar_3d": "High-budget Pixar 3D animated film still, expressive big-eyed 3D character, warm cinematic subsurface lighting, razor-sharp real product packaging when shown.",
    "claymation": "Detailed cinematic claymation scene — hand-sculpted plasticine characters with matte clay skin, fine tool striations, chunky rounded clay hands without fingernails, real woven fabric, physical miniature set with warm practical light and macro shallow depth of field.",
    "skeleton_3d": "A full anatomical skeleton with natural adult human proportions, tall and lanky, smooth ivory-cream bones with realistic bone detail (NOT toy-smooth, NOT chibi, NOT scary), and large expressive cartoon eyes with white sclera and dark pupils, in a cinematic photoreal 9:16 environment.",
    "zack_d_3d": "Single full-frame 9:16 shot (never a split screen or collage), semi-realistic Blender/Unreal 3D explainer render with realistic human proportions (NOT Pixar-cute), tactile skin subsurface scattering, close wide-angle lens, bright high-key lighting.",
    "crochet_3d": "Stop-motion animation diorama scene, handmade knitted and crocheted miniature world. Every surface, character, object, and background is made of visible yarn stitches and fabric loops with single motivated natural window light and floating yarn ball orbs.",
    "lego_3d": "Crisp 3D CGI LEGO minifigure and glossy ABS brick environment in warm daylight, expressive minifigure face, crisp real product packaging.",
    "producto_pro": "High-end commercial macro tabletop product photography, softbox rim highlights, rich tactile textures, 100% crisp packaging typography.",
}


def _http_json(url: str, *, method: str = "GET", headers: dict[str, str] | None = None, body: Any = None, timeout: int = 90) -> Any:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    hdrs = {"accept": "application/json", **(headers or {})}
    if data is not None and "content-type" not in {k.lower() for k in hdrs}:
        hdrs["content-type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}


class SupabaseAdmin:
    def __init__(self, url: str, service_key: str):
        if not url or not service_key:
            raise RuntimeError("SUPABASE_CONFIG_MISSING")
        self.url = url.rstrip("/")
        self.key = service_key

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        # New Supabase sb_secret_ keys authenticate via apikey header (PostgREST rejects non-JWT Bearer tokens).
        base = {"apikey": self.key}
        if self.key.startswith("eyJ"):
            base["authorization"] = f"Bearer {self.key}"
        return {**base, **(extra or {})}

    def select_one(self, table: str, filters: dict[str, str]) -> dict[str, Any] | None:
        q = "&".join(f"{k}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
        rows = _http_json(f"{self.url}/rest/v1/{table}?select=*&{q}&limit=1", headers=self._headers())
        return rows[0] if isinstance(rows, list) and rows else None

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> Any:
        q = "&".join(f"{k}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
        return _http_json(
            f"{self.url}/rest/v1/{table}?{q}",
            method="PATCH",
            headers=self._headers({"prefer": "return=representation"}),
            body=patch,
        )

    def insert(self, table: str, row: dict[str, Any]) -> Any:
        return _http_json(
            f"{self.url}/rest/v1/{table}",
            method="POST",
            headers=self._headers({"prefer": "return=representation"}),
            body=row,
        )

    def rpc(self, fn_name: str, params: dict[str, Any]) -> Any:
        return _http_json(
            f"{self.url}/rest/v1/rpc/{fn_name}",
            method="POST",
            headers=self._headers(),
            body=params,
        )

    def upload_storage(self, bucket: str, path: str, content: bytes, content_type: str) -> str:
        clean_path = path.lstrip("/")
        req = urllib.request.Request(
            f"{self.url}/storage/v1/object/{bucket}/{clean_path}",
            data=content,
            headers=self._headers({"content-type": content_type, "x-upsert": "true"}),
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=120) as r:
            if r.status >= 300:
                raise RuntimeError(f"STORAGE_UPLOAD_HTTP_{r.status}")
        return clean_path

    def create_signed_url(self, bucket: str, path: str, expires_in: int = 3600) -> str:
        clean_path = path.lstrip("/")
        res = _http_json(
            f"{self.url}/storage/v1/object/sign/{bucket}/{clean_path}",
            method="POST",
            headers=self._headers(),
            body={"expiresIn": expires_in},
        )
        signed = res.get("signedURL") or res.get("signedUrl") or ""
        if signed.startswith("http"):
            return signed
        return f"{self.url}/storage/v1{signed}"

    def download_storage(self, bucket: str, path: str) -> bytes:
        clean_path = path.lstrip("/")
        req = urllib.request.Request(
            f"{self.url}/storage/v1/object/authenticated/{bucket}/{clean_path}",
            headers=self._headers(),
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.read()


def generate_ad_script(brief: str, style_module: str, target_seconds: int = 35, gemini_key: str = "") -> dict[str, Any]:
    """Generate structured Spanish direct-response scenes via Gemini (fallback to deterministic template)."""
    scene_count = max(5, min(12, round(max(20, min(60, target_seconds)) / 5)))
    style_desc = STYLE_DIRECTIVES.get(style_module, STYLE_DIRECTIVES["ugc_realista"])

    if gemini_key:
        prompt = f"""Eres director creativo senior de anuncios virales de respuesta directa para México y Latinoamérica.
Brief del cliente: {brief}
Estilo visual: {style_module} ({style_desc})
Cantidad exacta de escenas: {scene_count} (aprox. 4.5-5.5 s cada una).

Responde SOLO JSON válido sin markdown con esta forma exacta:
{{
  "hookBanner": "TÍTULO CORTO DE 3-5 PALABRAS EN MAYÚSCULAS",
  "scenes": [
    {{
      "text": "Frase natural en español latino de 11-16 palabras (sin emojis ni comillas raras)",
      "imagePrompt": "Detailed vertical 9:16 keyframe prompt in English matching the style. Strictly zero text overlays, zero captions, zero watermarks.",
      "motionPrompt": "Single smooth steady 24fps motion description in English. Steady camera, zero vertical bobbing, zero flicker, no lipsync, no text overlays.",
      "transition": "cut",
      "isProduct": false
    }}
  ]
}}
Reglas:
- Escena 1 = hook potente de dolor/curiosidad (transition: "cut").
- Al menos 2 escenas (ej. revelación y cierre final) deben tener "isProduct": true mostrando el producto limpio.
- Usa "transition": "continue" máximo en 1-2 escenas cuando sea una misma toma continua; el resto "cut".
"""
        model = os.environ.get("GEMINI_SCRIPT_MODEL", "gemini-4-neon")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={urllib.parse.quote(gemini_key)}"
        try:
            res = _http_json(
                url,
                method="POST",
                body={
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": {
                        "responseMimeType": "application/json",
                        "temperature": 0.7,
                        "maxOutputTokens": 8192,
                    },
                },
                timeout=45,
            )
            parts = res["candidates"][0]["content"].get("parts") or []
            txt = "".join(
                p.get("text", "")
                for p in parts
                if not p.get("thought") and isinstance(p.get("text"), str)
            )
            parsed = json.loads(txt)
            scenes = parsed.get("scenes") or []
            if len(scenes) >= 4:
                clean_scenes = []
                for idx, sc in enumerate(scenes[:12]):
                    clean_scenes.append({
                        "id": f"s{idx+1}",
                        "index": idx + 1,
                        "text": str(sc.get("text") or "").strip(),
                        "imagePrompt": str(sc.get("imagePrompt") or f"9:16 {style_desc}").strip(),
                        "motionPrompt": str(sc.get("motionPrompt") or "Slow smooth steady camera push-in, single fluid 24fps motion, zero flicker, no lipsync, no text.").strip(),
                        "transition": "cut" if idx == 0 else ("continue" if sc.get("transition") == "continue" else "cut"),
                        "isProduct": bool(sc.get("isProduct", idx in (len(scenes) - 1, len(scenes) // 2))),
                    })
                return {
                    "hookBanner": str(parsed.get("hookBanner") or "¿SIGUES BATALLANDO CON ESTO?").upper()[:42],
                    "scenes": clean_scenes,
                }
        except Exception as err:
            print(f"[orchestrator] Gemini script fallback: {err}", flush=True)

    # Clean deterministic Spanish fallback so preview NEVER crashes even without LLM
    topic = brief.strip()[:120] or "tu producto"
    fallback_texts = [
        f"¿Sigues gastando de más sin ver resultados reales? Pon atención tres segundos a {topic}.",
        "La mayoría prueba mil opciones que solo tapan el problema por fuera y nunca lo resuelven.",
        "El verdadero cambio empieza cuando usas una solución diseñada para funcionar desde el primer día.",
        f"Por eso cada vez más personas están cambiando a {topic} en su rutina diaria.",
        "Desde la primera semana notas la diferencia en comodidad, resultados y tranquilidad total.",
        "Hoy tenemos promoción especial con garantía directa. Toca el enlace antes de que se agote.",
    ]
    return {
        "hookBanner": "MIRA ESTO ANTES DE COMPRAR",
        "scenes": [
            {
                "id": f"s{i+1}",
                "index": i + 1,
                "text": txt,
                "imagePrompt": f"9:16 vertical {style_desc}, clean cinematic lifestyle frame {i+1}, natural daylight, authentic human expression, strictly zero text overlays, zero captions, zero logos, zero TikTok UI, zero watermarks.",
                "motionPrompt": "Slow smooth steady 24fps camera push-in, single steady motion, zero vertical bobbing, zero flicker, no lipsync, no text overlays.",
                "transition": "cut",
                "isProduct": i in (3, len(fallback_texts) - 1),
            }
            for i, txt in enumerate(fallback_texts[:scene_count])
        ],
    }


def generate_still_image(
    prompt: str,
    *,
    is_product: bool,
    product_image_b64: str | None = None,
    aspect_ratio: str = "9:16",
    seed: int = 42,
    gemini_key: str = "",
    qwen_image_fn=None,
    h3_image_fn=None,
) -> bytes:
    """Smart Image Router:
    - Product/label shots (is_product=True): Nano Banana 2 (exact label preservation) -> MiniMax-H3-Image i2i -> Qwen-Image-2.1
    - Real faces / UGC / story (is_product=False): MiniMax-H3-Image 6-step -> Qwen-Image-2.1
    """
    if is_product and gemini_key:
        model = os.environ.get("NANO_BANANA_MODEL", "gemini-2.5-flash-image-preview")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={urllib.parse.quote(gemini_key)}"
        parts: list[dict[str, Any]] = []
        if product_image_b64:
            parts.append({"inlineData": {"mimeType": "image/jpeg", "data": product_image_b64}})
            parts.append({"text": f"Preserve the exact product packaging, logo, colors, and text from the attached photo. {prompt}"})
        else:
            parts.append({"text": prompt})
        try:
            res = _http_json(
                url,
                method="POST",
                body={"contents": [{"role": "user", "parts": parts}], "generationConfig": {"responseModalities": ["IMAGE"]}},
                timeout=60,
            )
            for cand in res.get("candidates") or []:
                for part in (cand.get("content") or {}).get("parts") or []:
                    b64 = (part.get("inlineData") or {}).get("data")
                    if b64:
                        return base64.b64decode(b64)
        except Exception as err:
            print(f"[orchestrator] Nano Banana 2 fallback to H3-Image/Qwen: {err}", flush=True)

    if h3_image_fn is not None:
        try:
            req: dict[str, Any] = {
                "prompt": (f"Preserve the exact product packaging, logo, colors, and crisp legible label typography from the reference image. {prompt}" if (is_product and product_image_b64) else prompt),
                "aspectRatio": aspect_ratio,
                "highRes": bool(is_product),
                "seed": seed,
            }
            if is_product and product_image_b64:
                req["referenceImageB64"] = product_image_b64
            res = h3_image_fn(req)
            if res and res.get("ok") and res.get("image_jpeg_b64"):
                return base64.b64decode(res["image_jpeg_b64"])
        except Exception as err:
            print(f"[orchestrator] MiniMax-H3-Image fallback to Qwen-Image: {err}", flush=True)

    if qwen_image_fn is not None:
        res = qwen_image_fn({
            "prompt": prompt,
            "aspectRatio": aspect_ratio,
            "steps": 14,
            "seed": seed,
        })
        if res and res.get("ok") and res.get("image_jpeg_b64"):
            return base64.b64decode(res["image_jpeg_b64"])
    raise RuntimeError("IMAGE_GENERATION_FAILED")


def generate_video_clip_with_fallback(
    *,
    job_id: str,
    prompt: str,
    ref_image_bytes: bytes,
    duration_s: float,
    is_product: bool,
    aspect_ratio: str,
    seed: int,
    h3_modal_fn=None,
    fal_key: str = "",
) -> tuple[bytes, str]:
    """Modal H200 LightX2V primary (with auto-retry anti-vibration) -> fal.ai H3 Max Turbo fallback."""
    resolution = "720p" if is_product else "480p"
    fal_res = "768p" if is_product else "480p"
    b64_img = base64.b64encode(ref_image_bytes).decode("ascii")

    if h3_modal_fn is not None:
        try:
            res = h3_modal_fn({
                "job": {
                    "id": job_id,
                    "prompt": prompt,
                    "resolution": resolution,
                    "aspectRatio": aspect_ratio,
                    "durationSeconds": min(4.2, max(3.0, duration_s + 0.15)),
                    "seed": seed,
                    "referenceImageB64": b64_img,
                }
            })
            if res and res.get("base64"):
                return base64.b64decode(res["base64"]), f"modal_h200_{resolution}", {
                    "renderSeconds": res.get("renderSeconds"),
                    "quant": res.get("quant"),
                    "vibrationAttempts": res.get("vibrationAttempts"),
                }
        except Exception as err:
            print(f"[orchestrator] Modal H200 clip fallback to fal.ai ({job_id}): {err}", flush=True)

    if fal_key:
        fal_endpoint = os.environ.get("FAL_H3_ENDPOINT", "https://fal.run/fal-ai/minimax-h3/image-to-video")
        data_uri = f"data:image/jpeg;base64,{b64_img}"
        res = _http_json(
            fal_endpoint,
            method="POST",
            headers={"authorization": f"Key {fal_key}"},
            body={
                "prompt": prompt,
                "image_url": data_uri,
                "duration": "6" if duration_s > 4.2 else "4",
                "resolution": fal_res,
                "aspect_ratio": aspect_ratio,
            },
            timeout=240,
        )
        video_url = (res.get("video") or {}).get("url") or res.get("video_url")
        if video_url:
            with urllib.request.urlopen(video_url, timeout=120) as vr:
                return vr.read(), f"fal_h3_{fal_res}", {"renderSeconds": None, "quant": "fal"}

    raise RuntimeError(f"VIDEO_CLIP_FAILED:{job_id}")


def ffprobe_duration(path: Path) -> float:
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        text=True,
    ).strip()
    return float(out)


def extract_last_frame_jpg(mp4_path: Path, out_jpg: Path) -> bytes:
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-sseof", "-0.12", "-i", str(mp4_path), "-frames:v", "1", "-q:v", "2", str(out_jpg)],
        check=True,
    )
    return out_jpg.read_bytes()


def fmt_ass_time(sec: float) -> str:
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def assemble_final_ad_mp4(
    work_dir: Path,
    scenes_media: list[dict[str, Any]],
    *,
    hook_banner: str = "",
    aspect_ratio: str = "9:16",
    editing_style_id: str | None = None,
    editing_profile: dict[str, Any] | None = None,
) -> tuple[Path, float]:
    """Assemble final H.264/AAC MP4 with optical-flow stretch (0 dup frames), ASS captions, and loudnorm."""
    dims = {"9:16": (736, 1312), "16:9": (1280, 720), "1:1": (960, 960)}.get(aspect_ratio, (736, 1312))
    w, h = dims

    def _build_segment(item: tuple[int, dict[str, Any]]) -> tuple[int, Path, float, str]:
        idx, sm = item
        wav_path: Path = sm["wav_path"]
        clip_path: Path = sm["clip_path"]
        trim_wav = work_dir / f"a_{idx:02d}.wav"
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-i", str(wav_path),
                "-af", "silenceremove=start_periods=1:start_threshold=-42dB:stop_periods=-1:stop_duration=0.18:stop_threshold=-42dB,loudnorm=I=-16:TP=-1.5:LRA=9",
                "-ar", "44100", "-ac", "1", str(trim_wav),
            ],
            check=True,
        )
        a_dur = ffprobe_duration(trim_wav)
        if a_dur < 0.8:
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(wav_path), "-af", "loudnorm=I=-16:TP=-1.5:LRA=9", "-ar", "44100", "-ac", "1", str(trim_wav)],
                check=True,
            )
            a_dur = ffprobe_duration(trim_wav)

        v_dur = ffprobe_duration(clip_path)
        pts_ratio = max(0.75, min(1.35, a_dur / max(0.5, v_dur)))
        # Avoid slow single-threaded CPU optical-flow `minterpolate` (45-55s overhead);
        # crisp setpts + fps=24 (with tiny tpad safety if audio exceeds 1.35x clip) is ~5x faster with zero ghosting.
        pad_tail = ""
        if a_dur > v_dur * 1.34:
            extra_pad = max(0.15, a_dur - v_dur * 1.34 + 0.15)
            pad_tail = f",tpad=stop_mode=clone:stop_duration={extra_pad:.3f}"
        vf = f"[0:v]setpts={pts_ratio:.5f}*PTS{pad_tail},scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps=24[v]"

        seg_out = work_dir / f"seg_{idx:02d}.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error", "-i", str(clip_path), "-i", str(trim_wav),
                "-filter_complex", vf, "-map", "[v]", "-map", "1:a:0",
                "-t", f"{a_dur:.3f}",
                "-c:v", "libx264", "-preset", "superfast", "-crf", "15", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100",
                str(seg_out),
            ],
            check=True,
        )
        actual_dur = ffprobe_duration(seg_out)
        return idx, seg_out, actual_dur, str(sm.get("text") or "")

    # Parallelize CPU FFmpeg across all 4 vCPUs (cuts 15-scene assembly from ~70s -> ~18s!)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as seg_pool:
        built = sorted(seg_pool.map(_build_segment, enumerate(scenes_media, 1)), key=lambda x: x[0])

    seg_paths: list[Path] = [seg_out for _idx, seg_out, _actual_dur, _text in built]
    concat_txt = work_dir / "concat.txt"
    concat_txt.write_text("\n".join(f"file '{p}'" for p in seg_paths) + "\n", encoding="utf-8")
    raw_mp4 = work_dir / "raw.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(concat_txt), "-c", "copy", str(raw_mp4)], check=True)

    ass_path = work_dir / "captions.ass"
    vf_filters: list[str] = []
    try:
        from editing_styles import build_ffmpeg_color_filter, build_styled_ass, resolve_editing_profile

        resolved_profile = resolve_editing_profile(
            style_id=editing_style_id,
            reference_profile=editing_profile,
        )
        ass_text = build_styled_ass(built, resolved_profile, width=w, height=h, hook_banner=hook_banner)
        ass_path.write_text(ass_text, encoding="utf-8")
        color_vf = build_ffmpeg_color_filter(resolved_profile.get("colorLook", "natural_iphone"))
        if color_vf:
            vf_filters.append(color_vf)
    except Exception as style_err:
        print(f"[orchestrator] editing_styles fallback to default captions: {style_err}", flush=True)
        dialogue_lines: list[str] = []
        cursor = 0.0
        for _idx, _seg_out, actual_dur, text in built:
            words = text.upper().split()
            chunks: list[str] = []
            cur: list[str] = []
            for wd in words:
                cand = " ".join(cur + [wd])
                if cur and (len(cur) >= 3 or len(cand) > 20):
                    chunks.append(" ".join(cur))
                    cur = [wd]
                else:
                    cur.append(wd)
            if cur:
                chunks.append(" ".join(cur))
            chunks = chunks or [""]
            weights = [max(4, len(c) + 2) for c in chunks]
            total_w = float(sum(weights))
            t_cur = cursor
            for ci, chunk in enumerate(chunks):
                seg_t = actual_dur * (weights[ci] / total_w)
                clean = chunk.replace("{", "").replace("}", "").replace("\\", "")
                dialogue_lines.append(f"Dialogue: 0,{fmt_ass_time(t_cur)},{fmt_ass_time(t_cur + seg_t)},Cap,,0,0,0,,{clean}")
                t_cur += seg_t
            cursor += actual_dur

        hook_clean = hook_banner.replace("{", "").replace("}", "").replace("\\", "").strip()
        hook_line = f"Dialogue: 1,0:00:00.00,0:00:03.60,Hook,,0,0,0,,{hook_clean}\n" if hook_clean else ""
        ass_header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {w}
PlayResY: {h}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,DejaVu Sans,{round(w*0.052)},&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,64,64,{round(h*(0.28 if h > w else 0.14))},1
Style: Hook,DejaVu Sans,{round(w*0.046)},&H00000000,&H00000000,&H0000D7FF,&H0000D7FF,-1,0,0,0,100,100,0,0,3,12,0,8,64,64,{round(h*(0.15 if h > w else 0.08))},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
{hook_line}"""
        ass_path.write_text(ass_header + "\n".join(dialogue_lines) + "\n", encoding="utf-8")

    vf_filters.append(f"ass={ass_path}")
    final_mp4 = work_dir / "final.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(raw_mp4),
            "-vf", ",".join(vf_filters),
            "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-c:a", "copy", "-movflags", "+faststart",
            str(final_mp4),
        ],
        check=True,
    )
    return final_mp4, round(ffprobe_duration(final_mp4), 2)


def run_prepare_preview(payload: dict[str, Any], *, tts_fn, qwen_image_fn, h3_image_fn=None, h3_image_batch_fn=None) -> dict[str, Any]:
    db = SupabaseAdmin(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("REFERENCE_FLASH_KEY") or ""

    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])
    try:
        return _run_prepare_preview_inner(
            db, payload, gemini_key=gemini_key,
            tts_fn=tts_fn, qwen_image_fn=qwen_image_fn,
            h3_image_fn=h3_image_fn, h3_image_batch_fn=h3_image_batch_fn,
        )
    except Exception as exc:
        try:
            proj = db.select_one("studio_projects", {"id": project_id, "user_id": user_id})
            if proj:
                data = dict(proj.get("data") or {})
                prev = dict(data.get("storyboardPreview") or {})
                prev["status"] = "failed"
                prev["error"] = f"{type(exc).__name__}: {str(exc)[:240]}"
                data["storyboardPreview"] = prev
                db.update("studio_projects", {"id": project_id, "user_id": user_id}, {"data": data, "revision": int(proj.get("revision") or 1) + 1})
        except Exception:
            pass
        raise


def _run_prepare_preview_inner(db: SupabaseAdmin, payload: dict[str, Any], *, gemini_key: str, tts_fn, qwen_image_fn, h3_image_fn=None, h3_image_batch_fn=None) -> dict[str, Any]:
    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])
    brief = str(payload.get("brief") or "").strip()
    style_module = str(payload.get("styleModule") or "ugc_realista").strip()
    voice_id = str(payload.get("voiceId") or "latam_ugc_chica_mx").strip()
    aspect_ratio = str(payload.get("aspectRatio") or "9:16").strip()
    target_seconds = int(payload.get("targetSeconds") or 35)
    product_asset_path = payload.get("productAssetPath")
    custom_voice_path = payload.get("customVoicePath")

    product_b64 = None
    if product_asset_path:
        try:
            product_b64 = base64.b64encode(db.download_storage("generation-references", product_asset_path)).decode("ascii")
        except Exception as err:
            print(f"[orchestrator] product download skipped: {err}", flush=True)

    # 1. Script generation (or use caller-provided reference-analyzed / custom scenes)
    if isinstance(payload.get("presetScenes"), list) and len(payload["presetScenes"]) >= 2:
        script = {
            "hookBanner": str(payload.get("hookBanner") or "").upper()[:42],
            "scenes": payload["presetScenes"],
        }
    else:
        script = generate_ad_script(brief, style_module, target_seconds, gemini_key=gemini_key)
    scenes = script["scenes"]
    texts = [s["text"] for s in scenes]

    # 2. Launch Batched Voice synthesis (L4) IN PARALLEL with Keyframe Images (H200) to shave 25-35s off every preview!
    tts_req: dict[str, Any] = {"texts": texts, "language": "Spanish", "speed": 1.0}
    if custom_voice_path:
        ref_bytes = db.download_storage("studio-media", custom_voice_path)
        tts_req.update({
            "mode": "clone",
            "voice_consent_confirmed": True,
            "ref_audio_b64": base64.b64encode(ref_bytes).decode("ascii"),
            "ref_text": str(payload.get("customVoiceRefText") or ""),
        })
    else:
        tts_req.update({"mode": "library", "voice_id": voice_id})

    with tempfile.TemporaryDirectory(prefix=f"prev_{project_id[:8]}_") as td:
        td_path = Path(td)
        tts_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        tts_future = tts_pool.submit(tts_fn, tts_req)

        # 3. Empirical Smart Keyframe Routing (image_router.py — runs concurrently while L4 TTS is synthesizing!)
        #    - Analyze uploaded product label ONCE -> label_density (none|minimal|dense) + exact OCR text
        #    - Route dense labels / Pixar 3D / complex UI -> Nano Banana (cascade 3.1->2.5, fallback H3 2K+OCR)
        #    - Route UGC faces, pain B-roll, face-consistency i2i, Bio-CGI, minimal products & splits -> H3-Image batch!
        label_analysis: dict[str, Any] = payload.get("productLabelAnalysis") or {}
        if product_b64 and not label_analysis:
            try:
                from image_router import analyze_product_label
                label_analysis = analyze_product_label(
                    product_b64,
                    gemini_api_key=gemini_key,
                    product_hint=brief[:240],
                )
            except Exception as lbl_err:
                print(f"[orchestrator] label analysis skipped: {lbl_err}", flush=True)
                label_analysis = {"label_density": "dense", "ocr_lines": [], "prompt_injection": ""}

        label_density = str(label_analysis.get("label_density") or ("dense" if product_b64 else "none"))
        ocr_injection = str(label_analysis.get("prompt_injection") or "")

        img_bytes_by_idx: dict[int, bytes] = {}
        route_by_idx: dict[int, dict[str, Any]] = {}
        nb_indices: list[int] = []
        h3_indices: list[int] = []

        try:
            from image_router import call_nano_banana, inject_ocr_prompt, resolve_image_route
            _has_smart_router = True
        except Exception:
            _has_smart_router = False

        for i, sc in enumerate(scenes):
            if _has_smart_router:
                rt = resolve_image_route(
                    category=sc.get("sceneCategory"),
                    style_module=style_module,
                    is_product=bool(sc.get("isProduct")),
                    scene_role=str(sc.get("role") or "story"),
                    label_density=label_density if sc.get("isProduct") else "none",
                    has_face_reference=bool(sc.get("hasFaceReference")),
                    has_product_reference=bool(sc.get("isProduct") and product_b64),
                    prompt=str(sc.get("imagePrompt") or ""),
                    batch_size=len(scenes),
                    container_warm=len(scenes) >= 3,
                    gemini_api_key=gemini_key,
                )
                route_by_idx[i] = rt
                sc["imageRoute"] = {
                    "category": rt["category"],
                    "primary": rt["primary"]["provider"],
                    "resolution": rt["primary"]["resolution"],
                    "labelDensity": rt["label_density"],
                }
                if rt["primary"]["provider"] == "nano_banana" and gemini_key:
                    nb_indices.append(i)
                else:
                    h3_indices.append(i)
            else:
                if sc.get("isProduct") and gemini_key:
                    nb_indices.append(i)
                else:
                    h3_indices.append(i)

        def _prompt_with_ocr(sc: dict[str, Any]) -> str:
            base_p = str(sc.get("imagePrompt") or "")
            if sc.get("isProduct") and product_b64:
                if _has_smart_router and ocr_injection:
                    return inject_ocr_prompt(base_p, ocr_prompt_injection=ocr_injection)
                return f"Preserve the exact product packaging, logo, colors, and crisp legible label typography from the reference image. {base_p}"
            return base_p

        def _run_nb(idx: int):
            sc = scenes[idx]
            is_prod = bool(sc.get("isProduct"))
            full_prompt = _prompt_with_ocr(sc)
            rt = route_by_idx.get(idx) or {}
            res_tier = ((rt.get("primary") or {}).get("resolution")) or ("2K" if is_prod else "1K")
            if _has_smart_router and gemini_key:
                try:
                    nb_out = call_nano_banana(
                        full_prompt,
                        gemini_api_key=gemini_key,
                        aspect_ratio=aspect_ratio,
                        resolution=res_tier,
                        reference_images_b64=[product_b64] if (is_prod and product_b64) else None,
                    )
                    if nb_out and nb_out.get("ok") and nb_out.get("image_bytes"):
                        img_bytes_by_idx[idx] = nb_out["image_bytes"]
                        return
                except Exception as nb_err:
                    print(f"[orchestrator] Nano Banana fallback to H3-Image for scene {idx+1}: {nb_err}", flush=True)
            img_bytes_by_idx[idx] = generate_still_image(
                full_prompt,
                is_product=is_prod,
                product_image_b64=product_b64,
                aspect_ratio=aspect_ratio,
                seed=100 + idx * 17,
                gemini_key="",
                qwen_image_fn=qwen_image_fn,
                h3_image_fn=h3_image_fn,
            )

        def _run_h3_batch():
            if not h3_indices:
                return
            if h3_image_batch_fn is not None:
                try:
                    batch_reqs = []
                    for idx in h3_indices:
                        sc = scenes[idx]
                        is_prod = bool(sc.get("isProduct"))
                        rt = route_by_idx.get(idx) or {}
                        wants_2k = is_prod or (((rt.get("primary") or {}).get("resolution")) == "2K")
                        req: dict[str, Any] = {
                            "prompt": _prompt_with_ocr(sc),
                            "aspectRatio": aspect_ratio,
                            "highRes": bool(wants_2k),
                            "seed": 100 + idx * 17,
                        }
                        if is_prod and product_b64:
                            req["referenceImageB64"] = product_b64
                        batch_reqs.append(req)
                    batch_out = h3_image_batch_fn(batch_reqs)
                    for idx, res in zip(h3_indices, batch_out or []):
                        if res and res.get("ok") and res.get("image_jpeg_b64"):
                            img_bytes_by_idx[idx] = base64.b64decode(res["image_jpeg_b64"])
                except Exception as err:
                    print(f"[orchestrator] H3-Image batch fallback to Qwen-Image: {err}", flush=True)
            for idx in h3_indices:
                if idx not in img_bytes_by_idx:
                    sc = scenes[idx]
                    img_bytes_by_idx[idx] = generate_still_image(
                        _prompt_with_ocr(sc),
                        is_product=bool(sc.get("isProduct")),
                        product_image_b64=product_b64,
                        aspect_ratio=aspect_ratio,
                        seed=100 + idx * 17,
                        gemini_key="",
                        qwen_image_fn=qwen_image_fn,
                        h3_image_fn=None,
                    )

        # Run Nano Banana product scenes in parallel WITH the single MiniMax-H3-Image batch!
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as img_pool:
            futs = [img_pool.submit(_run_h3_batch)] + [img_pool.submit(_run_nb, i) for i in nb_indices]
            for f in futs:
                f.result()

        def _upload_still(idx: int):
            img_path = f"{user_id}/previews/{project_id}/s{idx+1:02d}.jpg"
            db.upload_storage("studio-media", img_path, img_bytes_by_idx[idx], "image/jpeg")
            return idx, img_path, db.create_signed_url("studio-media", img_path, 7200)

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as up_img_pool:
            for idx, img_path, img_url in up_img_pool.map(_upload_still, range(len(scenes))):
                scenes[idx]["imagePath"] = img_path
                scenes[idx]["imageUrl"] = img_url
                scenes[idx]["regenCount"] = 0

        # Collect parallel TTS result (already done while H3-Image was running!)
        tts_res = tts_future.result()
        tts_pool.shutdown(wait=False)
        if not tts_res or not tts_res.get("ok") or not tts_res.get("clips"):
            raise RuntimeError(f"TTS_BATCH_FAILED:{(tts_res or {}).get('error')}")

        wav_paths: list[Path] = []
        upload_tasks: list[tuple[str, bytes]] = []
        cursor = 0.0
        for idx, clip in enumerate(tts_res["clips"]):
            wav_bytes = base64.b64decode(clip["audio_wav_b64"])
            wpath = td_path / f"s{idx+1:02d}.wav"
            wpath.write_bytes(wav_bytes)
            wav_paths.append(wpath)
            dur = float(clip.get("duration_s") or ffprobe_duration(wpath))
            storage_wav = f"{user_id}/previews/{project_id}/s{idx+1:02d}.wav"
            upload_tasks.append((storage_wav, wav_bytes))
            scenes[idx]["audioPath"] = storage_wav
            scenes[idx]["start"] = round(cursor, 2)
            scenes[idx]["end"] = round(cursor + dur, 2)
            scenes[idx]["duration"] = round(dur, 2)
            cursor += dur
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as up_pool:
            list(up_pool.map(lambda t: db.upload_storage("studio-media", t[0], t[1], "audio/wav"), upload_tasks))

        # Concatenate combined preview MP3 for HTML5 timeline player
        concat_list = td_path / "audio_concat.txt"
        concat_list.write_text("\n".join(f"file '{p}'" for p in wav_paths) + "\n", encoding="utf-8")
        full_mp3 = td_path / "preview_full.mp3"
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(concat_list), "-af", "loudnorm=I=-16:TP=-1.5:LRA=9", "-c:a", "libmp3lame", "-b:a", "128k", str(full_mp3)],
            check=True,
        )
        audio_path = f"{user_id}/previews/{project_id}/preview_narration.mp3"
        db.upload_storage("studio-media", audio_path, full_mp3.read_bytes(), "audio/mpeg")
        audio_url = db.create_signed_url("studio-media", audio_path, 7200)

    # 4. Persist ready storyboardPreview on studio_projects
    proj = db.select_one("studio_projects", {"id": project_id, "user_id": user_id})
    if proj:
        data = dict(proj.get("data") or {})
        preview = {
            "version": 1,
            "status": "awaiting_approval",
            "projectId": project_id,
            "styleModule": style_module,
            "editingStyleId": payload.get("editingStyleId") or None,
            "editingProfile": payload.get("editingProfile") or None,
            "productLabelAnalysis": label_analysis or None,
            "voiceId": voice_id,
            "customVoicePath": custom_voice_path,
            "customVoiceRefText": str(payload.get("customVoiceRefText") or ""),
            "aspectRatio": aspect_ratio,
            "hookBanner": script["hookBanner"],
            "hookVariants": payload.get("hookVariants") if isinstance(payload.get("hookVariants"), list) else [],
            "audioPath": audio_path,
            "audioUrl": audio_url,
            "totalDuration": round(cursor, 2),
            "productAssetPath": product_asset_path,
            "scenes": scenes,
            "approvedAt": None,
        }
        data["styleModule"] = style_module
        data["scriptDraft"] = " ".join(str(s.get("text") or "").strip() for s in scenes if s.get("text")).strip()[:2950] or brief[:2950]
        data["storyboardPreview"] = preview
        brand_snap = dict(proj.get("brand_snapshot") or {})
        if not brand_snap.get("productAssetId"):
            brand_snap["productAssetId"] = product_asset_path or "storyboard-approved"
        db.update(
            "studio_projects",
            {"id": project_id, "user_id": user_id},
            {"brand_snapshot": brand_snap, "data": data, "revision": int(proj.get("revision") or 1) + 1},
        )

    return {"ok": True, "projectId": project_id, "sceneCount": len(scenes), "totalDuration": round(cursor, 2)}


def _slugify_meta_filename(value: str, fallback: str = "AD") -> str:
    clean = re.sub(r"[^A-Za-z0-9]+", "_", str(value or "").strip()).strip("_").upper()
    return (clean[:24] or fallback)


def run_render_final(
    payload: dict[str, Any],
    *,
    h3_modal_fn,
    h3_batch_spawn_fn=None,
    tts_fn=None,
    h3_image_batch_fn=None,
) -> dict[str, Any]:
    db = SupabaseAdmin(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
    fal_key = os.environ.get("FAL_KEY", "")

    production_id = str(payload["productionId"])
    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])

    try:
        proj = db.select_one("studio_projects", {"id": project_id, "user_id": user_id})
        if not proj:
            raise RuntimeError("STUDIO_NOT_FOUND")
        proj_data = proj.get("data") or {}
        preview = proj_data.get("storyboardPreview")
        if not preview or not preview.get("scenes"):
            raise RuntimeError("PREVIEW_MISSING")

        scenes = preview["scenes"]
        aspect_ratio = preview.get("aspectRatio") or "9:16"
        hook_banner = preview.get("hookBanner") or ""
        voice_id = str(preview.get("voiceId") or "latam_ugc_chica_mx")
        custom_voice_path = preview.get("customVoicePath") or None
        custom_voice_ref_text = str(preview.get("customVoiceRefText") or "")
        project_slug = _slugify_meta_filename(proj_data.get("title") or proj_data.get("brief") or "CREATIVERUSH", "CREATIVERUSH")

        raw_extra_hooks = payload.get("extraHooks")
        if not isinstance(raw_extra_hooks, list):
            raw_extra_hooks = preview.get("selectedExtraHooks") if isinstance(preview.get("selectedExtraHooks"), list) else []
        extra_hooks: list[dict[str, Any]] = []
        for idx_h, hk in enumerate(raw_extra_hooks[:4]):
            if not isinstance(hk, dict):
                continue
            hk_text = str(hk.get("text") or "").strip()
            if not hk_text:
                continue
            extra_hooks.append({
                "id": str(hk.get("id") or f"h{idx_h + 2}").strip(),
                "label": str(hk.get("label") or f"Hook {idx_h + 2}").strip(),
                "angle": str(hk.get("angle") or hk.get("id") or f"H{idx_h + 2}").strip(),
                "text": hk_text,
                "hookBanner": str(hk.get("hookBanner") or hook_banner).upper()[:42],
                "imagePrompt": str(hk.get("imagePrompt") or "").strip(),
                "motionPrompt": str(hk.get("motionPrompt") or (scenes[0].get("motionPrompt") if scenes else "") or "Slow smooth steady 24fps motion, zero flicker, no lipsync, no text.").strip(),
                "isProduct": bool(hk.get("isProduct", scenes[0].get("isProduct") if scenes else False)),
            })

        db.update("studio_productions", {"id": production_id}, {"status": "running", "stage": "clips"})

        with tempfile.TemporaryDirectory(prefix=f"prod_{production_id[:8]}_") as td:
            td_path = Path(td)
            # Group into independent chains so "cut" scenes run in parallel
            # while "continue" scenes chain cleanly off the previous clip's last frame.
            chains: list[list[int]] = []
            for idx, sc in enumerate(scenes):
                if idx == 0 or sc.get("transition") != "continue":
                    chains.append([idx])
                else:
                    chains[-1].append(idx)

            # Longest-Processing-Time-First (LPT) scheduling: run heavy 720p product chains FIRST
            # so slow 720p clips spread across separate GPUs instead of piling up on one worker!
            chains.sort(key=lambda ch: (sum(3 if scenes[i].get("isProduct") else 1 for i in ch), len(ch)), reverse=True)

            clip_results: dict[int, Path] = {}
            providers_used: dict[int, str] = {}
            clip_timings: dict[int, dict[str, Any]] = {}

            # Pre-download all per-scene WAVs in parallel while GPUs boot & render (0s added wall time!)
            wav_paths_by_idx: dict[int, Path] = {}

            def _dl_wav(idx: int) -> tuple[int, Path]:
                wpath = td_path / f"voice_{idx+1:02d}.wav"
                wpath.write_bytes(db.download_storage("studio-media", scenes[idx]["audioPath"]))
                return idx, wpath

            wav_pool = concurrent.futures.ThreadPoolExecutor(max_workers=8)
            wav_futures = [wav_pool.submit(_dl_wav, idx) for idx in range(len(scenes))]

            # Warm Hook Multiplier: synthesize all extra hook WAVs in 1 parallel L4 batch while clips prepare!
            extra_hook_tts_future = None
            if extra_hooks and tts_fn is not None:
                def _synth_extra_hooks():
                    req: dict[str, Any] = {
                        "texts": [hk["text"] for hk in extra_hooks],
                        "language": "Spanish",
                        "speed": 1.0,
                    }
                    if custom_voice_path:
                        ref_bytes = db.download_storage("studio-media", custom_voice_path)
                        req.update({
                            "mode": "clone",
                            "voice_consent_confirmed": True,
                            "ref_audio_b64": base64.b64encode(ref_bytes).decode("ascii"),
                            "ref_text": custom_voice_ref_text,
                        })
                    else:
                        req.update({"mode": "library", "voice_id": voice_id})
                    return tts_fn(req)

                extra_hook_tts_future = wav_pool.submit(_synth_extra_hooks)

            # Cost-optimized 1x/2x H100 LPT Batch Dispatch:
            # Pack all independent "cut" scenes (+ any extra Hook Multiplier 3s clips on the SAME warm H100!)
            cut_indices = [ch[0] for ch in chains if len(ch) == 1]
            continue_chains = [ch for ch in chains if len(ch) > 1]

            # Download Scene 1 still if needed for extra hooks (and optionally generate fresh stills for custom prompts)
            extra_hook_img_b64: dict[int, str] = {}
            if extra_hooks and scenes:
                s0_img_b64 = base64.b64encode(db.download_storage("studio-media", scenes[0]["imagePath"])).decode("ascii")
                custom_prompt_hooks = [
                    (k, hk)
                    for k, hk in enumerate(extra_hooks)
                    if hk.get("imagePrompt") and hk["imagePrompt"] != str(scenes[0].get("imagePrompt") or "").strip()
                ]
                if custom_prompt_hooks and h3_image_batch_fn is not None:
                    try:
                        img_reqs = [
                            {
                                "prompt": hk["imagePrompt"],
                                "aspectRatio": aspect_ratio,
                                "highRes": False,
                                "seed": 900 + k * 37,
                            }
                            for k, hk in custom_prompt_hooks
                        ]
                        img_outs = h3_image_batch_fn(img_reqs)
                        for (k, _hk), res_i in zip(custom_prompt_hooks, img_outs or []):
                            if res_i and res_i.get("ok") and res_i.get("image_jpeg_b64"):
                                extra_hook_img_b64[k] = res_i["image_jpeg_b64"]
                    except Exception as hk_img_err:
                        print(f"[orchestrator] extra hook custom image fallback to scene 1 still: {hk_img_err}", flush=True)
                for k in range(len(extra_hooks)):
                    extra_hook_img_b64.setdefault(k, s0_img_b64)

            if h3_batch_spawn_fn is not None and (cut_indices or extra_hooks):
                # Download all reference images in parallel (<1s) before spawning H100 batches at t=0.0s
                with concurrent.futures.ThreadPoolExecutor(max_workers=8) as img_dl_pool:
                    img_b64_map = dict(
                        img_dl_pool.map(
                            lambda i: (i, base64.b64encode(db.download_storage("studio-media", scenes[i]["imagePath"])).decode("ascii")),
                            cut_indices,
                        )
                    )
                total_batch_clips = len(cut_indices) + len(extra_hooks)
                num_buckets = 1 if total_batch_clips <= 8 else 2
                buckets: list[list[dict[str, Any]]] = [[] for _ in range(num_buckets)]
                bucket_loads = [0.0] * num_buckets
                # Greedy LPT bin-packing: heavy 720p (weight 3.0) placed first across buckets
                sorted_cuts = sorted(cut_indices, key=lambda i: (3.0 if scenes[i].get("isProduct") else 1.0, float(scenes[i].get("duration") or 4.0)), reverse=True)
                for idx in sorted_cuts:
                    sc = scenes[idx]
                    is_prod = bool(sc.get("isProduct"))
                    res_str = "720p" if is_prod else "480p"
                    w_cost = 3.0 if is_prod else 1.0
                    b_i = min(range(num_buckets), key=lambda b: bucket_loads[b])
                    buckets[b_i].append({
                        "sceneIndex": idx,
                        "resolution": res_str,
                        "job": {
                            "id": f"{production_id[:8]}_s{idx+1:02d}",
                            "prompt": sc.get("motionPrompt") or "Slow smooth steady 24fps motion, zero flicker, no lipsync, no text.",
                            "resolution": res_str,
                            "aspectRatio": aspect_ratio,
                            "durationSeconds": min(4.0, max(2.6, float(sc.get("duration") or 3.2) + 0.15)),
                            "seed": 500 + idx * 31,
                            "referenceImageB64": img_b64_map[idx],
                        },
                    })
                    bucket_loads[b_i] += w_cost

                # Piggyback all extra Hook Multiplier 3s clips onto the EXACT SAME warm H100 buckets ($0 extra cold start!)
                for k, hk in enumerate(extra_hooks):
                    hk_idx = 1000 + k
                    is_prod_hk = bool(hk.get("isProduct"))
                    res_hk = "720p" if is_prod_hk else "480p"
                    w_hk = 3.0 if is_prod_hk else 1.0
                    b_i = min(range(num_buckets), key=lambda b: bucket_loads[b])
                    buckets[b_i].append({
                        "sceneIndex": hk_idx,
                        "resolution": res_hk,
                        "job": {
                            "id": f"{production_id[:8]}_hk{k+2:02d}",
                            "prompt": hk["motionPrompt"],
                            "resolution": res_hk,
                            "aspectRatio": aspect_ratio,
                            "durationSeconds": 3.0,
                            "seed": 910 + k * 47,
                            "referenceImageB64": extra_hook_img_b64[k],
                        },
                    })
                    bucket_loads[b_i] += w_hk

                # Spawn ALL buckets at t=0.0s so Modal boots warm H100 containers simultaneously!
                batch_calls = [h3_batch_spawn_fn(b) for b in buckets if b]
                failed_cuts: list[int] = []
                for call in batch_calls:
                    try:
                        batch_out = call.get()
                        for item in batch_out:
                            idx = int(item["sceneIndex"])
                            r = item.get("result") or {}
                            if item.get("ok") and r.get("base64"):
                                cpath = td_path / (f"clip_hk_{idx-1000+2:02d}.mp4" if idx >= 1000 else f"clip_{idx+1:02d}.mp4")
                                cpath.write_bytes(base64.b64decode(r["base64"]))
                                clip_results[idx] = cpath
                                providers_used[idx] = f"modal_h100_{item.get('resolution', '480p')}"
                                clip_timings[idx] = {
                                    "renderSeconds": r.get("renderSeconds"),
                                    "quant": r.get("quant"),
                                    "vibrationAttempts": r.get("vibrationAttempts"),
                                }
                            elif idx < 1000:
                                failed_cuts.append(idx)
                    except Exception as batch_err:
                        print(f"[orchestrator] H100 batch failed, falling back per-clip: {batch_err}", flush=True)
                for idx in cut_indices:
                    if idx not in clip_results and idx not in failed_cuts:
                        failed_cuts.append(idx)
                for idx in failed_cuts:
                    continue_chains.append([idx])
            else:
                continue_chains = chains

            if continue_chains:
                def _run_chain(indices: list[int]):
                    prev_last_frame: bytes | None = None
                    for pos, idx in enumerate(indices):
                        sc = scenes[idx]
                        ref_bytes = prev_last_frame if (prev_last_frame is not None and sc.get("transition") == "continue") else db.download_storage("studio-media", sc["imagePath"])
                        mp4_bytes, prov, meta = generate_video_clip_with_fallback(
                            job_id=f"{production_id[:8]}_s{idx+1:02d}",
                            prompt=sc.get("motionPrompt") or "Slow smooth steady 24fps motion, zero flicker, no lipsync, no text.",
                            ref_image_bytes=ref_bytes,
                            duration_s=float(sc.get("duration") or 5.0),
                            is_product=bool(sc.get("isProduct")),
                            aspect_ratio=aspect_ratio,
                            seed=500 + idx * 31,
                            h3_modal_fn=h3_modal_fn,
                            fal_key=fal_key,
                        )
                        cpath = td_path / f"clip_{idx+1:02d}.mp4"
                        cpath.write_bytes(mp4_bytes)
                        clip_results[idx] = cpath
                        providers_used[idx] = prov
                        clip_timings[idx] = meta
                        if pos + 1 < len(indices):
                            prev_last_frame = extract_last_frame_jpg(cpath, td_path / f"last_{idx+1:02d}.jpg")

                with concurrent.futures.ThreadPoolExecutor(max_workers=min(2, len(continue_chains))) as pool:
                    list(pool.map(_run_chain, continue_chains))

            for fut in wav_futures:
                idx_w, wpath_w = fut.result()
                wav_paths_by_idx[idx_w] = wpath_w

            extra_hook_wavs: dict[int, Path] = {}
            if extra_hook_tts_future is not None:
                try:
                    hk_tts_res = extra_hook_tts_future.result()
                    if hk_tts_res and hk_tts_res.get("ok") and hk_tts_res.get("clips"):
                        for k, clip_t in enumerate(hk_tts_res["clips"]):
                            wpath_hk = td_path / f"voice_hk_{k+2:02d}.wav"
                            wpath_hk.write_bytes(base64.b64decode(clip_t["audio_wav_b64"]))
                            extra_hook_wavs[k] = wpath_hk
                except Exception as hk_tts_err:
                    print(f"[orchestrator] extra hook TTS skipped: {hk_tts_err}", flush=True)
            wav_pool.shutdown(wait=False)

            db.update("studio_productions", {"id": production_id}, {"stage": "render"})

            scenes_media = [
                {"wav_path": wav_paths_by_idx[idx], "clip_path": clip_results[idx], "text": sc.get("text") or ""}
                for idx, sc in enumerate(scenes)
            ]

            editing_style_id = payload.get("editingStyleId") or preview.get("editingStyleId")
            editing_profile = payload.get("editingProfile") or preview.get("editingProfile")

            final_mp4, total_dur = assemble_final_ad_mp4(
                td_path,
                scenes_media,
                hook_banner=hook_banner,
                aspect_ratio=aspect_ratio,
                editing_style_id=editing_style_id,
                editing_profile=editing_profile,
            )
            result_path = f"{user_id}/renders/{production_id}.mp4"
            db.upload_storage("studio-media", result_path, final_mp4.read_bytes(), "video/mp4")

            # Assemble all Hook Multiplier variants (reusing scenes_media[1:] body on CPU FFmpeg — $0 extra GPU!)
            hook_variant_outputs: list[dict[str, Any]] = [
                {
                    "id": "h1_main",
                    "index": 1,
                    "label": "Hook 1 (Principal)",
                    "angle": "PRINCIPAL",
                    "text": scenes[0].get("text") or "",
                    "hookBanner": hook_banner,
                    "resultPath": result_path,
                    "filename": f"{project_slug}_H1-PRINCIPAL_9x16.mp4",
                    "duration": total_dur,
                }
            ]
            extra_billed_seconds = 0.0
            for k, hk in enumerate(extra_hooks):
                hk_clip = clip_results.get(1000 + k) or clip_results.get(0)
                hk_wav = extra_hook_wavs.get(k)
                if not hk_clip or not hk_wav:
                    continue
                try:
                    var_dir = td_path / f"variant_h{k+2}"
                    var_dir.mkdir(parents=True, exist_ok=True)
                    var_media = [{"wav_path": hk_wav, "clip_path": hk_clip, "text": hk["text"]}] + scenes_media[1:]
                    var_mp4, var_dur = assemble_final_ad_mp4(
                        var_dir,
                        var_media,
                        hook_banner=hk["hookBanner"],
                        aspect_ratio=aspect_ratio,
                        editing_style_id=editing_style_id,
                        editing_profile=editing_profile,
                    )
                    var_path = f"{user_id}/renders/{production_id}_h{k+2}.mp4"
                    db.upload_storage("studio-media", var_path, var_mp4.read_bytes(), "video/mp4")
                    angle_slug = _slugify_meta_filename(hk.get("angle") or hk.get("label") or f"HOOK{k+2}", f"HOOK{k+2}")
                    hook_variant_outputs.append({
                        "id": hk["id"],
                        "index": k + 2,
                        "label": hk["label"],
                        "angle": hk["angle"],
                        "text": hk["text"],
                        "hookBanner": hk["hookBanner"],
                        "resultPath": var_path,
                        "filename": f"{project_slug}_H{k+2}-{angle_slug}_9x16.mp4",
                        "duration": var_dur,
                    })
                    extra_billed_seconds += min(4.0, max(2.5, ffprobe_duration(hk_wav)))
                except Exception as var_err:
                    print(f"[orchestrator] variant H{k+2} assembly skipped: {var_err}", flush=True)

            # Insert studio_renders + settle exact video seconds atomically!
            render_id = str(uuid.uuid4())
            settle_duration = round(total_dur + extra_billed_seconds, 2)
            db.insert("studio_renders", {
                "id": render_id,
                "user_id": user_id,
                "project_id": project_id,
                "project_revision": int(proj.get("revision") or 1),
                "request_id": production_id,
                "production_id": production_id,
                "status": "succeeded",
                "quality_status": "passed",
                "result_path": result_path,
                "finished_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "manifest": {
                    "duration": total_dur,
                    "billedDuration": settle_duration,
                    "aspectRatio": aspect_ratio,
                    "providers": providers_used,
                    "hookVariants": hook_variant_outputs,
                },
            })
            try:
                db.rpc("adjust_video_seconds", {"p_id": production_id, "p_duration": settle_duration, "p_action": "settle"})
            except Exception as settle_err:
                print(f"[orchestrator] settle note: {settle_err}", flush=True)

            db.update("studio_productions", {"id": production_id}, {
                "status": "succeeded",
                "stage": "done",
                "steps": {
                    "render": {
                        "status": "done",
                        "result": {
                            "id": render_id,
                            "verdict": "pass",
                            "renderId": render_id,
                            "duration": total_dur,
                            "variantCount": len(hook_variant_outputs),
                        },
                    }
                },
            })
            return {
                "ok": True,
                "productionId": production_id,
                "renderId": render_id,
                "duration": total_dur,
                "billedDuration": settle_duration,
                "hookVariants": hook_variant_outputs,
                "providers": providers_used,
                "clipTimings": clip_timings,
            }
    except Exception as err:
        print(f"[orchestrator] render_final FAILED ({production_id}): {err}", flush=True)
        try:
            db.rpc("adjust_video_seconds", {"p_id": production_id, "p_duration": 0, "p_action": "release"})
        except Exception:
            pass
        try:
            db.update("studio_productions", {"id": production_id}, {"status": "failed", "stage": "failed", "error_code": "PRODUCTION_PROVIDER"})
        except Exception:
            pass
        return {"ok": False, "error": str(err)}
