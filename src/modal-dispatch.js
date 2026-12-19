/**
 * CreativeRush AI — Shared Modal Serverless Dispatcher & LLM Script/OCR Helper.
 *
 * Centralizes Modal Proxy Auth headers (`Modal-Key` + `Modal-Secret`, with
 * automatic parsing of legacy `wk-....ws-...` combined `MODAL_WORKER_SECRET`),
 * reliable non-silent dispatch to `MODAL_ORCHESTRATOR_URL`, and optional
 * Cloudflare-side OpenAI script + product-label OCR generation when Modal's
 * worker secret does not carry a Gemini key.
 */

import { readEvents } from '../assets/chat-stream.js';
import { SCRIPT_MODEL, WORKFLOW_MODEL } from '../assets/model-routing.js';
import { openCodeHeaders } from './model-provider.js';
import { getAdFormatById } from './ad-formats.js';
import {
  enforcePlaybookPromptGuards,
  getConceptPlaybook,
} from './concept-playbooks.js';
import {
  HOOK_ANGLE_META,
  applyHookVariant,
  buildBlueprintTemplateScript,
  buildCopywriterSystemPrompt,
  buildStoryboardDirectorPrompt,
  resolveScriptTone,
  resolveTargetSceneCount,
  scoreScriptQuality,
} from './script-engine-v2.js';
import { BLUEPRINT_VERSION, buildReferenceBlueprint } from './reference-blueprint.js';

const STYLE_DIRECTIVES = {
  ugc_realista: 'Single full-frame 9:16 shot, authentic Latin American handheld TikTok UGC filmed on iPhone in warm natural daylight, relatable creator speaking naturally, clean real product packaging.',
  pixar_3d: 'Single full-frame 9:16 shot, high-budget Pixar 3D animated film still, expressive big-eyed 3D character, warm cinematic subsurface lighting, crisp real product packaging when shown.',
  claymation: 'Single full-frame 9:16 shot, detailed cinematic claymation scene — hand-sculpted plasticine characters with matte clay skin, fine tool striations, chunky rounded clay hands without fingernails, real woven fabric, physical miniature set with warm practical light and macro shallow depth of field.',
  skeleton_3d: 'Single full-frame 9:16 shot, a full anatomical skeleton with natural adult human proportions, tall and lanky, smooth ivory-cream bones with realistic bone detail (NOT toy-smooth, NOT chibi, NOT scary), and large expressive cartoon eyes with white sclera and dark pupils, in a cinematic photoreal environment.',
  zack_d_3d: 'Single full-frame 9:16 shot (never a collage or split screen), semi-realistic Blender/Unreal 3D explainer render with realistic human proportions (NOT Pixar-cute), tactile skin subsurface scattering, close wide-angle lens, bright high-key lighting.',
  crochet_3d: 'Single full-frame 9:16 shot, stop-motion animation diorama scene, handmade knitted and crocheted miniature world. Every surface, character, object, and background is made of visible yarn stitches and fabric loops with single motivated natural window light and floating yarn ball orbs.',
  lego_3d: 'Single full-frame 9:16 shot, crisp 3D CGI LEGO minifigure and glossy ABS brick environment in warm daylight, expressive minifigure face, crisp real product packaging.',
  producto_pro: 'Single full-frame 9:16 shot, high-end commercial macro tabletop product photography, softbox rim highlights, rich tactile textures, 100% crisp packaging typography.',
  reference_faithful: 'Single full-frame 9:16 shot, cinematic social video matching the reference pacing and lighting, clean real product packaging.',
};

export function resolveModalProxyCredentials(env = {}) {
  let key = String(env?.MODAL_PROXY_KEY || '').trim();
  let secret = String(env?.MODAL_PROXY_SECRET || '').trim();
  const combined = String(env?.MODAL_WORKER_SECRET || '').trim();
  if ((!key || !secret) && combined.startsWith('wk-') && combined.includes('.ws-')) {
    const idx = combined.indexOf('.ws-');
    key = key || combined.slice(0, idx);
    secret = secret || combined.slice(idx + 1);
  }
  return { key, secret, combined };
}

export function modalDispatchHeaders(env = {}) {
  const headers = { 'content-type': 'application/json' };
  const { key, secret, combined } = resolveModalProxyCredentials(env);
  if (key && secret) {
    headers['Modal-Key'] = key;
    headers['Modal-Secret'] = secret;
  }
  if (combined) {
    headers.authorization = `Bearer ${combined}`;
  }
  return headers;
}

