/**
 * CreativeRush TTS Gateway (Modal Qwen3-TTS primary -> MiniMax speech-2.8-hd fallback).
 * Resolves voices canonically through `voice-library.js`, caps preview text length
 * (`<= 220` chars) for cheap/fast previews, and enforces explicit consent for zero-shot
 * custom voice cloning (`voice_consent_confirmed: true`).
 */
import { json } from './backend.js';
import { apiError, authContext, readJson } from './generations.js';
import {
  DEFAULT_VOICE_ID,
  VOICE_LIBRARY,
  canonicalizeVoiceId,
  clampVoiceSpeed,
  getVoiceById,
  getVoiceLibraryFilters,
  resolveVoiceForProject,
} from './voice-library.js';

export const LATAM_VOICES = VOICE_LIBRARY;
export const MAX_TTS_TEXT_CHARS = 2000;
export const MAX_PREVIEW_TEXT_CHARS = 220;

const PREVIEW_RATE_WINDOW_MS = 60_000;
const PREVIEW_RATE_MAX_REQUESTS = 20;
const previewRateBuckets = new Map();

export function capPreviewText(text, maxChars = MAX_PREVIEW_TEXT_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const hard = clean.slice(0, maxChars);
  const lastSpace = hard.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? hard.slice(0, lastSpace) : hard;
  return cut.replace(/[\s,;:-]+$/, '').trim();
}

export function checkPreviewRateLimit(key, now = Date.now()) {
  const bucketKey = String(key || 'anonymous');
  const recent = (previewRateBuckets.get(bucketKey) || []).filter((ts) => now - ts < PREVIEW_RATE_WINDOW_MS);
  if (recent.length >= PREVIEW_RATE_MAX_REQUESTS) {
    previewRateBuckets.set(bucketKey, recent);
    throw Object.assign(new Error('TTS_RATE_LIMITED'), { code: 'TTS_RATE_LIMITED', status: 429 });
  }
  recent.push(now);
  previewRateBuckets.set(bucketKey, recent);
  if (previewRateBuckets.size > 500) {
    for (const [k, list] of previewRateBuckets) {
      if (!list.length || now - list[list.length - 1] >= PREVIEW_RATE_WINDOW_MS) {
        previewRateBuckets.delete(k);
      }
    }
  }
}

export function resetPreviewRateLimit() {
  previewRateBuckets.clear();
}

export function validateTtsRequest(body, { preview = false, libraryOnly = false, maxChars } = {}) {
  const requestedMode = String(body?.mode || 'library').trim().toLowerCase();
  if (requestedMode !== 'library' && requestedMode !== 'clone') {
    throw Object.assign(new Error('TTS_INVALID_MODE'), { code: 'TTS_INVALID_MODE', status: 400 });
  }
  if (libraryOnly && requestedMode === 'clone') {
    throw Object.assign(new Error('TTS_CLONE_NOT_ALLOWED'), { code: 'TTS_CLONE_NOT_ALLOWED', status: 400 });
  }
  const mode = requestedMode === 'clone' ? 'clone' : 'library';

  const rawVoiceId = String(body?.voiceId ?? body?.voice_id ?? '').trim();
  let canonicalVoice = null;
  if (mode === 'library') {
    const candidateId = rawVoiceId || DEFAULT_VOICE_ID;
    const canonicalId = canonicalizeVoiceId(candidateId);
    if (!canonicalId) {
      throw Object.assign(new Error('TTS_UNKNOWN_VOICE'), { code: 'TTS_UNKNOWN_VOICE', status: 400 });
    }
    canonicalVoice = getVoiceById(canonicalId);
  }

  const consentConfirmed = body?.voice_consent_confirmed === true || body?.voiceConsentConfirmed === true;
  const refAudioUrl = String(body?.ref_audio_url ?? body?.refAudioUrl ?? body?.customVoiceUrl ?? '').trim();
  const refAudioB64 = String(body?.ref_audio_b64 ?? body?.refAudioB64 ?? '').trim();
  const refText = String(body?.ref_text ?? body?.refText ?? '').trim();

  if (mode === 'clone') {
    if (!consentConfirmed) {
      throw Object.assign(new Error('TTS_VOICE_CONSENT_REQUIRED'), { code: 'TTS_VOICE_CONSENT_REQUIRED', status: 400 });
    }
    if (!refAudioUrl && !refAudioB64) {
      throw Object.assign(new Error('TTS_REF_AUDIO_REQUIRED'), { code: 'TTS_REF_AUDIO_REQUIRED', status: 400 });
    }
  }

  const charLimit = Number.isFinite(maxChars)
    ? maxChars
    : preview
      ? MAX_PREVIEW_TEXT_CHARS
      : MAX_TTS_TEXT_CHARS;

  const hasExplicitText = body?.text !== undefined && body?.text !== null;
  let text = hasExplicitText
    ? String(body.text).trim()
    : preview && mode === 'library' && canonicalVoice
      ? canonicalVoice.sampleText
      : '';

  if (!text) {
    throw Object.assign(new Error('TTS_TEXT_INVALID'), { code: 'TTS_TEXT_INVALID', status: 400 });
  }

  if (text.length > charLimit) {
    if (preview && body?.truncate === true) {
      text = capPreviewText(text, charLimit);
    } else if (preview) {
      throw Object.assign(
        new Error(`TTS_PREVIEW_TEXT_TOO_LONG (max ${charLimit} chars)`),
        { code: 'TTS_PREVIEW_TEXT_TOO_LONG', status: 400 },
      );
    } else {
      throw Object.assign(new Error('TTS_TEXT_INVALID'), { code: 'TTS_TEXT_INVALID', status: 400 });
    }
  }

  const speed = clampVoiceSpeed(body?.speed, mode === 'library' && canonicalVoice ? canonicalVoice.speedDefault : 1.0);
  const customVoiceId = String(body?.customVoiceId ?? body?.custom_voice_id ?? '').trim() || null;

  return {
    text,
    mode,
    voiceId: mode === 'library' ? canonicalVoice.id : customVoiceId || 'custom_clone',
    requestedVoiceId: rawVoiceId || (mode === 'library' ? DEFAULT_VOICE_ID : 'custom_clone'),
    customVoiceId: mode === 'clone' ? customVoiceId : null,
    ref_audio_url: mode === 'clone' ? refAudioUrl : '',
    ref_audio_b64: mode === 'clone' ? refAudioB64 : '',
    ref_text: mode === 'clone' ? refText : '',
    voice_consent_confirmed: mode === 'clone' ? true : consentConfirmed,
    speed,
    language: String(body?.language || 'Spanish').trim() || 'Spanish',
    preview: Boolean(preview),
  };
}

