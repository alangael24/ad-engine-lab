import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AD_FORMATS,
  AD_FORMAT_CATEGORIES,
  AD_FORMAT_FUNNEL_STAGES,
  buildFormatScriptDirective,
  getAdFormatById,
  listAdFormats,
} from '../src/ad-formats.js';
import {
  applyHookVariant,
  buildBlueprintTemplateScript,
  buildCopywriterSystemPrompt,
  resolveTargetSceneCount,
  scoreScriptQuality,
} from '../src/script-engine-v2.js';
import { generateScriptLab, generateScriptWithOpenAI } from '../src/modal-dispatch.js';
import { onRequestGet as getFormatsApi } from '../functions/api/formats.js';
import { onRequestPost as postScriptLabApi } from '../functions/api/script-lab.js';

test('E-commerce Ad Formats Library exposes 24 frozen blueprints with funnel stages & beats', () => {
  assert.equal(AD_FORMATS.length, 24);
  assert.equal(Object.isFrozen(AD_FORMATS), true);
  assert.ok(AD_FORMAT_CATEGORIES.includes('comparison'));
  assert.ok(AD_FORMAT_CATEGORIES.includes('direct_response'));
  assert.ok(AD_FORMAT_CATEGORIES.includes('social_proof'));

  for (const fmt of AD_FORMATS) {
    assert.ok(AD_FORMAT_FUNNEL_STAGES.includes(fmt.funnelStage), `${fmt.id} invalid funnelStage`);
    assert.ok(typeof fmt.avgCutSeconds === 'number' && fmt.avgCutSeconds >= 2.0 && fmt.avgCutSeconds <= 4.5, `${fmt.id} avgCutSeconds`);
    assert.ok(Array.isArray(fmt.hookTemplates) && fmt.hookTemplates.length >= 3, `${fmt.id} hookTemplates`);
    assert.ok(Array.isArray(fmt.beatBlueprint) && fmt.beatBlueprint.length >= 4, `${fmt.id} beatBlueprint`);
  }

  // New core e-com formats exist and filter cleanly
  assert.ok(getAdFormatById('ugc_pas_confession'));
  assert.ok(getAdFormatById('us_vs_them_split'));
  assert.ok(getAdFormatById('three_reasons_listicle'));
  assert.ok(getAdFormatById('tiktok_comment_reply'));
  assert.ok(getAdFormatById('founder_story_bts'));
  assert.ok(getAdFormatById('before_after_proof'));
  assert.ok(getAdFormatById('asmr_sensory_macro'));

  const bof = listAdFormats({ funnelStage: 'BOF' });
  assert.ok(bof.some((f) => f.id === 'tiktok_comment_reply'));
  const comp = listAdFormats({ search: 'split' });
  assert.ok(comp.some((f) => f.id === 'us_vs_them_split'));

  const directive = buildFormatScriptDirective('us_vs_them_split', { targetSeconds: 60 });
  assert.match(directive, /Us-vs-Them/);
  assert.match(directive, /60s/);
});

test('scoreScriptQuality penalizes radio-ad clichés and rewards tight viral LATAM pacing', () => {
  const badRadioAd = [
    { text: 'Hola amigos hoy te quiero presentar la solución integral y revolucionaria que transforma tu vida por completo', isProduct: false },
    { text: 'Pide el tuyo hoy mismo en punto com y descubre el poder de la más alta calidad', isProduct: false },
    { text: 'No esperes más', isProduct: false },
  ];
  const badRes = scoreScriptQuality(badRadioAd, { targetSeconds: 30, formatId: 'ugc_pas_confession' });
  assert.equal(badRes.passed, false);
  assert.ok(badRes.score < 60, `expected <60, got ${badRes.score}`);
  assert.ok(badRes.issues.some((i) => i.code === 'BANNED_CLICHE'));

  const tightViral = [
    { text: '¿Sigues comprando regaderas que pierden presión al mes?', isProduct: false },
    { text: 'Mira el sarro que se junta por dentro sin que lo notes.', isProduct: false },
    { text: 'El filtro barato solo tapa el chorro y te deja piel seca.', isProduct: false },
    { text: 'Por eso cambiamos a esta regadera con microfiltro real.', isProduct: true },
    { text: 'La instalas en dos minutos sin herramientas ni plomero.', isProduct: true },
    { text: 'Desde el primer baño sientes presión fuerte y agua limpia.', isProduct: false },
    { text: 'Te dejo el link aquí abajo si quieres aprovechar el envío.', isProduct: true },
  ];
  const goodRes = scoreScriptQuality(tightViral, { targetSeconds: 25, formatId: 'us_vs_them_split' });
  assert.equal(goodRes.passed, true);
  assert.ok(goodRes.score >= 90, `expected >=90, got ${goodRes.score}`);
  assert.equal(goodRes.grade, 'A');
});

