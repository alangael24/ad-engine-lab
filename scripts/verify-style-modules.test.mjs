import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  STYLE_MODULES,
  EDITING_STYLE_PRESETS,
  EDITING_SUBTITLE_POSITIONS,
  EDITING_SUBTITLE_ANIMATIONS,
  EDITING_CUT_RHYTHMS,
  EDITING_TRANSITIONS,
  EDITING_COLOR_LOOKS,
  EDITING_MUSIC_ENERGIES,
  listPublicStyleModules,
  listEditingStylePresets,
  getEditingStylePreset,
  resolveEditingStyle,
  resolveStyleDirection,
  sanitizeH3MotionPrompt,
} from '../src/style-modules.js';
import {
  buildScriptSystemPrompt,
  enforcePlaybookPromptGuards,
  getConceptPlaybook,
} from '../src/concept-playbooks.js';
import { ANALYSIS_INSTRUCTIONS, extractEditingProfile } from '../src/reference-analysis.js';
import { sampleFrames, validateAnalysis } from '../assets/reference-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('lists 8 proven public style modules with valid LATAM voice defaults', () => {
  const mods = listPublicStyleModules();
  const ids = mods.map((m) => m.id);
  assert.deepEqual(ids, [
    'ugc_realista',
    'pixar_3d',
    'claymation',
    'skeleton_3d',
    'zack_d_3d',
    'crochet_3d',
    'lego_3d',
    'producto_pro',
  ]);
  for (const m of mods) {
    assert.ok(m.defaultVoiceId.startsWith('latam_'));
  }
});

test('concept playbooks enforce Skeleton, Zack D, Claymation, and Crochet prompt invariants', () => {
  for (const id of ['skeleton_3d', 'zack_d_3d', 'claymation', 'crochet_3d']) {
    assert.ok(getConceptPlaybook(id), `missing playbook for ${id}`);
    const sys = buildScriptSystemPrompt({ styleModule: id, targetSeconds: 45 });
    assert.match(sys, /PLAYBOOK OBLIGATORIO/);
  }

  const skel = enforcePlaybookPromptGuards(
    [{ id: 's1', text: 'Día 1', imagePrompt: 'Standing in rainy city street', motionPrompt: 'Slow push-in' }],
    'skeleton_3d',
  );
  assert.match(skel[0].imagePrompt, /ivory-cream bones/i);
  assert.match(skel[0].imagePrompt, /zero text overlays/i);

  const zack = enforcePlaybookPromptGuards(
    [{ id: 's1', text: 'Mira esto', imagePrompt: 'Capsule sitting on a stage with red glow', motionPrompt: 'Camera pushes across stage' }],
    'zack_d_3d',
  );
  assert.doesNotMatch(zack[0].imagePrompt, /\bstage\b/i);
  assert.doesNotMatch(zack[0].motionPrompt, /\bstage\b/i);
  assert.match(zack[0].imagePrompt, /zero platform edge/i);

  const clay = enforcePlaybookPromptGuards(
    [{ id: 's1', text: 'Cansado', imagePrompt: 'Tired office worker at desk', motionPrompt: 'Choppy stop-motion head shake with flicker' }],
    'claymation',
  );
  assert.match(clay[0].imagePrompt, /hand-sculpted plasticine/i);
  assert.match(clay[0].imagePrompt, /no realistic fingernails/i);
  assert.doesNotMatch(clay[0].motionPrompt, /stop-motion|choppy|with flicker/i);
  assert.match(clay[0].motionPrompt, /zero flicker/i);

  const croch = enforcePlaybookPromptGuards(
    [{ id: 's1', text: 'Aroma', imagePrompt: 'Man with knitted skin under studio lighting', motionPrompt: 'Slow nod' }],
    'crochet_3d',
  );
  assert.doesNotMatch(croch[0].imagePrompt, /knitted skin|studio lighting/i);
  assert.match(croch[0].imagePrompt, /fully crocheted and knitted/i);
  assert.match(croch[0].motionPrompt, /remains fully crocheted and knitted/i);
});