export function validateTtsPreviewRequest(body, options = {}) {
  return validateTtsRequest(body, { ...options, preview: true });
}

export async function synthesizeWithFallback(req, env, fetchImpl = fetch) {
  const resolved = resolveVoiceForProject(
    {
      mode: req.mode,
      voiceId: req.voiceId,
      customVoiceId: req.customVoiceId,
      refAudioUrl: req.ref_audio_url,
      refAudioB64: req.ref_audio_b64,
      refText: req.ref_text,
      voiceConsentConfirmed: req.voice_consent_confirmed,
      speed: req.speed,
    },
    DEFAULT_VOICE_ID,
  );

  if (resolved.mode === 'clone') {
    if (!resolved.voiceConsentConfirmed) {
      throw Object.assign(new Error('TTS_VOICE_CONSENT_REQUIRED'), { code: 'TTS_VOICE_CONSENT_REQUIRED', status: 400 });
    }
    if (!resolved.refAudioUrl && !resolved.refAudioB64) {
      throw Object.assign(new Error('TTS_REF_AUDIO_REQUIRED'), { code: 'TTS_REF_AUDIO_REQUIRED', status: 400 });
    }
  }

  const modalVoiceId = resolved.mode === 'library' ? resolved.canonicalVoiceId : resolved.customVoiceId || 'custom_clone';

  // Primary: Modal Qwen3-TTS L4 worker (~$0.04 MXN/ad, unlimited custom voice clones)
  if (env?.MODAL_QWEN_TTS_URL) {
    const res = await fetchImpl(env.MODAL_QWEN_TTS_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env.MODAL_WORKER_SECRET ? { authorization: `Bearer ${env.MODAL_WORKER_SECRET}` } : {}),
      },
      body: JSON.stringify({
        text: req.text,
        mode: resolved.mode,
        voice_id: modalVoiceId,
        language: req.language || 'Spanish',
        speed: resolved.speed,
        ref_audio_url: resolved.refAudioUrl,
        ref_audio_b64: resolved.refAudioB64,
        ref_text: resolved.refText,
        voice_consent_confirmed: resolved.voiceConsentConfirmed,
      }),
      signal: AbortSignal.timeout(45000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.ok && data.audio_wav_b64) {
        return {
          engine: 'qwen3_tts',
          ...data,
          voice_id: resolved.mode === 'library' ? resolved.canonicalVoiceId : data.voice_id || modalVoiceId,
        };
      }
    }
  }

  // Fallback: MiniMax speech-2.8-hd API (for library voices if Modal TTS isn't deployed yet)
  if (env?.MINIMAX_API_KEY && resolved.mode === 'library') {
    const voice = resolved.voice || getVoiceById(req.voiceId);
    const res = await fetchImpl('https://api.minimax.io/v1/t2a_v2', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.MINIMAX_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'speech-2.8-hd',
        text: req.text,
        stream: false,
        voice_setting: { voice_id: voice.minimaxVoiceId, speed: resolved.speed, vol: 1.0, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) {
      const data = await res.json();
      const hex = data?.data?.audio;
      if (typeof hex === 'string' && hex.length > 0) {
        return {
          ok: true,
          engine: 'minimax_speech_2_8_hd',
          voice_id: voice.id,
          audio_mp3_hex: hex,
        };
      }
    }
  }

  throw Object.assign(new Error('TTS_UNAVAILABLE'), { code: 'TTS_UNAVAILABLE', status: 503 });
}

export async function postTtsPreview(context, options = {}) {
  try {
    const { user } = await authContext(context);
    checkPreviewRateLimit(user.id);
    const maxBodyBytes = options.libraryOnly ? 16384 : 4000000;
    const body = await readJson(context.request, maxBodyBytes);
    const req = validateTtsPreviewRequest(body, options);
    const result = await synthesizeWithFallback(req, context.env);
    return json(result, 200);
  } catch (e) {
    if (e?.status && e?.code) return json({ ok: false, code: e.code, error: e.message }, e.status);
    return apiError(e);
  }
}

export function getTtsVoices(context) {
  const url = context?.request?.url ? new URL(context.request.url) : null;
  const requestedVoiceId = url?.searchParams.get('voiceId') || url?.searchParams.get('id') || '';
  const payload = {
    ok: true,
    voices: VOICE_LIBRARY,
    defaultVoiceId: DEFAULT_VOICE_ID,
    filters: getVoiceLibraryFilters(),
  };
  if (requestedVoiceId) {
    payload.voice = getVoiceById(requestedVoiceId);
  }
  return json(payload);
}
