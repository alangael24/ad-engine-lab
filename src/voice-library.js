/**
 * CreativeRush AI — Biblioteca de Voces (LATAM Voice Library).
 *
 * Canonical catalog of the 6 verified LATAM reference voices stored in
 * `/models/voices/latam/` on the Qwen3-TTS GPU worker, plus legacy alias
 * resolution, catalog filtering, and unified project voice resolution
 * (supporting both library presets and custom cloned voices).
 */

export const DEFAULT_VOICE_ID = 'latam_ugc_chica_mx';

const MIN_VOICE_SPEED = 0.75;
const MAX_VOICE_SPEED = 1.35;

export const VOICE_LIBRARY = Object.freeze([
  Object.freeze({
    id: 'latam_ugc_chica_mx',
    name: 'Sofía',
    label: 'Sofía — UGC Comercial Natural (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Natural, cercana, comercial ágil de TikTok',
    bestFor: Object.freeze(['ugc', 'ecommerce', 'tiktok', 'reels']),
    sampleText:
      '¿Buscas un anuncio que pare el scroll en tres segundos? Te muestro por qué este producto se volvió mi favorito de todos los días.',
    speedDefault: 1.04,
    isDefault: true,
    previewUrl: '/assets/voices/latam_ugc_chica_mx.mp3',
    refFile: 'latam_ugc_chica_mx.wav',
    minimaxVoiceId: 'Spanish_SoftSpokenWoman',
  }),
  Object.freeze({
    id: 'latam_vendedor_dr_mx',
    name: 'Dra. Valeria',
    label: 'Dra. Valeria — Respuesta Directa Energética (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Directa, segura, gancho comercial claro',
    bestFor: Object.freeze(['direct-response', 'ecommerce', 'salud', 'ofertas']),
    sampleText:
      'Si quieres multiplicar tus ventas hoy mismo, deja de perder clientes en los primeros dos segundos y muestra el beneficio real desde el inicio.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_vendedor_dr_mx.mp3',
    refFile: 'latam_vendedor_dr_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_narrador_pixar',
    name: 'Valeria',
    label: 'Valeria — Narradora Storytelling / 3D',
    gender: 'female',
    accent: 'es-419',
    tone: 'Íntima, emotiva, ritmo de historia',
    bestFor: Object.freeze(['storytelling', 'pixar', 'animacion', 'emocional']),
    sampleText:
      'Te voy a confesar algo: antes sentía que nada funcionaba, hasta que descubrí un cambio pequeño que transformó por completo mi rutina.',
    speedDefault: 1.0,
    isDefault: false,
    previewUrl: '/assets/voices/latam_narrador_pixar.mp3',
    refFile: 'latam_narrador_pixar.wav',
    minimaxVoiceId: 'Spanish_WarmStoryteller',
  }),
  Object.freeze({
    id: 'latam_ugc_juvenil_mx',
    name: 'Camila',
    label: 'Camila — UGC Juvenil Fresca (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Alegre, juvenil, reseña orgánica',
    bestFor: Object.freeze(['ugc', 'skincare', 'lifestyle', 'tiktok']),
    sampleText:
      'Llevaba meses buscando algo que de verdad cumpliera lo que promete, y cuando probé este kit entendí por qué todo el mundo habla de él.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_ugc_juvenil_mx.mp3',
    refFile: 'latam_ugc_juvenil_mx.wav',
    minimaxVoiceId: 'Spanish_SoftSpokenWoman',
  }),
  Object.freeze({
    id: 'latam_explicadora_pro',
    name: 'Daniela',
    label: 'Daniela — Explicadora Rápida (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Rápida, persuasiva, beneficios claros',
    bestFor: Object.freeze(['ecommerce', 'demo', 'direct-response', 'beneficios']),
    sampleText:
      'Tres razones por las que es el más vendido: llega listo para usar, ahorra tiempo desde el primer día y ofrece resultados visibles al instante.',
    speedDefault: 1.06,
    isDefault: false,
    previewUrl: '/assets/voices/latam_explicadora_pro.mp3',
    refFile: 'latam_explicadora_pro.wav',
    minimaxVoiceId: 'Spanish_WarmStoryteller',
  }),
  Object.freeze({
    id: 'latam_especialista_mx',
    name: 'Dra. Elena',
    label: 'Dra. Elena — Especialista con Autoridad (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Clara, estructurada, confiable',
    bestFor: Object.freeze(['autoridad', 'salud', 'educativo', 'suplementos']),
    sampleText:
      'Antes de elegir cualquier suplemento, revisa estos tres puntos clave: ingredientes comprobados, absorción real y respaldo clínico.',
    speedDefault: 1.0,
    isDefault: false,
    previewUrl: '/assets/voices/latam_especialista_mx.mp3',
    refFile: 'latam_especialista_mx.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
  }),
]);

