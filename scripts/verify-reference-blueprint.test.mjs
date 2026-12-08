import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BLUEPRINT_VERSION,
  HOOK_FORMULAS,
  buildReferenceBlueprint,
  detectHookFormula,
  extractPacingDNA,
  extractVisualDNA,
  matchReferenceToAdFormat,
  toScriptEngineDirective,
  toStoryboardDirectorDirective,
} from '../src/reference-blueprint.js';
import {
  ANALYSIS_INSTRUCTIONS,
  GEMINI_REFERENCE_MODEL,
  analysisAvailability,
  callFlash,
  geminiModelRequest,
} from '../src/reference-analysis.js';
import { sampleFrames } from '../assets/reference-model.js';
import { AD_FORMAT_IDS } from '../src/ad-formats.js';
import {
  buildCopywriterSystemPrompt,
  buildStoryboardDirectorPrompt,
  resolveTargetSceneCount,
} from '../src/script-engine-v2.js';
import { generateScriptWithOpenAI } from '../src/modal-dispatch.js';
import { onRequestPost as postScriptLabApi } from '../functions/api/script-lab.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PY_BIN = fs.existsSync('/Users/alan/.local/share/uv/tools/modal/bin/python')
  ? '/Users/alan/.local/share/uv/tools/modal/bin/python'
  : 'python3';
const FFMPEG_BIN = fs.existsSync('/Users/alan/bin/ffmpeg') ? '/Users/alan/bin/ffmpeg' : 'ffmpeg';

test('pacingDNA extracts exact FFmpeg cut timestamps, shot durations, hook duration, rhythm, and WPM', () => {
  const transcript = {
    mode: 'asr',
    text: 'Si sigues comprando filtros baratos mira lo que pasa en tu regadera en solo siete dias el sarro tapa los orificios y baja la presion hasta que instalas este microfiltro en dos minutos y cambia todo desde el primer bano',
  };
  const pacing = extractPacingDNA(
    { style: 'UGC rápido en baño' },
    {
      transcript,
      cutTimestamps: [1.8, 3.9, 6.0, 8.2, 10.5, 12.8],
      durationSec: 15.0,
      audioProfile: { audioEnergy: 'high', hasSpeechGaps: false },
    },
  );

  assert.equal(pacing.cutSource, 'ffmpeg_exact');
  assert.deepEqual(pacing.cutTimestamps, [1.8, 3.9, 6.0, 8.2, 10.5, 12.8]);
  assert.equal(pacing.shotCount, 7);
  assert.equal(pacing.hookDurationSec, 1.8);
  assert.ok(pacing.avgShotSeconds >= 2.0 && pacing.avgShotSeconds <= 2.3);
  assert.equal(pacing.cutRhythm, 'hyper_retention');
  assert.ok(pacing.spokenWpm >= 140 && pacing.spokenWpm <= 190, `unexpected WPM: ${pacing.spokenWpm}`);
  assert.ok(pacing.wordsPerShot >= 4 && pacing.wordsPerShot <= 10);
  assert.equal(pacing.audioEnergy, 'high');
  assert.equal(pacing.hasSpeechGaps, false);

  // Silent reference sets spokenWpm = 0
  const silentPacing = extractPacingDNA(
    { beats: [{ id: 'B1', observedFrom: 0.2, observedTo: 4.5, transition: 'cut' }, { id: 'B2', observedFrom: 4.8, observedTo: 9.6, transition: 'cut' }] },
    { transcript: { mode: 'declared_silent', text: '' }, durationSec: 10 },
  );
  assert.equal(silentPacing.cutSource, 'beats_inferred');
  assert.equal(silentPacing.spokenWpm, 0);
  assert.equal(silentPacing.cutRhythm, 'cinematic_slow');
});

