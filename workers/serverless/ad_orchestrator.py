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

    def select(self, table: str, filters: dict[str, str], limit: int = 100) -> list[dict[str, Any]]:
        q = "&".join(f"{urllib.parse.quote(str(k), safe='-_.')}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
        url = f"{self.url}/rest/v1/{table}?select=*" + (f"&{q}" if q else "") + f"&limit={int(limit)}"
        rows = _http_json(url, headers=self._headers())
        return rows if isinstance(rows, list) else []

    def select_one(self, table: str, filters: dict[str, str]) -> dict[str, Any] | None:
        rows = self.select(table, filters, limit=1)
        return rows[0] if rows else None

    def delete(self, table: str, filters: dict[str, str]) -> Any:
        q = "&".join(f"{urllib.parse.quote(str(k), safe='-_.')}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
        return _http_json(
            f"{self.url}/rest/v1/{table}?{q}",
            method="DELETE",
            headers=self._headers({"prefer": "return=minimal"}),
        )

    def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> Any:
        q = "&".join(f"{urllib.parse.quote(str(k), safe='-_.')}=eq.{urllib.parse.quote(str(v))}" for k, v in filters.items())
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

    def copy_storage(self, bucket: str, source_path: str, dest_path: str, content_type: str = "video/mp4") -> str:
        src = source_path.lstrip("/")
        dst = dest_path.lstrip("/")
        try:
            _http_json(
                f"{self.url}/storage/v1/object/copy",
                method="POST",
                headers=self._headers(),
                body={"bucketId": bucket, "sourceKey": src, "destinationKey": dst},
                timeout=90,
            )
            return dst
        except Exception as err:
            if "already exists" in str(err).lower() or "409" in str(err):
                return dst
            # Fallback: download + upload with upsert
            raw = self.download_storage(bucket, src)
            return self.upload_storage(bucket, dst, raw, content_type)


_WIDE_FACE_TOKENS = (
    "mirror", "two-shot", "two shot", "soundstage", "treadmill",
    "podcast", "talking head", "shure sm7b", "microphone",
    "distant face", "tiny face", "pull-back",
)
_RES_720_SCENE_TYPES = (
    "product_hero", "char_product", "text_overlay",
    "wide_character", "podcast_talking", "talking_head", "dialogue_native_audio",
)
SHURE_SM7B_EQ_FILTER = (
    "highpass=f=70,"
    "equalizer=f=180:t=q:w=1.2:g=1.8,"
    "equalizer=f=3000:t=q:w=1.4:g=1.5,"
    "loudnorm=I=-15:TP=-1.5:LRA=11"
)
_ALLOWED_BGM_FILES = (
    "funk_upbeat.mp3",
    "emotional_piano.mp3",
    "warm_acoustic.mp3",
    "upbeat.mp3",
    "dramatic.mp3",
)
_ALLOWED_SFX_NAMES = ("pop", "whoosh", "magic", "vault_boom", "ding")


def estimate_h3_clip_gpu_seconds(res_s: str, dur_s: float) -> float:
    """Empirical H100 FP8+AdaLN render time estimate per clip (for LPT balance & 1x vs 2x H100 routing)."""
    base = 20.5 if res_s == "720p" else 6.8
    return base * max(0.7, float(dur_s or 2.33) / 2.33)


def choose_h100_bucket_count(
    clip_specs: list[tuple[str, float]],
    *,
    single_gpu_max_est_s: float = 185.0,
) -> int:
    """Use 1x H100 for ~30s ads (eliminating 2nd cold-start & scaledown tax), 2x H100 for heavy/60s ads."""
    if len(clip_specs) <= 4:
        return 1
    total_est_s = sum(estimate_h3_clip_gpu_seconds(r, d) for r, d in clip_specs)
    return 1 if total_est_s <= single_gpu_max_est_s else 2


_FACELESS_SCENE_TOKENS = (
    "anatomical cutaway", "cross-section", "cutaway", "macro", "microscopic",
    "bio-cgi", "packshot", "bottle only", "jar only", "product only",
    "no person", "hands only", "pov hand", "end card",
)


def scene_uses_hero_character(sc: dict[str, Any]) -> bool:
    """Return True if a scene should receive the per-ad Hero Character Sheet ref (excludes macro/cutaway/packshot)."""
    if sc.get("useHeroCharacter") is False or sc.get("characterConsistency") is False:
        return False
    if sc.get("isEndCard") or sc.get("useHypermotion"):
        return False
    if sc.get("hasFaceReference") or sc.get("useHeroCharacter") is True or sc.get("characterConsistency") is True:
        return True
    p_low = str(sc.get("imagePrompt") or "").lower()
    if any(tok in p_low for tok in _FACELESS_SCENE_TOKENS):
        return False
    return True


def should_generate_dynamic_hero_sheet(
    scenes: list[dict[str, Any]],
    hero_char_prompt: str | None,
    *,
    existing_hero_b64: str | None = None,
    disable_auto: bool = False,
) -> bool:
    """Trigger 1 dynamic 1:1 Hero Sheet per ad when prompt defines a recurring protagonist (>=2 scenes)."""
    if disable_auto or existing_hero_b64:
        return False
    if not str(hero_char_prompt or "").strip():
        return False
    char_scene_count = sum(1 for sc in (scenes or []) if scene_uses_hero_character(sc))
    return char_scene_count >= 2


CONTINUOUS_ROOM_ANCHOR_FORMATS = frozenset({
    "car_confession_ugc",
    "medical_uniform_authority",
    "tiktok_comment_reply",
    "ugc_pas_confession",
})

ORGANIC_UGC_PRODUCT_DIRECTIVE = (
    "ORGANIC TIKTOK NATIVE PRODUCT RULE: Hold the real product casually low near chest/collarbone height "
    "at a slight relaxed natural tilt with one hand while gesturing mid-sentence with the other, eyes looking "
    "straight into the front phone lens (NEVER posing proudly next to cheek, NEVER studio rim lighting, "
    "NEVER clean tabletop commercial packshot)."
)


def should_use_scene1_room_anchor(
    scenes: list[dict[str, Any]],
    *,
    style_module: str = "",
    format_id: str | None = None,
    explicit_flag: bool | None = None,
) -> bool:
    """Return True when S01 should lock the exact person + outfit + room/car across S02..SN (cropCharacterRef=False)."""
    if explicit_flag is False:
        return False
    if explicit_flag is True:
        return len(scenes or []) >= 2
    if any(bool(sc.get("anchorToScene1")) for sc in (scenes or [])):
        return len(scenes or []) >= 2
    fmt = str(format_id or "").strip().lower()
    if fmt in CONTINUOUS_ROOM_ANCHOR_FORMATS and len(scenes or []) >= 2:
        return True
    if str(style_module or "").strip().lower() == "ugc_realista" and len(scenes or []) >= 2:
        native_count = sum(1 for sc in (scenes or []) if bool(sc.get("nativeAudio") or sc.get("useNativeAudio")))
        if native_count >= 2:
            return True
    return False


def apply_organic_ugc_product_guard(prompt: str, *, is_product: bool, native_yapping: bool) -> str:
    """Inject anti-commercial organic chest-height holding guidance for native UGC/yapping product scenes."""
    base = str(prompt or "").strip()
    if not (is_product and native_yapping):
        return base
    low = base.lower()
    if "near chest" in low or "collarbone" in low or "organic tiktok native product rule" in low:
        return base
    return f"{base} {ORGANIC_UGC_PRODUCT_DIRECTIVE}".strip()


def should_use_podcast_mirror_set(
    scenes: list[dict[str, Any]],
    *,
    format_id: str | None = None,
    explicit_flag: bool | None = None,
) -> bool:
    """Return True when podcast 2-host mode should anchor Host B to Host A's exact unbranded room and apply hflip."""
    if explicit_flag is False:
        return False
    if explicit_flag is True:
        return len(scenes or []) >= 2
    if str(format_id or "").strip().lower() == "podcast_studio_clip" and len(scenes or []) >= 2:
        return True
    return any(bool(sc.get("flipHorizontal")) for sc in (scenes or []))


def mirror_jpeg_bytes_horizontal(img_bytes: bytes) -> bytes:
    """Horizontally mirror a JPEG still (180-deg shot/reverse-shot hflip trick for 2-host podcasts)."""
    try:
        import io
        from PIL import Image, ImageOps
        im = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        mirrored = ImageOps.mirror(im)
        buf = io.BytesIO()
        mirrored.save(buf, format="JPEG", quality=93)
        return buf.getvalue()
    except Exception:
        with tempfile.TemporaryDirectory(prefix="hflip_") as td:
            src = Path(td) / "in.jpg"
            dst = Path(td) / "out.jpg"
            src.write_bytes(img_bytes)
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", "hflip", "-q:v", "2", str(dst)], check=True)
            return dst.read_bytes()


def resolve_smart_render_resolution(sc: dict[str, Any]) -> str:
    """Smart Hybrid 720p Router v3 matching `lightx2v_worker.choose_smart_resolution`."""
    req = str(sc.get("resolution") or "auto").lower()
    if req in ("720p", "480p"):
        return req
    st = str(sc.get("sceneType") or sc.get("sceneCategory") or sc.get("clipType") or "").lower()
    p_low = f"{sc.get('imagePrompt') or ''} {sc.get('motionPrompt') or ''}".lower()
    wide_face_scene = any(tok in p_low for tok in _WIDE_FACE_TOKENS)
    uses_native_audio = bool(sc.get("nativeAudio") or sc.get("useNativeAudio"))
    uses_product = bool(sc.get("isProduct"))
    needs_720 = (
        uses_product
        or uses_native_audio
        or st in _RES_720_SCENE_TYPES
        or wide_face_scene
    )
    return "720p" if needs_720 else "480p"


def _strip_non_bmp_emojis(text: str) -> str:
    """Strip emoji glyphs unsupported by Montserrat/DejaVu TTF so FFmpeg never renders broken ☐ boxes."""
    return "".join(ch for ch in str(text or "") if ord(ch) <= 0xFFFF and not (0x2600 <= ord(ch) <= 0x27BF)).strip()


def generate_ad_script(
    brief: str,
    style_module: str,
    target_seconds: int = 35,
    gemini_key: str = "",
    *,
    native_audio: bool = False,
) -> dict[str, Any]:
    """Generate structured Spanish direct-response scenes via Gemini (v4.2 fast-cut 2.1s/cut pacing)."""
    # v4.2 fast-cut pacing (~2.2s/cut for voiceover, ~4.0s/cut for native-audio talking-head/podcast)
    secs_clamped = max(20, min(60, int(target_seconds or 35)))
    if native_audio:
        scene_count = max(6, min(12, round(secs_clamped / 4.0)))
    else:
        scene_count = max(8, min(16, round(secs_clamped / 2.4)))
    style_desc = STYLE_DIRECTIVES.get(style_module, STYLE_DIRECTIVES["ugc_realista"])
    brief_low = str(brief or "").lower()
    wants_native_podcast = bool(
        native_audio
        or any(tok in brief_low for tok in ("podcast", "talking head", "talking-head", "entrevista", "shure sm7b", "nativeaudio"))
    )

    if gemini_key:
        native_audio_rule = (
            '- Este anuncio usa modo Podcast / Talking-Head con audio nativo MiniMax-H3 ("nativeAudio": true SOLO en escenas donde el personaje habla visible a cámara/micrófono; OBLIGATORIAMENTE "nativeAudio": false en end-cards y B-rolls sin rostro humano visible para que el modelo nunca invente otra voz).\n'
            '- En escenas con "nativeAudio": true, el "motionPrompt" DEBE incluir el diálogo exacto en español mexicano entre comillas dobles con lip-sync natural (ej. `Subject speaks directly into Shure SM7B microphone in natural Mexican Spanish with crisp lip-sync: "..."`) y SIN poner "no lipsync".\n'
            '- En escenas con "nativeAudio": false (B-roll narrado / producto), el "motionPrompt" DEBE incluir exactamente: "Jaw completely closed, lips tightly sealed, zero speaking or mouth movement, silent expressive physical action, zero flicker."'
            if wants_native_podcast
            else '- En TODAS las escenas de B-roll narrado con voiceover ("nativeAudio": false), el "motionPrompt" DEBE incluir exactamente: "Jaw completely closed, lips tightly sealed, zero speaking or mouth movement, silent expressive physical action, zero flicker."\n'
            '- Solo marca "nativeAudio": true si una escena es formato Podcast / Talking-Head hablando directo a cámara/micrófono con rostro visible; nunca en B-rolls sin rostro.'
        )
        words_rule = "9-14 palabras" if wants_native_podcast else "5-8 palabras (cortes ultra-rápidos de ~2.0-2.4s estilo viral)"
        prompt = f"""Eres director creativo senior de anuncios virales de respuesta directa para México y Latinoamérica.
Brief del cliente: {brief}
Estilo visual: {style_module} ({style_desc})
Cantidad exacta de escenas: {scene_count}.

Responde SOLO JSON válido sin markdown con esta forma exacta:
{{
  "hookBanner": "TÍTULO CORTO DE 3-5 PALABRAS EN MAYÚSCULAS SIN EMOJIS",
  "heroCharacterPrompt": "Clean 1:1 square character design headshot/bust portrait in English on a soft neutral backdrop defining ONE unique protagonist tailored specifically to this client's brief and style (free age, gender, outfit, or custom skeleton/mascot design — zero fixed cast, zero text). Return null ONLY if the entire ad has no recurring character.",
  "scenes": [
    {{
      "text": "Frase natural en español mexicano de {words_rule} (para subtítulos, sin emojis ni comillas raras)",
      "ttsText": "Misma frase pero con nombres en inglés o siglas escritos fonéticamente en español para pronunciación natural (ej. 'JCKED PRYME' -> 'Yaked Praim', 'LARQ' -> 'Lark')",
      "imagePrompt": "Start IMMEDIATELY with a dynamic cinematic camera angle and physical action (NEVER frontal standing mugshot). Alternate angles every scene: low-angle 3/4 action, high-angle kneeling/working, over-the-shoulder POV, macro hands/product, Bio-CGI cutaway, dynamic side tracking. Strictly zero text overlays, zero captions, zero watermarks.",
      "motionPrompt": "Punchy dynamic 24fps physical action and camera movement in English (push-in, whip-pan, tracking, pouring, gesturing). Jaw completely closed, lips tightly sealed, zero speaking or mouth movement, silent expressive physical action, zero flicker.",
      "transition": "cut",
      "isProduct": false,
      "useHeroCharacter": true,
      "nativeAudio": false
    }}
  ]
}}
Reglas obligatorias:
- Escena 1 = hook potente de dolor/curiosidad (transition: "cut") con acción física fuerte.
- PROHIBIDO repetir encuadres frontales estáticos (cada escena debe cambiar radicalmente de ángulo de cámara, distancia y acción física).
- Al menos 2-3 escenas (ej. revelación y cierre final) deben tener "isProduct": true mostrando el producto limpio y nítido (manos agarrando firmemente los lados, nunca flotando).
- ILUMINACIÓN VARIADA POR ACTO (PROHIBIDO repetir golden-hour / amber haze / tinte amarillo IA):
  * Acto 1 (Hook): luz fría/neutra realista 5600K de mañana, casa real o set de estudio nítido.
  * Acto 2 (Problema/Mecanismo): luz diurna natural de ventana o alto contraste cinematográfico.
  * Acto 3 (Solución/Producto/Cierre): iluminación comercial limpia y balanceada con colores reales del empaque.
{native_audio_rule}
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
                for idx, sc in enumerate(scenes[:16]):
                    is_prod = bool(sc.get("isProduct", idx in (len(scenes) - 1, len(scenes) // 2)))
                    img_low = str(sc.get("imagePrompt") or "").lower()
                    is_faceless_broll = any(tok in img_low for tok in ("macro", "cutaway", "packshot", "end card", "bottle only", "no person", "hands pouring"))
                    is_native = bool(sc.get("nativeAudio", wants_native_podcast and not is_prod)) and not is_faceless_broll
                    text_clean = _strip_non_bmp_emojis(str(sc.get("text") or ""))
                    tts_clean = _strip_non_bmp_emojis(str(sc.get("ttsText") or text_clean))
                    motion_raw = str(sc.get("motionPrompt") or "").strip()
                    if is_native:
                        if not motion_raw:
                            motion_raw = f'Subject speaks naturally in Mexican Spanish with crisp lip-sync: "{text_clean}". Steady 24fps camera, zero flicker, no text.'
                        elif text_clean and '"' not in motion_raw:
                            motion_raw = f'{motion_raw.rstrip(".")}. Speaks naturally in Mexican Spanish: "{text_clean}".'
                    else:
                        if not motion_raw:
                            motion_raw = "Dynamic smooth 24fps camera push-in and expressive physical movement. Jaw completely closed, lips tightly sealed, zero speaking or mouth movement, silent expressive physical action, zero flicker."
                        elif "jaw completely closed" not in motion_raw.lower() and "mouth closed" not in motion_raw.lower():
                            motion_raw = f"{motion_raw.rstrip('.')}. Jaw completely closed, lips tightly sealed, zero speaking or mouth movement, silent expressive physical action, zero flicker."
                    clean_scenes.append({
                        "id": f"s{idx+1}",
                        "index": idx + 1,
                        "text": text_clean,
                        "ttsText": tts_clean,
                        "imagePrompt": str(sc.get("imagePrompt") or f"9:16 {style_desc}").strip(),
                        "motionPrompt": motion_raw,
                        "transition": "cut" if idx == 0 else ("continue" if sc.get("transition") == "continue" else "cut"),
                        "isProduct": is_prod,
                        "useHeroCharacter": bool(sc.get("useHeroCharacter", not is_faceless_broll)),
                        "nativeAudio": is_native,
                    })
                raw_hero_prompt = parsed.get("heroCharacterPrompt")
                hero_char_prompt = str(raw_hero_prompt).strip() if isinstance(raw_hero_prompt, str) and raw_hero_prompt.strip() else None
                return {
                    "hookBanner": _strip_non_bmp_emojis(str(parsed.get("hookBanner") or "¿SIGUES BATALLANDO CON ESTO?")).upper()[:42],
                    "heroCharacterPrompt": hero_char_prompt,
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
    act_lighting = [
        "crisp natural morning daylight",
        "clean neutral window light",
        "bright clinical studio daylight",
        "balanced commercial softbox lighting",
        "fresh neutral afternoon daylight",
        "clean high-contrast commercial studio lighting",
    ]
    return {
        "hookBanner": "MIRA ESTO ANTES DE COMPRAR",
        "scenes": [
            {
                "id": f"s{i+1}",
                "index": i + 1,
                "text": txt,
                "imagePrompt": f"9:16 vertical {style_desc}, clean cinematic lifestyle frame {i+1}, {act_lighting[i % len(act_lighting)]}, authentic human expression, strictly zero text overlays, zero captions, zero logos, zero TikTok UI, zero watermarks.",
                "motionPrompt": (
                    f'Subject speaks naturally in Mexican Spanish with crisp lip-sync: "{txt}". Smooth steady 24fps camera, zero flicker, no text overlays.'
                    if (wants_native_podcast and i not in (3, len(fallback_texts) - 1))
                    else "Slow smooth steady 24fps camera push-in, single steady motion, mouth closed, silent expressive acting, zero vertical bobbing, zero flicker, no lipsync, no text overlays."
                ),
                "transition": "cut",
                "isProduct": i in (3, len(fallback_texts) - 1),
                "nativeAudio": bool(wants_native_podcast and i not in (3, len(fallback_texts) - 1)),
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
    resolution: str | None = None,
    uses_native_audio: bool = False,
    scene_type: str = "",
    image_prompt: str = "",
) -> tuple[bytes, str, dict[str, Any]]:
    """Modal H100/H200 LightX2V primary (with Smart 720p v3 + auto-retry anti-vibration) -> fal.ai H3 Max Turbo fallback."""
    resolved_res = (
        resolution
        if resolution in ("720p", "480p")
        else resolve_smart_render_resolution({
            "isProduct": is_product,
            "nativeAudio": uses_native_audio,
            "sceneType": scene_type,
            "imagePrompt": image_prompt,
            "motionPrompt": prompt,
        })
    )
    fal_res = "768p" if resolved_res == "720p" else "480p"
    b64_img = base64.b64encode(ref_image_bytes).decode("ascii")
    # Align directly to MiniMax-H3 physical 17*n+5 rungs (39f=1.62s, 56f=2.33s, 73f=3.04s, 90f=3.75s, 107f=4.46s, 124f=5.17s)
    max_clip_dur = 5.17 if uses_native_audio else 4.46
    min_clip_dur = 2.33 if uses_native_audio else 1.62
    req_duration = min(max_clip_dur, max(min_clip_dur, float(duration_s or 2.33)))

    if h3_modal_fn is not None:
        try:
            res = h3_modal_fn({
                "job": {
                    "id": job_id,
                    "prompt": prompt,
                    "resolution": resolved_res,
                    "aspectRatio": aspect_ratio,
                    "durationSeconds": req_duration,
                    "nativeAudio": bool(uses_native_audio),
                    "seed": seed,
                    "referenceImageB64": b64_img,
                }
            })
            if res and res.get("base64"):
                return base64.b64decode(res["base64"]), f"modal_h200_{resolved_res}", {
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


def ffprobe_has_audio(path: Path) -> bool:
    res = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "a:0",
            "-show_entries", "stream=codec_type", "-of", "default=nw=1:nk=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    return res.returncode == 0 and "audio" in (res.stdout or "").lower()


def render_hypermotion_clip(
    ref_image_path: Path,
    out_mp4: Path,
    *,
    duration_s: float = 3.5,
    aspect_ratio: str = "9:16",
    motion_style: str = "zoom_in",
    fps: int = 24,
) -> Path:
    """2x supersampled CPU FFmpeg Hypermotion Ken Burns clip ($0 GPU, zero label distortion)."""
    dims = {"9:16": (736, 1312), "16:9": (1280, 720), "1:1": (960, 960)}.get(aspect_ratio, (736, 1312))
    w, h = dims
    sw, sh = w * 2, h * 2
    dur = max(1.0, min(10.0, float(duration_s or 3.5)))
    n_frames = max(fps, int(round(dur * fps)))
    style = str(motion_style or "zoom_in").lower().strip()
    if style == "zoom_out":
        z_expr = f"max(1.0,1.12-0.12*on/{n_frames})"
        x_expr = "iw/2-(iw/zoom/2)"
        y_expr = "ih/2-(ih/zoom/2)"
    elif style == "pan_left":
        z_expr = "1.10"
        x_expr = f"(iw-iw/zoom)*(1-on/{n_frames})"
        y_expr = "ih/2-(ih/zoom/2)"
    elif style == "pan_right":
        z_expr = "1.10"
        x_expr = f"(iw-iw/zoom)*(on/{n_frames})"
        y_expr = "ih/2-(ih/zoom/2)"
    else:
        z_expr = f"min(1.14,1.0+0.12*on/{n_frames})"
        x_expr = "iw/2-(iw/zoom/2)"
        y_expr = "ih/2-(ih/zoom/2)"

    vf = (
        f"scale={sw}:{sh}:force_original_aspect_ratio=increase:flags=lanczos,"
        f"crop={sw}:{sh},"
        f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={n_frames}:s={w}x{h}:fps={fps},"
        f"format=yuv420p"
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-loop", "1", "-i", str(ref_image_path),
            "-t", f"{dur:.3f}",
            "-vf", vf,
            "-c:v", "libx264", "-preset", "fast", "-crf", "15", "-pix_fmt", "yuv420p",
            "-an",
            str(out_mp4),
        ],
        check=True,
    )
    return out_mp4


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


def _resolve_bgm_path(
    assets_root: Path,
    *,
    scenes_media: list[dict[str, Any]],
    resolved_profile: dict[str, Any],
    editing_profile: dict[str, Any] | None,
    bgm_file_name: str | None,
) -> Path | None:
    all_native_talking = bool(scenes_media) and all(
        bool(sm.get("useNativeAudio") or sm.get("nativeAudio")) for sm in scenes_media
    )
    music_prof = (resolved_profile.get("musicProfile") or {}) if isinstance(resolved_profile, dict) else {}
    raw_bgm_req = (
        bgm_file_name
        if bgm_file_name is not None
        else ((editing_profile or {}).get("musicProfile") or {}).get("bgmFile")
        if isinstance(editing_profile, dict)
        else None
    )
    music_energy = str(music_prof.get("energy") or ("none" if all_native_talking else "upbeat")).lower()
    if raw_bgm_req is not None:
        clean_bgm = str(raw_bgm_req).strip().lower()
        if clean_bgm and clean_bgm != "none":
            if not clean_bgm.endswith(".mp3"):
                clean_bgm = f"{clean_bgm}.mp3"
            if clean_bgm in _ALLOWED_BGM_FILES:
                cand_path = assets_root / "bgm" / clean_bgm
                if cand_path.exists():
                    return cand_path
    elif music_energy != "none" and not all_native_talking:
        if music_energy == "dramatic":
            cand_name = "dramatic.mp3"
        elif music_energy == "ambient":
            cand_name = "warm_acoustic.mp3" if (assets_root / "bgm" / "warm_acoustic.mp3").exists() else "dramatic.mp3"
        else:
            cand_name = "upbeat.mp3"
        cand_path = assets_root / "bgm" / cand_name
        if cand_path.exists():
            return cand_path
    return None


def _collect_sfx_cues(
    assets_root: Path,
    scenes_media: list[dict[str, Any]],
    seg_starts: list[float],
    seg_durs: list[float],
    sfx_events: list[dict[str, Any]] | None = None,
    extra_cues: list[tuple[Path, float, float]] | None = None,
) -> list[tuple[Path, float, float]]:
    resolved_sfx: list[tuple[Path, float, float]] = list(extra_cues or [])

    def _add_sfx_cue(raw_name: Any, cue_time_s: float, vol: float = 0.42) -> None:
        nm = str(raw_name or "").strip().lower()
        if nm.endswith(".wav"):
            nm = nm[:-4]
        if nm not in _ALLOWED_SFX_NAMES:
            return
        sp = assets_root / "sfx" / f"{nm}.wav"
        if sp.exists():
            resolved_sfx.append((sp, max(0.0, float(cue_time_s)), max(0.05, min(1.5, float(vol)))))

    for i, sm in enumerate(scenes_media):
        raw_sfx = sm.get("sfx")
        if not raw_sfx:
            continue
        sc_start = seg_starts[i] if i < len(seg_starts) else 0.0
        sc_dur = seg_durs[i] if i < len(seg_durs) else 0.0
        sfx_items = raw_sfx if isinstance(raw_sfx, list) else [raw_sfx]
        for entry in sfx_items:
            if isinstance(entry, str):
                off = float(sm.get("sfxOffset") or 0.0)
                vol = float(sm.get("sfxVolume") or 0.42)
                _add_sfx_cue(entry, sc_start + off, vol)
            elif isinstance(entry, dict):
                at_pos = str(entry.get("at") or "start").lower()
                base_t = (sc_start + max(0.0, sc_dur - 0.35)) if at_pos == "end" else sc_start
                off = float(entry.get("offset") or 0.0)
                vol = float(entry.get("volume") or 0.42)
                _add_sfx_cue(entry.get("name") or entry.get("sfx"), base_t + off, vol)

    for ev in (sfx_events or []):
        if isinstance(ev, dict):
            _add_sfx_cue(ev.get("name") or ev.get("sfx"), float(ev.get("time") or 0.0), float(ev.get("volume") or 0.42))
    return resolved_sfx


def assemble_final_ad_mp4(
    work_dir: Path,
    scenes_media: list[dict[str, Any]],
    *,
    hook_banner: str = "",
    aspect_ratio: str = "9:16",
    editing_style_id: str | None = None,
    editing_profile: dict[str, Any] | None = None,
    bgm_file_name: str | None = None,
    bgm_drop_after_scene: int | None = None,
    bgm_volume: float | None = None,
    sfx_events: list[dict[str, Any]] | None = None,
    podcast_letterbox_45: bool = False,
    output_name: str = "final.mp4",
    include_scene_sfx: bool = True,
) -> tuple[Path, float]:
    """Single-pass H.264/AAC MP4 assembler: eliminates double re-encode (2x faster + cleaner pixels)."""
    dims = {"9:16": (736, 1312), "16:9": (1280, 720), "1:1": (960, 960)}.get(aspect_ratio, (736, 1312))
    w, h = dims
    work_dir.mkdir(parents=True, exist_ok=True)

    resolved_profile: dict[str, Any] = {}
    _color_filter_fn = None
    _build_styled_ass_fn = None
    try:
        from editing_styles import build_ffmpeg_color_filter, build_styled_ass, resolve_editing_profile

        resolved_profile = resolve_editing_profile(
            style_id=editing_style_id,
            reference_profile=editing_profile,
        )
        _color_filter_fn = build_ffmpeg_color_filter
        _build_styled_ass_fn = build_styled_ass
    except Exception as style_err:
        print(f"[orchestrator] editing_styles import fallback: {style_err}", flush=True)

    global_color_look = str(resolved_profile.get("colorLook") or "natural_iphone")

    # Step 1: Lightweight parallel audio prep + probe across 4 vCPUs (~0.2s total, ZERO intermediate H.264 encode!)
    def _prep_segment(item: tuple[int, dict[str, Any]]) -> dict[str, Any]:
        idx, sm = item
        wav_path: Path | None = sm.get("wav_path")
        clip_path: Path = Path(sm["clip_path"])
        use_native_audio = bool(sm.get("useNativeAudio") or sm.get("nativeAudio"))
        has_native_stream = use_native_audio and ffprobe_has_audio(clip_path)
        is_end_card = bool(sm.get("isEndCard"))
        zoom_out_tx = bool(sm.get("zoomOutTransition"))

        v_dur = max(0.5, ffprobe_duration(clip_path))
        seg_color_look = str(sm.get("colorLook") or global_color_look)
        seg_color_vf = ""
        if _color_filter_fn is not None:
            if not (is_end_card and seg_color_look == "podcast_8k_look"):
                seg_color_vf = _color_filter_fn(seg_color_look)

        trim_wav: Path | None = None
        if has_native_stream:
            target_dur = v_dur
            pts_ratio = 1.0
            pad_tail = ""
            audio_mode = "native"
        elif wav_path is not None and Path(wav_path).exists():
            trim_wav = work_dir / f"a_{idx:02d}.wav"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error", "-i", str(wav_path),
                    "-af", "silenceremove=start_periods=1:start_threshold=-38dB:stop_periods=-1:stop_duration=0.08:stop_threshold=-38dB,apad=pad_dur=0.09,loudnorm=I=-15:TP=-1.5:LRA=8",
                    "-ar", "44100", "-ac", "2", str(trim_wav),
                ],
                check=True,
            )
            a_dur = ffprobe_duration(trim_wav)
            if a_dur < 0.8:
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-i", str(wav_path), "-af", "loudnorm=I=-16:TP=-1.5:LRA=9", "-ar", "44100", "-ac", "2", str(trim_wav)],
                    check=True,
                )
                a_dur = max(0.5, ffprobe_duration(trim_wav))
            target_dur = max(0.5, a_dur)
            pts_ratio = max(0.75, min(1.35, target_dur / v_dur))
            pad_tail = ""
            if target_dur > v_dur * 1.34:
                extra_pad = max(0.15, target_dur - v_dur * 1.34 + 0.15)
                pad_tail = f",tpad=stop_mode=clone:stop_duration={extra_pad:.3f}"
            audio_mode = "wav"
        else:
            target_dur = v_dur
            pts_ratio = 1.0
            pad_tail = ""
            audio_mode = "silence"

        return {
            "idx": idx,
            "clip_path": clip_path,
            "trim_wav": trim_wav,
            "audio_mode": audio_mode,
            "target_dur": target_dur,
            "pts_ratio": pts_ratio,
            "pad_tail": pad_tail,
            "seg_color_vf": seg_color_vf,
            "zoom_out_tx": zoom_out_tx,
            "text": str(sm.get("text") or ""),
        }

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as prep_pool:
        prepped = sorted(prep_pool.map(_prep_segment, enumerate(scenes_media, 1)), key=lambda x: x["idx"])

    built: list[tuple[int, Path, float, str]] = [
        (p["idx"], p["clip_path"], p["target_dur"], p["text"]) for p in prepped
    ]

    seg_starts: list[float] = []
    seg_durs: list[float] = []
    t_acc = 0.0
    for _idx, _p, actual_dur, _text in built:
        seg_starts.append(t_acc)
        seg_durs.append(actual_dur)
        t_acc += actual_dur
    total_dur_est = max(0.5, t_acc)

    # Step 2: Build styled ASS captions + render native PIL overlays + resolve BGM & SFX
    ass_path = work_dir / "captions.ass"
    vf_filters: list[str] = []
    hook_banner_safe = _strip_non_bmp_emojis(hook_banner)
    if _build_styled_ass_fn is not None and resolved_profile:
        try:
            ass_text = _build_styled_ass_fn(built, resolved_profile, width=w, height=h, hook_banner=hook_banner_safe)
            ass_path.write_text(ass_text, encoding="utf-8")
        except Exception as style_err:
            print(f"[orchestrator] editing_styles caption fallback: {style_err}", flush=True)
            _build_styled_ass_fn = None

    if _build_styled_ass_fn is None or not ass_path.exists():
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
        hook_end_t = min(3.60, total_dur_est)
        hook_line = f"Dialogue: 1,0:00:00.00,{fmt_ass_time(hook_end_t)},Hook,,0,0,0,,{hook_clean}\n" if hook_clean else ""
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

    assets_root = Path(__file__).resolve().parent / "assets"
    fonts_dir = assets_root / "fonts"
    if fonts_dir.exists():
        vf_filters.append(f"ass={ass_path}:fontsdir={fonts_dir}")
    else:
        vf_filters.append(f"ass={ass_path}")

    bgm_file = _resolve_bgm_path(
        assets_root,
        scenes_media=scenes_media,
        resolved_profile=resolved_profile,
        editing_profile=editing_profile,
        bgm_file_name=bgm_file_name,
    )

    rendered_overlays: list[dict[str, Any]] = []
    overlay_pop_cues: list[tuple[Path, float, float]] = []
    try:
        from native_overlays import render_scene_native_overlay
    except Exception as ov_imp_err:
        render_scene_native_overlay = None
        print(f"[orchestrator] native_overlays import skipped: {ov_imp_err}", flush=True)

    if render_scene_native_overlay is not None:
        pop_sfx_path = assets_root / "sfx" / "pop.wav"
        for i, sm in enumerate(scenes_media):
            raw_ov = sm.get("nativeOverlay") or sm.get("nativeOverlays")
            if not raw_ov:
                continue
            ov_list = raw_ov if isinstance(raw_ov, list) else [raw_ov]
            sc_start = seg_starts[i] if i < len(seg_starts) else 0.0
            sc_dur = seg_durs[i] if i < len(seg_durs) else 3.5
            for j, ov_spec in enumerate(ov_list):
                try:
                    built_ov = render_scene_native_overlay(
                        ov_spec,
                        work_dir,
                        tag=f"ov_s{i+1:02d}_{j}",
                        frame_w=w,
                        frame_h=h,
                    )
                    if not built_ov:
                        continue
                    t_in = sc_start + float(built_ov.get("start_offset_s") or 0.15)
                    t_out = max(t_in + 0.4, sc_start + sc_dur - float(built_ov.get("end_margin_s") or 0.10))
                    rendered_overlays.append({
                        **built_ov,
                        "t_in": t_in,
                        "t_out": t_out,
                    })
                    if include_scene_sfx and built_ov.get("pop_sfx") and pop_sfx_path.exists():
                        overlay_pop_cues.append((pop_sfx_path, max(0.0, t_in), 0.28))
                except Exception as ov_err:
                    print(f"[orchestrator] native overlay render skipped s{i+1}: {ov_err}", flush=True)

    resolved_sfx = (
        _collect_sfx_cues(assets_root, scenes_media, seg_starts, seg_durs, sfx_events=sfx_events, extra_cues=overlay_pop_cues)
        if include_scene_sfx
        else []
    )

    # Step 3: Unified single-pass FFmpeg filtergraph (ONE H.264 encode total!)
    final_mp4 = work_dir / output_name
    ffmpeg_cmd = ["ffmpeg", "-y", "-v", "error"]
    filter_chains: list[str] = []
    concat_inputs: list[str] = []
    in_idx = 0

    for seg_i, p in enumerate(prepped):
        v_in = in_idx
        ffmpeg_cmd.extend(["-i", str(p["clip_path"])])
        in_idx += 1

        a_in: int | None = None
        if p["audio_mode"] == "wav" and p["trim_wav"] is not None:
            a_in = in_idx
            ffmpeg_cmd.extend(["-i", str(p["trim_wav"])])
            in_idx += 1

        target_dur = p["target_dur"]
        v_parts = [
            f"setpts={p['pts_ratio']:.5f}*PTS{p['pad_tail']}",
            f"scale={w}:{h}:force_original_aspect_ratio=increase",
            f"crop={w}:{h}",
            "setsar=1",
            "fps=24",
            "setpts=PTS-STARTPTS",
        ]
        if p["seg_color_vf"]:
            v_parts.append(p["seg_color_vf"])
        if p["zoom_out_tx"] and target_dur > 0.6:
            z_start = max(0.0, target_dur - 0.48)
            v_parts.append(
                f"scale=w='trunc(iw*(1+0.38*pow(max(0,(t-{z_start:.3f})/0.48),2))/2)*2':"
                f"h='trunc(ih*(1+0.38*pow(max(0,(t-{z_start:.3f})/0.48),2))/2)*2':eval=frame"
            )
            v_parts.append(f"crop={w}:{h}")
        v_parts.append(f"trim=duration={target_dur:.3f}")
        v_parts.append("setpts=PTS-STARTPTS")
        sv_lbl = f"sv{seg_i}"
        sa_lbl = f"sa{seg_i}"
        filter_chains.append(f"[{v_in}:v:0]{','.join(v_parts)}[{sv_lbl}]")

        if p["audio_mode"] == "native":
            filter_chains.append(
                f"[{v_in}:a:0]{SHURE_SM7B_EQ_FILTER},aresample=44100,aformat=channel_layouts=stereo,"
                f"atrim=duration={target_dur:.3f},asetpts=PTS-STARTPTS[{sa_lbl}]"
            )
        elif p["audio_mode"] == "wav" and a_in is not None:
            filter_chains.append(
                f"[{a_in}:a:0]aresample=44100,aformat=channel_layouts=stereo,"
                f"atrim=duration={target_dur:.3f},asetpts=PTS-STARTPTS[{sa_lbl}]"
            )
        else:
            filter_chains.append(
                f"anullsrc=r=44100:cl=stereo:d={target_dur:.3f},atrim=duration={target_dur:.3f},asetpts=PTS-STARTPTS[{sa_lbl}]"
            )
        concat_inputs.append(f"[{sv_lbl}][{sa_lbl}]")

    if len(prepped) > 1:
        filter_chains.append(f"{''.join(concat_inputs)}concat=n={len(prepped)}:v=1:a=1[vcat][acat]")
        cur_v = "vcat"
        base_a = "acat"
    else:
        cur_v = "sv0"
        base_a = "sa0"

    if podcast_letterbox_45 and h > w:
        box_h = int(round(w * 1.16)) // 2 * 2
        crop_y = max(0, (h - box_h) // 2 - int(h * 0.03))
        pad_y = max(0, (h - box_h) // 2)
        filter_chains.append(
            f"[{cur_v}]crop={w}:{box_h}:0:{crop_y},pad={w}:{h}:0:{pad_y}:black,noise=alls=3:allf=t[vlb]"
        )
        cur_v = "vlb"
        if hook_banner_safe and render_scene_native_overlay is not None:
            try:
                pill_ov = render_scene_native_overlay(
                    {"type": "timestamp_label", "text": hook_banner_safe, "dark": False, "y": str(max(90, pad_y - 60)), "popSfx": False},
                    work_dir,
                    tag="podcast_hook_pill",
                    frame_w=w,
                    frame_h=h,
                )
                if pill_ov:
                    rendered_overlays.insert(0, {**pill_ov, "t_in": 0.0, "t_out": total_dur_est})
            except Exception as pill_err:
                print(f"[orchestrator] podcast hook pill skipped: {pill_err}", flush=True)

    for ov_i, ov in enumerate(rendered_overlays):
        ffmpeg_cmd.extend(["-loop", "1", "-i", str(ov["png_path"])])
        nxt_v = f"vov{ov_i}"
        filter_chains.append(
            f"[{cur_v}][{in_idx}:v]overlay=x='{ov['x_expr']}':y='{ov['y_expr']}':shortest=1:"
            f"enable='between(t,{ov['t_in']:.2f},{ov['t_out']:.2f})'[{nxt_v}]"
        )
        cur_v = nxt_v
        in_idx += 1

    if vf_filters:
        filter_chains.append(f"[{cur_v}]{','.join(vf_filters)},format=yuv420p[vout]")
        v_map = "[vout]"
    else:
        filter_chains.append(f"[{cur_v}]format=yuv420p[vout]")
        v_map = "[vout]"

    mix_labels: list[str] = [f"[{base_a}]"]
    if bgm_file is not None:
        ffmpeg_cmd.extend(["-i", str(bgm_file)])
        fade_out_st = max(0.2, total_dur_est - 1.4)
        base_vol = float(bgm_volume) if bgm_volume is not None else 0.14
        base_vol = max(0.02, min(0.60, base_vol))
        drop_scene = bgm_drop_after_scene
        if drop_scene is not None and isinstance(drop_scene, int) and 1 <= drop_scene < len(seg_durs):
            drop_t = sum(seg_durs[:drop_scene])
            intro_vol = min(0.35, max(base_vol, 0.22))
            bed_vol = min(base_vol * 0.5, 0.06)
            vol_expr = (
                f"volume='if(lt(t,{drop_t:.3f}),{intro_vol:.3f},"
                f"if(lt(t,{drop_t + 0.40:.3f}),{intro_vol:.3f}-{intro_vol - bed_vol:.3f}*(t-{drop_t:.3f})/0.40,"
                f"{bed_vol:.3f}))':eval=frame"
            )
        else:
            vol_expr = f"volume={base_vol:.3f}"
        filter_chains.append(
            f"[{in_idx}:a]aloop=loop=-1:size=2e+09,atrim=0:{total_dur_est:.3f},asetpts=PTS-STARTPTS,"
            f"{vol_expr},afade=t=in:st=0:d=0.45,afade=t=out:st={fade_out_st:.3f}:d=1.3[bgm]"
        )
        mix_labels.append("[bgm]")
        in_idx += 1

    for s_i, (s_path, s_time, s_vol) in enumerate(resolved_sfx):
        ffmpeg_cmd.extend(["-i", str(s_path)])
        delay_ms = max(0, int(round(s_time * 1000.0)))
        lbl = f"[sfx{s_i}]"
        filter_chains.append(
            f"[{in_idx}:a]aresample=44100,aformat=channel_layouts=stereo,volume={s_vol:.3f},"
            f"adelay={delay_ms}|{delay_ms}{lbl}"
        )
        mix_labels.append(lbl)
        in_idx += 1

    if len(mix_labels) > 1:
        filter_chains.append(
            f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:dropout_transition=2:normalize=0,"
            f"alimiter=limit=0.95[aout]"
        )
        a_map = "[aout]"
    else:
        a_map = f"[{base_a}]"

    ffmpeg_cmd.extend([
        "-filter_complex", ";".join(filter_chains),
        "-map", v_map, "-map", a_map,
        "-c:v", "libx264", "-preset", "fast", "-crf", "18",
        "-profile:v", "high", "-level", "4.1",
        "-pix_fmt", "yuv420p", "-r", "24", "-video_track_timescale", "24000",
        "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
        "-movflags", "+faststart",
        str(final_mp4),
    ])
    subprocess.run(ffmpeg_cmd, check=True)
    return final_mp4, round(ffprobe_duration(final_mp4), 2)


def splice_hook_with_body_copy(
    work_dir: Path,
    *,
    hook_mp4: Path,
    body_mp4: Path,
    full_scenes_media: list[dict[str, Any]],
    hook_dur: float,
    body_seg_durs: list[float],
    editing_style_id: str | None = None,
    editing_profile: dict[str, Any] | None = None,
    bgm_file_name: str | None = None,
    bgm_drop_after_scene: int | None = None,
    bgm_volume: float | None = None,
    sfx_events: list[dict[str, Any]] | None = None,
    output_name: str = "final.mp4",
) -> tuple[Path, float]:
    """Stream-copy (`-c:v copy`) splice of a 3s Hook MP4 + pre-rendered Body MP4 (0s body video re-encode!)."""
    work_dir.mkdir(parents=True, exist_ok=True)
    concat_txt = work_dir / "splice_concat.txt"
    concat_txt.write_text(f"file '{hook_mp4}'\nfile '{body_mp4}'\n", encoding="utf-8")

    assets_root = Path(__file__).resolve().parent / "assets"
    resolved_profile: dict[str, Any] = {}
    try:
        from editing_styles import resolve_editing_profile
        resolved_profile = resolve_editing_profile(style_id=editing_style_id, reference_profile=editing_profile)
    except Exception:
        pass

    seg_durs = [max(0.5, float(hook_dur))] + [max(0.5, float(d)) for d in body_seg_durs]
    seg_starts: list[float] = []
    t_acc = 0.0
    for d in seg_durs:
        seg_starts.append(t_acc)
        t_acc += d
    total_dur_est = max(1.0, t_acc)

    bgm_file = _resolve_bgm_path(
        assets_root,
        scenes_media=full_scenes_media,
        resolved_profile=resolved_profile,
        editing_profile=editing_profile,
        bgm_file_name=bgm_file_name,
    )
    extra_pop_cues: list[tuple[Path, float, float]] = []
    pop_sfx_path = assets_root / "sfx" / "pop.wav"
    if pop_sfx_path.exists():
        for i, sm in enumerate(full_scenes_media):
            raw_ov = sm.get("nativeOverlay") or sm.get("nativeOverlays")
            if not raw_ov:
                continue
            ov_list = raw_ov if isinstance(raw_ov, list) else [raw_ov]
            sc_start = seg_starts[i] if i < len(seg_starts) else 0.0
            for ov_spec in ov_list:
                if isinstance(ov_spec, dict) and ov_spec.get("popSfx", True):
                    off_s = float(ov_spec.get("startOffsetS") or ov_spec.get("start_offset_s") or 0.15)
                    extra_pop_cues.append((pop_sfx_path, max(0.0, sc_start + off_s), 0.28))

    resolved_sfx = _collect_sfx_cues(
        assets_root, full_scenes_media, seg_starts, seg_durs, sfx_events=sfx_events, extra_cues=extra_pop_cues
    )

    out_mp4 = work_dir / output_name
    if bgm_file is None and not resolved_sfx:
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-f", "concat", "-safe", "0", "-i", str(concat_txt),
                "-c", "copy", "-movflags", "+faststart",
                str(out_mp4),
            ],
            check=True,
        )
        return out_mp4, round(ffprobe_duration(out_mp4), 2)

    ffmpeg_cmd = ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(concat_txt)]
    filter_chains: list[str] = []
    mix_labels: list[str] = ["[0:a:0]"]
    in_idx = 1

    if bgm_file is not None:
        ffmpeg_cmd.extend(["-i", str(bgm_file)])
        fade_out_st = max(0.2, total_dur_est - 1.4)
        base_vol = float(bgm_volume) if bgm_volume is not None else 0.14
        base_vol = max(0.02, min(0.60, base_vol))
        drop_scene = bgm_drop_after_scene
        if drop_scene is not None and isinstance(drop_scene, int) and 1 <= drop_scene < len(seg_durs):
            drop_t = sum(seg_durs[:drop_scene])
            intro_vol = min(0.35, max(base_vol, 0.22))
            bed_vol = min(base_vol * 0.5, 0.06)
            vol_expr = (
                f"volume='if(lt(t,{drop_t:.3f}),{intro_vol:.3f},"
                f"if(lt(t,{drop_t + 0.40:.3f}),{intro_vol:.3f}-{intro_vol - bed_vol:.3f}*(t-{drop_t:.3f})/0.40,"
                f"{bed_vol:.3f}))':eval=frame"
            )
        else:
            vol_expr = f"volume={base_vol:.3f}"
        filter_chains.append(
            f"[{in_idx}:a]aloop=loop=-1:size=2e+09,atrim=0:{total_dur_est:.3f},asetpts=PTS-STARTPTS,"
            f"{vol_expr},afade=t=in:st=0:d=0.45,afade=t=out:st={fade_out_st:.3f}:d=1.3[bgm]"
        )
        mix_labels.append("[bgm]")
        in_idx += 1

    for s_i, (s_path, s_time, s_vol) in enumerate(resolved_sfx):
        ffmpeg_cmd.extend(["-i", str(s_path)])
        delay_ms = max(0, int(round(s_time * 1000.0)))
        lbl = f"[sfx{s_i}]"
        filter_chains.append(
            f"[{in_idx}:a]aresample=44100,aformat=channel_layouts=stereo,volume={s_vol:.3f},"
            f"adelay={delay_ms}|{delay_ms}{lbl}"
        )
        mix_labels.append(lbl)
        in_idx += 1

    filter_chains.append(
        f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:dropout_transition=2:normalize=0,"
        f"alimiter=limit=0.95[aout]"
    )
    ffmpeg_cmd.extend([
        "-filter_complex", ";".join(filter_chains),
        "-map", "0:v:0", "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
        "-movflags", "+faststart",
        str(out_mp4),
    ])
    subprocess.run(ffmpeg_cmd, check=True)
    return out_mp4, round(ffprobe_duration(out_mp4), 2)


def run_prepare_preview(
    payload: dict[str, Any],
    *,
    tts_fn,
    qwen_image_fn,
    h3_image_fn=None,
    h3_image_batch_fn=None,
    ideogram_image_fn=None,
    ideogram_image_batch_fn=None,
) -> dict[str, Any]:
    db = SupabaseAdmin(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("REFERENCE_FLASH_KEY") or ""

    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])
    try:
        return _run_prepare_preview_inner(
            db, payload, gemini_key=gemini_key,
            tts_fn=tts_fn, qwen_image_fn=qwen_image_fn,
            h3_image_fn=h3_image_fn, h3_image_batch_fn=h3_image_batch_fn,
            ideogram_image_fn=ideogram_image_fn, ideogram_image_batch_fn=ideogram_image_batch_fn,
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


def _run_prepare_preview_inner(
    db: SupabaseAdmin,
    payload: dict[str, Any],
    *,
    gemini_key: str,
    tts_fn,
    qwen_image_fn,
    h3_image_fn=None,
    h3_image_batch_fn=None,
    ideogram_image_fn=None,
    ideogram_image_batch_fn=None,
) -> dict[str, Any]:
    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])
    brief = str(payload.get("brief") or "").strip()
    style_module = str(payload.get("styleModule") or "ugc_realista").strip()
    voice_id = str(payload.get("voiceId") or "latam_ugc_chica_mx").strip()
    aspect_ratio = str(payload.get("aspectRatio") or "9:16").strip()
    target_seconds = int(payload.get("targetSeconds") or 35)
    product_asset_path = payload.get("productAssetPath")
    custom_voice_path = payload.get("customVoicePath")
    char_ref_path = payload.get("characterRefImagePath") or None

    product_b64 = None
    if product_asset_path:
        try:
            product_b64 = base64.b64encode(db.download_storage("generation-references", product_asset_path)).decode("ascii")
        except Exception as err:
            print(f"[orchestrator] product download skipped: {err}", flush=True)

    hero_char_b64: str | None = payload.get("heroCharacterB64") or None
    if not hero_char_b64 and char_ref_path:
        for bucket_cand in ("generation-references", "studio-media"):
            try:
                hero_char_b64 = base64.b64encode(db.download_storage(bucket_cand, char_ref_path)).decode("ascii")
                break
            except Exception:
                continue

    # 1. Script generation (or use caller-provided reference-analyzed / custom scenes)
    if isinstance(payload.get("presetScenes"), list) and len(payload["presetScenes"]) >= 2:
        script = {
            "hookBanner": str(payload.get("hookBanner") or "").upper()[:42],
            "heroCharacterPrompt": str(payload.get("heroCharacterPrompt") or "").strip() or None,
            "scenes": payload["presetScenes"],
        }
    else:
        script = generate_ad_script(
            brief,
            style_module,
            target_seconds,
            gemini_key=gemini_key,
            native_audio=bool(payload.get("nativeAudio")),
        )
    scenes = script["scenes"]
    hero_char_prompt = str(payload.get("heroCharacterPrompt") or script.get("heroCharacterPrompt") or "").strip() or None

    # 2. Launch Batched Voice synthesis (L4) ONLY for non-nativeAudio scenes IN PARALLEL with Keyframe Images (H100)
    tts_indices = [
        i for i, sc in enumerate(scenes)
        if not bool(sc.get("nativeAudio") or sc.get("useNativeAudio"))
    ]
    tts_texts = [str(scenes[i].get("ttsText") or scenes[i].get("text") or "") for i in tts_indices]
    tts_speed = float(payload.get("voiceSpeed") or 1.08)
    tts_req: dict[str, Any] = {"texts": tts_texts, "language": "Spanish", "speed": max(0.85, min(1.25, tts_speed))}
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
        tts_pool = concurrent.futures.ThreadPoolExecutor(max_workers=1) if tts_indices else None
        tts_future = tts_pool.submit(tts_fn, tts_req) if (tts_pool is not None and tts_indices) else None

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

        # 2B. Continuous Same-Room S01 Anchor (Kalodata Native UGC/Yapping) vs Dynamic 1:1 Hero Sheet
        use_room_anchor = should_use_scene1_room_anchor(
            scenes,
            style_module=style_module,
            format_id=payload.get("adFormatId") or payload.get("formatId"),
            explicit_flag=payload.get("continuousRoomAnchor"),
        )
        if (
            not use_room_anchor
            and ideogram_image_fn is not None
            and not bool(payload.get("disableIdeogram46"))
            and should_generate_dynamic_hero_sheet(
                scenes,
                hero_char_prompt,
                existing_hero_b64=hero_char_b64,
                disable_auto=bool(payload.get("disableAutoHeroSheet")),
            )
        ):
            try:
                hero_res = ideogram_image_fn({
                    "prompt": f"{hero_char_prompt} Clean centered 1:1 square character design portrait on soft neutral backdrop, sharp details, strictly zero text overlays, zero watermarks.",
                    "aspectRatio": "1:1",
                    "highRes": False,
                    "isProduct": False,
                    "styleModule": style_module,
                    "seed": 77,
                    "spectralTracing": False,
                })
                if hero_res and hero_res.get("ok") and hero_res.get("image_jpeg_b64"):
                    hero_char_b64 = str(hero_res["image_jpeg_b64"])
                    hero_bytes = base64.b64decode(hero_char_b64)
                    char_ref_path = f"{user_id}/previews/{project_id}/hero_char.jpg"
                    try:
                        db.upload_storage("studio-media", char_ref_path, hero_bytes, "image/jpeg")
                    except Exception as up_err:
                        print(f"[orchestrator] dynamic hero sheet upload skipped: {up_err}", flush=True)
                    print(f"[orchestrator] dynamic hero sheet ready ({hero_res.get('elapsed_s')}s) -> {char_ref_path}", flush=True)
            except Exception as hero_err:
                print(f"[orchestrator] dynamic hero sheet skipped: {hero_err}", flush=True)

        def _scene_uses_char_sheet(sc: dict[str, Any]) -> bool:
            return bool(hero_char_b64) and scene_uses_hero_character(sc)

        for i, sc in enumerate(scenes):
            uses_char_sheet = _scene_uses_char_sheet(sc)
            if _has_smart_router:
                rt = resolve_image_route(
                    category=sc.get("sceneCategory"),
                    style_module=style_module,
                    is_product=bool(sc.get("isProduct")),
                    scene_role=str(sc.get("role") or "story"),
                    label_density=label_density if sc.get("isProduct") else "none",
                    has_face_reference=bool(sc.get("hasFaceReference") or uses_char_sheet),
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
            if _scene_uses_char_sheet(sc) and "reference" not in base_p.lower():
                base_p = f"Preserve the exact face, hair, clothing, and identity of the hero character from the reference sheet. {base_p}"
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
            nb_refs: list[str] = []
            if _scene_uses_char_sheet(sc) and hero_char_b64:
                nb_refs.append(hero_char_b64)
            if is_prod and product_b64:
                nb_refs.append(product_b64)
            if _has_smart_router and gemini_key:
                try:
                    nb_out = call_nano_banana(
                        full_prompt,
                        gemini_api_key=gemini_key,
                        aspect_ratio=aspect_ratio,
                        resolution=res_tier,
                        reference_images_b64=nb_refs or None,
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
                        ref_imgs: list[str] = []
                        if _scene_uses_char_sheet(sc) and hero_char_b64:
                            ref_imgs.append(hero_char_b64)
                        if is_prod and product_b64:
                            ref_imgs.append(product_b64)
                        if ref_imgs:
                            req["referenceImagesB64"] = ref_imgs
                            if len(ref_imgs) == 1:
                                req["referenceImageB64"] = ref_imgs[0]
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

        # Primary Web-UI Image Engine: Ideogram 4.6 Dev BF16 on H100 (~4.4s/img, ~$0.10 MXN/img, -92% vs Nano Banana!)
        # Handles ALL 10 validated categories (UGC, dense products + OCR, Podcast, Pixar/Clay/Crochet/LEGO/ZackD 3D, Static Ads).
        # When `use_room_anchor` is True (Kalodata Native UGC/Yapping), Scene 0 is rendered first and then passed
        # uncropped (`cropCharacterRef=False`) as reference into Scenes 1..N to lock face, outfit, car/room & daylight!
        use_ideogram_primary = ideogram_image_batch_fn is not None and not bool(payload.get("disableIdeogram46"))
        if use_ideogram_primary:
            scene0_anchor_b64: str | None = None

            def _build_ideo_req(idx: int, sc: dict[str, Any], *, room_anchor_b64: str | None = None) -> dict[str, Any]:
                is_prod = bool(sc.get("isProduct"))
                wants_hd = bool(sc.get("useHypermotion")) or bool(sc.get("isEndCard")) or (is_prod and (label_density == "dense" or use_room_anchor))
                ref_imgs: list[str] = []
                use_full_room = bool(room_anchor_b64 and idx > 0 and scene_uses_hero_character(sc))
                uses_char_ref = False
                if use_full_room:
                    ref_imgs.append(room_anchor_b64)
                else:
                    uses_char_ref = bool(_scene_uses_char_sheet(sc) and hero_char_b64)
                    if uses_char_ref:
                        ref_imgs.append(hero_char_b64)
                if is_prod and product_b64:
                    ref_imgs.append(product_b64)
                prompt_final = apply_organic_ugc_product_guard(
                    _prompt_with_ocr(sc),
                    is_product=is_prod,
                    native_yapping=use_room_anchor,
                )
                if use_full_room and "same exact" not in prompt_final.lower():
                    prompt_final = (
                        f"Same exact person, same clothing, same everyday room/car interior and natural daylight as the first reference image. {prompt_final}"
                    )
                req: dict[str, Any] = {
                    "prompt": prompt_final,
                    "aspectRatio": aspect_ratio,
                    "highRes": bool(wants_hd),
                    "isProduct": is_prod,
                    "cropCharacterRef": False if use_full_room else uses_char_ref,
                    "styleModule": style_module,
                    "seed": 100 + idx * 17,
                }
                if ref_imgs:
                    req["referenceImagesB64"] = ref_imgs
                return req

            try:
                if use_room_anchor and len(scenes) >= 2:
                    req0 = _build_ideo_req(0, scenes[0], room_anchor_b64=None)
                    out0 = ideogram_image_batch_fn([req0])
                    if out0 and out0[0] and out0[0].get("ok") and out0[0].get("image_jpeg_b64"):
                        scene0_anchor_b64 = str(out0[0]["image_jpeg_b64"])
                        img_bytes_by_idx[0] = base64.b64decode(scene0_anchor_b64)
                        scenes[0]["imageRoute"] = {
                            **(scenes[0].get("imageRoute") or {}),
                            "primary": "modal_ideogram46",
                            "resolution": "1088x1920" if req0["highRes"] else "768x1344",
                            "engine": out0[0].get("engine") or "ideogram_4_6_dev_bf16",
                            "roomAnchor": "source",
                        }
                    rest_reqs = [_build_ideo_req(i, scenes[i], room_anchor_b64=scene0_anchor_b64) for i in range(1, len(scenes))]
                    rest_out = ideogram_image_batch_fn(rest_reqs)
                    for offset, res in enumerate(rest_out or []):
                        idx = offset + 1
                        if res and res.get("ok") and res.get("image_jpeg_b64"):
                            raw_jpg = base64.b64decode(res["image_jpeg_b64"])
                            if bool(scenes[idx].get("flipHorizontal")):
                                raw_jpg = mirror_jpeg_bytes_horizontal(raw_jpg)
                            img_bytes_by_idx[idx] = raw_jpg
                            scenes[idx]["imageRoute"] = {
                                **(scenes[idx].get("imageRoute") or {}),
                                "primary": "modal_ideogram46",
                                "resolution": "1088x1920" if rest_reqs[offset]["highRes"] else "768x1344",
                                "engine": res.get("engine") or "ideogram_4_6_dev_bf16",
                                "roomAnchor": "anchored_s01" if scene0_anchor_b64 else "none",
                            }
                else:
                    ideo_reqs = [_build_ideo_req(idx, sc, room_anchor_b64=None) for idx, sc in enumerate(scenes)]
                    ideo_out = ideogram_image_batch_fn(ideo_reqs)
                    for idx, res in enumerate(ideo_out or []):
                        if res and res.get("ok") and res.get("image_jpeg_b64"):
                            raw_jpg = base64.b64decode(res["image_jpeg_b64"])
                            if bool(scenes[idx].get("flipHorizontal")):
                                raw_jpg = mirror_jpeg_bytes_horizontal(raw_jpg)
                            img_bytes_by_idx[idx] = raw_jpg
                            scenes[idx]["imageRoute"] = {
                                **(scenes[idx].get("imageRoute") or {}),
                                "primary": "modal_ideogram46",
                                "resolution": "1088x1920" if ideo_reqs[idx]["highRes"] else "768x1344",
                                "engine": res.get("engine") or "ideogram_4_6_dev_bf16",
                            }
            except Exception as ideo_err:
                print(f"[orchestrator] Ideogram 4.6 batch fallback to H3/NanoBanana: {ideo_err}", flush=True)

        missing_nb = [i for i in nb_indices if i not in img_bytes_by_idx]
        missing_h3 = [i for i in h3_indices if i not in img_bytes_by_idx]

        # Only run H3-Image / Nano Banana fallback for any scenes not already completed by Ideogram 4.6!
        if missing_nb or missing_h3:
            h3_indices = missing_h3
            with concurrent.futures.ThreadPoolExecutor(max_workers=5) as img_pool:
                futs = ([img_pool.submit(_run_h3_batch)] if missing_h3 else []) + [img_pool.submit(_run_nb, i) for i in missing_nb]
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

        # Collect parallel TTS result for non-nativeAudio scenes (skipping nativeAudio scenes!)
        tts_clips_by_idx: dict[int, dict[str, Any]] = {}
        if tts_future is not None:
            tts_res = tts_future.result()
            if tts_pool is not None:
                tts_pool.shutdown(wait=False)
            if not tts_res or not tts_res.get("ok") or not tts_res.get("clips"):
                raise RuntimeError(f"TTS_BATCH_FAILED:{(tts_res or {}).get('error')}")
            for sc_idx, clip in zip(tts_indices, tts_res["clips"]):
                tts_clips_by_idx[sc_idx] = clip

        wav_paths: list[Path] = []
        upload_tasks: list[tuple[str, bytes]] = []
        cursor = 0.0
        for idx, sc in enumerate(scenes):
            is_native = bool(sc.get("nativeAudio") or sc.get("useNativeAudio"))
            wpath = td_path / f"s{idx+1:02d}.wav"
            if is_native or idx not in tts_clips_by_idx:
                words_n = len(str(sc.get("text") or "").split())
                est_dur = float(sc.get("duration") or sc.get("durationSeconds") or max(3.0, min(5.17, words_n * 0.42 + 0.6)))
                subprocess.run(
                    [
                        "ffmpeg", "-y", "-v", "error",
                        "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono",
                        "-t", f"{est_dur:.3f}",
                        "-c:a", "pcm_s16le",
                        str(wpath),
                    ],
                    check=True,
                )
                wav_paths.append(wpath)
                scenes[idx]["audioPath"] = None
                scenes[idx]["nativeAudio"] = True
                scenes[idx]["start"] = round(cursor, 2)
                scenes[idx]["end"] = round(cursor + est_dur, 2)
                scenes[idx]["duration"] = round(est_dur, 2)
                cursor += est_dur
            else:
                clip = tts_clips_by_idx[idx]
                wav_bytes = base64.b64decode(clip["audio_wav_b64"])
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
        if upload_tasks:
            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as up_pool:
                list(up_pool.map(lambda t: db.upload_storage("studio-media", t[0], t[1], "audio/wav"), upload_tasks))

        # Concatenate combined preview MP3 for HTML5 timeline player (normalized sample rate so native+TTS concat cleanly)
        norm_wavs: list[Path] = []
        for idx_n, wp in enumerate(wav_paths):
            nw = td_path / f"norm_{idx_n+1:02d}.wav"
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(wp), "-ar", "24000", "-ac", "1", str(nw)], check=True)
            norm_wavs.append(nw)
        concat_list = td_path / "audio_concat.txt"
        concat_list.write_text("\n".join(f"file '{p}'" for p in norm_wavs) + "\n", encoding="utf-8")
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
            "characterRefImagePath": char_ref_path,
            "bgmFile": payload.get("bgmFile") or None,
            "bgmDropAfterScene": payload.get("bgmDropAfterScene"),
            "bgmVolume": payload.get("bgmVolume"),
            "sfxEvents": payload.get("sfxEvents") if isinstance(payload.get("sfxEvents"), list) else None,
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


def run_edit_still(
    payload: dict[str, Any],
    *,
    ideogram_edit_fn,
    h3_image_fn=None,
) -> dict[str, Any]:
    """Edit a single storyboard still in-place via Ideogram 4.6 Dev (smart snapback) and update Supabase."""
    db = SupabaseAdmin(os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
    project_id = str(payload["projectId"])
    user_id = str(payload["userId"])
    scene_id = str(payload["sceneId"])
    instruction = str(payload.get("instruction") or "").strip()
    if not instruction:
        raise ValueError("EDIT_INSTRUCTION_REQUIRED")

    proj = db.select_one("studio_projects", {"id": project_id, "user_id": user_id})
    if not proj:
        raise RuntimeError("STUDIO_NOT_FOUND")
    data = dict(proj.get("data") or {})
    preview = dict(data.get("storyboardPreview") or {})
    scenes = list(preview.get("scenes") or [])
    target_idx = next((i for i, sc in enumerate(scenes) if str(sc.get("id")) == scene_id), -1)
    if target_idx < 0:
        raise RuntimeError(f"SCENE_NOT_FOUND:{scene_id}")

    sc = dict(scenes[target_idx])
    src_path = sc.get("imagePath")
    if not src_path:
        raise RuntimeError("SCENE_IMAGE_PATH_MISSING")
    source_b64 = base64.b64encode(db.download_storage("studio-media", src_path)).decode("ascii")

    product_b64 = None
    product_asset_path = preview.get("productAssetPath") or data.get("productAssetPath")
    if product_asset_path and (sc.get("isProduct") or any(k in instruction.lower() for k in ("producto", "envase", "etiqueta", "frasco", "bolsa", "botella", "label", "product"))):
        try:
            product_b64 = base64.b64encode(db.download_storage("generation-references", product_asset_path)).decode("ascii")
        except Exception:
            product_b64 = None

    ocr_injection = str((preview.get("productLabelAnalysis") or {}).get("prompt_injection") or "")
    edit_req: dict[str, Any] = {
        "instruction": instruction,
        "sourceImageB64": source_b64,
        "aspectRatio": str(preview.get("aspectRatio") or "9:16"),
        "styleModule": str(preview.get("styleModule") or "ugc_realista"),
        "isProduct": bool(sc.get("isProduct")),
        "highRes": bool(payload.get("highRes")) if payload.get("highRes") is not None else bool(sc.get("isProduct") or sc.get("isEndCard") or sc.get("useHypermotion")),
        "seed": int(payload.get("seed") or (700 + int(sc.get("regenCount") or 0) * 53)),
    }
    if payload.get("snapback") is not None:
        edit_req["snapback"] = bool(payload["snapback"])
    if product_b64:
        edit_req["productImageB64"] = product_b64
        if ocr_injection:
            edit_req["ocrPromptInjection"] = ocr_injection

    res = ideogram_edit_fn(edit_req)
    if not res or not res.get("ok") or not res.get("image_jpeg_b64"):
        raise RuntimeError(f"IDEOGRAM_EDIT_FAILED:{(res or {}).get('error', 'empty_image')}")

    img_bytes = base64.b64decode(res["image_jpeg_b64"])
    edit_ver = int(sc.get("editVersion") or 0) + 1
    new_path = f"{user_id}/previews/{project_id}/{scene_id}_e{edit_ver}.jpg"
    db.upload_storage("studio-media", new_path, img_bytes, "image/jpeg")
    new_url = db.create_signed_url("studio-media", new_path, 7200)

    sc["imagePath"] = new_path
    sc["imageUrl"] = new_url
    sc["editVersion"] = edit_ver
    sc["editing"] = False
    sc["lastEditInstruction"] = instruction
    sc["lastEditEngine"] = res.get("engine") or "ideogram_4_6_dev_bf16"
    scenes[target_idx] = sc
    preview["scenes"] = scenes
    data["storyboardPreview"] = preview
    db.update(
        "studio_projects",
        {"id": project_id, "user_id": user_id},
        {"data": data, "revision": int(proj.get("revision") or 1) + 1},
    )
    return {
        "ok": True,
        "projectId": project_id,
        "sceneId": scene_id,
        "imagePath": new_path,
        "imageUrl": new_url,
        "editVersion": edit_ver,
        "elapsed_s": res.get("elapsed_s"),
    }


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
    ideogram_image_batch_fn=None,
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
            clip_results: dict[int, Path] = {}
            providers_used: dict[int, str] = {}
            clip_timings: dict[int, dict[str, Any]] = {}

            # Route `useHypermotion: True` scenes through CPU 2x supersampled FFmpeg ($0 GPU, razor-sharp product labels!)
            hypermotion_indices = [idx for idx, sc in enumerate(scenes) if bool(sc.get("useHypermotion"))]
            hypermotion_set = set(hypermotion_indices)

            # Group non-hypermotion GPU scenes into independent chains so "cut" scenes run in parallel
            # while "continue" scenes chain cleanly off the previous clip's last frame.
            chains: list[list[int]] = []
            for idx, sc in enumerate(scenes):
                if idx in hypermotion_set:
                    continue
                prev_was_hm = (idx - 1) in hypermotion_set
                if not chains or idx == 0 or prev_was_hm or sc.get("transition") != "continue":
                    chains.append([idx])
                else:
                    chains[-1].append(idx)

            # Longest-Processing-Time-First (LPT) scheduling using Smart 720p v3 resolution weights:
            # run heavy 720p (product/wide/full-body/mirror/podcast/nativeAudio) chains FIRST!
            chains.sort(
                key=lambda ch: (sum(3 if resolve_smart_render_resolution(scenes[i]) == "720p" else 1 for i in ch), len(ch)),
                reverse=True,
            )

            # Pre-download all per-scene WAVs (skipping nativeAudio scenes!) in parallel while GPUs boot & render
            wav_paths_by_idx: dict[int, Path | None] = {}

            def _dl_wav(idx: int) -> tuple[int, Path | None]:
                sc = scenes[idx]
                if bool(sc.get("nativeAudio") or sc.get("useNativeAudio")) or not sc.get("audioPath"):
                    return idx, None
                wpath = td_path / f"voice_{idx+1:02d}.wav"
                wpath.write_bytes(db.download_storage("studio-media", sc["audioPath"]))
                return idx, wpath

            wav_pool = concurrent.futures.ThreadPoolExecutor(max_workers=8)
            wav_futures = [wav_pool.submit(_dl_wav, idx) for idx in range(len(scenes))]

            # Render CPU Hypermotion clips concurrently on CPU ($0 GPU!)
            hm_futures: list[concurrent.futures.Future] = []
            if hypermotion_indices:
                def _run_hypermotion(idx: int) -> tuple[int, Path, float]:
                    sc = scenes[idx]
                    t0_hm = time.perf_counter()
                    ref_jpg = td_path / f"hm_ref_{idx+1:02d}.jpg"
                    ref_jpg.write_bytes(db.download_storage("studio-media", sc["imagePath"]))
                    out_mp4 = td_path / f"clip_{idx+1:02d}.mp4"
                    render_hypermotion_clip(
                        ref_jpg,
                        out_mp4,
                        duration_s=float(sc.get("duration") or sc.get("durationSeconds") or 3.5),
                        aspect_ratio=aspect_ratio,
                        motion_style=str(sc.get("hypermotionStyle") or sc.get("motionStyle") or "zoom_in"),
                    )
                    return idx, out_mp4, round(time.perf_counter() - t0_hm, 2)

                hm_futures = [wav_pool.submit(_run_hypermotion, idx) for idx in hypermotion_indices]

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
                hook_img_batch_fn = ideogram_image_batch_fn or h3_image_batch_fn
                if custom_prompt_hooks and hook_img_batch_fn is not None:
                    try:
                        img_reqs = [
                            {
                                "prompt": hk["imagePrompt"],
                                "aspectRatio": aspect_ratio,
                                "highRes": False,
                                "styleModule": str(preview.get("styleModule") or "ugc_realista"),
                                "seed": 900 + k * 37,
                            }
                            for k, hk in custom_prompt_hooks
                        ]
                        img_outs = hook_img_batch_fn(img_reqs)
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
                # Precompute resolution + duration specs to pick 1x H100 for ~30s ads and 2x H100 for heavy/60s ads
                def _scene_req_dur(sc_item: dict[str, Any]) -> float:
                    is_nat = bool(sc_item.get("nativeAudio") or sc_item.get("useNativeAudio"))
                    return (
                        min(5.17, max(2.33, float(sc_item.get("duration") or 4.46)))
                        if is_nat
                        else min(4.46, max(1.62, float(sc_item.get("duration") or 2.33)))
                    )

                all_clip_specs: list[tuple[str, float]] = [
                    (resolve_smart_render_resolution(scenes[i]), _scene_req_dur(scenes[i]))
                    for i in cut_indices
                ] + [
                    (resolve_smart_render_resolution(hk), min(4.46, max(1.62, float(hk.get("duration") or 2.33))))
                    for hk in extra_hooks
                ]
                num_buckets = choose_h100_bucket_count(all_clip_specs)
                buckets: list[list[dict[str, Any]]] = [[] for _ in range(num_buckets)]
                bucket_loads = [0.0] * num_buckets
                # Greedy LPT bin-packing weighted by empirical H100 GPU seconds (resolution x duration)
                sorted_cuts = sorted(
                    cut_indices,
                    key=lambda i: estimate_h3_clip_gpu_seconds(
                        resolve_smart_render_resolution(scenes[i]),
                        _scene_req_dur(scenes[i]),
                    ),
                    reverse=True,
                )
                for idx in sorted_cuts:
                    sc = scenes[idx]
                    res_str = resolve_smart_render_resolution(sc)
                    is_native_sc = bool(sc.get("nativeAudio") or sc.get("useNativeAudio"))
                    req_dur = _scene_req_dur(sc)
                    w_cost = estimate_h3_clip_gpu_seconds(res_str, req_dur)
                    b_i = min(range(num_buckets), key=lambda b: bucket_loads[b])
                    buckets[b_i].append({
                        "sceneIndex": idx,
                        "resolution": res_str,
                        "job": {
                            "id": f"{production_id[:8]}_s{idx+1:02d}",
                            "prompt": sc.get("motionPrompt") or "Slow smooth steady 24fps motion, zero flicker, no lipsync, no text.",
                            "resolution": res_str,
                            "aspectRatio": aspect_ratio,
                            "durationSeconds": req_dur,
                            "nativeAudio": is_native_sc,
                            "seed": 500 + idx * 31,
                            "referenceImageB64": img_b64_map[idx],
                        },
                    })
                    bucket_loads[b_i] += w_cost

                # Piggyback all extra Hook Multiplier clips onto the EXACT SAME warm H100 buckets ($0 extra cold start!)
                for k, hk in enumerate(extra_hooks):
                    hk_idx = 1000 + k
                    res_hk = resolve_smart_render_resolution(hk)
                    hk_dur = min(4.46, max(1.62, float(hk.get("duration") or 2.33)))
                    w_hk = estimate_h3_clip_gpu_seconds(res_hk, hk_dur)
                    b_i = min(range(num_buckets), key=lambda b: bucket_loads[b])
                    buckets[b_i].append({
                        "sceneIndex": hk_idx,
                        "resolution": res_hk,
                        "job": {
                            "id": f"{production_id[:8]}_hk{k+2:02d}",
                            "prompt": hk["motionPrompt"],
                            "resolution": res_hk,
                            "aspectRatio": aspect_ratio,
                            "durationSeconds": hk_dur,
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
                        smart_res = resolve_smart_render_resolution(sc)
                        is_native_sc = bool(sc.get("nativeAudio") or sc.get("useNativeAudio"))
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
                            resolution=smart_res,
                            uses_native_audio=is_native_sc,
                            scene_type=str(sc.get("sceneType") or sc.get("sceneCategory") or ""),
                            image_prompt=str(sc.get("imagePrompt") or ""),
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

            for fut_hm in hm_futures:
                idx_hm, cpath_hm, dur_hm = fut_hm.result()
                clip_results[idx_hm] = cpath_hm
                providers_used[idx_hm] = "cpu_hypermotion_ffmpeg"
                clip_timings[idx_hm] = {"renderSeconds": dur_hm, "quant": "cpu_2x_supersample"}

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
                {
                    "wav_path": wav_paths_by_idx.get(idx),
                    "clip_path": clip_results[idx],
                    "text": sc.get("text") or "",
                    "useNativeAudio": bool(sc.get("nativeAudio") or sc.get("useNativeAudio")),
                    "nativeAudio": bool(sc.get("nativeAudio") or sc.get("useNativeAudio")),
                    "zoomOutTransition": bool(sc.get("zoomOutTransition")),
                    "isEndCard": bool(sc.get("isEndCard")),
                    "sfx": sc.get("sfx"),
                    "sfxOffset": sc.get("sfxOffset"),
                    "sfxVolume": sc.get("sfxVolume"),
                    "colorLook": sc.get("colorLook"),
                    "nativeOverlay": sc.get("nativeOverlay"),
                    "nativeOverlays": sc.get("nativeOverlays"),
                }
                for idx, sc in enumerate(scenes)
            ]

            editing_style_id = payload.get("editingStyleId") or preview.get("editingStyleId")
            editing_profile = payload.get("editingProfile") or preview.get("editingProfile")
            bgm_file_name = payload.get("bgmFile") if payload.get("bgmFile") is not None else preview.get("bgmFile")
            bgm_drop_after_scene = (
                payload.get("bgmDropAfterScene")
                if payload.get("bgmDropAfterScene") is not None
                else preview.get("bgmDropAfterScene")
            )
            bgm_volume = payload.get("bgmVolume") if payload.get("bgmVolume") is not None else preview.get("bgmVolume")
            sfx_events = payload.get("sfxEvents") if isinstance(payload.get("sfxEvents"), list) else preview.get("sfxEvents")

            podcast_letterbox_45 = bool(
                payload.get("podcastLetterbox45")
                if payload.get("podcastLetterbox45") is not None
                else preview.get("podcastLetterbox45")
            )

            # Single-pass assembly + Copy-Concat Hook Multiplier (renders shared body ONCE, -c:v copy for H1..HK!)
            use_fast_hook_splice = bool(extra_hooks) and len(scenes_media) >= 2 and not podcast_letterbox_45
            body_shared_mp4: Path | None = None
            body_seg_durs: list[float] = []
            if use_fast_hook_splice:
                try:
                    body_dir = td_path / "shared_body"
                    body_shared_mp4, _body_dur = assemble_final_ad_mp4(
                        body_dir,
                        scenes_media[1:],
                        hook_banner="",
                        aspect_ratio=aspect_ratio,
                        editing_style_id=editing_style_id,
                        editing_profile=editing_profile,
                        bgm_file_name="none",
                        podcast_letterbox_45=False,
                        output_name="body_shared.mp4",
                        include_scene_sfx=False,
                    )
                    # Estimate per-body-scene durations for exact SFX / BGM drop alignment
                    for bi, bsm in enumerate(scenes_media[1:], 1):
                        aw = body_dir / f"a_{bi:02d}.wav"
                        if aw.exists():
                            body_seg_durs.append(max(0.5, ffprobe_duration(aw)))
                        else:
                            body_seg_durs.append(max(0.5, ffprobe_duration(Path(bsm["clip_path"]))))
                except Exception as body_err:
                    print(f"[orchestrator] shared body fast-splice fallback to single-pass: {body_err}", flush=True)
                    use_fast_hook_splice = False
                    body_shared_mp4 = None

            if use_fast_hook_splice and body_shared_mp4 is not None:
                h1_dir = td_path / "hook_h1"
                h1_clip_mp4, h1_dur = assemble_final_ad_mp4(
                    h1_dir,
                    [scenes_media[0]],
                    hook_banner=hook_banner,
                    aspect_ratio=aspect_ratio,
                    editing_style_id=editing_style_id,
                    editing_profile=editing_profile,
                    bgm_file_name="none",
                    podcast_letterbox_45=False,
                    output_name="hook_h1.mp4",
                    include_scene_sfx=False,
                )
                final_mp4, total_dur = splice_hook_with_body_copy(
                    td_path / "final_h1",
                    hook_mp4=h1_clip_mp4,
                    body_mp4=body_shared_mp4,
                    full_scenes_media=scenes_media,
                    hook_dur=h1_dur,
                    body_seg_durs=body_seg_durs,
                    editing_style_id=editing_style_id,
                    editing_profile=editing_profile,
                    bgm_file_name=bgm_file_name,
                    bgm_drop_after_scene=bgm_drop_after_scene,
                    bgm_volume=bgm_volume,
                    sfx_events=sfx_events,
                    output_name="final.mp4",
                )
            else:
                final_mp4, total_dur = assemble_final_ad_mp4(
                    td_path,
                    scenes_media,
                    hook_banner=hook_banner,
                    aspect_ratio=aspect_ratio,
                    editing_style_id=editing_style_id,
                    editing_profile=editing_profile,
                    bgm_file_name=bgm_file_name,
                    bgm_drop_after_scene=bgm_drop_after_scene,
                    bgm_volume=bgm_volume,
                    sfx_events=sfx_events,
                    podcast_letterbox_45=podcast_letterbox_45,
                )
            result_path = f"{user_id}/renders/{production_id}.mp4"
            db.upload_storage("studio-media", result_path, final_mp4.read_bytes(), "video/mp4")

            # Assemble all Hook Multiplier variants (reusing shared body_shared.mp4 with -c:v copy — ~0.9s/hook!)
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
                    hook_scene = {"wav_path": hk_wav, "clip_path": hk_clip, "text": hk["text"]}
                    var_media = [hook_scene] + scenes_media[1:]
                    if use_fast_hook_splice and body_shared_mp4 is not None:
                        hk_only_mp4, hk_only_dur = assemble_final_ad_mp4(
                            var_dir / "hook_only",
                            [hook_scene],
                            hook_banner=hk["hookBanner"],
                            aspect_ratio=aspect_ratio,
                            editing_style_id=editing_style_id,
                            editing_profile=editing_profile,
                            bgm_file_name="none",
                            podcast_letterbox_45=False,
                            output_name=f"hook_h{k+2}.mp4",
                            include_scene_sfx=False,
                        )
                        var_mp4, var_dur = splice_hook_with_body_copy(
                            var_dir,
                            hook_mp4=hk_only_mp4,
                            body_mp4=body_shared_mp4,
                            full_scenes_media=var_media,
                            hook_dur=hk_only_dur,
                            body_seg_durs=body_seg_durs,
                            editing_style_id=editing_style_id,
                            editing_profile=editing_profile,
                            bgm_file_name=bgm_file_name,
                            bgm_drop_after_scene=bgm_drop_after_scene,
                            bgm_volume=bgm_volume,
                            sfx_events=sfx_events,
                            output_name="final.mp4",
                        )
                    else:
                        var_mp4, var_dur = assemble_final_ad_mp4(
                            var_dir,
                            var_media,
                            hook_banner=hk["hookBanner"],
                            aspect_ratio=aspect_ratio,
                            editing_style_id=editing_style_id,
                            editing_profile=editing_profile,
                            bgm_file_name=bgm_file_name,
                            bgm_drop_after_scene=bgm_drop_after_scene,
                            bgm_volume=bgm_volume,
                            sfx_events=sfx_events,
                            podcast_letterbox_45=podcast_letterbox_45,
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