// Legacy aliases mapped to the exact verified WAV presets in qwen3_tts_worker.py
export const LEGACY_VOICE_ALIASES = Object.freeze({
  latam_doctor_serio: 'latam_especialista_mx',
  latam_fitness_grave: 'latam_explicadora_pro',
  latam_ugc_chico_co: 'latam_ugc_chica_mx',
});

const VOICE_BY_ID = new Map(VOICE_LIBRARY.map((voice) => [voice.id, voice]));

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeGender(value) {
  const clean = normalizeText(value);
  if (!clean || clean === 'all' || clean === 'todos' || clean === 'todas') return '';
  if (clean === 'femenina' || clean === 'femenino' || clean === 'mujer') return 'female';
  if (clean === 'masculina' || clean === 'masculino' || clean === 'hombre') return 'male';
  return clean;
}

export function clampVoiceSpeed(speed, defaultSpeed = 1.0) {
  const num = Number(speed);
  const base = Number.isFinite(num) && num > 0 ? num : defaultSpeed;
  return Math.round(Math.max(MIN_VOICE_SPEED, Math.min(MAX_VOICE_SPEED, base)) * 100) / 100;
}

/**
 * Resolves a preset voice ID (or legacy alias) to its canonical verified ID,
 * or returns `null` if unknown.
 */
export function canonicalizeVoiceId(id) {
  const raw = String(id || '').trim();
  if (!raw) return null;
  if (VOICE_BY_ID.has(raw)) return raw;
  if (Object.hasOwn(LEGACY_VOICE_ALIASES, raw)) return LEGACY_VOICE_ALIASES[raw];
  return null;
}

export function isKnownVoiceId(id) {
  return canonicalizeVoiceId(id) !== null;
}

/**
 * Returns the canonical voice metadata for `id` (including legacy aliases).
 * Falls back safely to the default voice (`latam_ugc_chica_mx`) unless `{ strict: true }`.
 */
export function getVoiceById(id, { strict = false } = {}) {
  const canonicalId = canonicalizeVoiceId(id);
  if (canonicalId) return VOICE_BY_ID.get(canonicalId);
  if (strict) return null;
  return VOICE_BY_ID.get(DEFAULT_VOICE_ID) || VOICE_LIBRARY[0];
}

/**
 * Lists verified LATAM voices filtered by optional `gender`, `tag`, and `search`.
 */
export function listVoices({ gender, tag, search } = {}) {
  const genderFilter = normalizeGender(gender);
  const tagList = Array.isArray(tag)
    ? tag.map(normalizeText).filter((t) => t && t !== 'all')
    : String(tag || '')
        .split(',')
        .map(normalizeText)
        .filter((t) => t && t !== 'all');
  const searchQuery = normalizeText(search);

  return VOICE_LIBRARY.filter((voice) => {
    if (genderFilter && voice.gender !== genderFilter) return false;

    if (tagList.length > 0) {
      const voiceTags = voice.bestFor.map(normalizeText);
      const matchesAllTags = tagList.every((t) => voiceTags.includes(t));
      if (!matchesAllTags) return false;
    }

    if (searchQuery) {
      const haystack = normalizeText(
        [voice.id, voice.name, voice.label, voice.accent, voice.tone, voice.sampleText, ...voice.bestFor].join(' '),
      );
      if (!haystack.includes(searchQuery)) return false;
    }

    return true;
  });
}

export const VOICE_LIBRARY_FILTERS = Object.freeze({
  genders: Object.freeze([...new Set(VOICE_LIBRARY.map((v) => v.gender))]),
  tags: Object.freeze([...new Set(VOICE_LIBRARY.flatMap((v) => v.bestFor))]),
});

export function getVoiceLibraryFilters() {
  return {
    genders: [...VOICE_LIBRARY_FILTERS.genders],
    tags: [...VOICE_LIBRARY_FILTERS.tags],
  };
}

function isAudioUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

/**
 * Resolves a project's voice configuration into a canonical runtime descriptor.
 * Cleanly supports:
 *  - Library preset voice IDs (canonical or legacy alias)
 *  - Project config objects with library `voiceId` + optional `speed`
 *  - Custom cloned voices (URL string, storage path, base64 audio, or custom voice ID + ref)
 */