test('matchReferenceToAdFormat maps diverse reference videos accurately across the 24 AD_FORMATS', () => {
  const cases = [
    {
      name: 'Skeleton 3D bathroom',
      analysis: {
        topic: 'Suplemento magnesio',
        hook: '¿Qué pasaría si ignoras este hábito del Día 1 al Día 30?',
        style: 'Esqueleto 3D anatómico realista en el espejo del baño',
        beats: [{ visual: 'Esqueleto 3D en baño' }, { visual: 'Muestra frasco del producto' }],
      },
      expectedFormat: 'skeleton_bathroom_hook',
      expectedStyle: 'skeleton_3d',
    },
    {
      name: 'Black-gloved warehouse POV',
      analysis: {
        topic: 'Pedido ecommerce',
        hook: 'Acompáñame a empacar el pedido #412 en bodega',
        style: 'POV cenital en bodega con manos en guantes negros de nitrilo empacando cajas',
        beats: [{ visual: 'Manos con guantes negros tomando producto en bodega' }],
      },
      expectedFormat: 'warehouse_gloved_unboxing',
      expectedStyle: 'producto_pro',
    },
    {
      name: 'Zack D. Bio-CGI mechanism',
      analysis: {
        topic: 'Filtro de agua',
        hook: 'Esto es lo que pasa por dentro de tu piel cada mañana',
        style: 'Animación Bio-CGI 3D estilo Zack D con corte transversal anatómico macro',
        beats: [{ visual: 'Corte transversal 3D macro interno' }],
      },
      expectedFormat: 'biocgi_internal_mechanism',
      expectedStyle: 'zack_d_3d',
    },
    {
      name: '3 Reasons Listicle',
      analysis: {
        topic: 'Sérum facial',
        hook: '3 razones por las que cambié mi sérum este año (la 3 es brutal)',
        style: 'UGC rápido con subtítulos grandes amarillos Hormozi',
        beats: [{ visual: 'Creadora señalando razón 1' }, { visual: 'Frasco del sérum en mano' }],
      },
      expectedFormat: 'three_reasons_listicle',
      expectedHook: 'listicle',
    },
    {
      name: 'Us vs Them comparison',
      analysis: {
        topic: 'Regadera con filtro',
        hook: 'Nosotros vs la alternativa común del súper',
        style: 'Comparativa split screen mitad y mitad de producto genérico vs nuevo',
        beats: [{ visual: 'Comparativa lado a lado en regadera' }],
      },
      expectedFormat: 'us_vs_them_split',
      expectedHook: 'comparison',
    },
    {
      name: 'TikTok Comment Reply',
      analysis: {
        topic: 'Faja ergonómica',
        hook: 'Me preguntaron en los comentarios si de verdad aguanta todo el día',
        style: 'Selfie TikTok respondiendo un comentario escéptico en casa',
        beats: [{ visual: 'Creadora hablando a cámara respondiendo duda' }, { visual: 'Prueba del producto' }],
      },
      expectedFormat: 'tiktok_comment_reply',
    },
    {
      name: 'Podcast Studio Clip',
      analysis: {
        topic: 'Colágeno hidrolizado',
        hook: 'La gente piensa que cualquier colágeno sirve pero en consulta vemos otra cosa',
        style: 'Clip de podcast en estudio con micrófono boom y paneles acústicos',
        beats: [{ visual: 'Experto hablando a micrófono boom en estudio de podcast' }],
      },
      expectedFormat: 'podcast_studio_clip',
    },
    {
      name: 'Myth Buster Contrarian',
      analysis: {
        topic: 'Protector solar',
        hook: 'Deja de comprar cremas caras si cometes este error diario',
        style: 'Respuesta directa a cámara rompiendo un mito popular de skincare',
        beats: [{ visual: 'Presentador directo a cámara negando el mito' }],
      },
      expectedFormat: 'myth_buster_contrarian',
      expectedHook: 'pain_contrarian',
    },
    {
      name: 'UGC PAS Confession',
      analysis: {
        topic: 'Almohada cervical',
        hook: 'Ojalá alguien me hubiera dicho esto antes de gastar tanto en almohadas',
        style: 'Selfie UGC en casa con luz natural hablando en confesión personal',
        beats: [{ visual: 'Chica en habitación hablando a cámara' }, { visual: 'Muestra almohada en cama' }],
      },
      expectedFormat: 'ugc_pas_confession',
      expectedHook: 'confession',
    },
    {
      name: 'ASMR Sensory Macro',
      analysis: {
        topic: 'Cafetera espresso',
        hook: 'Escucha esto y mira la textura de la espuma en macro',
        style: 'ASMR sensorial en macro extremo con gotas, crema y sonido limpio',
        beats: [{ visual: 'Primerísimo plano macro de espuma y taza' }],
      },
      expectedFormat: 'asmr_sensory_macro',
      expectedStyle: 'producto_pro',
    },
  ];

  for (const c of cases) {
    const bp = buildReferenceBlueprint(c.analysis);
    assert.equal(bp.version, BLUEPRINT_VERSION);
    assert.ok(AD_FORMAT_IDS.includes(bp.scriptDNA.matchedFormatId));
    assert.equal(bp.scriptDNA.matchedFormatId, c.expectedFormat, `Case "${c.name}" matched ${bp.scriptDNA.matchedFormatId}`);
    if (c.expectedStyle) {
      assert.equal(bp.visualDNA.recommendedStyleModule, c.expectedStyle, `Case "${c.name}" style mismatch`);
    }
    if (c.expectedHook) {
      assert.equal(bp.scriptDNA.hookFormula, c.expectedHook, `Case "${c.name}" hook mismatch`);
    }
    assert.ok(HOOK_FORMULAS.includes(bp.scriptDNA.hookFormula));
    assert.ok(bp.summary && bp.summary.headline && bp.summary.pacingBadge);
  }
});

