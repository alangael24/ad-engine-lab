#!/usr/bin/env python3
"""CreativeRush Serverless TTS Worker — Qwen3-TTS (Apache 2.0) on Modal L4 / local GPU.

Supports:
  1. Curated LATAM Spanish Voice Library (12+ brand-safe voices mapped to reference WAVs in R2/Volume)
  2. Zero-shot Custom Voice Cloning from a 3–15s clean reference clip (~$0.002 MXN per clone, $0.02–$0.04 MXN per ad)
  3. Expressive style instructions (direct-response hook, warm UGC TikTok, authoritative doctor, Pixar narrator)
  4. Consent guard: custom voice cloning requires explicit `voice_consent_confirmed: true`.
"""
import base64
import hashlib
import io
import os
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

DEFAULT_MODEL_ID = "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
FAST_MODEL_ID = "Qwen/Qwen3-TTS-12Hz-0.6B-Base"

# Curated CreativeRush LATAM Voice Library (reference 10-14s clean WAVs stored in /models/voices/latam/)
LATAM_VOICE_LIBRARY: Dict[str, Dict[str, str]] = {
    "latam_ugc_chica_mx": {
        "label": "Sofía — UGC Comercial Natural (MX)",
        "accent": "es-MX",
        "tone": "Natural, cercana, comercial ágil de TikTok",
        "ref_file": "latam_ugc_chica_mx.wav",
        "ref_text": "Si estabas pensando en comprar el disco menstrual de Bea, ahora es el mejor momento. Este es el nuevo kit de Bea All in One. Literal tiene todo lo que necesitas para un periodo sin fugas y super cómodo estés donde estés.",
    },
    "latam_vendedor_dr_mx": {
        "label": "Dra. Valeria — Respuesta Directa Energética (MX)",
        "accent": "es-MX",
        "tone": "Directa, segura, gancho comercial claro",
        "ref_file": "latam_vendedor_dr_mx.wav",
        "ref_text": "Soy ginecóloga y siempre me llegan decenas de preguntas sobre el disco menstrual. Y sí, vale la pena completamente. Es una alternativa mucho más suave, cómoda y fácil de usar.",
    },
    "latam_narrador_pixar": {
        "label": "Valeria — Narradora Storytelling / 3D",
        "accent": "es-419",
        "tone": "Íntima, emotiva, ritmo de historia",
        "ref_file": "latam_narrador_pixar.wav",
        "ref_text": "Les voy a confesar algo. Antes mis días de menstruación me resultaban insoportables. Sentía que solo estaba limpia y cómoda justo después de bañarme, y luego volvía esa sensación de incomodidad.",
    },
    "latam_ugc_juvenil_mx": {
        "label": "Camila — UGC Juvenil Fresca (MX)",
        "accent": "es-MX",
        "tone": "Alegre, juvenil, reseña orgánica",
        "ref_file": "latam_ugc_juvenil_mx.wav",
        "ref_text": "¿Estás lista para transformar tu periodo? Llevaba mucho tiempo buscando alternativas que me ayudaran a estar más cómoda durante mis días. Así fue como encontré Bea. Me encanta que su kit venga súper completo.",
    },
    "latam_explicadora_pro": {
        "label": "Daniela — Explicadora Rápida (MX)",
        "accent": "es-MX",
        "tone": "Rápida, persuasiva, beneficios claros",
        "ref_file": "latam_explicadora_pro.wav",
        "ref_text": "El disco Loop se ha convertido en el más vendido y con justa razón. Es tan suave y flexible que se dobla más chiquito que un tampón, no se siente nada y es súper fácil de insertar, pero también es suficientemente firme como para recolectar todo este flujo, evitar fugas y brindarte protección por hasta doce horas.",
    },
    "latam_especialista_mx": {
        "label": "Dra. Elena — Especialista con Autoridad (MX)",
        "accent": "es-MX",
        "tone": "Clara, estructurada, confiable",
        "ref_file": "latam_especialista_mx.wav",
        "ref_text": "Si no conoces el disco menstrual, estas son tres razones para probarlo. Número uno: adiós irritación, salpullidos y comezón. El disco recolecta tu periodo desde adentro, así que ya no va a ser necesario tener toallas que parecen pañal. Número dos: se vacía solo al ir al baño.",
    },
    # Legacy aliases mapped to verified clean WAVs so existing references never fail
    "latam_doctor_serio": {
        "label": "Dra. Elena — Especialista con Autoridad (Neutro)",
        "accent": "es-419",
        "tone": "Seria, confiable, clara y pausada",
        "ref_file": "latam_especialista_mx.wav",
        "ref_text": "Si no conoces el disco menstrual, estas son tres razones para probarlo. Número uno: adiós irritación, salpullidos y comezón. El disco recolecta tu periodo desde adentro, así que ya no va a ser necesario tener toallas que parecen pañal. Número dos: se vacía solo al ir al baño.",
    },
    "latam_fitness_grave": {
        "label": "Daniela — Comercial Energética (MX)",
        "accent": "es-MX",
        "tone": "Firme, segura, energía comercial",
        "ref_file": "latam_explicadora_pro.wav",
        "ref_text": "El disco Loop se ha convertido en el más vendido y con justa razón. Es tan suave y flexible que se dobla más chiquito que un tampón, no se siente nada y es súper fácil de insertar, pero también es suficientemente firme como para recolectar todo este flujo, evitar fugas y brindarte protección por hasta doce horas.",
    },
    "latam_ugc_chico_co": {
        "label": "Sofía — Creadora UGC Casual (MX)",
        "accent": "es-MX",
        "tone": "Relajada, auténtica, conversacional",
        "ref_file": "latam_ugc_chica_mx.wav",
        "ref_text": "Si estabas pensando en comprar el disco menstrual de Bea, ahora es el mejor momento. Este es el nuevo kit de Bea All in One. Literal tiene todo lo que necesitas para un periodo sin fugas y super cómodo estés donde estés.",
    },
}