export function resolveVoiceForProject(projectVoiceConfig, fallbackVoiceId = DEFAULT_VOICE_ID) {
  const fallbackVoice = getVoiceById(fallbackVoiceId);

  if (projectVoiceConfig == null || projectVoiceConfig === '') {
    return {
      mode: 'library',
      voiceId: fallbackVoice.id,
      canonicalVoiceId: fallbackVoice.id,
      voice: fallbackVoice,
      fallbackVoice,
      isCustomClone: false,
      customVoiceId: null,
      refAudioUrl: '',
      refAudioB64: '',
      refText: '',
      voiceConsentConfirmed: false,
      speed: fallbackVoice.speedDefault,
    };
  }

  if (typeof projectVoiceConfig === 'string') {
    const raw = projectVoiceConfig.trim();
    if (isAudioUrl(raw)) {
      return {
        mode: 'clone',
        voiceId: 'custom_clone',
        canonicalVoiceId: null,
        voice: null,
        fallbackVoice,
        isCustomClone: true,
        customVoiceId: null,
        refAudioUrl: raw,
        refAudioB64: '',
        refText: '',
        voiceConsentConfirmed: false,
        speed: 1.0,
      };
    }
    const preset = getVoiceById(raw, { strict: true }) || fallbackVoice;
    return {
      mode: 'library',
      voiceId: preset.id,
      canonicalVoiceId: preset.id,
      voice: preset,
      fallbackVoice: preset,
      isCustomClone: false,
      customVoiceId: null,
      refAudioUrl: '',
      refAudioB64: '',
      refText: '',
      voiceConsentConfirmed: false,
      speed: preset.speedDefault,
    };
  }

  if (typeof projectVoiceConfig === 'object') {
    const explicitMode = String(projectVoiceConfig.mode || '').trim().toLowerCase();
    const rawRefUrl = String(
      projectVoiceConfig.refAudioUrl ||
        projectVoiceConfig.ref_audio_url ||
        projectVoiceConfig.customVoiceUrl ||
        projectVoiceConfig.custom_voice_url ||
        projectVoiceConfig.customVoicePath ||
        projectVoiceConfig.custom_voice_path ||
        '',
    ).trim();
    const rawRefB64 = String(
      projectVoiceConfig.refAudioB64 || projectVoiceConfig.ref_audio_b64 || '',
    ).trim();
    const rawVoiceId = String(
      projectVoiceConfig.voiceId || projectVoiceConfig.voice_id || projectVoiceConfig.id || '',
    ).trim();
    const rawCustomId = String(
      projectVoiceConfig.customVoiceId ||
        projectVoiceConfig.custom_voice_id ||
        projectVoiceConfig.cloneVoiceId ||
        projectVoiceConfig.clone_voice_id ||
        '',
    ).trim();

    const voiceIdIsUrl = isAudioUrl(rawVoiceId);
    const isClone =
      explicitMode === 'clone' ||
      (explicitMode !== 'library' &&
        (projectVoiceConfig.isCustomClone === true ||
          Boolean(rawRefUrl) ||
          Boolean(rawRefB64) ||
          Boolean(rawCustomId) ||
          voiceIdIsUrl));

    if (isClone) {
      const refAudioUrl = rawRefUrl || (voiceIdIsUrl ? rawVoiceId : '');
      const customVoiceId =
        rawCustomId ||
        (!voiceIdIsUrl && rawVoiceId && !isKnownVoiceId(rawVoiceId) ? rawVoiceId : '') ||
        null;
      const refText = String(projectVoiceConfig.refText || projectVoiceConfig.ref_text || '').trim();
      const voiceConsentConfirmed = Boolean(
        projectVoiceConfig.voiceConsentConfirmed ?? projectVoiceConfig.voice_consent_confirmed ?? false,
      );
      const cloneFallback = getVoiceById(
        projectVoiceConfig.fallbackVoiceId ||
          (isKnownVoiceId(rawVoiceId) ? rawVoiceId : fallbackVoiceId),
      );
      return {
        mode: 'clone',
        voiceId: customVoiceId || 'custom_clone',
        canonicalVoiceId: null,
        voice: null,
        fallbackVoice: cloneFallback,
        isCustomClone: true,
        customVoiceId,
        refAudioUrl,
        refAudioB64: rawRefB64,
        refText,
        voiceConsentConfirmed,
        speed: clampVoiceSpeed(projectVoiceConfig.speed, 1.0),
      };
    }

    const preset = getVoiceById(rawVoiceId, { strict: true }) || fallbackVoice;
    return {
      mode: 'library',
      voiceId: preset.id,
      canonicalVoiceId: preset.id,
      voice: preset,
      fallbackVoice: preset,
      isCustomClone: false,
      customVoiceId: null,
      refAudioUrl: '',
      refAudioB64: '',
      refText: '',
      voiceConsentConfirmed: false,
      speed: clampVoiceSpeed(projectVoiceConfig.speed, preset.speedDefault),
    };
  }

  return {
    mode: 'library',
    voiceId: fallbackVoice.id,
    canonicalVoiceId: fallbackVoice.id,
    voice: fallbackVoice,
    fallbackVoice,
    isCustomClone: false,
    customVoiceId: null,
    refAudioUrl: '',
    refAudioB64: '',
    refText: '',
    voiceConsentConfirmed: false,
    speed: fallbackVoice.speedDefault,
  };
}
