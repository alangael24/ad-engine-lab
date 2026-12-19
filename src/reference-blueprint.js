/**
 * CreativeRush AI — Reference Blueprint Cloning v2 (`src/reference-blueprint.js`).
 *
 * Extracts the complete reusable creative DNA from any uploaded reference video
 * (or analyzed Meta Ad Library / TikTok / Reels / YouTube reference):
 *  1. `pacingDNA`: exact cut timestamps (FFmpeg exact or beat-inferred), shot durations,
 *     hook duration (0-X s), pacing curve, average shot length, and spoken WPM.
 *  2. `editingProfile`: exact subtitle styling, pacing, transitions, color look,
 *     music energy + ducking, and hook banner/opening treatment.
 *  3. `scriptDNA`: hook formula, persuasive framework, automatic match against all
 *     24 proven `AD_FORMATS` (`matchedFormatId`), tone/persona, beat role sequence,
 *     word budgets per beat, and voice-vs-visual relationship.
 *  4. `visualDNA`: visual medium, `recommendedStyleModule` mapped to `STYLE_MODULES`,
 *     lighting, framing, and exact `productRevealSec`.
 *  5. `toScriptEngineDirective(blueprint)` & `toStoryboardDirectorDirective(blueprint)`
 *     for 100% injection into `script-engine-v2.js` and `modal-dispatch.js`.
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

import { parseModelJson } from '../assets/reference-model.js';
import { AD_FORMATS, getAdFormatById } from './ad-formats.js';
import {
  EDITING_CUT_RHYTHMS,
  EDITING_STYLE_PRESETS,
  STYLE_MODULES,
  resolveEditingStyle,
} from './style-modules.js';

export const BLUEPRINT_VERSION = 'reference-blueprint-v2';

export const HOOK_FORMULAS = Object.freeze([
  'curiosity_gap',
  'pain_contrarian',
  'direct_proof',
  'confession',
  'comparison',
  'listicle',
]);

export const HOOK_FORMULA_LABELS = Object.freeze({
  curiosity_gap: 'Curiosity Gap (bucle abierto)',
  pain_contrarian: 'Dolor / Contrarian (rompe-mitos)',
  direct_proof: 'Prueba Directa (resultado inmediato)',
  confession: 'Confesión UGC (historia personal)',
  comparison: 'Comparativa (antes/después o vs)',
  listicle: 'Listicle numerado (3 razones / pasos)',
});

export const VOICE_VISUAL_MODES = Object.freeze([
  'talking_head_direct',
  'voiceover_broll',
  'hybrid_face_and_demo',
  'text_and_visual_only',
]);

export const CLIP_TYPES = Object.freeze([
  'character_performance',
  'dialogue_native_audio',
  'product_hypermotion',
  'broll_metaphor',
  'screen_ui_graphic',
]);

export const LIGHTING_STYLES = Object.freeze([
  'natural_daylight',
  'warm_home',
  'studio_high_key',
  'clinical_bright',
  'moody_dramatic',
  'golden_hour',
]);

export const FRAMING_STYLES = Object.freeze([
  'selfie_closeup',
  'medium_talking_head',
  'tabletop_macro',
  'pov_hands',
  'cinematic_wide',
  'mixed_dynamic',
]);

export const TONE_STYLES = Object.freeze([
  'conversational_ugc',
  'urgent_direct_response',
  'clinical_expert',
  'cinematic_emotional',
  'playful_viral',
  'editorial_luxury',
]);

const PUBLIC_STYLE_MODULE_IDS = Object.freeze(
  Object.keys(STYLE_MODULES).filter((id) => id !== 'reference_faithful'),
);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function cleanText(val, maxLen = 400) {
  if (typeof val !== 'string') return '';
  return val.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function countWords(text) {
  const s = cleanText(text, 20000);
  if (!s) return 0;
  return s.split(' ').filter(Boolean).length;
}

function extractTranscriptInfo(transcript) {
  if (!transcript) return { mode: 'unknown', text: '', wordCount: 0 };
  if (typeof transcript === 'string') {
    const text = cleanText(transcript, 15000);
    return { mode: text ? 'asr' : 'unknown', text, wordCount: countWords(text) };
  }
  if (typeof transcript === 'object') {
    const mode = cleanText(transcript.mode || '', 40) || (transcript.text ? 'asr' : 'unknown');
    const text = cleanText(transcript.text || '', 15000);
    const wc = Number.isFinite(Number(transcript.wordCount))
      ? Math.max(0, Math.round(Number(transcript.wordCount)))
      : countWords(text);
    return { mode, text, wordCount: wc };
  }
  return { mode: 'unknown', text: '', wordCount: 0 };
}

function parseRawObject(rawSource) {
  if (!rawSource) return null;
  if (typeof rawSource === 'object') return rawSource;
  if (typeof rawSource === 'string') {
    try {
      return parseModelJson(rawSource);
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Editing Profile Extraction (shared with src/reference-analysis.js)
// ---------------------------------------------------------------------------

function estimateObservedShotSeconds(beats) {
  if (!Array.isArray(beats) || !beats.length) return null;
  const cuts = [];
  for (const b of beats) {
    const from = Number(b?.observedFrom);
    const to = Number(b?.observedTo);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    if (b.transition === 'continue' && cuts.length) {
      cuts[cuts.length - 1].to = Math.max(cuts[cuts.length - 1].to, to);
    } else {
      cuts.push({ from, to });
    }
  }
  if (!cuts.length) return null;
  const totalSpan = Math.max(1.5, cuts[cuts.length - 1].to - cuts[0].from + 0.4);
  return round2(clamp(totalSpan / cuts.length, 1.2, 8.0));
}

export function inferEditingPresetFromAnalysis(analysis = {}) {
  const styleText = `${analysis?.style || ''} ${analysis?.hook || ''} ${analysis?.topic || ''}`.toLowerCase();
  const firstVisual = String(analysis?.beats?.[0]?.visual || '').toLowerCase();
  if (/antes\s*\/\s*despu|antes y despu|comparativ|split\s*screen|mitad y mitad|versus|vs\b/.test(`${styleText} ${firstVisual}`)) {
    return 'split_comparison';
  }
  if (/doctor|médic|medic|clínic|clinic|dermat|nutri|podcast|entrevista|experto|bata blanca/.test(`${styleText} ${firstVisual}`)) {
    return 'clinical_authority';
  }
  if (/lujo|luxury|editorial|minimal|skincare|sérum|serum|perfume|crema|estética suave|disolvencia/.test(styleText)) {
    return 'editorial_minimal';
  }
  if (/documental|35mm|cinematogr|cinemátic|nostálgic|historia emocional|película|melanc/.test(styleText)) {
    return 'cinematic_story';
  }
  if (/hormozi|mayúsculas grandes|amarill|viral pop|palabras grandes|subtítulo.*grande/.test(styleText)) {
    return 'hormozi_bold';
  }
  if (/banner superior|barra superior|titular arriba|vsl|suplemento|respuesta directa|direct response/.test(styleText)) {
    return 'direct_response_dr';
  }
  if (/comercial rápido|macro producto|producto rápido|e-?com|zoom rápido|ráfaga|dinámico/.test(styleText)) {
    return 'dynamic_product_promo';
  }
  return 'tiktok_ugc_clean';
}

export function extractEditingProfile(rawSource, analysis = null) {
  const parsed = parseRawObject(rawSource);
  const rawProfile =
    parsed && typeof parsed.editingProfile === 'object' && parsed.editingProfile
      ? parsed.editingProfile
      : parsed?.subtitleStyle || parsed?.pacing || parsed?.colorLook || parsed?.musicProfile || parsed?.hookTreatment || parsed?.presetId
        ? parsed
        : null;
  const inferredPresetId = inferEditingPresetFromAnalysis(analysis || parsed || {});
  const basePresetId =
    rawProfile?.presetId && Object.hasOwn(EDITING_STYLE_PRESETS, rawProfile.presetId)
      ? rawProfile.presetId
      : inferredPresetId;

  const observedShotSeconds = estimateObservedShotSeconds(analysis?.beats);
  const firstVisual = String(analysis?.beats?.[0]?.visual || '').toLowerCase();
  const hasExplicitShotSeconds = rawProfile?.pacing && Number.isFinite(Number(rawProfile.pacing.avgShotSeconds));
  const mergedProfile = rawProfile
    ? {
        ...rawProfile,
        presetId: basePresetId,
        pacing: {
          ...(rawProfile.pacing || {}),
          ...(!hasExplicitShotSeconds && observedShotSeconds ? { avgShotSeconds: observedShotSeconds } : {}),
        },
      }
    : {
        presetId: basePresetId,
        ...(observedShotSeconds ? { pacing: { avgShotSeconds: observedShotSeconds } } : {}),
        ...(firstVisual
          ? {
              hookTreatment: {
                opensWithFace: /rostro|cara|persona|presentador|habla a cámara|mujer|hombre|doctor|creador/.test(firstVisual),
                opensWithProduct: /producto|frasco|botella|empaque|envase|caja|crema|cápsula/.test(firstVisual),
              },
            }
          : {}),
      };

  const resolved = resolveEditingStyle({ presetId: basePresetId, editingProfile: mergedProfile });
  return {
    presetId: resolved.presetId,
    subtitleStyle: resolved.subtitleStyle,
    pacing: resolved.pacing,
    colorLook: resolved.colorLook,
    musicProfile: resolved.musicProfile,
    hookTreatment: resolved.hookTreatment,
  };
}

// ---------------------------------------------------------------------------
// 1. Pacing DNA Extraction
// ---------------------------------------------------------------------------

export function classifyCutRhythm(avgShotSeconds, hookDurationSec = null) {
  const avg = Number(avgShotSeconds);
  const hook = Number(hookDurationSec);
  if (!Number.isFinite(avg) || avg <= 0) return 'steady_ugc';
  if (avg <= 2.15) return 'hyper_retention';
  if (avg <= 2.95 || (Number.isFinite(hook) && hook > 0 && hook <= 2.25 && avg <= 3.3)) {
    return 'fast_hook';
  }
  if (avg >= 3.85) return 'cinematic_slow';
  return 'steady_ugc';
}

function computePacingCurve(shotDurations) {
  if (!Array.isArray(shotDurations) || shotDurations.length < 3) return 'steady';
  const mid = Math.max(1, Math.floor(shotDurations.length / 2));
  const firstHalf = shotDurations.slice(0, mid);
  const secondHalf = shotDurations.slice(mid);
  const avgA = firstHalf.reduce((s, v) => s + v, 0) / firstHalf.length;
  const avgB = secondHalf.reduce((s, v) => s + v, 0) / secondHalf.length;
  const firstShot = shotDurations[0];
  if (firstShot <= avgB * 0.72 && avgA <= avgB * 0.9) return 'front_loaded_fast';
  if (avgB <= avgA * 0.8) return 'accelerating';
  if (avgB >= avgA * 1.25) return 'decelerating';
  return 'steady';
}

function sanitizeCutTimestamps(rawCuts, durationSec) {
  if (!Array.isArray(rawCuts)) return [];
  const sorted = rawCuts
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0.2 && v < durationSec - 0.2)
    .sort((a, b) => a - b);
  const deduped = [];
  for (const t of sorted) {
    if (!deduped.length || t - deduped[deduped.length - 1] >= 0.35) {
      deduped.push(round2(t));
    }
  }
  return deduped;
}

export function extractPacingDNA(
  analysis = {},
  { transcript = null, cutTimestamps = null, durationSec = null, audioProfile = null, source = null } = {},
) {
  const beats = Array.isArray(analysis?.beats) ? analysis.beats : [];
  const rawCutsInput =
    cutTimestamps ??
    analysis?.cutTimestamps ??
    analysis?.cut_timestamps ??
    analysis?.pacingDNA?.cutTimestamps ??
    null;

  const inferredDurationFromBeats = beats.length
    ? Math.max(
        2,
        ...beats.map((b) => Number(b?.observedTo)).filter((n) => Number.isFinite(n) && n > 0),
      ) + 0.3
    : null;

  const rawDuration =
    durationSec ??
    analysis?.durationSec ??
    analysis?.duration_sec ??
    analysis?.pacingDNA?.durationSec ??
    source?.duration ??
    inferredDurationFromBeats ??
    30;

  const resolvedDuration = round2(clamp(Number(rawDuration) || 30, 2, 300));
  const hasExplicitCuts = Array.isArray(rawCutsInput);

  let cuts = [];
  let cutSource = 'default_estimated';

  if (hasExplicitCuts) {
    cuts = sanitizeCutTimestamps(rawCutsInput, resolvedDuration);
    cutSource = 'ffmpeg_exact';
  } else if (beats.length) {
    const inferred = [];
    for (let i = 1; i < beats.length; i += 1) {
      const b = beats[i];
      if (b?.transition === 'continue') continue;
      const t = Number(b?.observedFrom);
      if (Number.isFinite(t) && t > 0.2 && t < resolvedDuration - 0.2) {
        inferred.push(t);
      }
    }
    cuts = sanitizeCutTimestamps(inferred, resolvedDuration);
    cutSource = 'beats_inferred';
  }

  const boundaries = [0, ...cuts, resolvedDuration];
  const shotDurations = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const seg = round2(Math.max(0.25, boundaries[i + 1] - boundaries[i]));
    shotDurations.push(seg);
  }

  const avgFromShots = shotDurations.length
    ? round2(clamp(shotDurations.reduce((s, v) => s + v, 0) / shotDurations.length, 0.8, 12.0))
    : 3.0;

  const explicitAvg =
    cutSource === 'default_estimated' && Number.isFinite(Number(analysis?.editingProfile?.pacing?.avgShotSeconds))
      ? round2(clamp(Number(analysis.editingProfile.pacing.avgShotSeconds), 1.0, 10.0))
      : null;

  const avgShotSeconds = explicitAvg || avgFromShots;
  const hookDurationSec = round2(
    clamp(
      shotDurations[0] || Number(beats[0]?.observedTo) || Math.min(avgShotSeconds, 3.0),
      0.8,
      Math.min(8.0, resolvedDuration),
    ),
  );

  const rawRhythm = analysis?.pacingDNA?.cutRhythm || analysis?.editingProfile?.pacing?.cutRhythm;
  const cutRhythm =
    cutSource === 'ffmpeg_exact'
      ? classifyCutRhythm(avgShotSeconds, hookDurationSec)
      : EDITING_CUT_RHYTHMS.includes(rawRhythm)
        ? rawRhythm
        : classifyCutRhythm(avgShotSeconds, hookDurationSec);

  const tr = extractTranscriptInfo(transcript ?? analysis?.transcript);
  let spokenWpm = null;
  if (tr.mode === 'declared_silent') {
    spokenWpm = 0;
  } else if (tr.wordCount > 0 && resolvedDuration > 0) {
    spokenWpm = Math.round(clamp((tr.wordCount / resolvedDuration) * 60, 55, 270));
  } else if (Number.isFinite(Number(analysis?.pacingDNA?.spokenWpm))) {
    spokenWpm = Math.round(clamp(Number(analysis.pacingDNA.spokenWpm), 0, 270));
  }

  const wordsPerSec = spokenWpm && spokenWpm > 0 ? spokenWpm / 60 : 2.65;
  const wordsPerShot = spokenWpm === 0 ? 0 : Math.max(4, Math.min(18, Math.round(avgShotSeconds * wordsPerSec)));
  const pacingCurve = computePacingCurve(shotDurations);

  const rawAudioEnergy = audioProfile?.audio_energy || audioProfile?.audioEnergy || analysis?.pacingDNA?.audioEnergy || null;
  const hasSpeechGaps =
    typeof (audioProfile?.has_speech_gaps ?? audioProfile?.hasSpeechGaps ?? analysis?.pacingDNA?.hasSpeechGaps) === 'boolean'
      ? Boolean(audioProfile?.has_speech_gaps ?? audioProfile?.hasSpeechGaps ?? analysis?.pacingDNA?.hasSpeechGaps)
      : null;

  return {
    durationSec: resolvedDuration,
    cutSource,
    cutTimestamps: cuts,
    shotDurations,
    shotCount: shotDurations.length,
    avgShotSeconds,
    hookDurationSec,
    cutRhythm,
    pacingCurve,
    spokenWpm,
    wordsPerShot,
    ...(rawAudioEnergy ? { audioEnergy: rawAudioEnergy } : {}),
    ...(hasSpeechGaps !== null ? { hasSpeechGaps } : {}),
  };
}

// ---------------------------------------------------------------------------
// 2. Visual DNA Extraction
// ---------------------------------------------------------------------------

const PRODUCT_VISUAL_RE =
  /producto|frasco|botella|empaque|envase|caja|crema|c[aá]psula|gotero|s[eé]rum|regadera|paquete|etiqueta|dispensador|tubo|tarro|bolsa|bottle|packaging|product|jar|box|unbox/i;

export function inferStyleModuleFromVisual(analysis = {}, rawVisual = null) {
  const explicit = cleanText(rawVisual?.recommendedStyleModule || analysis?.visualDNA?.recommendedStyleModule || '', 40);
  if (explicit && PUBLIC_STYLE_MODULE_IDS.includes(explicit)) return explicit;

  const combined = [
    rawVisual?.medium || '',
    analysis?.style || '',
    analysis?.topic || '',
    analysis?.hook || '',
    ...(Array.isArray(analysis?.beats) ? analysis.beats.map((b) => b?.visual || '') : []),
  ]
    .join(' ')
    .toLowerCase();

  if (/esqueleto|skeleton|calavera|huesos\s*3d|anatom[ií]a\s*esqueleto/.test(combined)) return 'skeleton_3d';
  if (/zack\s*d|bio-?cgi|corte\s*transversal|mecanismo\s*interno|microsc[oó]p|anat[oó]mic|blender\s*3d\s*explic|rayos\s*x/.test(combined)) {
    return 'zack_d_3d';
  }
  if (/plastilina|claymation|arcilla|stop[- ]?motion\s+de\s+plastilina|\bclay\b/.test(combined)) return 'claymation';
  if (/crochet|estambre|tejido\s+a\s+mano|lana|knitted|yarn\s+diorama/.test(combined)) return 'crochet_3d';
  if (/\blego\b|minifigura|bloques\s+lego/.test(combined)) return 'lego_3d';
  if (/pixar|disney|caricatura\s*3d|mascota\s*3d|animaci[oó]n\s*3d\s*estilizada|personaje\s*3d/.test(combined)) {
    return 'pixar_3d';
  }
  if (/macro\s*producto|tabletop|bodega|guantes\s+negros|packshot|asmr|estudio\s+de\s+producto|comercial\s+de\s+producto|solo\s+producto/.test(combined)) {
    return 'producto_pro';
  }
  return 'ugc_realista';
}

function inferLighting(combined, editingProfile, rawVisual) {
  const explicit = cleanText(rawVisual?.lighting || '', 40);
  if (LIGHTING_STYLES.includes(explicit)) return explicit;
  if (/golden\s*hour|luz\s*dorada|atardecer|luz\s*c[aá]lida\s*de\s*ventana/.test(combined)) return 'golden_hour';
  if (/claroscuro|oscuro|sombras\s*profundas|dram[aá]tic|nocturn|dark\s*luxury|cine\s*35mm/.test(combined) || editingProfile?.colorLook === 'dark_luxury') {
    return 'moody_dramatic';
  }
  if (/cl[ií]nic|hospital|consultorio|blanco\s*limpio|bata\s*blanca/.test(combined) || editingProfile?.colorLook === 'clean_clinical') {
    return 'clinical_bright';
  }
  if (/estudio|softbox|led\s+cenital|high[- ]?key|fondo\s+azul|fondo\s+blanco|pizarr[oó]n/.test(combined)) {
    return 'studio_high_key';
  }
  if (/casa|ba[nñ]o|cocina|sala|cuarto|c[aá]lida/.test(combined)) return 'warm_home';
  return 'natural_daylight';
}

function inferFraming(combined, rawVisual) {
  const explicit = cleanText(rawVisual?.framing || '', 40);
  if (FRAMING_STYLES.includes(explicit)) return explicit;
  if (/pov|primera\s*persona|cenital|manos\s+con\s+guantes|desde\s+arriba/.test(combined)) return 'pov_hands';
  if (/macro|primer[ií]simo\s*plano|mesa|tabletop|textura|vasos/.test(combined)) return 'tabletop_macro';
  if (/selfie|c[aá]mara\s*en\s*mano|frontal\s*celular|rostro\s*cerca/.test(combined)) return 'selfie_closeup';
  if (/plano\s*medio|podcast|entrevista|escritorio|presentador\s+sentado/.test(combined)) return 'medium_talking_head';
  if (/plano\s*abierto|plano\s*general|calle|exterior/.test(combined)) return 'cinematic_wide';
  return 'mixed_dynamic';
}

export function extractVisualDNA(rawSource, analysis = {}, { editingProfile = null, pacingDNA = null } = {}) {
  const parsed = parseRawObject(rawSource) || analysis || {};
  const rawVisual = parsed?.visualDNA && typeof parsed.visualDNA === 'object' ? parsed.visualDNA : {};
  const beats = Array.isArray(analysis?.beats) ? analysis.beats : [];
  const combined = [
    rawVisual.medium || '',
    rawVisual.lightingNotes || '',
    rawVisual.framingNotes || '',
    analysis?.style || '',
    ...beats.map((b) => b?.visual || ''),
  ]
    .join(' ')
    .toLowerCase();

  const recommendedStyleModule = inferStyleModuleFromVisual(analysis, rawVisual);
  const lighting = inferLighting(combined, editingProfile, rawVisual);
  const framing = inferFraming(combined, rawVisual);

  // Detect exact productRevealSec from raw LLM field, beats, or hookTreatment
  let productRevealSec = null;
  if (rawVisual.productRevealSec !== undefined && rawVisual.productRevealSec !== null && Number.isFinite(Number(rawVisual.productRevealSec))) {
    productRevealSec = round2(clamp(Number(rawVisual.productRevealSec), 0, pacingDNA?.durationSec || 300));
  } else if (editingProfile?.hookTreatment?.opensWithProduct) {
    productRevealSec = 0;
  } else {
    for (let i = 0; i < beats.length; i += 1) {
      const vis = String(beats[i]?.visual || '');
      if (PRODUCT_VISUAL_RE.test(vis)) {
        const t = Number(beats[i]?.observedFrom);
        productRevealSec = Number.isFinite(t) ? (i === 0 && t < 1.0 ? 0 : round2(t)) : round2(i * (pacingDNA?.avgShotSeconds || 2.8));
        break;
      }
    }
  }

  let productBeatCount = 0;
  for (const b of beats) {
    if (PRODUCT_VISUAL_RE.test(String(b?.visual || ''))) productBeatCount += 1;
  }
  const productPresenceRatio = beats.length ? round2(productBeatCount / beats.length) : productRevealSec === 0 ? 0.5 : 0;

  const medium =
    cleanText(rawVisual.medium, 180) ||
    cleanText(analysis?.style, 180) ||
    STYLE_MODULES[recommendedStyleModule]?.name ||
    'Video vertical social';

  return {
    medium,
    recommendedStyleModule,
    lighting,
    lightingNotes: cleanText(rawVisual.lightingNotes, 200) || '',
    framing,
    framingNotes: cleanText(rawVisual.framingNotes, 200) || '',
    productRevealSec,
    productPresenceRatio,
    colorLook: editingProfile?.colorLook || 'natural_iphone',
    characters: Array.isArray(analysis?.characters) ? analysis.characters.slice(0, 8).map((c) => cleanText(c, 160)).filter(Boolean) : [],
  };
}

// ---------------------------------------------------------------------------
// 3. Script DNA Extraction & Automatic Matching to 24 AD_FORMATS
// ---------------------------------------------------------------------------

export function detectHookFormula(analysis = {}, { transcript = null, rawScriptDNA = null } = {}) {
  const explicit = cleanText(rawScriptDNA?.hookFormula || analysis?.scriptDNA?.hookFormula || '', 40);
  if (HOOK_FORMULAS.includes(explicit)) return explicit;

  const tr = extractTranscriptInfo(transcript ?? analysis?.transcript);
  const hookText = `${analysis?.hook || ''} ${tr.text.split(/[.!?\n]/)[0] || ''}`.toLowerCase();
  const fullText = `${hookText} ${analysis?.topic || ''} ${analysis?.style || ''}`.toLowerCase();

  if (/\b(3|tres|5|cinco|4|cuatro)\s+(razones|motivos|cosas|errores|pasos|se[nñ]ales|tips)\b|top\s*\d|listicle/.test(hookText)) {
    return 'listicle';
  }
  if (/antes\s*(y|\/)\s*despu|versus|\bvs\b|compar|alternativa\s+com[uú]n|en\s+lugar\s+de|mismo\s+precio/.test(fullText)) {
    return 'comparison';
  }
  if (/ojal[aá]\s+alguien|te\s+juro|pens[eé]\s+que|me\s+daba\s+pena|yo\s+tampoco\s+cre[ií]a|confesi[oó]n|por\s+fin\s+me\s+lleg[oó]|lo\s+ped[ií]\s+esc[eé]ptic/.test(hookText)) {
    return 'confession';
  }
  if (/deja\s+de|no\s+compres|el\s+error|nadie\s+te\s+dijo|mentira|mito|unpopular\s+opinion|problema\s+nunca\s+fue|si\s+te\s+duele|cansado\s+de/.test(hookText)) {
    return 'pain_contrarian';
  }
  if (/mira\s+(esto|c[oó]mo|lo\s+que|la\s+diferencia|la\s+prueba)|en\s+\d+\s+segundos|haz\s+esta\s+prueba|escucha\s+esto|acompa[nñ]ame\s+a\s+empacar|te\s+lo\s+demuestro/.test(hookText)) {
    return 'direct_proof';
  }
  if (/[¿?]|qu[eé]\s+pasar[ií]a|sab[ií]as\s+que|esto\s+es\s+lo\s+que|espera\s+a\s+ver|d[ií]a\s*1/.test(hookText)) {
    return 'curiosity_gap';
  }
  return 'curiosity_gap';
}

const FORMAT_SIGNAL_RULES = Object.freeze({
  skeleton_bathroom_hook: [/esqueleto|skeleton|huesos|calavera/, /d[ií]a\s*1|d[ií]a\s*30|d[ií]a\s*365|espejo\s+del\s+ba[nñ]o/],
  warehouse_gloved_unboxing: [/bodega|guantes\s+negros|nitrilo|empacando\s+pedido|pedido\s*#|almac[eé]n|estanter[ií]a/],
  hospital_medical_drama: [/cl[ií]nica|hospital|consultorio|sala\s+de\s+espera|drama\s+m[eé]dico|doctor.*paciente/],
  whiteboard_2d_explainer: [/pizarr[oó]n|whiteboard|marcador\s+negro|dibujo\s+2d|dibujado\s+a\s+mano|diagrama|palitos/],
  dark_authority_monologue: [/claroscuro|mon[oó]logo|autoridad\s+senior|estudio\s+oscuro|35mm|verdad\s+inc[oó]moda|industria\s+no\s+quiere/],
  podcast_studio_clip: [/podcast|micr[oó]fono\s+boom|entrevista\s+en\s+estudio|panel\s+ac[uú]stico|clip\s+de\s+podcast/],
  low_angle_temptation_pov: [/[aá]ngulo\s+(ultra[- ]?)?bajo|refrigerador|caj[oó]n|tentaci[oó]n|11\s+de\s+la\s+noche|antojo/],
  biocgi_internal_mechanism: [/bio-?cgi|zack\s*d|mecanismo\s+interno|por\s+dentro|macro\s+cient[ií]fico|corte\s+transversal|microsc[oó]p/],
  slice_of_life_skit: [/dos\s+personas|di[aá]logo|barber[ií]a|caf[eé]|amigos\s+hablando|qu[eé]\s+est[aá]s\s+usando/],
  kitchen_science_demo: [/experimento|dos\s+vasos|agua\s+en\s+vaso|prueba\s+casera|barra\s+de\s+cocina|met[aá]fora\s+visual/],
  kitchen_ingredient_educator: [/voltea\s+la\s+etiqueta|ingrediente\s+real|relleno\s+barato|etiqueta|componentes\s+en\s+mesa/],
  pixar_mascot_battle: [/pixar|mascota\s*3d|villano|superh[eé]roe|batalla|personaje\s*3d\s+animado/],
  golden_hour_editorial_hero: [/golden\s*hour|luz\s+dorada|editorial|skincare\s+lujo|rutina\s+de\s+ma[nñ]ana|s[eé]rum|perfume/],
  ugc_pas_confession: [/confesi[oó]n|ojal[aá]\s+alguien|pens[eé]\s+que\s+era\s+normal|selfie\s+ugc|batallas\s+con|te\s+juro/],
  us_vs_them_split: [/nosotros\s+vs|alternativa\s+com[uú]n|split\s*screen|mitad\s+y\s+mitad|versus|\bvs\b|gen[eé]rico\s+contra/],
  three_reasons_listicle: [/\b(3|tres)\s+(razones|motivos|cosas)\b|listicle|raz[oó]n\s*(1|2|3|uno|dos|tres)/],
  tiktok_comment_reply: [/comentario|me\s+preguntaron|respond(o|iendo)\s+a|para\s+los\s+que\s+comentaron|buena\s+pregunta/],
  founder_story_bts: [/fundador|cre[eé]\s+esta\s+marca|prototipos|taller|detr[aá]s\s+de\s+c[aá]maras|meses\s+dise[nñ]ando/],
  before_after_proof: [/antes\s*(y|\/)\s*despu[eé]s|transformaci[oó]n|sin\s+tallar|desde\s+el\s+primer\s+uso|c[oó]mo\s+estaba.*c[oó]mo\s+qued[oó]/],
  unboxing_first_reaction: [/unboxing|por\s+fin\s+me\s+lleg[oó]|acaba\s+de\s+llegar|abriendo\s+(la\s+)?caja|primera\s+reacci[oó]n|veamos\s+si\s+cumple/],
  street_vox_pop_test: [/entrevista\s+callejera|en\s+la\s+calle|desconocidos|vox\s+pop|cu[aá]nto\s+crees\s+que\s+cuesta|micr[oó]fono\s+en\s+calle/],
  myth_buster_contrarian: [/deja\s+de\s+(comprar|hacer|usar)|rompe[- ]?mitos|mito\s+popular|unpopular\s+opinion|el\s+problema\s+nunca\s+fue/],
  green_screen_reaction: [/pantalla\s+verde|green\s+screen|acaban\s+de\s+publicar|sab[ií]as\s+que\s+\d+|estad[ií]stica|noticia\s+viral/],
  asmr_sensory_macro: [/\basmr\b|sensorial|macro\s+extremo|gotas|espuma|vapor|escucha\s+esto|textura\s+hipn[oó]tica/],
});

const HOOK_TO_FORMAT_AFFINITY = Object.freeze({
  listicle: ['three_reasons_listicle'],
  comparison: ['us_vs_them_split', 'before_after_proof', 'kitchen_science_demo', 'kitchen_ingredient_educator'],
  confession: ['ugc_pas_confession', 'founder_story_bts', 'unboxing_first_reaction', 'low_angle_temptation_pov'],
  pain_contrarian: ['myth_buster_contrarian', 'dark_authority_monologue', 'hospital_medical_drama', 'whiteboard_2d_explainer'],
  direct_proof: ['before_after_proof', 'kitchen_science_demo', 'warehouse_gloved_unboxing', 'asmr_sensory_macro', 'tiktok_comment_reply'],
  curiosity_gap: ['skeleton_bathroom_hook', 'biocgi_internal_mechanism', 'green_screen_reaction', 'podcast_studio_clip', 'street_vox_pop_test'],
});

export function matchReferenceToAdFormat(
  analysis = {},
  { transcript = null, visualDNA = null, pacingDNA = null, editingProfile = null, rawScriptDNA = null } = {},
) {
  const tr = extractTranscriptInfo(transcript ?? analysis?.transcript);
  const hookFormula = detectHookFormula(analysis, { transcript: tr, rawScriptDNA });
  const explicitId = cleanText(rawScriptDNA?.matchedFormatId || analysis?.scriptDNA?.matchedFormatId || '', 64);

  const haystack = [
    analysis?.topic || '',
    analysis?.hook || '',
    analysis?.style || '',
    analysis?.cta || '',
    tr.text,
    ...(Array.isArray(analysis?.characters) ? analysis.characters : []),
    ...(Array.isArray(analysis?.beats) ? analysis.beats.map((b) => b?.visual || '') : []),
  ]
    .join(' ')
    .toLowerCase();

  let best = null;

  for (const fmt of AD_FORMATS) {
    let score = 0;
    const reasons = [];

    if (explicitId && fmt.id === explicitId) {
      score += 45;
      reasons.push('Coincidencia directa del análisis de referencia');
    }

    // 1. Direct format pattern signals (strongest deterministic signal)
    const rules = FORMAT_SIGNAL_RULES[fmt.id] || [];
    let ruleHits = 0;
    for (const re of rules) {
      if (re.test(haystack)) ruleHits += 1;
    }
    if (ruleHits > 0) {
      score += ruleHits * 28;
      reasons.push(`Señales narrativas/visuales de "${fmt.name}"`);
    }

    // 2. Visual style module alignment
    if (visualDNA?.recommendedStyleModule && fmt.recommendedStyleModule === visualDNA.recommendedStyleModule) {
      const isSpecialized = visualDNA.recommendedStyleModule !== 'ugc_realista';
      score += isSpecialized ? 22 : 6;
      if (isSpecialized) reasons.push(`Estilo visual ${visualDNA.recommendedStyleModule}`);
    }

    // 3. Hook formula affinity
    const affinityIds = HOOK_TO_FORMAT_AFFINITY[hookFormula] || [];
    const affIdx = affinityIds.indexOf(fmt.id);
    if (affIdx === 0) {
      score += 18;
      reasons.push(`Fórmula de hook ${hookFormula}`);
    } else if (affIdx > 0) {
      score += 10;
    }

    // 4. Editing preset alignment
    if (editingProfile?.presetId && fmt.recommendedEditingStyle === editingProfile.presetId) {
      score += 10;
      reasons.push(`Preset de edición ${editingProfile.presetId}`);
    }

    // 5. Pacing proximity
    if (pacingDNA?.avgShotSeconds) {
      const diff = Math.abs(fmt.avgCutSeconds - pacingDNA.avgShotSeconds);
      if (diff <= 0.35) score += 6;
      else if (diff <= 0.7) score += 3;
    }

    // 6. Keyword overlap with bestFor tags
    let tagHits = 0;
    for (const tag of fmt.bestFor || []) {
      const cleanTag = String(tag).replace(/-/g, ' ');
      if (cleanTag.length >= 4 && haystack.includes(cleanTag)) tagHits += 1;
    }
    if (tagHits > 0) {
      score += Math.min(12, tagHits * 4);
    }

    if (!best || score > best.score) {
      best = { format: fmt, score, reasons };
    }
  }

  // Fallback to ugc_pas_confession if no meaningful signal matched
  const fallbackFmt = getAdFormatById('ugc_pas_confession') || AD_FORMATS[0];
  const chosen = best && best.score >= 12 ? best.format : fallbackFmt;
  const rawScore = best && best.score >= 12 ? best.score : 12;
  const confidence = round2(clamp(rawScore / 70, 0.35, 0.99));

  return {
    matchedFormatId: chosen.id,
    matchedFormatName: chosen.name,
    scriptFramework: chosen.scriptFramework,
    funnelStage: chosen.funnelStage,
    matchConfidence: confidence,
    matchReasons: (best && best.score >= 12 && best.reasons.length ? best.reasons : ['Estructura universal directa UGC PAS']).slice(0, 4),
  };
}

function inferBeatRole(index, total, visual, { productRevealIdx, hookFormula }) {
  if (index === 0) return 'hook';
  if (index === total - 1 && total >= 3) return 'cta';
  const v = String(visual || '').toLowerCase();
  if (/oferta|garant[ií]a|link|bot[oó]n|compra|ordena|env[ií]o|descuento/.test(v) && index >= total - 2) return 'cta';
  if (index === productRevealIdx) return 'mechanism';
  if (/antes|dolor|problema|frustra|falla|error|sarro|mancha|cansad/.test(v)) return 'agitate';
  if (/despu[eé]s|resultado|prueba|cambio|testimonio|pedidos|limpio|feliz/.test(v)) return 'proof';
  if (hookFormula === 'listicle') return `reason_${Math.min(3, index)}`;
  if (hookFormula === 'comparison') return index === 1 ? 'agitate' : 'proof';
  const ratio = index / Math.max(1, total - 1);
  if (ratio < 0.38) return 'agitate';
  if (ratio < 0.65) return 'mechanism';
  return 'proof';
}

function inferToneAndPersona(analysis, editingProfile, visualDNA, rawScriptDNA) {
  const explicitTone = cleanText(rawScriptDNA?.tone || '', 40);
  const styleLower = `${analysis?.style || ''} ${analysis?.hook || ''} ${analysis?.topic || ''}`.toLowerCase();
  let tone = TONE_STYLES.includes(explicitTone) ? explicitTone : '';
  if (!tone) {
    if (editingProfile?.presetId === 'clinical_authority' || /doctor|cl[ií]nic|cient[ií]fic|zack/.test(styleLower)) {
      tone = 'clinical_expert';
    } else if (editingProfile?.presetId === 'editorial_minimal' || /lujo|editorial|minimal/.test(styleLower)) {
      tone = 'editorial_luxury';
    } else if (editingProfile?.presetId === 'cinematic_story' || /documental|cinematogr|nost[aá]lgic/.test(styleLower)) {
      tone = 'cinematic_emotional';
    } else if (['hormozi_bold', 'direct_response_dr', 'dynamic_product_promo'].includes(editingProfile?.presetId)) {
      tone = 'urgent_direct_response';
    } else if (['skeleton_3d', 'pixar_3d', 'claymation', 'lego_3d'].includes(visualDNA?.recommendedStyleModule)) {
      tone = 'playful_viral';
    } else {
      tone = 'conversational_ugc';
    }
  }

  const persona =
    cleanText(rawScriptDNA?.persona, 160) ||
    cleanText(analysis?.characters?.[0], 160) ||
    (tone === 'clinical_expert'
      ? 'Especialista claro y confiable explicando causa-efecto'
      : tone === 'editorial_luxury'
        ? 'Voz aspiracional serena y minimalista'
        : tone === 'urgent_direct_response'
          ? 'Presentador directo de respuesta directa con ritmo enérgico'
          : tone === 'playful_viral'
            ? 'Narrador ágil con ritmo viral de storytelling'
            : 'Creador cercano en español LATAM hablando natural a cámara');

  return { tone, persona };
}

function inferVoiceVisualRelation(analysis, transcriptInfo, editingProfile, visualDNA, rawScriptDNA) {
  const explicit = cleanText(rawScriptDNA?.voiceVisualRelation || '', 40);
  if (VOICE_VISUAL_MODES.includes(explicit)) return explicit;
  if (transcriptInfo.mode === 'declared_silent') return 'text_and_visual_only';
  const opensWithFace = Boolean(editingProfile?.hookTreatment?.opensWithFace);
  const hasProductDemo = (visualDNA?.productPresenceRatio || 0) >= 0.25 || visualDNA?.productRevealSec !== null;
  if (['zack_d_3d', 'producto_pro', 'crochet_3d', 'claymation', 'pixar_3d', 'skeleton_3d'].includes(visualDNA?.recommendedStyleModule)) {
    return 'voiceover_broll';
  }
  if (opensWithFace && hasProductDemo) return 'hybrid_face_and_demo';
  if (opensWithFace) return 'talking_head_direct';
  return 'voiceover_broll';
}

const SCREEN_UI_RE =
  /pantalla|screen|interfaz|\bui\b|comentario|notificaci[oó]n|gr[aá]fic|estad[ií]stica|pizarr[oó]n|whiteboard|split\s*screen|captura|tabla|end\s*card|precio|descuento\s*en\s*pantalla/i;
const DIALOGUE_NATIVE_RE =
  /podcast|micr[oó]fono|shure|entrevista|habla(ndo)?\s+a\s+c[aá]mara|talking\s*head|mon[oó]logo|respondiendo|directo\s+a\s+c[aá]mara|vox\s*pop/i;
const BROLL_METAPHOR_RE =
  /met[aá]fora|corte\s+transversal|bio-?cgi|microsc[oó]p|vasos|experimento|anatom[ií]a|mecanismo\s+interno|por\s+dentro|sarro|chorro|textura|espuma|gotas|b-?roll|reloj|laboratorio/i;
const PRODUCT_HYPERMOTION_RE =
  /macro|tabletop|packshot|solo\s+producto|empacando|guantes\s+negros|etiqueta|frasco\s+en\s+primer\s+plano|empaque\s+final|garant[ií]a|cierre\s+con\s+oferta|unbox/i;

export function classifyBeatClipType(
  beat = {},
  { voiceVisualRelation = 'hybrid_face_and_demo', matchedFormatId = '', styleModule = 'ugc_realista', isLast = false, showProduct = false } = {},
) {
  const explicit = cleanText(beat?.clipType || '', 40);
  if (CLIP_TYPES.includes(explicit)) return explicit;

  const visual = String(beat?.visual || beat?.visualSummary || beat?.goal || '').toLowerCase();
  const role = String(beat?.role || '').toLowerCase();

  if (
    SCREEN_UI_RE.test(visual) ||
    matchedFormatId === 'whiteboard_2d_explainer' ||
    (matchedFormatId === 'green_screen_reaction' && /noticia|estad[ií]stica|pantalla|art[ií]culo/.test(visual))
  ) {
    return 'screen_ui_graphic';
  }

  if (
    DIALOGUE_NATIVE_RE.test(visual) ||
    (matchedFormatId === 'podcast_studio_clip' && !showProduct) ||
    (voiceVisualRelation === 'talking_head_direct' && !showProduct && !BROLL_METAPHOR_RE.test(visual))
  ) {
    return 'dialogue_native_audio';
  }

  if (
    showProduct &&
    (PRODUCT_HYPERMOTION_RE.test(visual) ||
      styleModule === 'producto_pro' ||
      (isLast && role === 'cta' && !/habla|rostro|selfie|persona|creador/.test(visual)))
  ) {
    return 'product_hypermotion';
  }

  if (BROLL_METAPHOR_RE.test(visual) || (styleModule === 'zack_d_3d' && !showProduct)) {
    return 'broll_metaphor';
  }

  if (showProduct && !/persona|rostro|mujer|hombre|creador|presentador|personaje|esqueleto|minifigura|doctor/.test(visual)) {
    return 'product_hypermotion';
  }

  return 'character_performance';
}

export function buildProductionPlan({ scriptDNA = {}, visualDNA = {}, pacingDNA = {}, editingProfile = {} } = {}) {
  const beatSeq = Array.isArray(scriptDNA?.beatSequence) ? scriptDNA.beatSequence : [];
  const clipTypeMix = {
    character_performance: 0,
    dialogue_native_audio: 0,
    product_hypermotion: 0,
    broll_metaphor: 0,
    screen_ui_graphic: 0,
  };
  let continueCount = 0;
  for (const b of beatSeq) {
    const ct = CLIP_TYPES.includes(b?.clipType) ? b.clipType : 'character_performance';
    clipTypeMix[ct] += 1;
    if (b?.transition === 'continue') continueCount += 1;
  }

  const totalBeats = beatSeq.length;
  const dialogueBeats = clipTypeMix.dialogue_native_audio;
  const characterBeats = clipTypeMix.character_performance + dialogueBeats;
  const distinctTypes = Object.values(clipTypeMix).filter((n) => n > 0).length;

  const isPodcastOrTalkingHead =
    scriptDNA?.matchedFormatId === 'podcast_studio_clip' ||
    scriptDNA?.voiceVisualRelation === 'talking_head_direct' ||
    (totalBeats > 0 && dialogueBeats >= Math.max(1, Math.ceil(totalBeats * 0.4)));

  const recommendedAudioMode = isPodcastOrTalkingHead ? 'native_h3_audio' : 'tts_voiceover';

  const needsHeroCharacterSheet = Boolean(
    characterBeats >= 2 ||
      (characterBeats >= 1 && Array.isArray(visualDNA?.characters) && visualDNA.characters.length > 0),
  );

  const specialized3D = ['skeleton_3d', 'zack_d_3d', 'claymation', 'crochet_3d', 'pixar_3d', 'lego_3d'].includes(
    visualDNA?.recommendedStyleModule,
  );
  const rawComplexity =
    2 +
    distinctTypes +
    (pacingDNA?.shotCount >= 8 ? 2 : pacingDNA?.shotCount >= 5 ? 1 : 0) +
    (specialized3D ? 2 : 0) +
    (continueCount > 0 ? 1 : 0) +
    (recommendedAudioMode === 'native_h3_audio' ? 1 : 0);
  const complexityScore = clamp(Math.round(rawComplexity), 1, 10);

  return {
    complexityScore,
    recommendedAudioMode,
    needsHeroCharacterSheet,
    antiDegradationRule:
      'Max 2 chained continue hops per shot block; reset to a fresh Hero Character Sheet or Product keyframe on beat 3+ to avoid latent drift.',
    smartResolutionRule:
      'Smart 720p v3: render 720p native for product/label close-ups, native-audio podcast/talking-head scenes, and wide/full-body/mirror/two-shot frames; use 480p+2D upscale for tight B-roll & Bio-CGI; route pure product_hypermotion packs through $0 CPU 2x supersampled FFmpeg.',
    lightingVarietyRule:
      'Vary lighting per act (crisp morning/office -> neutral window/clinical -> clean balanced commercial studio); ban repetitive golden-hour or yellow/amber AI haze across every scene.',
    clipTypeMix,
    recommendedColorLook:
      recommendedAudioMode === 'native_h3_audio'
        ? 'podcast_8k_look'
        : editingProfile?.colorLook || visualDNA?.colorLook || 'neutral_crisp_8k',
  };
}

export function extractScriptDNA(
  rawSource,
  analysis = {},
  { transcript = null, pacingDNA = null, editingProfile = null, visualDNA = null } = {},
) {
  const parsed = parseRawObject(rawSource) || analysis || {};
  const rawScript = parsed?.scriptDNA && typeof parsed.scriptDNA === 'object' ? parsed.scriptDNA : {};
  const tr = extractTranscriptInfo(transcript ?? analysis?.transcript);
  const hookFormula = detectHookFormula(analysis, { transcript: tr, rawScriptDNA: rawScript });
  const match = matchReferenceToAdFormat(analysis, {
    transcript: tr,
    visualDNA,
    pacingDNA,
    editingProfile,
    rawScriptDNA: rawScript,
  });
  const { tone, persona } = inferToneAndPersona(analysis, editingProfile, visualDNA, rawScript);
  const voiceVisualRelation = inferVoiceVisualRelation(analysis, tr, editingProfile, visualDNA, rawScript);

  const beats = Array.isArray(analysis?.beats) ? analysis.beats : [];
  const rawBeatRoles = Array.isArray(rawScript.beatRoles) ? rawScript.beatRoles : [];
  const wordsPerSec = pacingDNA?.spokenWpm && pacingDNA.spokenWpm > 0 ? pacingDNA.spokenWpm / 60 : 2.65;

  let productRevealIdx = -1;
  beats.forEach((b, idx) => {
    if (productRevealIdx < 0 && PRODUCT_VISUAL_RE.test(String(b?.visual || ''))) {
      productRevealIdx = idx;
    }
  });

  const beatSequence = beats.length
    ? beats.map((b, idx) => {
        const from = Number.isFinite(Number(b?.observedFrom))
          ? round2(Number(b.observedFrom))
          : round2(idx * (pacingDNA?.avgShotSeconds || 2.8));
        const nextFrom = Number(beats[idx + 1]?.observedFrom);
        const to = Number.isFinite(Number(b?.observedTo))
          ? round2(Number(b.observedTo))
          : Number.isFinite(nextFrom)
            ? round2(nextFrom)
            : round2(from + (pacingDNA?.avgShotSeconds || 2.8));
        const dur = round2(clamp(Math.max(to - from, Number.isFinite(nextFrom) ? nextFrom - from : 0) || (pacingDNA?.avgShotSeconds || 2.8), 1.0, 12.0));
        const role =
          cleanText(rawBeatRoles[idx] || b?.role || '', 32).toLowerCase() ||
          inferBeatRole(idx, beats.length, b?.visual, { productRevealIdx, hookFormula });
        const showProduct = Boolean(
          b?.showProduct ?? (PRODUCT_VISUAL_RE.test(String(b?.visual || '')) || (idx === 0 && editingProfile?.hookTreatment?.opensWithProduct)),
        );
        const wordBudget =
          tr.mode === 'declared_silent'
            ? 0
            : Math.max(4, Math.min(18, Math.round(dur * wordsPerSec)));
        const visualSummary = cleanText(b?.visual || b?.visualSummary || '', 240);
        const clipType = classifyBeatClipType(
          { ...b, role, visualSummary },
          {
            voiceVisualRelation,
            matchedFormatId: match.matchedFormatId,
            styleModule: visualDNA?.recommendedStyleModule || 'ugc_realista',
            isLast: idx === beats.length - 1,
            showProduct,
          },
        );
        return {
          index: idx + 1,
          id: b?.id || `B${idx + 1}`,
          role,
          clipType,
          observedFrom: from,
          observedTo: to,
          durationSec: dur,
          wordBudget,
          showProduct,
          transition: idx === 0 ? 'cut' : b?.transition === 'continue' ? 'continue' : 'cut',
          visualSummary,
        };
      })
    : (getAdFormatById(match.matchedFormatId)?.beatBlueprint || []).map((b, idx, arr) => {
        const showProduct = Boolean(b.showProduct);
        const visualSummary = cleanText(b.goal || b.label || '', 240);
        const clipType = classifyBeatClipType(
          { ...b, visualSummary },
          {
            voiceVisualRelation,
            matchedFormatId: match.matchedFormatId,
            styleModule: visualDNA?.recommendedStyleModule || 'ugc_realista',
            isLast: idx === arr.length - 1,
            showProduct,
          },
        );
        return {
          index: idx + 1,
          id: `B${idx + 1}`,
          role: b.role,
          clipType,
          observedFrom: round2(idx * (b.durationSec || 2.8)),
          observedTo: round2((idx + 1) * (b.durationSec || 2.8)),
          durationSec: round2(b.durationSec || 2.8),
          wordBudget: Number(b.maxWords || 10),
          showProduct,
          transition: 'cut',
          visualSummary,
        };
      });

  const roleSequence = beatSequence.map((b) => b.role);
  const persuasionFramework = cleanText(rawScript.persuasionFramework, 80) || match.scriptFramework;

  return {
    hookFormula,
    hookFormulaLabel: HOOK_FORMULA_LABELS[hookFormula] || hookFormula,
    persuasionFramework,
    matchedFormatId: match.matchedFormatId,
    matchedFormatName: match.matchedFormatName,
    funnelStage: match.funnelStage,
    matchConfidence: match.matchConfidence,
    matchReasons: match.matchReasons,
    tone,
    persona,
    voiceVisualRelation,
    roleSequence,
    beatSequence,
    originalHook: cleanText(analysis?.hook || rawScript.originalHook || '', 300),
    originalCta: cleanText(analysis?.cta || rawScript.originalCta || '', 240),
  };
}

// ---------------------------------------------------------------------------
// 4. Unified Builder: `buildReferenceBlueprint`
// ---------------------------------------------------------------------------

export function summarizeBlueprintForUI(blueprint) {
  if (!blueprint || typeof blueprint !== 'object') return null;
  const p = blueprint.pacingDNA || {};
  const e = blueprint.editingProfile || {};
  const s = blueprint.scriptDNA || {};
  const v = blueprint.visualDNA || {};
  const presetName = EDITING_STYLE_PRESETS[e.presetId]?.name || e.presetId || 'TikTok UGC';
  const styleName = STYLE_MODULES[v.recommendedStyleModule]?.name || v.recommendedStyleModule || 'UGC Realista';
  const wpmStr = p.spokenWpm === 0 ? 'Sin voz (visual)' : p.spokenWpm ? `${p.spokenWpm} WPM` : 'Ritmo natural';
  return {
    headline: `ADN clonado: ${s.matchedFormatName || 'Anuncio Direct Response'}`,
    pacingBadge: `⏱ ${p.avgShotSeconds || 2.8}s/corte · Hook ${p.hookDurationSec || 2.5}s · ${wpmStr}`,
    editingBadge: `✂️ ${presetName} · ${e.pacing?.transition || 'hard_cut'} · ${e.colorLook || 'natural_iphone'}`,
    formatBadge: `🧠 ${s.hookFormulaLabel || s.hookFormula || 'Curiosity Gap'} · ${s.persuasionFramework || 'PAS'}`,
    visualBadge: `🎬 ${styleName}${v.productRevealSec !== null && v.productRevealSec !== undefined ? ` · Producto en ${v.productRevealSec}s` : ''}`,
    roleFlow: Array.isArray(s.roleSequence) && s.roleSequence.length ? s.roleSequence.join(' → ') : 'hook → agitate → mechanism → proof → cta',
  };
}

/**
 * Normalize and combine any reference analysis + optional exact FFmpeg cut timestamps
 * and transcript into the canonical Reference Blueprint v2 schema.
 *
 * Idempotent: passing an existing `referenceBlueprint` preserves its fields while
 * letting new `cutTimestamps` / `transcript` / `durationSec` refine `pacingDNA`.
 */