test('visualDNA detects specialized style modules (claymation, crochet, pixar, lego) and exact productRevealSec', () => {
  const clay = extractVisualDNA(null, {
    style: 'Animación en plastilina claymation artesanal con iluminación cálida',
    beats: [
      { id: 'B1', observedFrom: 0.2, observedTo: 2.5, visual: 'Personaje de plastilina cansado en oficina' },
      { id: 'B2', observedFrom: 2.8, observedTo: 5.5, visual: 'Personaje cansado frente a computadora' },
      { id: 'B3', observedFrom: 5.8, observedTo: 9.0, visual: 'Aparece el frasco del producto en primer plano' },
    ],
  });
  assert.equal(clay.recommendedStyleModule, 'claymation');
  assert.equal(clay.productRevealSec, 5.8);
  assert.equal(clay.lighting, 'warm_home');

  const crochet = extractVisualDNA(null, {
    style: 'Diorama miniatura 100% tejido a mano en crochet y estambre',
    beats: [{ id: 'B1', observedFrom: 0.2, observedTo: 3.0, visual: 'Botella de perfume tejida en estambre' }],
  });
  assert.equal(crochet.recommendedStyleModule, 'crochet_3d');
  assert.equal(crochet.productRevealSec, 0);

  const lego = extractVisualDNA(null, { style: 'Comedia con minifigura LEGO 3D y bloques brillantes', beats: [] });
  assert.equal(lego.recommendedStyleModule, 'lego_3d');

  const pixar = extractVisualDNA(null, { style: 'Caricatura 3D estilo Pixar con personaje adorable', beats: [] });
  assert.equal(pixar.recommendedStyleModule, 'pixar_3d');
});