export async function dispatchModalOrchestrator(env, payload, { fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  const endpoint = String(env?.MODAL_ORCHESTRATOR_URL || '').trim();
  if (!endpoint.startsWith('https://')) {
    return { dispatched: false, queued: false, reason: 'modal_not_configured', callId: null };
  }

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: modalDispatchHeaders(env),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    const ok = Boolean(res.ok && data?.ok !== false);
    return {
      dispatched: ok,
      queued: Boolean(data?.queued ?? ok),
      callId: data?.callId || data?.call_id || null,
      status: res.status,
      ...(ok ? {} : { reason: data?.error || `http_${res.status}` }),
    };
  } catch (err) {
    return {
      dispatched: false,
      queued: false,
      reason: err?.name === 'TimeoutError' ? 'modal_timeout' : 'modal_dispatch_failed',
      callId: null,
    };
  }
}

function stripJsonFences(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('```')) return s;
  return s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
}

async function callLlmJsonProviders(
  env,
  { sysPrompt, userPrompt, temperature = 0.7, maxTokens = 4500, fetchImpl = fetch, diagnostics = null } = {},
) {
  const geminiKey = String(env?.GEMINI_API_KEY || '').trim();
  const openaiKey = String(
    env?.OPENAI_API_KEY || env?.REFERENCE_OPENAI_KEY || env?.EDITORIAL_ASTRA_API_KEY || '',
  ).trim();
  const zenKey = String(env?.OPENCODE_API_KEY || env?.REFERENCE_FLASH_KEY || '').trim();
  if (!geminiKey && !openaiKey && !zenKey) return null;

  const providers = [];
  if (geminiKey) {
    const geminiModel = String(env?.GEMINI_SCRIPT_MODEL || 'gemini-4-neon').trim();
    providers.push({
      name: 'gemini_4_neon',
      isGemini: true,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
      timeoutMs: 35000,
      headers: { 'content-type': 'application/json' },
      body: {
        systemInstruction: { parts: [{ text: sysPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature,
          maxOutputTokens: Math.max(4096, maxTokens),
        },
      },
    });
  }
  if (zenKey) {
    providers.push({
      name: 'opencode_zen_flash',
      url: 'https://opencode.ai/zen/go/v1/chat/completions',
      isStream: true,
      timeoutMs: 25000,
      headers: openCodeHeaders({
        authorization: `Bearer ${zenKey}`,
        'content-type': 'application/json',
        'x-opencode-session': `creativerush-playbook-${crypto.randomUUID()}`,
      }),
      body: {
        model: String(env?.ZEN_SCRIPT_MODEL || 'deepseek-flash'),
        reasoning_effort: 'none',
        stream: true,
        max_tokens: maxTokens,
        temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    });
  }
  if (openaiKey) {
    providers.push({
      name: 'openai_chat',
      url: 'https://api.openai.com/v1/chat/completions',
      timeoutMs: 18000,
      headers: { authorization: `Bearer ${openaiKey}`, 'content-type': 'application/json' },
      body: {
        model: String(env?.OPENAI_SCRIPT_MODEL || 'gpt-4o-mini'),
        temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    });
    providers.push({
      name: 'openai_responses',
      url: 'https://api.openai.com/v1/responses',
      timeoutMs: 22000,
      headers: { authorization: `Bearer ${openaiKey}`, 'content-type': 'application/json' },
      body: {
        model: String(env?.OPENAI_SCRIPT_MODEL || WORKFLOW_MODEL || 'gpt-6-astra'),
        store: false,
        reasoning: { effort: 'low' },
        max_output_tokens: maxTokens,
        text: { format: { type: 'json_object' } },
        input: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    });
  }
  if (zenKey && SCRIPT_MODEL && SCRIPT_MODEL !== 'deepseek-flash') {
    providers.push({
      name: 'opencode_zen_legacy',
      url: 'https://opencode.ai/zen/go/v1/chat/completions',
      isStream: true,
      timeoutMs: 20000,
      headers: openCodeHeaders({
        authorization: `Bearer ${zenKey}`,
        'content-type': 'application/json',
        'x-opencode-session': `creativerush-playbook-${crypto.randomUUID()}`,
      }),
      body: {
        model: SCRIPT_MODEL,
        reasoning_effort: 'none',
        stream: true,
        max_tokens: maxTokens,
        temperature,
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    });
  }

  for (const prov of providers) {
    try {
      const res = await fetchImpl(prov.url, {
        method: 'POST',
        headers: prov.headers,
        body: JSON.stringify(prov.body),
        signal: AbortSignal.timeout(prov.timeoutMs || 22000),
      });
      if (!res.ok) {
        let errCode = `http_${res.status}`;
        try {
          const errBody = await res.json();
          const c = errBody?.error?.code || errBody?.error?.type || errBody?.error?.message;
          if (typeof c === 'string' && c.trim()) errCode = `${res.status}:${c.trim().slice(0, 64)}`;
        } catch {}
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: prov.name, status: res.status, err: errCode });
        continue;
      }

      let content = '';
      const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (prov.isStream || ct.includes('text/event-stream')) {
        await readEvents(
          res,
          (d) => {
            for (const c of d?.choices || []) {
              if (typeof c?.delta?.content === 'string') content += c.delta.content;
            }
            if (d?.type === 'response.output_text.delta' && typeof d?.delta === 'string') {
              content += d.delta;
            }
          },
          4 * 1024 * 1024,
        );
      } else {
        const data = await res.json();
        if (prov.isGemini) {
          const parts = data?.candidates?.[0]?.content?.parts || [];
          content = parts
            .filter((p) => !p?.thought && typeof p?.text === 'string')
            .map((p) => p.text)
            .join('');
        } else {
          content = data?.choices?.[0]?.message?.content || data?.output_text || '';
          if (!content && Array.isArray(data?.output)) {
            for (const item of data.output) {
              for (const part of item?.content || []) {
                if (typeof part?.text === 'string' && part.text.trim()) {
                  content += part.text;
                }
              }
            }
          }
        }
      }

      if (!content) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: prov.name, status: res.status, err: 'empty_content' });
        continue;
      }
      const cleaned = stripJsonFences(content);
      const startIdx = cleaned.indexOf('{');
      const endIdx = cleaned.lastIndexOf('}');
      if (startIdx < 0 || endIdx <= startIdx) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: prov.name, status: res.status, err: 'no_json_braces' });
        continue;
      }
      const parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
      return { provider: prov.name, parsed };
    } catch (err) {
      if (Array.isArray(diagnostics)) {
        diagnostics.push({
          provider: prov.name,
          status: 0,
          err: String(err?.name || err?.message || 'exception').slice(0, 64),
        });
      }
      continue;
    }
  }
  return null;
}