export function buildReferenceBlueprint(
  analysisInput,
  { transcript = null, cutTimestamps = null, durationSec = null, audioProfile = null, source = null, rawSource = null } = {},
) {
  const parsed = parseRawObject(analysisInput) || {};
  const isAlreadyBlueprint =
    parsed.version === BLUEPRINT_VERSION &&
    parsed.pacingDNA &&
    parsed.editingProfile &&
    parsed.scriptDNA &&
    parsed.visualDNA;

  if (isAlreadyBlueprint && cutTimestamps == null && transcript == null && durationSec == null && audioProfile == null) {
    const productionPlan =
      parsed.productionPlan ||
      buildProductionPlan({
        scriptDNA: parsed.scriptDNA,
        visualDNA: parsed.visualDNA,
        pacingDNA: parsed.pacingDNA,
        editingProfile: parsed.editingProfile,
      });
    return {
      ...parsed,
      productionPlan,
      summary: parsed.summary || summarizeBlueprintForUI(parsed),
    };
  }

  const normalizedAnalysis = isAlreadyBlueprint
    ? {
        topic: parsed.topic || '',
        hook: parsed.hook || parsed.scriptDNA?.originalHook || '',
        style: parsed.style || parsed.visualDNA?.medium || '',
        cta: parsed.cta || parsed.scriptDNA?.originalCta || '',
        characters: parsed.visualDNA?.characters || [],
        beats: (parsed.scriptDNA?.beatSequence || []).map((b) => ({
          id: b.id,
          role: b.role,
          clipType: b.clipType,
          observedFrom: b.observedFrom,
          observedTo: b.observedTo,
          visual: b.visualSummary,
          transition: b.transition,
          showProduct: b.showProduct,
        })),
        editingProfile: parsed.editingProfile,
        scriptDNA: parsed.scriptDNA,
        visualDNA: parsed.visualDNA,
        pacingDNA: parsed.pacingDNA,
      }
    : parsed;

  const pacingDNA = extractPacingDNA(normalizedAnalysis, {
    transcript,
    cutTimestamps,
    durationSec,
    audioProfile,
    source: source || normalizedAnalysis.source || null,
  });

  const baseEditingProfile = extractEditingProfile(rawSource || normalizedAnalysis, normalizedAnalysis);
  const editingProfile =
    pacingDNA.cutSource === 'ffmpeg_exact'
      ? {
          ...baseEditingProfile,
          pacing: {
            ...baseEditingProfile.pacing,
            avgShotSeconds: round2(clamp(pacingDNA.avgShotSeconds, 1.0, 10.0)),
            cutRhythm: pacingDNA.cutRhythm,
          },
        }
      : baseEditingProfile;

  const visualDNA = extractVisualDNA(rawSource || normalizedAnalysis, normalizedAnalysis, {
    editingProfile,
    pacingDNA,
  });

  const scriptDNA = extractScriptDNA(rawSource || normalizedAnalysis, normalizedAnalysis, {
    transcript,
    pacingDNA,
    editingProfile,
    visualDNA,
  });

  const productionPlan = buildProductionPlan({
    scriptDNA,
    visualDNA,
    pacingDNA,
    editingProfile,
  });

  const blueprint = {
    version: BLUEPRINT_VERSION,
    topic: cleanText(normalizedAnalysis.topic || '', 300),
    hook: cleanText(normalizedAnalysis.hook || scriptDNA.originalHook || '', 300),
    style: cleanText(normalizedAnalysis.style || visualDNA.medium || '', 500),
    cta: cleanText(normalizedAnalysis.cta || scriptDNA.originalCta || '', 240),
    pacingDNA,
    editingProfile,
    scriptDNA,
    visualDNA,
    productionPlan,
    // Keep lightweight legacy mirrors so older consumers reading `.pacing` still work seamlessly
    pacing: {
      avgShotSeconds: pacingDNA.avgShotSeconds,
      cutRhythm: pacingDNA.cutRhythm,
      transition: editingProfile.pacing.transition,
    },
  };

  blueprint.summary = summarizeBlueprintForUI(blueprint);
  return blueprint;
}