test('reference-analysis.js supports Gemini (GEMINI_API_KEY, gemini-4-neon) primary + enriched blueprint and legacy fallback', async () => {
  assert.match(ANALYSIS_INSTRUCTIONS, /scriptDNA/);
  assert.match(ANALYSIS_INSTRUCTIONS, /visualDNA/);
  assert.match(ANALYSIS_INSTRUCTIONS, /editingProfile/);

  assert.equal(analysisAvailability({ REFERENCE_ANALYSIS_ENABLED: 'true', GEMINI_API_KEY: 'gm-key' }), true);
  assert.equal(analysisAvailability({ REFERENCE_ANALYSIS_ENABLED: 'false', GEMINI_API_KEY: 'gm-key' }), false);

  const frames = sampleFrames(15);
  const input = {
    source: { name: 'ref.mp4', duration: 15, width: 720, height: 1280 },
    frames,
    capacity: Math.ceil(frames.length / 4),
    sheets: Array.from({ length: Math.ceil(frames.length / Math.ceil(frames.length / 4)) }, () => 'data:image/jpeg;base64,/9j/4AAQ'),
    creator: false,
  };
  const transcript = { mode: 'asr', text: 'Deja de comprar filtros baratos mira lo que sale del agua en solo cinco segundos te dejo el link abajo', wordCount: 20 };

  const gemPayload = geminiModelRequest(input, transcript);
  assert.ok(gemPayload.systemInstruction.parts[0].text.includes('scriptDNA'));
  assert.equal(gemPayload.generationConfig.responseMimeType, 'application/json');

  const modelAnswer = JSON.stringify({
    topic: 'Filtro de agua para regadera',
    hook: 'Deja de comprar filtros baratos del súper',
    style: 'UGC cámara en mano en baño con subtítulos grandes amarillos Hormozi',
    characters: ['Hombre 32 años en baño iluminado'],
    beats: [
      { frameIds: frames.slice(0, 2).map((f) => f.id), visual: 'Presentador mirando a cámara en baño', transition: 'cut' },
      { frameIds: frames.slice(2, 5).map((f) => f.id), visual: 'Muestra el frasco y filtro del producto instalado', transition: 'cut' },
      { frameIds: frames.slice(5).map((f) => f.id), visual: 'Chorro limpio y cierre con oferta', transition: 'cut' },
    ],
    cta: 'Te dejo el link aquí abajo (voz)',
    sourceClaims: ['Reduce cloro y sarro'],
    uncertainties: ['Sin pruebas de laboratorio visibles'],
    editingProfile: {
      presetId: 'hormozi_bold',
      pacing: { avgShotSeconds: 2.3, cutRhythm: 'fast_hook', transition: 'punch_zoom' },
      colorLook: 'high_contrast_punch',
    },
    scriptDNA: {
      hookFormula: 'pain_contrarian',
      persuasionFramework: 'Contrarian-Reframe',
      tone: 'urgent_direct_response',
      persona: 'Comprador directo mostrando error común en baño',
      voiceVisualRelation: 'hybrid_face_and_demo',
      beatRoles: ['hook', 'mechanism', 'cta'],
    },
    visualDNA: {
      medium: 'UGC realista en celular iPhone',
      recommendedStyleModule: 'ugc_realista',
      lighting: 'warm_home',
      framing: 'selfie_closeup',
      productRevealSec: 4.2,
    },
  });

  let calledUrl = '';
  const mockGeminiFetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: modelAnswer }] } }],
        usageMetadata: { promptTokenCount: 512, candidatesTokenCount: 380 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const out = await callFlash(input, transcript, { GEMINI_API_KEY: 'gm-test-key' }, mockGeminiFetch);
  assert.match(calledUrl, new RegExp(`models/${GEMINI_REFERENCE_MODEL}:generateContent`));
  assert.equal(out.model, GEMINI_REFERENCE_MODEL);
  assert.equal(out.result.editingProfile.presetId, 'hormozi_bold');
  assert.equal(out.result.scriptDNA.hookFormula, 'pain_contrarian');
  assert.equal(out.result.scriptDNA.matchedFormatId, 'myth_buster_contrarian');
  assert.equal(out.result.visualDNA.recommendedStyleModule, 'ugc_realista');
  assert.equal(out.result.visualDNA.productRevealSec, 4.2);
  assert.equal(out.result.blueprint.version, BLUEPRINT_VERSION);
  assert.ok(out.result.pacingDNA.spokenWpm > 60);
});