test('reference analysis preserves beat cut/continue cadence and stays backwards compatible', () => {
  const frames = sampleFrames(15);
  const half = Math.floor(frames.length / 2);
  const raw = {
    topic: 'Suplemento energía',
    hook: '¿Cansado a las 3 PM?',
    style: 'UGC cámara en mano luz natural',
    characters: ['Hombre 35 años en cocina'],
    beats: [
      { frameIds: frames.slice(0, 2).map((f) => f.id), visual: 'Habla a cámara', transition: 'continue' },
      { frameIds: frames.slice(2, half).map((f) => f.id), visual: 'Sigue hablando mismo plano', transition: 'continue' },
      { frameIds: frames.slice(half).map((f) => f.id), visual: 'Corte a producto en mesa' },
    ],
    cta: 'Prueba hoy',
    sourceClaims: ['Más energía'],
    uncertainties: ['Sin pruebas clínicas'],
  };
  const parsed = validateAnalysis(raw, frames);
  // First beat always starts with a clean opening cut; beat 2 preserves continue; omitted beat 3 defaults to cut
  assert.equal(parsed.beats[0].transition, 'cut');
  assert.equal(parsed.beats[1].transition, 'continue');
  assert.equal(parsed.beats[2].transition, 'cut');

  // Default direction with reference stays 100% faithful to reference style and cadence
  const faithful = resolveStyleDirection({ referenceAnalysis: parsed });
  assert.equal(faithful.mode, 'reference_faithful');
  assert.equal(faithful.preserveReferenceVisualStyle, true);
  assert.equal(faithful.preserveReferenceCadence, true);
  assert.equal(faithful.beats[1].transition, 'continue');

  // Optional style transfer keeps exact reference cadence while applying Pixar 3D module
  const remix = resolveStyleDirection({ moduleId: 'pixar_3d', referenceAnalysis: parsed });
  assert.equal(remix.mode, 'reference_cadence_with_module');
  assert.equal(remix.module.id, 'pixar_3d');
  assert.equal(remix.preserveReferenceCadence, true);
  assert.equal(remix.preserveReferenceVisualStyle, false);
  assert.equal(remix.beats[1].transition, 'continue');
});

test('sanitizeH3MotionPrompt strips jitter tokens in LEGO/Claymation and locks frontal UGC continuity', () => {
  const legoClean = sanitizeH3MotionPrompt(
    '[Shot 1] Playful stop-motion LEGO figure as warm lamp flickers {IMG_CHAR}',
    { moduleId: 'lego_3d', transition: 'cut' }
  );
  assert.doesNotMatch(legoClean, /stop-motion|flickers|\{IMG_CHAR\}/i);
  assert.match(legoClean, /zero flicker/i);

  const ugcCont = sanitizeH3MotionPrompt('[Shot 1] Coach taps his chest explaining the benefit', {
    moduleId: 'ugc_realista',
    transition: 'continue',
  });
  assert.match(ugcCont, /without turning away/i);
  assert.match(ugcCont, /steady/i);
});

test('h3-prompts.js and reference-analysis.js pass syntax check and wire continue + styleModule', () => {
  for (const rel of [
    'src/style-modules.js',
    'src/h3-prompts.js',
    'src/reference-analysis.js',
    'assets/reference-model.js',
    'workers/studio-renderer.mjs',
    'workers/simple-ad-renderer.mjs',
  ]) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  }
  const h3Src = fs.readFileSync(path.join(ROOT, 'src/h3-prompts.js'), 'utf8');
  assert.match(h3Src, /chainFromPreviousFrame:transition==='continue'/);
  assert.match(h3Src, /getStyleModule\(project\.data\.styleModule/);
  const refSrc = fs.readFileSync(path.join(ROOT, 'src/reference-analysis.js'), 'utf8');
  assert.match(refSrc, /transition: "cut" si cambia de plano\/escena o "continue"/);
  assert.equal(STYLE_MODULES.claymation.bannedMotionTokens.includes('stop-motion'), true);
});

test('renderers support long-form ads up to 300s (5 minutes), 75 scenes, and 150 MB', () => {
  const studio = fs.readFileSync(path.join(ROOT, 'workers/studio-renderer.mjs'), 'utf8');
  const simple = fs.readFileSync(path.join(ROOT, 'workers/simple-ad-renderer.mjs'), 'utf8');
  assert.match(studio, /s\.end>300/);
  assert.match(studio, /scenes\.length>75/);
  assert.match(studio, /157286400/);
  assert.match(simple, /s\.end>300/);
  assert.match(simple, /sourceWords\.length>1500/);
  assert.match(simple, /157286400/);
});

const EXPECTED_EDITING_PRESET_IDS = [
  'hormozi_bold',
  'tiktok_ugc_clean',
  'editorial_minimal',
  'clinical_authority',
  'direct_response_dr',
  'split_comparison',
  'cinematic_story',
  'dynamic_product_promo',
];