test('2-stage generateScriptWithOpenAI runs Copywriter -> auto-polish -> Director of Photography with guards', async () => {
  const calls = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const callIdx = calls.length;

    // Call 1: Stage 1 Copywriter returns a draft containing a banned cliché (triggers Stage 1.5 polish)
    if (callIdx === 1) {
      return new Response(
        JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  hookBanner: 'DEJA DE TIRAR DINERO',
                  angleSummary: 'Contraste directo',
                  hookVariants: [
                    { id: 'curiosity_gap', label: 'Curiosity Gap', text: '¿Por qué tu regadera pierde presión al mes?', hookBanner: 'MIRA POR DENTRO' },
                    { id: 'pain_contrarian', label: 'Dolor / Contrarian', text: 'Deja de comprar regaderas baratas del súper.', hookBanner: 'NO COMPRES ESTO' },
                    { id: 'direct_proof', label: 'Prueba Directa', text: 'Mira lo que salió del filtro tras 7 días.', hookBanner: 'PRUEBA REAL' },
                  ],
                  beats: [
                    { role: 'hook', text: 'Hola amigos esta solución integral es revolucionaria', visualIdea: 'Baño real', isProduct: false },
                    { role: 'turn', text: 'Mira la presión real de Aguacero en segundos.', visualIdea: 'Regadera en mano', isProduct: true },
                    { role: 'cta', text: 'Link aquí abajo si la quieres probar hoy.', visualIdea: 'Empaque real', isProduct: true },
                  ],
                }),
              }],
            },
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    // Call 2: Stage 1.5 Polish eliminates the clichés cleanly
    if (callIdx === 2) {
      return new Response(
        JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  hookBanner: 'MIRA TU REGADERA',
                  beats: [
                    { role: 'hook', text: '¿Por qué tu regadera pierde presión cada mes?', visualIdea: 'Esqueleto mirando la regadera goteando', isProduct: false },
                    { role: 'agitate', text: 'El sarro tapa todo y te deja la piel seca.', visualIdea: 'Esqueleto reaccionando al agua turbia', isProduct: false },
                    { role: 'turn', text: 'Hasta que pones Aguacero en dos minutos.', visualIdea: 'Esqueleto instalando la regadera Aguacero', isProduct: true },
                    { role: 'payoff', text: 'Chorro fuerte, agua filtrada y cero plomero.', visualIdea: 'Esqueleto feliz bajo el chorro limpio', isProduct: true },
                    { role: 'cta', text: 'Te dejo el link aquí abajo con garantía.', visualIdea: 'Esqueleto sosteniendo el empaque Aguacero', isProduct: true },
                  ],
                }),
              }],
            },
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    // Call 3: Stage 2 Director of Photography crafts English 9:16 prompts
    return new Response(
      JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                scenes: [1, 2, 3, 4, 5].map((n) => ({
                  index: n,
                  imagePrompt: `Cinematic bathroom shot ${n} showing clear action`,
                  motionPrompt: 'Smooth fluid 24fps camera push-in, zero flicker',
                  transition: 'cut',
                  isProduct: n >= 3,
                })),
              }),
            }],
          },
        }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const result = await generateScriptWithOpenAI(
    { GEMINI_API_KEY: 'test-key' },
    {
      brief: 'Regadera con filtro Aguacero México, quita cloro y sube presión',
      styleModule: 'skeleton_3d',
      adFormatId: 'skeleton_bathroom_hook',
      hookAngle: 'direct_proof',
      targetSeconds: 20,
      fetchImpl: mockFetch,
    },
  );

  assert.equal(calls.length, 3, 'should run Stage 1 -> Stage 1.5 polish -> Stage 2 Director');
  assert.equal(result.source, 'llm_v2');
  assert.equal(result.selectedHookAngle, 'direct_proof');
  assert.equal(result.scenes.length, 5);
  assert.equal(result.scenes[0].text, 'Mira lo que salió del filtro tras 7 días.');
  assert.equal(result.quality.passed, true);
  // Skeleton playbook guard must be enforced on every imagePrompt
  assert.match(result.scenes[0].imagePrompt, /ivory-cream bones/i);
  assert.match(result.scenes[0].imagePrompt, /zero text overlays/i);
});

