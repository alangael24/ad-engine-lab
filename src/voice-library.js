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
      'Oye, si llevas meses probando mil cosas sin ver cambio real, mira esto tres segundos porque a mí me salvó la rutina.',
    speedDefault: 1.05,
    isDefault: true,
    previewUrl: '/assets/voices/latam_ugc_chica_mx.mp3',
    refFile: 'latam_ugc_chica_mx.wav',
    minimaxVoiceId: 'Spanish_SoftSpokenWoman',
  }),
  Object.freeze({
    id: 'latam_misterio_narrador_mx',
    name: 'León',
    label: 'León — Narrador Misterio / Storytelling (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Envolvente, intrigante, mexicana natural, ideal para hooks de curiosidad y 3D',
    bestFor: Object.freeze(['storytelling', 'misterio', '3d', 'viral', 'direct-response']),
    sampleText:
      'El secreto que nadie te cuenta sobre los suplementos comunes está escondido en la etiqueta. Cuando ves lo que pasa por dentro, todo cobra sentido.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_misterio_narrador_mx.mp3',
    refFile: 'latam_misterio_narrador_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_narrador_viral_mx',
    name: 'Andrés',
    label: 'Andrés — Narrador Viral / Shorts & 3D (LATAM)',
    gender: 'male',
    accent: 'es-419',
    tone: 'Ágil, envolvente, ritmo viral de curiosidades y storytelling',
    bestFor: Object.freeze(['viral', 'storytelling', '3d', 'direct-response', 'shorts']),
    sampleText:
      'Ojo: casi nadie sabe por qué tu suplemento normal no te hace efecto. En diez segundos te muestro el truco que sí funciona.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_narrador_viral_mx.mp3',
    refFile: 'latam_narrador_viral_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_documental_profundo',
    name: 'Gabriel',
    label: 'Gabriel — Documental Profundo / Autoridad & Lujo (LATAM)',
    gender: 'male',
    accent: 'es-419',
    tone: 'Profunda, cálida, hipnótica, calidad de locución documental',
    bestFor: Object.freeze(['autoridad', 'finanzas', 'seguros', 'lujo', 'storytelling']),
    sampleText:
      '¿Alguna vez sentiste que trabajas todo el año pero tu dinero nunca rinde? Existe una estrategia poco conocida que protege a tu familia.',
    speedDefault: 1.0,
    isDefault: false,
    previewUrl: '/assets/voices/latam_documental_profundo.mp3',
    refFile: 'latam_documental_profundo.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
  }),
  Object.freeze({
    id: 'latam_vendedor_dr_mx',
    name: 'Mateo',
    label: 'Mateo — Respuesta Directa Energética (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Directa, segura, gancho comercial ágil de alto impacto',
    bestFor: Object.freeze(['direct-response', 'ecommerce', 'ofertas', 'suplementos']),
    sampleText:
      'Deja de tirar tu dinero en fórmulas que solo tapan el problema por fuera. Hoy te muestro qué sí funciona desde el día uno.',
    speedDefault: 1.06,
    isDefault: false,
    previewUrl: '/assets/voices/latam_vendedor_dr_mx.mp3',
    refFile: 'latam_vendedor_dr_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_narrador_pixar',
    name: 'Diego',
    label: 'Diego — Narrador Storytelling / 3D (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Expresivo, carismático, ritmo dinámico de historia comercial',
    bestFor: Object.freeze(['storytelling', 'pixar', 'animacion', '3d']),
    sampleText:
      'Si compraste por uno de nuestros anuncios, te debemos una disculpa enorme: nadie te contó de la bóveda secreta con descuento.',
    speedDefault: 1.06,
    isDefault: false,
    previewUrl: '/assets/voices/latam_narrador_pixar.mp3',
    refFile: 'latam_narrador_pixar.wav',
    minimaxVoiceId: 'Spanish_WarmStoryteller',
  }),
  Object.freeze({
    id: 'latam_coach_fitness_mx',
    name: 'Sebastián',
    label: 'Sebastián — Coach Fitness / Intenso (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Grave, firme, motivadora, energía de entrenador',
    bestFor: Object.freeze(['fitness', 'suplementos', 'direct-response', 'deporte']),
    sampleText:
      'Si pasas de los treinta y cinco y el bajón te tumba en la tarde, necesitas empuje limpio sin café ni taquicardia.',
    speedDefault: 1.06,
    isDefault: false,
    previewUrl: '/assets/voices/latam_coach_fitness_mx.mp3',
    refFile: 'latam_coach_fitness_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_doctor_autoridad_mx',
    name: 'Dr. Alejandro',
    label: 'Dr. Alejandro — Médico / Nutriólogo Clínico (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Seria, cálida, clínica y muy confiable',
    bestFor: Object.freeze(['salud', 'autoridad', 'suplementos', 'educativo']),
    sampleText:
      'La inflamación de cada tarde no es normal. Cuando corriges la raíz en tu flora intestinal, tu energía cambia en pocos días.',
    speedDefault: 1.02,
    isDefault: false,
    previewUrl: '/assets/voices/latam_doctor_autoridad_mx.mp3',
    refFile: 'latam_doctor_autoridad_mx.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
  }),
  Object.freeze({
    id: 'latam_ugc_chico_mx',
    name: 'Emilio',
    label: 'Emilio — UGC Casual / Compa Real (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Relajada, natural, cero locutor, estilo compa',
    bestFor: Object.freeze(['ugc', 'tiktok', 'gadgets', 'ecommerce']),
    sampleText:
      'Neta pensé que era puro marketing, pero desde el primer día que lo probé entendí por qué todo mundo lo anda recomendando.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_ugc_chico_mx.mp3',
    refFile: 'latam_ugc_chico_mx.wav',
    minimaxVoiceId: 'Spanish_WarmStoryteller',
  }),
  Object.freeze({
    id: 'latam_podcast_host_mx',
    name: 'Rodrigo',
    label: 'Rodrigo — Host de Podcast Viral (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Carismática, ágil, conversacional de micrófono',
    bestFor: Object.freeze(['podcast', 'storytelling', 'entrevista', 'viral']),
    sampleText:
      'Hoy trajimos a un invitado que va a incomodar a media industria, porque nadie te cuenta la verdad detrás de estos precios.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_podcast_host_mx.mp3',
    refFile: 'latam_podcast_host_mx.wav',
    minimaxVoiceId: 'Spanish_CaptivatingStoryteller',
  }),
  Object.freeze({
    id: 'latam_papa_calido_mx',
    name: 'Carlos',
    label: 'Carlos — Papá Cercano / Emocional (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Cálida, honesta, emotiva y familiar',
    bestFor: Object.freeze(['emocional', 'familia', 'seguros', 'storytelling']),
    sampleText:
      'Uno trabaja toda la vida por su familia, y saber que su futuro ya está protegido te da una paz que no tiene precio.',
    speedDefault: 1.0,
    isDefault: false,
    previewUrl: '/assets/voices/latam_papa_calido_mx.mp3',
    refFile: 'latam_papa_calido_mx.wav',
    minimaxVoiceId: 'Spanish_WarmStoryteller',
  }),
  Object.freeze({
    id: 'latam_esceptico_review_mx',
    name: 'Bruno',
    label: 'Bruno — Insider Bodega / Reseña Cruda (MX)',
    gender: 'male',
    accent: 'es-MX',
    tone: 'Directa, cruda, honesta, estilo confesión',
    bestFor: Object.freeze(['ugc', 'direct-response', 'gadgets', 'bodega']),
    sampleText:
      'Te voy a ser bien directo: si compras esto afuera pagas el doble y te llega stock viejo. Mejor pídelo directo en tienda.',
    speedDefault: 1.05,
    isDefault: false,
    previewUrl: '/assets/voices/latam_esceptico_review_mx.mp3',
    refFile: 'latam_esceptico_review_mx.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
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
      'Literal no entiendo cómo vivía sin esto antes. Lo pedí por curiosidad y en la primera semana ya se notaba muchísimo la diferencia.',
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
      'Tres razones por las que todos cambiaron a esta fórmula: se absorbe en segundos, no irrita y tiene garantía directa de treinta días.',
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
      'Antes de elegir cualquier suplemento, revisa tres cosas clave: dosis clínica real, absorción rápida y cero rellenos artificiales.',
    speedDefault: 1.02,
    isDefault: false,
    previewUrl: '/assets/voices/latam_especialista_mx.mp3',
    refFile: 'latam_especialista_mx.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
  }),
  Object.freeze({
    id: 'latam_mama_real_mx',
    name: 'Mariana',
    label: 'Mariana — Mamá Real / Hogar & Mascotas (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Cálida, empática, honesta y muy confiable',
    bestFor: Object.freeze(['mascotas', 'hogar', 'ugc', 'familia']),
    sampleText:
      'Como mamá busco cosas prácticas que de verdad funcionen y no me hagan perder el tiempo, y este cambio se notó desde la primera semana.',
    speedDefault: 1.03,
    isDefault: false,
    previewUrl: '/assets/voices/latam_mama_real_mx.mp3',
    refFile: 'latam_mama_real_mx.wav',
    minimaxVoiceId: 'Spanish_SoftSpokenWoman',
  }),
  Object.freeze({
    id: 'latam_asesora_ejecutiva_mx',
    name: 'Patricia',
    label: 'Patricia — Asesora Ejecutiva / B2B & IUL (MX)',
    gender: 'female',
    accent: 'es-MX',
    tone: 'Ejecutiva, segura, clara y profesional',
    bestFor: Object.freeze(['finanzas', 'seguros', 'b2b', 'educativo']),
    sampleText:
      'Te explico con peras y manzanas cómo funciona este plan paso a paso, sin letras chiquitas ni comisiones escondidas.',
    speedDefault: 1.03,
    isDefault: false,
    previewUrl: '/assets/voices/latam_asesora_ejecutiva_mx.mp3',
    refFile: 'latam_asesora_ejecutiva_mx.wav',
    minimaxVoiceId: 'Spanish_ThoughtfulCoach',
  }),
]);

// Legacy aliases mapped to the exact verified WAV presets in qwen3_tts_worker.py
export const LEGACY_VOICE_ALIASES = Object.freeze({
  latam_doctor_serio: 'latam_doctor_autoridad_mx',
  latam_fitness_grave: 'latam_coach_fitness_mx',
  latam_ugc_chico_co: 'latam_ugc_chico_mx',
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