test('exports 8 distinct authentic editing style presets with complete valid schemas', () => {
  const presets = listEditingStylePresets();
  assert.deepEqual(
    presets.map((p) => p.id),
    EXPECTED_EDITING_PRESET_IDS
  );
  assert.deepEqual(Object.keys(EDITING_STYLE_PRESETS), EXPECTED_EDITING_PRESET_IDS);

  for (const id of EXPECTED_EDITING_PRESET_IDS) {
    const p = getEditingStylePreset(id);
    assert.equal(p.id, id);
    assert.equal(p.presetId, id);
    assert.ok(p.name && p.tagline && p.idealFor);

    const s = p.subtitleStyle;
    assert.equal(s.styleId, id);
    assert.equal(typeof s.font, 'string');
    assert.ok(s.fontSize >= 20 && s.fontSize <= 84);
    assert.match(s.primaryColor, /^#[0-9A-F]{6}$/);
    assert.match(s.highlightColor, /^#[0-9A-F]{6}$/);
    assert.match(s.outlineColor, /^#[0-9A-F]{6}$/);
    assert.ok(s.boxOpacity >= 0 && s.boxOpacity <= 1);
    assert.ok(EDITING_SUBTITLE_POSITIONS.includes(s.position));
    assert.ok(s.maxWordsPerChunk >= 1 && s.maxWordsPerChunk <= 8);
    assert.equal(typeof s.uppercase, 'boolean');
    assert.ok(EDITING_SUBTITLE_ANIMATIONS.includes(s.animation));

    assert.ok(p.pacing.avgShotSeconds >= 1.5 && p.pacing.avgShotSeconds <= 5.5);
    assert.ok(EDITING_CUT_RHYTHMS.includes(p.pacing.cutRhythm));
    assert.ok(EDITING_TRANSITIONS.includes(p.pacing.transition));
    assert.ok(EDITING_COLOR_LOOKS.includes(p.colorLook));
    assert.ok(EDITING_MUSIC_ENERGIES.includes(p.musicProfile.energy));
    assert.ok(p.musicProfile.duckingDb >= -36 && p.musicProfile.duckingDb <= -6);
    assert.equal(typeof p.hookTreatment.hasTopBanner, 'boolean');
    assert.equal(typeof p.hookTreatment.bannerStyle, 'string');
    assert.equal(typeof p.hookTreatment.opensWithFace, 'boolean');
    assert.equal(typeof p.hookTreatment.opensWithProduct, 'boolean');
  }

  assert.throws(() => getEditingStylePreset('nonexistent_style'), { code: 'EDITING_STYLE_INVALID' });
});

test('extractEditingProfile and resolveEditingStyle clone reference DNA and sanitize untrusted fields', () => {
  assert.match(ANALYSIS_INSTRUCTIONS, /editingProfile/);
  assert.match(ANALYSIS_INSTRUCTIONS, /hormozi_bold/);
  assert.match(ANALYSIS_INSTRUCTIONS, /dynamic_product_promo/);

  const frames = sampleFrames(18);
  const rawModelJson = JSON.stringify({
    topic: 'Suplemento colágeno',
    hook: '¿Dolor de rodillas al subir escaleras?',
    style: 'Estilo Hormozi con subtítulos amarillos enormes y cortes rápidos',
    characters: ['Hombre 40 años en casa'],
    beats: [
      { frameIds: frames.slice(0, 2).map((f) => f.id), visual: 'Rostro expresivo mirando a cámara', transition: 'cut' },
      { frameIds: frames.slice(2, 4).map((f) => f.id), visual: 'Toma del frasco de colágeno', transition: 'cut' },
      { frameIds: frames.slice(4).map((f) => f.id), visual: 'Cierre con oferta especial', transition: 'cut' },
    ],
    cta: 'Ordena hoy',
    sourceClaims: ['Ayuda a articulaciones'],
    uncertainties: ['Sin estudio citado'],
    editingProfile: {
      presetId: 'hormozi_bold',
      subtitleStyle: {
        styleId: 'hormozi_custom_green',
        font: 'DejaVu Sans',
        fontSize: 58,
        primaryColor: '#ffffff',
        highlightColor: '#00ff66',
        outlineColor: '#000000',
        boxOpacity: 0.0,
        position: 'middle',
        maxWordsPerChunk: 2,
        uppercase: true,
        animation: 'pop',
      },
      pacing: { avgShotSeconds: 2.1, cutRhythm: 'hyper_retention', transition: 'punch_zoom' },
      colorLook: 'high_contrast_punch',
      musicProfile: { energy: 'upbeat', duckingDb: -15 },
      hookTreatment: { hasTopBanner: true, bannerStyle: 'bold_gold_bar', opensWithFace: true, opensWithProduct: false },
    },
  });

  const validated = validateAnalysis(rawModelJson, frames);
  const extracted = extractEditingProfile(rawModelJson, validated);

  assert.equal(extracted.presetId, 'hormozi_bold');
  assert.equal(extracted.subtitleStyle.highlightColor, '#00FF66');
  assert.equal(extracted.subtitleStyle.fontSize, 58);
  assert.equal(extracted.subtitleStyle.maxWordsPerChunk, 2);
  assert.equal(extracted.pacing.avgShotSeconds, 2.1);
  assert.equal(extracted.pacing.cutRhythm, 'hyper_retention');
  assert.equal(extracted.hookTreatment.hasTopBanner, true);

  // Merging with a preset preserves preset defaults while layering valid custom fields and clamping invalid ones
  const merged = resolveEditingStyle({
    styleId: 'editorial_minimal',
    editingProfile: {
      subtitleStyle: {
        highlightColor: '#abcdef',
        fontSize: 999, // must clamp to 84
        boxOpacity: 5.0, // must clamp to 1
        position: 'invalid_pos', // must fall back to preset ('bottom')
      },
      colorLook: 'not_a_real_look', // must fall back to preset ('warm_editorial')
    },
  });
  assert.equal(merged.presetId, 'editorial_minimal');
  assert.equal(merged.subtitleStyle.highlightColor, '#ABCDEF');
  assert.equal(merged.subtitleStyle.fontSize, 84);
  assert.equal(merged.subtitleStyle.boxOpacity, 1);
  assert.equal(merged.subtitleStyle.position, 'bottom');
  assert.equal(merged.colorLook, 'warm_editorial');

  // Fallback inference when an older reference analysis has no editingProfile
  const legacyAnalysis = {
    topic: 'Sérum facial lujo',
    hook: 'Descubre el secreto editorial',
    style: 'Editorial skincare minimalista cálido con disolvencias suaves',
    beats: validated.beats,
  };
  const inferred = extractEditingProfile(null, legacyAnalysis);
  assert.equal(inferred.presetId, 'editorial_minimal');
  assert.equal(inferred.colorLook, 'warm_editorial');
  assert.ok(inferred.pacing.avgShotSeconds >= 1.2 && inferred.pacing.avgShotSeconds <= 8.0);
});

test('JS and Python EDITING_STYLE_PRESETS stay in 1:1 parity across all 8 presets', () => {
  const pyBin = fs.existsSync('/Users/alan/.local/share/uv/tools/modal/bin/python')
    ? '/Users/alan/.local/share/uv/tools/modal/bin/python'
    : 'python3';
  const pyDump = execFileSync(
    pyBin,
    [
      '-c',
      `import json, sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'workers/serverless'))}); import editing_styles as es; print(json.dumps(es.EDITING_STYLE_PRESETS))`,
    ],
    { encoding: 'utf8' }
  );
  const pyPresets = JSON.parse(pyDump);
  assert.deepEqual(Object.keys(pyPresets), Object.keys(EDITING_STYLE_PRESETS));

  for (const id of EXPECTED_EDITING_PRESET_IDS) {
    const jsP = EDITING_STYLE_PRESETS[id];
    const pyP = pyPresets[id];
    assert.equal(pyP.presetId, jsP.presetId);
    assert.equal(pyP.colorLook, jsP.colorLook);
    assert.deepEqual(pyP.subtitleStyle, jsP.subtitleStyle);
    assert.deepEqual(pyP.pacing, jsP.pacing);
    assert.deepEqual(pyP.musicProfile, jsP.musicProfile);
    assert.deepEqual(pyP.hookTreatment, jsP.hookTreatment);
  }

  // Enforce official Meta Reels/Stories 9:16 Safe Zone (top >=15%, bottom >=28%, symmetric >=8% sides)
  const safeOut = execFileSync(
    pyBin,
    [
      '-c',
      [
        'import sys',
        `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'workers/serverless'))})`,
        'from editing_styles import EDITING_STYLE_PRESETS, build_styled_ass',
        'for sid in EDITING_STYLE_PRESETS:',
        '  ass = build_styled_ass([(1, "a.mp4", 3.0, "Texto seguro para Meta Reels y Stories")], sid, width=720, height=1280, hook_banner="GANCHO SEGURO")',
        '  for line in ass.splitlines():',
        '    if line.startswith("Style: Cap,"):',
        '      p = line.split(",")',
        '      ml, mr, mv, align = int(p[19]), int(p[20]), int(p[21]), int(p[18])',
        '      assert ml >= 64 and mr == ml, (sid, "Symmetric MarginL/R", ml, mr)',
        '      if align == 2: assert mv >= 350, (sid, "Bottom MarginV Meta CTA", mv)',
        '      if align == 8: assert mv >= 190, (sid, "Top MarginV Meta header", mv)',
        '    if line.startswith("Style: Hook,"):',
        '      p = line.split(",")',
        '      ml, mr, mv = int(p[19]), int(p[20]), int(p[21])',
        '      assert ml >= 64 and mr == ml and mv >= 190, (sid, "Hook Meta Safe Zone", ml, mr, mv)',
        'print("META_SAFE_ZONE_OK")',
      ].join('\n'),
    ],
    { encoding: 'utf8' }
  ).trim();
  assert.equal(safeOut, 'META_SAFE_ZONE_OK');
});