test('script-engine-v2, modal-dispatch, and /api/script-lab inject full referenceBlueprint end-to-end', async () => {
  const blueprint = buildReferenceBlueprint(
    {
      topic: 'Gomitas de magnesio',
      hook: '3 razones por las que dejé de tomar pastillas para dormir',
      style: 'UGC rápido estilo Hormozi con cortes ágiles y prueba del frasco',
      beats: [
        { id: 'B1', observedFrom: 0.2, observedTo: 2.1, visual: 'Creadora en recámara hablando a cámara', transition: 'cut' },
        { id: 'B2', observedFrom: 2.2, observedTo: 4.3, visual: 'Frasco de gomitas en mano', transition: 'cut' },
        { id: 'B3', observedFrom: 4.5, observedTo: 7.0, visual: 'Tomando gomita antes de dormir', transition: 'cut' },
        { id: 'B4', observedFrom: 7.2, observedTo: 10.0, visual: 'Empaque final con garantía', transition: 'cut' },
      ],
      cta: 'Link aquí abajo con 20% off',
    },
    {
      cutTimestamps: [2.0, 4.1, 6.2, 8.3],
      durationSec: 10.4,
      transcript: 'Tres razones por las que cambie a estas gomitas de magnesio primero no caen pesadas segundo saben rico tercero duermes profundo toda la noche',
    },
  );

  const directive = toScriptEngineDirective(blueprint, { targetSeconds: 30 });
  assert.match(directive, /Reference Blueprint v2/);
  assert.match(directive, /medido en FFmpeg/);
  assert.match(directive, /listicle/);
  assert.match(directive, /three_reasons_listicle/);

  const dirDirective = toStoryboardDirectorDirective(blueprint);
  assert.match(dirDirective, /REFERENCE VISUAL BLUEPRINT TO CLONE/);
  assert.match(dirDirective, /productRevealSec=/);

  // Copywriter + Storyboard prompts incorporate blueprint pacing & structure
  const copySys = buildCopywriterSystemPrompt({ targetSeconds: 30, referenceBlueprint: blueprint });
  assert.match(copySys, /three_reasons_listicle/);
  assert.match(copySys, /MAPA BEAT-POR-BEAT DE LA REFERENCIA/);
  assert.equal(resolveTargetSceneCount({ targetSeconds: 20, referenceBlueprint: blueprint }), 10);

  const storySys = buildStoryboardDirectorPrompt({ referenceBlueprint: blueprint });
  assert.match(storySys, /REFERENCE VISUAL BLUEPRINT TO CLONE/);

  // generateScriptWithOpenAI wires blueprint into Stage 1 & Stage 2 and auto-selects format/editing
  const capturedBodies = [];
  const mockLlmFetch = async (_url, init) => {
    const parsed = JSON.parse(init.body);
    capturedBodies.push(parsed);
    if (capturedBodies.length === 1) {
      return new Response(
        JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  hookBanner: '3 RAZONES REALES',
                  angleSummary: 'Listicle clonado de referencia',
                  hookVariants: [
                    { id: 'curiosity_gap', label: 'Curiosity Gap', text: '3 razones por las que cambié mis noches con MagZen.', hookBanner: '3 RAZONES' },
                    { id: 'pain_contrarian', label: 'Dolor / Contrarian', text: 'Deja de tomar pastillas pesadas antes de dormir.', hookBanner: 'DEJA ESTO' },
                    { id: 'direct_proof', label: 'Prueba Directa', text: 'Mira cómo descanso en siete días con dos gomitas.', hookBanner: 'PRUEBA REAL' },
                  ],
                  beats: [
                    { role: 'hook', text: '3 razones por las que cambié a gomitas MagZen.', visualIdea: 'Recámara cálida', isProduct: false },
                    { role: 'reason_1', text: 'Razón uno: cero pesadez al despertar en la mañana.', visualIdea: 'Despertando fresca', isProduct: false },
                    { role: 'reason_2', text: 'Razón dos: magnesio glicinato sin azúcar añadida.', visualIdea: 'Frasco MagZen en mano', isProduct: true },
                    { role: 'reason_3', text: 'Razón tres: en diez minutos ya bajas el ritmo.', visualIdea: 'Tomando gomita', isProduct: true },
                    { role: 'cta', text: 'Te dejo el link aquí abajo con garantía real.', visualIdea: 'Empaque MagZen', isProduct: true },
                  ],
                }),
              }],
            },
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                scenes: [1, 2, 3, 4, 5].map((n) => ({
                  index: n,
                  imagePrompt: `Warm bedroom vertical shot ${n} matching reference lighting, zero text overlays`,
                  motionPrompt: 'Smooth fluid 24fps handheld push-in, zero flicker, no text',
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

  const generated = await generateScriptWithOpenAI(
    { GEMINI_API_KEY: 'mock-key' },
    {
      brief: 'Gomitas MagZen de magnesio glicinato para dormir profundo sin pesadez',
      referenceBlueprint: blueprint,
      targetSeconds: 18,
      fetchImpl: mockLlmFetch,
    },
  );
  assert.equal(capturedBodies.length, 2);
  assert.match(capturedBodies[0].systemInstruction.parts[0].text, /Reference Blueprint v2/);
  assert.match(capturedBodies[1].systemInstruction.parts[0].text, /REFERENCE VISUAL BLUEPRINT TO CLONE/);
  assert.equal(generated.adFormatId, 'three_reasons_listicle');
  assert.equal(generated.editingStyle, 'hormozi_bold');
  assert.equal(generated.referenceBlueprint.version, BLUEPRINT_VERSION);

  // /api/script-lab accepts referenceBlueprint and auto-applies matched format
  const labRes = await postScriptLabApi({
    request: new Request('https://creativerushai.com/api/script-lab', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'blueprint',
        brief: 'Gomitas MagZen para dormir mejor',
        referenceBlueprint: blueprint,
        targetSeconds: 30,
      }),
    }),
    env: {},
  });
  assert.equal(labRes.status, 200);
  const labJson = await labRes.json();
  assert.equal(labJson.ok, true);
  assert.equal(labJson.script.adFormatId, 'three_reasons_listicle');
  assert.equal(labJson.script.editingStyle, 'hormozi_bold');
  assert.equal(labJson.referenceBlueprint.version, BLUEPRINT_VERSION);
});