PLAN_CLONE_LIMITS: Dict[str, int] = {
    "prueba": 0,
    "pack3": 1,      # Optional $49 MXN add-on unlocks 1 custom voice clone
    "growth": 1,     # 1 custom voice clone included
    "agencia": 10,   # Up to 10 custom voice clones included
}


def validate_tts_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Validate incoming single or batched TTS / voice-clone request cleanly before GPU execution."""
    raw_texts = payload.get("texts")
    is_batch = isinstance(raw_texts, list)
    if is_batch:
        texts = [str(t or "").strip() for t in raw_texts]
        if not texts or any(not t for t in texts):
            raise ValueError("TTS_TEXT_REQUIRED")
        if len(texts) > 32:
            raise ValueError("TTS_BATCH_TOO_LARGE")
        if any(len(t) > 1000 for t in texts) or sum(len(t) for t in texts) > 10000:
            raise ValueError("TTS_TEXT_TOO_LONG")
        text = texts[0]
    else:
        text = str(payload.get("text") or "").strip()
        if not text:
            raise ValueError("TTS_TEXT_REQUIRED")
        if len(text) > 2000:
            raise ValueError("TTS_TEXT_TOO_LONG")
        texts = [text]

    mode = str(payload.get("mode") or "library").strip().lower()
    if mode not in ("library", "clone"):
        raise ValueError("TTS_INVALID_MODE")

    language = str(payload.get("language") or "Spanish").strip()
    voice_id = str(payload.get("voice_id") or "latam_ugc_chica_mx").strip()
    ref_audio_url = str(payload.get("ref_audio_url") or "").strip()
    ref_audio_b64 = str(payload.get("ref_audio_b64") or "").strip()
    ref_text = str(payload.get("ref_text") or "").strip()
    consent_confirmed = bool(payload.get("voice_consent_confirmed", False))

    if mode == "library":
        if voice_id not in LATAM_VOICE_LIBRARY:
            raise ValueError(f"TTS_UNKNOWN_VOICE_ID:{voice_id}")
    else:
        if not consent_confirmed:
            raise ValueError("TTS_VOICE_CONSENT_REQUIRED")
        if not ref_audio_url and not ref_audio_b64:
            raise ValueError("TTS_REF_AUDIO_REQUIRED")

    speed = float(payload.get("speed") or 1.0)
    speed = max(0.75, min(1.35, speed))

    return {
        "text": text,
        "texts": texts,
        "is_batch": is_batch,
        "mode": mode,
        "language": language,
        "voice_id": voice_id,
        "ref_audio_url": ref_audio_url,
        "ref_audio_b64": ref_audio_b64,
        "ref_text": ref_text,
        "consent_confirmed": consent_confirmed,
        "speed": speed,
        "output_format": str(payload.get("output_format") or "wav").lower(),
    }


def _download_or_decode_ref(ref_audio_url: str, ref_audio_b64: str, cache_dir: Path) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    if ref_audio_b64:
        raw = base64.b64decode(ref_audio_b64)
        digest = hashlib.sha256(raw).hexdigest()[:16]
        dst = cache_dir / f"clone_{digest}.wav"
        if not dst.exists():
            dst.write_bytes(raw)
        return dst
    digest = hashlib.sha256(ref_audio_url.encode("utf-8")).hexdigest()[:16]
    dst = cache_dir / f"clone_{digest}.wav"
    if not dst.exists():
        req = urllib.request.Request(ref_audio_url, headers={"User-Agent": "CreativeRush-TTS/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            dst.write_bytes(resp.read())
    return dst


class Qwen3TTSRunner:
    """Warm GPU runner for Qwen3-TTS (zero-shot voice cloning + LATAM voice library)."""

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL_ID,
        voices_dir: str = "/models/voices/latam",
        cache_dir: str = "/tmp/qwen3_tts_refs",
    ):
        self.model_id = model_id
        self.voices_dir = Path(voices_dir)
        self.cache_dir = Path(cache_dir)
        self.model = None
        self._prompt_cache: Dict[str, Any] = {}

    def start(self) -> None:
        import torch
        from qwen_tts import Qwen3TTSModel

        dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
        device_map = "cuda:0" if torch.cuda.is_available() else "cpu"
        attn_impl = "flash_attention_2" if os.environ.get("QWEN_TTS_FLASH_ATTN") == "1" else "sdpa"
        self.model = Qwen3TTSModel.from_pretrained(
            self.model_id,
            device_map=device_map,
            dtype=dtype,
            attn_implementation=attn_impl,
        )

    def _get_voice_clone_prompt(self, ref_path: Path, ref_text: str):
        cache_key = f"{ref_path}:{hashlib.md5(ref_text.encode('utf-8')).hexdigest()}"
        if cache_key not in self._prompt_cache:
            x_vector_only = not bool(ref_text.strip())
            self._prompt_cache[cache_key] = self.model.create_voice_clone_prompt(
                ref_audio=str(ref_path),
                ref_text=ref_text if ref_text.strip() else None,
                x_vector_only_mode=x_vector_only,
            )
        return self._prompt_cache[cache_key]

    def synthesize(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        import soundfile as sf

        req = validate_tts_payload(payload)
        if self.model is None:
            self.start()

        t0 = time.perf_counter()
        if req["mode"] == "library":
            entry = LATAM_VOICE_LIBRARY[req["voice_id"]]
            ref_path = self.voices_dir / entry["ref_file"]
            if not ref_path.exists():
                raise FileNotFoundError(f"VOICE_REF_MISSING:{ref_path}")
            ref_text = entry["ref_text"]
        else:
            ref_path = _download_or_decode_ref(req["ref_audio_url"], req["ref_audio_b64"], self.cache_dir)
            ref_text = req["ref_text"]

        voice_prompt = self._get_voice_clone_prompt(ref_path, ref_text)
        texts = req["texts"]
        all_wavs = []
        sr = 24000
        chunk_size = 8

        for i in range(0, len(texts), chunk_size):
            chunk = texts[i : i + chunk_size]
            max_chars = max(len(t) for t in chunk)
            # 12Hz codec = 12 tokens/sec; cap generation at ~2.5x expected duration so EOS can never run away
            max_tokens = min(480, max(96, int(max_chars * 2.5)))
            if len(chunk) == 1:
                wavs, sr = self.model.generate_voice_clone(
                    text=chunk[0],
                    language=req["language"],
                    voice_clone_prompt=voice_prompt,
                    max_new_tokens=max_tokens,
                )
            else:
                batch_prompt = (
                    list(voice_prompt) * len(chunk)
                    if isinstance(voice_prompt, (list, tuple)) and len(voice_prompt) == 1
                    else voice_prompt
                )
                wavs, sr = self.model.generate_voice_clone(
                    text=chunk,
                    language=[req["language"]] * len(chunk),
                    voice_clone_prompt=batch_prompt,
                    max_new_tokens=max_tokens,
                )
            all_wavs.extend(wavs)

        elapsed_s = round(time.perf_counter() - t0, 3)

        if req["is_batch"]:
            clips = []
            total_audio_s = 0.0
            for idx, w in enumerate(all_wavs):
                buf = io.BytesIO()
                sf.write(buf, w, sr, format="WAV", subtype="PCM_16")
                dur_s = round(len(w) / float(sr), 3)
                total_audio_s += dur_s
                clips.append({
                    "index": idx,
                    "duration_s": dur_s,
                    "audio_wav_b64": base64.b64encode(buf.getvalue()).decode("ascii"),
                })
            return {
                "ok": True,
                "engine": "qwen3_tts",
                "model_id": self.model_id,
                "mode": req["mode"],
                "batched": True,
                "count": len(clips),
                "voice_id": req["voice_id"] if req["mode"] == "library" else "custom_clone",
                "sample_rate": int(sr),
                "total_audio_s": round(total_audio_s, 3),
                "elapsed_s": elapsed_s,
                "clips": clips,
            }

        buf = io.BytesIO()
        sf.write(buf, all_wavs[0], sr, format="WAV", subtype="PCM_16")
        wav_bytes = buf.getvalue()
        duration_s = round(len(all_wavs[0]) / float(sr), 3)

        return {
            "ok": True,
            "engine": "qwen3_tts",
            "model_id": self.model_id,
            "mode": req["mode"],
            "batched": False,
            "voice_id": req["voice_id"] if req["mode"] == "library" else "custom_clone",
            "sample_rate": int(sr),
            "duration_s": duration_s,
            "elapsed_s": elapsed_s,
            "audio_wav_b64": base64.b64encode(wav_bytes).decode("ascii"),
        }

    def close(self) -> None:
        self._prompt_cache.clear()
        self.model = None