// ---------------------------------------------------------------------------
// 5. Prompt Directives for Script Engine v2 & Storyboard Director
// ---------------------------------------------------------------------------

/**
 * Generates a high-signal Spanish directive to inject into `buildCopywriterSystemPrompt`
 * so the Copywriter clones exact pacing, WPM, hook formula, beat roles, and product reveal
 * while adapting 100% to the client's real product (never copying competitor claims).
 */
export function toScriptEngineDirective(blueprintInput, { targetSeconds = null } = {}) {
  if (!blueprintInput || typeof blueprintInput !== 'object') return '';
  const bp =
    blueprintInput.version === BLUEPRINT_VERSION
      ? blueprintInput
      : buildReferenceBlueprint(blueprintInput);

  const p = bp.pacingDNA || {};
  const e = bp.editingProfile || {};
  const s = bp.scriptDNA || {};
  const v = bp.visualDNA || {};
  const plan =
    bp.productionPlan ||
    buildProductionPlan({ scriptDNA: s, visualDNA: v, pacingDNA: p, editingProfile: e });

  const effTarget = Number(targetSeconds) || p.durationSec || 35;
  const targetCuts = Math.max(4, Math.min(20, Math.round(effTarget / (p.avgShotSeconds || 2.8))));

  const beatLines = (s.beatSequence || [])
    .slice(0, 12)
    .map(
      (b) =>
        `  ${b.index}. [${String(b.role || 'beat').toUpperCase()}] (clipType=${b.clipType || 'character_performance'}, ~${b.durationSec}s, ~${b.wordBudget} palabras, transición=${b.transition}, producto=${b.showProduct ? 'SÍ' : 'NO'})${b.visualSummary ? `: ${b.visualSummary}` : ''}`,
    )
    .join('\n');

  const audioDirective =
    plan.recommendedAudioMode === 'native_h3_audio'
      ? 'native_h3_audio (Podcast/Talking-Head: usa diálogo natural en español mexicano entre comillas en escenas dialogue_native_audio con lip-sync directo y reserva TTS solo para end-card/producto)'
      : 'tts_voiceover (locución sobre B-roll silencioso: exige mouth closed / silent expressive acting en escenas sin diálogo nativo)';

  return [
    'ADN COMPLETO DE VIDEO DE REFERENCIA A CLONAR (Reference Blueprint v2):',
    `- RITMO EXACTO (${p.cutSource === 'ffmpeg_exact' ? 'medido en FFmpeg' : 'observado en referencia'}): ~${p.avgShotSeconds}s por corte (${p.cutRhythm}, curva=${p.pacingCurve}), hook de apertura en ${p.hookDurationSec}s, ~${targetCuts} cortes para ${effTarget}s.`,
    `- VELOCIDAD HABLADA: ${p.spokenWpm === 0 ? 'Referencia silenciosa/visual (usa frases ultra breves)' : p.spokenWpm ? `~${p.spokenWpm} palabras/minuto (~${p.wordsPerShot} palabras por corte)` : `~${p.wordsPerShot} palabras por corte`}.`,
    `- FÓRMULA DE HOOK DETECTADA: ${s.hookFormula} (${s.hookFormulaLabel}) | Framework persuasivo: ${s.persuasionFramework} | Formato equivalente: ${s.matchedFormatName} (${s.matchedFormatId}).`,
    s.originalHook ? `- Estructura de hook original (REPLICA la mecánica psicológica para el producto del cliente, NO copies palabras de la competencia): "${s.originalHook}"` : '',
    `- TONO Y PERSONA: ${s.tone} — ${s.persona} | Relación voz-vs-imagen: ${s.voiceVisualRelation}.`,
    `- ESTILO DE EDICIÓN OBJETIVO: preset=${e.presetId}, transición=${e.pacing?.transition || 'hard_cut'}, subtítulos=${e.subtitleStyle?.position || 'bottom'}/${e.subtitleStyle?.animation || 'none'} (máx ${e.subtitleStyle?.maxWordsPerChunk || 4} palabras), banner superior=${e.hookTreatment?.hasTopBanner ? 'SÍ' : 'NO'}, abre con cara=${e.hookTreatment?.opensWithFace ? 'SÍ' : 'NO'}, abre con producto=${e.hookTreatment?.opensWithProduct ? 'SÍ' : 'NO'}.`,
    `- ESTILO VISUAL Y REVELACIÓN DE PRODUCTO: ${v.medium} (módulo=${v.recommendedStyleModule}, iluminación=${v.lighting}, encuadre=${v.framing}, producto entra en ${v.productRevealSec !== null && v.productRevealSec !== undefined ? `${v.productRevealSec}s` : 'mitad del anuncio'}).`,
    `- PLAN DE PRODUCCIÓN (5 Clip Types: character_performance | dialogue_native_audio | product_hypermotion | broll_metaphor | screen_ui_graphic): complejidad=${plan.complexityScore}/10, modoAudio=${audioDirective}, heroCharacterSheet=${plan.needsHeroCharacterSheet ? 'SÍ' : 'NO'}.`,
    `- REGLAS TÉCNICAS DE PRODUCCIÓN: Smart 720p v3 (720p nativo en producto/wide/full-body/mirror/podcast/nativeAudio; product_hypermotion en FFmpeg CPU $0) | Anti-degradación: máximo 2 saltos "continue" encadenados (reinicia a keyframe fresco en el 3ro) | Iluminación variada por acto (prohibida neblina amarilla/golden-hour repetitiva en todas las escenas).`,
    s.roleSequence?.length ? `- SECUENCIA NARRATIVA OBLIGATORIA: ${s.roleSequence.join(' → ')}.` : '',
    beatLines ? `- MAPA BEAT-POR-BEAT DE LA REFERENCIA (adapta cada bloque 100% al producto del cliente):\n${beatLines}` : '',
    '- REGLA DE SEGURIDAD: clona ritmo, duración de hook, fórmula persuasiva y energía visual; NUNCA copies marcas ajenas, rostros ajenos ni afirmaciones médicas sin respaldo.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Generates an English visual continuity directive for Stage 2 (`buildStoryboardDirectorPrompt`).
 */
export function toStoryboardDirectorDirective(blueprintInput) {
  if (!blueprintInput || typeof blueprintInput !== 'object') return '';
  const bp =
    blueprintInput.version === BLUEPRINT_VERSION
      ? blueprintInput
      : buildReferenceBlueprint(blueprintInput);

  const p = bp.pacingDNA || {};
  const e = bp.editingProfile || {};
  const v = bp.visualDNA || {};
  const s = bp.scriptDNA || {};
  const plan =
    bp.productionPlan ||
    buildProductionPlan({ scriptDNA: s, visualDNA: v, pacingDNA: p, editingProfile: e });

  const mixSummary = Object.entries(plan.clipTypeMix || {})
    .filter(([, count]) => count > 0)
    .map(([k, count]) => `${k}=${count}`)
    .join(', ');

  return [
    'REFERENCE VISUAL BLUEPRINT TO CLONE (adapt 100% to the client product, never copy competitor logos/people):',
    `- Visual medium & style module: ${v.medium} (module: ${v.recommendedStyleModule}, color look: ${v.colorLook}).`,
    `- Lighting & framing signature: lighting=${v.lighting}${v.lightingNotes ? ` (${v.lightingNotes})` : ''}, framing=${v.framing}${v.framingNotes ? ` (${v.framingNotes})` : ''}.`,
    `- Pacing & camera energy: ~${p.avgShotSeconds}s per shot (${p.cutRhythm}), primary edit transition=${e.pacing?.transition || 'hard_cut'}, hook duration=${p.hookDurationSec}s.`,
    `- Opening & product reveal timing: opensWithFace=${Boolean(e.hookTreatment?.opensWithFace)}, opensWithProduct=${Boolean(e.hookTreatment?.opensWithProduct)}, productRevealSec=${v.productRevealSec !== null && v.productRevealSec !== undefined ? `${v.productRevealSec}s` : 'mid-ad'}.`,
    `- Voice-to-visual mode: ${s.voiceVisualRelation || 'hybrid_face_and_demo'}.`,
    `- Production plan (5 clip types: character_performance, dialogue_native_audio, product_hypermotion, broll_metaphor, screen_ui_graphic): complexity=${plan.complexityScore}/10, audioMode=${plan.recommendedAudioMode}, needsHeroCharacterSheet=${Boolean(plan.needsHeroCharacterSheet)}${mixSummary ? `, beatMix=[${mixSummary}]` : ''}.`,
    `- Audio & lip-sync routing: ${plan.recommendedAudioMode === 'native_h3_audio' ? 'For dialogue_native_audio podcast/talking-head scenes set nativeAudio=true and include exact quoted Mexican Spanish dialogue in motionPrompt; for product/B-roll set nativeAudio=false with "mouth closed, silent expressive acting".' : 'For narrated B-roll/character scenes set nativeAudio=false and enforce "mouth closed, silent expressive acting, no lipsync".'}`,
    `- Smart 720p & Hypermotion rule: ${plan.smartResolutionRule}`,
    `- Anti-degradation rule (max 2 chained hops): ${plan.antiDegradationRule}`,
    `- Anti-yellow-haze varied lighting rule: ${plan.lightingVarietyRule}`,
  ].join('\n');
}