function normalizeHookVariants(rawVariants, fallbackHookText, fallbackBanner) {
  const byId = new Map();
  for (const item of Array.isArray(rawVariants) ? rawVariants : []) {
    const id = String(item?.id || '').trim();
    const text = String(item?.text || '').trim();
    if (id && text) {
      byId.set(id, {
        id,
        label: String(item?.label || '').trim(),
        text,
        hookBanner: String(item?.hookBanner || fallbackBanner || '').toUpperCase().slice(0, 42),
      });
    }
  }
  return HOOK_ANGLE_META.map((meta, idx) => {
    const found = byId.get(meta.id) || (Array.isArray(rawVariants) ? rawVariants[idx] : null);
    const text = String(found?.text || fallbackHookText || '').trim();
    return {
      id: meta.id,
      label: found?.label || meta.label,
      description: meta.description,
      text,
      hookBanner: String(found?.hookBanner || fallbackBanner || '').toUpperCase().slice(0, 42),
    };
  }).filter((v) => v.text.length > 0);
}

export async function generateScriptWithOpenAI(
  env,
  {
    brief,
    styleModule = 'ugc_realista',
    adFormatId = null,
    hookAngle = null,
    tone = null,
    referenceBlueprint = null,
    targetSeconds = 35,
    fetchImpl = fetch,
    diagnostics = null,
  } = {},
) {
  const cleanBrief = String(brief || '').trim();
  if (!cleanBrief) return null;

  const normalizedBlueprint =
    referenceBlueprint && typeof referenceBlueprint === 'object'
      ? referenceBlueprint.version === BLUEPRINT_VERSION
        ? referenceBlueprint
        : buildReferenceBlueprint(referenceBlueprint)
      : null;
  const resolvedTone = resolveScriptTone(tone, { hasReferenceBlueprint: Boolean(normalizedBlueprint) });

  const effectiveFormatId = adFormatId || normalizedBlueprint?.scriptDNA?.matchedFormatId || null;
  const format = effectiveFormatId ? getAdFormatById(effectiveFormatId) : null;
  const effectiveStyle =
    styleModule ||
    normalizedBlueprint?.visualDNA?.recommendedStyleModule ||
    format?.recommendedStyleModule ||
    'ugc_realista';
  const sceneCount = resolveTargetSceneCount({
    targetSeconds,
    formatId: format?.id || null,
    referenceBlueprint: normalizedBlueprint,
  });
  const styleDesc = STYLE_DIRECTIVES[effectiveStyle] || STYLE_DIRECTIVES.ugc_realista;
  const playbook = getConceptPlaybook(effectiveStyle);

  // STAGE 1 — Dedicated Senior LATAM Direct-Response Copywriter + 3 Hook Lab variants
  const copySysPrompt = buildCopywriterSystemPrompt({
    styleModule: effectiveStyle,
    formatId: format?.id || null,
    targetSeconds,
    referenceBlueprint: normalizedBlueprint,
    tone: resolvedTone,
  });
  const copyUserPrompt = [
    `Brief del cliente: ${cleanBrief.slice(0, 2200)}`,
    `Estilo visual destino: ${effectiveStyle}`,
    format ? `Formato E-commerce: ${format.name} (${format.scriptFramework})` : '',
    normalizedBlueprint
      ? `Clonando ADN de referencia: ritmo ~${normalizedBlueprint.pacingDNA.avgShotSeconds}s/corte, hook ${normalizedBlueprint.scriptDNA.hookFormula}, secuencia ${normalizedBlueprint.scriptDNA.roleSequence.join(' → ')}.`
      : '',
    `Escribe exactamente ${sceneCount} cortes ágiles para ~${targetSeconds} segundos + 3 variantes de hook en hookVariants. Devuelve SOLO JSON válido.`,
  ]
    .filter(Boolean)
    .join('\n');

  const stage1 = await callLlmJsonProviders(env, {
    sysPrompt: copySysPrompt,
    userPrompt: copyUserPrompt,
    temperature: 0.72,
    maxTokens: 4500,
    fetchImpl,
    diagnostics,
  });
  if (!stage1?.parsed) return null;

  const parsed1 = stage1.parsed;
  let rawBeats = Array.isArray(parsed1.beats) && parsed1.beats.length >= 2
    ? parsed1.beats
    : Array.isArray(parsed1.scenes) && parsed1.scenes.length >= 2
      ? parsed1.scenes
      : [];
  if (rawBeats.length < 2) {
    if (Array.isArray(diagnostics)) diagnostics.push({ provider: stage1.provider, status: 200, err: `beats_${rawBeats.length}` });
    return null;
  }

  let hookBanner = String(parsed1?.hookBanner || playbook?.defaultHookBanner || format?.name || 'MIRA ESTO ANTES DE COMPRAR')
    .toUpperCase()
    .slice(0, 42);
  let angleSummary = String(parsed1?.angleSummary || '').trim().slice(0, 220);
  let hookVariants = normalizeHookVariants(parsed1?.hookVariants, rawBeats[0]?.text, hookBanner);

  // Deterministic Quality Gate + optional Stage 1.5 targeted anti-cliché polish pass
  let normalizedBeats = rawBeats.slice(0, 20).map((b, idx) => ({
    index: idx + 1,
    role: String(b?.role || (idx === 0 ? 'hook' : idx === rawBeats.length - 1 ? 'cta' : 'beat')).trim(),
    text: String(b?.text || '').trim(),
    visualIdea: String(b?.visualIdea || '').trim(),
    imagePrompt: String(b?.imagePrompt || '').trim(),
    motionPrompt: String(b?.motionPrompt || '').trim(),
    transition: idx === 0 ? 'cut' : b?.transition === 'continue' ? 'continue' : 'cut',
    isProduct: Boolean(b?.isProduct ?? (idx === rawBeats.length - 1 || idx === Math.floor(rawBeats.length / 2))),
  })).filter((b) => b.text.length > 0);

  if (normalizedBeats.length < 2) return null;

  let quality = scoreScriptQuality(normalizedBeats, {
    targetSeconds,
    formatId: format?.id || null,
    styleModule: effectiveStyle,
    tone: resolvedTone,
  });

  if (!quality.passed && quality.issues.some((i) => i.severity === 'high')) {
    const issueSummary = quality.issues
      .slice(0, 5)
      .map((i) => `- ${i.message}`)
      .join('\n');
    const polishRes = await callLlmJsonProviders(env, {
      sysPrompt: copySysPrompt,
      userPrompt: [
        `Reescribe SOLO los cortes necesarios de este guion para corregir estos defectos detectados (mantén ${normalizedBeats.length} cortes y el mismo brief):`,
        issueSummary,
        `Guion actual JSON: ${JSON.stringify({ hookBanner, beats: normalizedBeats.map(({ role, text, visualIdea, isProduct, transition }) => ({ role, text, visualIdea, isProduct, transition })) })}`,
        'Devuelve SOLO JSON válido con el mismo esquema.',
      ].join('\n'),
      temperature: 0.55,
      maxTokens: 4000,
      fetchImpl,
      diagnostics,
    });
    const polishedBeats = Array.isArray(polishRes?.parsed?.beats) ? polishRes.parsed.beats : null;
    if (polishedBeats && polishedBeats.length >= 2) {
      const candidate = polishedBeats.slice(0, 20).map((b, idx) => ({
        index: idx + 1,
        role: String(b?.role || normalizedBeats[idx]?.role || 'beat').trim(),
        text: String(b?.text || '').trim(),
        visualIdea: String(b?.visualIdea || normalizedBeats[idx]?.visualIdea || '').trim(),
        imagePrompt: String(b?.imagePrompt || '').trim(),
        motionPrompt: String(b?.motionPrompt || '').trim(),
        transition: idx === 0 ? 'cut' : b?.transition === 'continue' ? 'continue' : 'cut',
        isProduct: Boolean(b?.isProduct ?? normalizedBeats[idx]?.isProduct ?? false),
      })).filter((b) => b.text.length > 0);
      const candidateQuality = scoreScriptQuality(candidate, {
        targetSeconds,
        formatId: format?.id || null,
        styleModule: effectiveStyle,
        tone: resolvedTone,
      });
      if (candidate.length >= 2 && candidateQuality.score >= quality.score) {
        normalizedBeats = candidate;
        quality = candidateQuality;
        if (polishRes.parsed.hookBanner) {
          hookBanner = String(polishRes.parsed.hookBanner).toUpperCase().slice(0, 42);
        }
        if (Array.isArray(polishRes.parsed.hookVariants) && polishRes.parsed.hookVariants.length) {
          hookVariants = normalizeHookVariants(polishRes.parsed.hookVariants, normalizedBeats[0]?.text, hookBanner);
        }
      }
    }
  }

  // STAGE 2 — Director of Photography (only when Stage 1 returned spoken beats without full English prompts)
  const needsStoryboardPass = normalizedBeats.some((b) => b.imagePrompt.length < 32);
  let visualByIndex = new Map();
  let heroCharacterPrompt =
    typeof stage1?.parsed?.heroCharacterPrompt === 'string' && stage1.parsed.heroCharacterPrompt.trim()
      ? stage1.parsed.heroCharacterPrompt.trim()
      : null;
  if (needsStoryboardPass) {
    const dirSysPrompt = buildStoryboardDirectorPrompt({
      styleModule: effectiveStyle,
      formatId: format?.id || null,
      styleDesc,
      referenceBlueprint: normalizedBlueprint,
    });
    const dirUserPrompt = [
      `Client brief: ${cleanBrief.slice(0, 1200)}`,
      `Approved Spanish spoken beats (${normalizedBeats.length} cuts — DO NOT alter spoken text, write matching English 9:16 single-frame imagePrompt & motionPrompt for every index 1..${normalizedBeats.length}):`,
      JSON.stringify(
        normalizedBeats.map((b) => ({
          index: b.index,
          role: b.role,
          text: b.text,
          visualIdea: b.visualIdea,
          isProduct: b.isProduct,
        })),
      ),
    ].join('\n');

    const stage2 = await callLlmJsonProviders(env, {
      sysPrompt: dirSysPrompt,
      userPrompt: dirUserPrompt,
      temperature: 0.45,
      maxTokens: 4500,
      fetchImpl,
      diagnostics,
    });
    const dirScenes = Array.isArray(stage2?.parsed?.scenes) ? stage2.parsed.scenes : [];
    dirScenes.forEach((sc, idx) => {
      const key = Number(sc?.index) || idx + 1;
      visualByIndex.set(key, sc);
    });
    if (typeof stage2?.parsed?.heroCharacterPrompt === 'string' && stage2.parsed.heroCharacterPrompt.trim()) {
      heroCharacterPrompt = stage2.parsed.heroCharacterPrompt.trim();
    }
  }

  const defaultMotion =
    format?.motionDirection ||
    'Slow smooth steady camera push-in, single fluid 24fps motion, zero flicker, no lipsync, no text.';

  const scenes = normalizedBeats.map((beat, idx) => {
    const vis = visualByIndex.get(beat.index) || visualByIndex.get(idx + 1) || {};
    const fallbackPrompt = `${styleDesc} ${beat.visualIdea ? `Scene action: ${beat.visualIdea}.` : ''} ${
      beat.isProduct ? 'Clearly display the real client product packaging with crisp readable label.' : ''
    }`.trim();
    const nativeOverlay = vis?.nativeOverlay || beat.nativeOverlay || null;
    const isNativeAudio = Boolean(vis?.nativeAudio ?? beat.nativeAudio ?? format?.nativeYappingMode);
    const anchorToScene1 = Boolean(vis?.anchorToScene1 ?? beat.anchorToScene1 ?? (format?.continuousRoomAnchor && idx > 0));
    return {
      id: `s${idx + 1}`,
      index: idx + 1,
      role: beat.role,
      text: beat.text,
      imagePrompt: String(vis?.imagePrompt || beat.imagePrompt || fallbackPrompt).trim(),
      motionPrompt: String(vis?.motionPrompt || beat.motionPrompt || defaultMotion).trim(),
      transition: idx === 0 ? 'cut' : (vis?.transition || beat.transition) === 'continue' ? 'continue' : 'cut',
      isProduct: Boolean(vis?.isProduct ?? beat.isProduct),
      ...(typeof (vis?.useHeroCharacter ?? beat.useHeroCharacter) === 'boolean'
        ? { useHeroCharacter: Boolean(vis?.useHeroCharacter ?? beat.useHeroCharacter) }
        : {}),
      ...(isNativeAudio ? { nativeAudio: true } : {}),
      ...(anchorToScene1 ? { anchorToScene1: true } : {}),
      ...(nativeOverlay && typeof nativeOverlay === 'object' ? { nativeOverlay } : {}),
    };
  });

  const guardedScenes = enforcePlaybookPromptGuards(scenes, effectiveStyle);
  let result = {
    source: 'llm_v2',
    provider: stage1.provider,
    tone: resolvedTone,
    adFormatId: format?.id || null,
    adFormatName: format?.name || null,
    ...(format?.continuousRoomAnchor ? { continuousRoomAnchor: true } : {}),
    ...(format?.nativeYappingMode ? { nativeYappingMode: true } : {}),
    ...(format?.podcastMirrorSetMode ? { podcastMirrorSetMode: true } : {}),
    ...(format?.letterboxHookPill ? { podcastLetterbox45: true } : {}),
    scriptFramework: normalizedBlueprint?.scriptDNA?.persuasionFramework || format?.scriptFramework || null,
    styleModule: effectiveStyle,
    editingStyle: normalizedBlueprint?.editingProfile?.presetId || format?.recommendedEditingStyle || null,
    voiceId: format?.recommendedVoice || null,
    hookBanner,
    ...(heroCharacterPrompt ? { heroCharacterPrompt } : {}),
    angleSummary,
    hookVariants,
    quality,
    scenes: guardedScenes,
    ...(normalizedBlueprint ? { referenceBlueprint: normalizedBlueprint } : {}),
  };

  if (hookAngle) {
    result = applyHookVariant(result, hookAngle);
  }
  return result;
}

