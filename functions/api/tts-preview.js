import { json } from '../../src/backend.js';
import { postTtsPreview } from '../../src/tts-gateway.js';
import {
  DEFAULT_VOICE_ID,
  VOICE_LIBRARY,
  getVoiceById,
  getVoiceLibraryFilters,
} from '../../src/voice-library.js';

export function onRequestGet(context) {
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

export async function onRequestPost(context) {
  return postTtsPreview(context);
}

export function onRequest() {
  return json({ ok: false, error: 'Método no permitido.' }, 405);
}