test('workers/serverless/reference_blueprint.py parses FFmpeg outputs and analyzes a real synthetic clip <2s', () => {
  // 1. Unit test pure FFmpeg parsers in Python
  const parserOut = execFileSync(
    PY_BIN,
    [
      '-c',
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'workers/serverless'))})`,
        'import reference_blueprint as rb',
        'showinfo = "[Parsed_showinfo_2 @ 0x1] n:1 pts:200 pts_time:2.10\\n[Parsed_showinfo_2 @ 0x1] n:2 pts:480 pts_time:4.80"',
        'assert rb.parse_showinfo_scene_output(showinfo) == [2.1, 4.8]',
        'scdet = "[scdet @ 0x1] lavfi.scd.score: 48.2, lavfi.scd.time: 1.95\\n[scdet @ 0x1] lavfi.scd.score: 35.1, lavfi.scd.time: 4.50"',
        'assert rb.parse_scdet_output(scdet) == [1.95, 4.5]',
        'ebur = "  Integrated loudness:\\n    I:         -13.4 LUFS\\n  Loudness range:\\n    LRA:        4.2 LU"',
        'assert rb.parse_ebur128_output(ebur) == {"integrated_lufs": -13.4, "loudness_range_lu": 4.2}',
        'vol = "mean_volume: -15.2 dB\\nmax_volume: -1.1 dB"',
        'assert rb.parse_volumedetect_output(vol) == {"mean_volume_db": -15.2, "max_volume_db": -1.1}',
        'sil = "silence_start: 2.2\\nsilence_end: 3.0 | silence_duration: 0.8"',
        's = rb.parse_silencedetect_output(sil, duration_sec=8.0)',
        'assert len(s) == 1 and s[0]["duration"] == 0.8',
        'summary = rb.build_pacing_summary(duration_sec=8.0, width=720, height=1280, fps=30.0, has_audio=True, raw_cut_timestamps=[2.1, 4.8], integrated_lufs=-13.4, loudness_range_lu=4.2, mean_volume_db=-15.2, max_volume_db=-1.1, silence_intervals=s)',
        'assert summary["cut_rhythm"] == "fast_hook" and summary["audio_energy"] == "high" and summary["has_speech_gaps"] is True',
        'print("PY_PARSERS_OK")',
      ].join('\n'),
    ],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(parserOut, 'PY_PARSERS_OK');

  // 2. Real synthetic FFmpeg clip test (0 API/GPU cost, local CPU <2s)
  const tmpVideo = path.join(os.tmpdir(), `cr_ref_bp_test_${process.pid}.mp4`);
  try {
    execFileSync(
      FFMPEG_BIN,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'testsrc=s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'smptebars=s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.2',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=0.9',
        '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2.9',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]',
        '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        tmpVideo,
      ],
      { encoding: 'utf8' },
    );

    const pyJson = execFileSync(
      PY_BIN,
      [path.join(ROOT, 'workers/serverless/reference_blueprint.py'), tmpVideo],
      { encoding: 'utf8' },
    );
    const pyResult = JSON.parse(pyJson);
    assert.equal(pyResult.ok, true);
    assert.equal(pyResult.width, 360);
    assert.equal(pyResult.height, 640);
    assert.ok(Math.abs(pyResult.duration_sec - 6.0) < 0.25);
    assert.equal(pyResult.cut_timestamps.length, 2);
    assert.ok(Math.abs(pyResult.cut_timestamps[0] - 2.0) < 0.2);
    assert.ok(Math.abs(pyResult.cut_timestamps[1] - 4.0) < 0.2);
    assert.equal(pyResult.cut_rhythm, 'hyper_retention');
    assert.equal(pyResult.has_speech_gaps, true);
    assert.ok(pyResult.analysis_ms < 5000, `expected fast CPU analysis, took ${pyResult.analysis_ms}ms`);

    // Bridge Python `blueprint_input` directly into JS `buildReferenceBlueprint`
    const combinedBp = buildReferenceBlueprint(
      { topic: 'Demo producto rápido', hook: 'Mira esto en dos segundos', style: 'Comercial dinámico rápido' },
      pyResult.blueprint_input,
    );
    assert.equal(combinedBp.pacingDNA.cutSource, 'ffmpeg_exact');
    assert.deepEqual(combinedBp.pacingDNA.cutTimestamps, pyResult.cut_timestamps);
    assert.equal(combinedBp.pacingDNA.cutRhythm, 'hyper_retention');
    assert.equal(combinedBp.editingProfile.pacing.cutRhythm, 'hyper_retention');
  } finally {
    fs.rmSync(tmpVideo, { force: true });
  }
});

test('syntax checks and UI wiring for estudio/nuevo.html & assets/studio-new.js', () => {
  for (const rel of [
    'src/reference-blueprint.js',
    'src/reference-analysis.js',
    'src/script-engine-v2.js',
    'src/modal-dispatch.js',
    'src/studio-preview-api.js',
    'functions/api/script-lab.js',
    'assets/studio-new.js',
  ]) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  }
  const html = fs.readFileSync(path.join(ROOT, 'estudio/nuevo.html'), 'utf8');
  assert.match(html, /id="refBlueprintCard"/);
  assert.match(html, /id="btnRefCloneScript"/);
  const js = fs.readFileSync(path.join(ROOT, 'assets/studio-new.js'), 'utf8');
  assert.match(js, /renderRefBlueprintCard/);
  assert.match(js, /detectReferenceVideoUrl/);
});