/**
 * Script Lab helper: runs full 2-stage LLM copywriter+storyboard pipeline, and if
 * external LLM providers are unavailable/depleted, transparently falls back to
 * the format's structured editable Blueprint Template (never faking LLM output).
 */
export async function generateScriptLab(
  env,
  {
    brief,
    styleModule = null,
    adFormatId = null,
    hookAngle = null,
    tone = null,
    referenceBlueprint = null,
    targetSeconds = 45,
    fetchImpl = fetch,
  } = {},
) {
  const diagnostics = [];
  const normalizedBlueprint =
    referenceBlueprint && typeof referenceBlueprint === 'object'
      ? referenceBlueprint.version === BLUEPRINT_VERSION
        ? referenceBlueprint
        : buildReferenceBlueprint(referenceBlueprint)
      : null;
  const resolvedTone = resolveScriptTone(tone, { hasReferenceBlueprint: Boolean(normalizedBlueprint) });
  const effectiveFormatId = adFormatId || normalizedBlueprint?.scriptDNA?.matchedFormatId || null;
  const format = effectiveFormatId ? getAdFormatById(effectiveFormatId) : null;
  const resolvedStyle =
    styleModule ||
    normalizedBlueprint?.visualDNA?.recommendedStyleModule ||
    format?.recommendedStyleModule ||
    'ugc_realista';

  const llmResult = await generateScriptWithOpenAI(env, {
    brief,
    styleModule: resolvedStyle,
    adFormatId: format?.id || null,
    hookAngle,
    tone: resolvedTone,
    referenceBlueprint: normalizedBlueprint,
    targetSeconds,
    fetchImpl,
    diagnostics,
  });
  if (llmResult?.scenes?.length >= 2) {
    return { ...llmResult, diagnostics };
  }

  let fallback = buildBlueprintTemplateScript({
    brief,
    formatId: format?.id || 'ugc_pas_confession',
    styleModule: resolvedStyle,
    targetSeconds,
    referenceBlueprint: normalizedBlueprint,
  });
  fallback = { ...fallback, tone: resolvedTone };
  if (hookAngle) {
    fallback = applyHookVariant(fallback, hookAngle);
  }
  return { ...fallback, diagnostics };
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function parseLabelOcrJson(content) {
  const parsed = JSON.parse(stripJsonFences(content));
  const density = ['none', 'minimal', 'dense'].includes(parsed?.label_density) ? parsed.label_density : 'minimal';
  const ocrLines = Array.isArray(parsed?.ocr_lines)
    ? parsed.ocr_lines.map((l) => String(l).trim()).filter(Boolean).slice(0, 12)
    : [];
  const promptInjection = String(parsed?.prompt_injection || '').trim().slice(0, 450);
  return {
    label_density: density,
    ocr_lines: ocrLines,
    prompt_injection: promptInjection,
  };
}

export async function analyzeProductLabelWithOpenAI(
  env,
  { productSignedUrl, productHint = '', fetchImpl = fetch } = {},
) {
  const geminiKey = String(env?.GEMINI_API_KEY || '').trim();
  const apiKey = String(
    env?.OPENAI_API_KEY || env?.REFERENCE_OPENAI_KEY || env?.EDITORIAL_ASTRA_API_KEY || '',
  ).trim();
  if ((!geminiKey && !apiKey) || !productSignedUrl) return null;

  const promptText =
    `Inspect this product packaging photo (hint: ${String(productHint).slice(0, 140)}). ` +
    'Return ONLY JSON: {"label_density":"none|minimal|dense","ocr_lines":["exact visible text lines in order"],"prompt_injection":"short English description of exact packaging shape, colors, brand name and visible label text to preserve verbatim"}.';

  if (geminiKey) {
    try {
      const imgRes = await fetchImpl(productSignedUrl, { signal: AbortSignal.timeout(10000) });
      if (imgRes.ok) {
        const mimeType = String(imgRes.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim();
        const b64 = arrayBufferToBase64(await imgRes.arrayBuffer());
        const geminiModel = String(env?.GEMINI_VISION_MODEL || 'gemini-4-neon').trim();
        const res = await fetchImpl(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: promptText },
                    { inlineData: { mimeType, data: b64 } },
                  ],
                },
              ],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 1024 },
            }),
            signal: AbortSignal.timeout(20000),
          },
        );
        if (res.ok) {
          const data = await res.json();
          const content = (data?.candidates?.[0]?.content?.parts || [])
            .filter((p) => !p?.thought && typeof p?.text === 'string')
            .map((p) => p.text)
            .join('');
          if (content) return parseLabelOcrJson(content);
        }
      }
    } catch {}
  }

  if (!apiKey) return null;
  try {
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: String(env?.OPENAI_VISION_MODEL || 'gpt-4o-mini'),
        temperature: 0.1,
        max_tokens: 300,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              {
                type: 'image_url',
                image_url: { url: productSignedUrl, detail: 'low' },
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return null;
    return parseLabelOcrJson(content);
  } catch {
    return null;
  }
}
