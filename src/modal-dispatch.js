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
import {
  buildScriptSystemPrompt,
  enforcePlaybookPromptGuards,
  getConceptPlaybook,
} from './concept-playbooks.js';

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

export async function generateScriptWithOpenAI(
  env,
  { brief, styleModule = 'ugc_realista', targetSeconds = 35, fetchImpl = fetch, diagnostics = null } = {},
) {
  const geminiKey = String(env?.GEMINI_API_KEY || '').trim();
  const openaiKey = String(
    env?.OPENAI_API_KEY || env?.REFERENCE_OPENAI_KEY || env?.EDITORIAL_ASTRA_API_KEY || '',
  ).trim();
  const zenKey = String(env?.OPENCODE_API_KEY || env?.REFERENCE_FLASH_KEY || '').trim();
  const cleanBrief = String(brief || '').trim();
  if ((!geminiKey && !openaiKey && !zenKey) || !cleanBrief) return null;

  const sceneCount = Math.max(5, Math.min(12, Math.round(Number(targetSeconds || 30) / 3.2)));
  const styleDesc = STYLE_DIRECTIVES[styleModule] || STYLE_DIRECTIVES.ugc_realista;
  const playbook = getConceptPlaybook(styleModule);
  const sysPrompt = buildScriptSystemPrompt({ styleModule, targetSeconds });
  const userPrompt = `Brief del cliente: ${cleanBrief.slice(0, 2000)}\nEstilo visual: ${styleDesc}\nExactamente ${sceneCount} escenas para ~${targetSeconds} segundos en formato 9:16. Cada imagePrompt debe ser UN SOLO plano limpio (nunca collage ni pantalla dividida). Devuelve únicamente un objeto JSON válido.`;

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
          temperature: 0.7,
          maxOutputTokens: 8192,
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
        max_tokens: 3200,
        temperature: 0.7,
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
        temperature: 0.7,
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
        max_output_tokens: 4500,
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
        max_tokens: 3200,
        temperature: 0.7,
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
      const rawScenes = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
      if (rawScenes.length < 2) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: prov.name, status: res.status, err: `scenes_${rawScenes.length}` });
        continue;
      }

      const scenes = rawScenes.slice(0, 12).map((sc, idx) => ({
        id: `s${idx + 1}`,
        index: idx + 1,
        text: String(sc?.text || '').trim(),
        imagePrompt: String(sc?.imagePrompt || `9:16 ${styleDesc}`).trim(),
        motionPrompt: String(
          sc?.motionPrompt || 'Slow smooth steady camera push-in, single fluid 24fps motion, zero flicker, no lipsync, no text.',
        ).trim(),
        transition: idx === 0 ? 'cut' : sc?.transition === 'continue' ? 'continue' : 'cut',
        isProduct: Boolean(sc?.isProduct ?? (idx === rawScenes.length - 1 || idx === Math.floor(rawScenes.length / 2))),
      })).filter((sc) => sc.text.length > 0);

      if (scenes.length < 2) {
        if (Array.isArray(diagnostics)) diagnostics.push({ provider: prov.name, status: res.status, err: 'empty_scene_texts' });
        continue;
      }
      const guardedScenes = enforcePlaybookPromptGuards(scenes, styleModule);
      return {
        provider: prov.name,
        hookBanner: String(parsed?.hookBanner || playbook?.defaultHookBanner || 'MIRA ESTO ANTES DE COMPRAR').toUpperCase().slice(0, 42),
        scenes: guardedScenes,
      };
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