test('generateScriptLab falls back cleanly to editable blueprint template & HTTP endpoints respond 200', async () => {
  const lab = await generateScriptLab({}, {
    brief: 'Sérum facial de vitamina C para manchas',
    adFormatId: 'three_reasons_listicle',
    targetSeconds: 60,
  });
  assert.equal(lab.source, 'blueprint_template');
  assert.equal(lab.adFormatId, 'three_reasons_listicle');
  assert.equal(lab.hookVariants.length, 3);
  assert.ok(lab.scenes.length >= 12, `60s listicle should scale to >=12 fast cuts, got ${lab.scenes.length}`);
  assert.equal(lab.quality.passed, true);

  const swapped = applyHookVariant(lab, 'direct_proof');
  assert.equal(swapped.selectedHookAngle, 'direct_proof');
  assert.equal(swapped.scenes[0].text, lab.hookVariants[1].text);

  // Test GET /api/formats
  const fmtRes = await getFormatsApi({ request: new Request('https://creativerushai.com/api/formats?funnelStage=MOF') });
  assert.equal(fmtRes.status, 200);
  const fmtJson = await fmtRes.json();
  assert.equal(fmtJson.ok, true);
  assert.equal(fmtJson.total, 24);
  assert.ok(fmtJson.formats.every((f) => f.funnelStage === 'MOF'));

  // Test POST /api/script-lab (score + blueprint)
  const scoreRes = await postScriptLabApi({
    request: new Request('https://creativerushai.com/api/script-lab', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'score', scenes: lab.scenes, targetSeconds: 60, adFormatId: 'three_reasons_listicle' }),
    }),
    env: {},
  });
  assert.equal(scoreRes.status, 200);
  const scoreJson = await scoreRes.json();
  assert.equal(scoreJson.ok, true);
  assert.equal(scoreJson.quality.passed, true);

  // Prompt builder sanity check
  const sysPrompt = buildCopywriterSystemPrompt({ styleModule: 'zack_d_3d', formatId: 'biocgi_internal_mechanism', targetSeconds: 60 });
  assert.match(sysPrompt, /Mechanism-First/);
  assert.match(sysPrompt, /PERFORMANCE AGRESIVO/);
  assert.match(sysPrompt, /deja de culpar al shampoo/i);

  // Reference video preserves its own tone automatically unless overridden
  const refPrompt = buildCopywriterSystemPrompt({
    styleModule: 'ugc_realista',
    targetSeconds: 45,
    referenceBlueprint: { hook: 'Mira esto', style: 'Documental sereno', beats: [{ frameIds: ['f1'], visual: 'Plano abierto' }] },
  });
  assert.match(refPrompt, /FIEL AL TONO DEL VIDEO DE REFERENCIA/);

  // Explicit tone override works even with a reference video
  const refAggressiveOverride = buildCopywriterSystemPrompt({
    styleModule: 'ugc_realista',
    targetSeconds: 45,
    tone: 'aggressive',
    referenceBlueprint: { hook: 'Mira esto', style: 'Documental sereno', beats: [{ frameIds: ['f1'], visual: 'Plano abierto' }] },
  });
  assert.match(refAggressiveOverride, /PERFORMANCE AGRESIVO/);

  // Weak emotion-announcing / homework hook is caught by Quality Gate
  const weakHookCheck = scoreScriptQuality(
    [
      { text: 'Quita tu regadera ahorita y asómate te va a dar asco', isProduct: false },
      { text: 'La verdad es que esto me encantó muchísimo.', isProduct: true },
      { text: 'Pícale aquí abajo hoy.', isProduct: true },
    ],
    { targetSeconds: 15, tone: 'aggressive' },
  );
  assert.ok(weakHookCheck.issues.some((i) => i.code === 'WEAK_HOOK_FORMULA'));
  assert.ok(weakHookCheck.issues.some((i) => i.code === 'SOFT_FILLER'));

  assert.equal(resolveTargetSceneCount({ targetSeconds: 60, formatId: 'us_vs_them_split' }), 20);
});
