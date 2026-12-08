/**
 * CreativeRush Smart Image Router (Empirical 15-Scenario Benchmark Policy)
 *
 * Scene-category routing proven across MiniMax-H3-Image (Modal H200) vs Nano Banana (Gemini):
 *   1. ugc_face              -> modal_h3_image (1K) -> nano_banana (1K) -> modal_qwen_image
 *   2. broll_lifestyle       -> modal_h3_image (1K) -> nano_banana (1K) -> modal_qwen_image
 *   3. character_consistency -> modal_h3_image (1K i2i) EXCLUSIVE (NEVER Nano Banana!)
 *   4. biocgi_3d             -> modal_h3_image (1K) -> nano_banana (1K)
 *   5. stylized_3d_character -> nano_banana (1K) -> modal_h3_image (1K) -> modal_qwen_image
 *   6. product_minimal       -> modal_h3_image (2K + OCR) -> nano_banana (2K + OCR)
 *   7. product_dense         -> nano_banana (2K + OCR, 3.1 -> 2.5 cascade) -> modal_h3_image (2K + OCR)
 *   8. before_after_es       -> modal_h3_image (2K) -> nano_banana (1K)
 *   9. ui_mockup_es          -> nano_banana (1K) -> modal_h3_image (2K)
 *
 * Cold Single-Image Optimization:
 *   If batchSize <= 2 AND containerWarm === false AND category !== 'character_consistency'
 *   AND NOT brollPainSensitive AND Gemini API key is available:
 *     Prefer nano_banana (gemini-2.5-flash-image 1K, $0.78 MXN, 3s, 0 cold start)
 *     over waking a cold H200 ($1.76 MXN, 55s).
 */

export const SCENE_CATEGORIES = Object.freeze([
  'ugc_face',
  'broll_lifestyle',
  'character_consistency',
  'biocgi_3d',
  'stylized_3d_character',
  'product_minimal',
  'product_dense',
  'before_after_es',
  'ui_mockup_es',
]);

const SCENE_CATEGORY_SET = new Set(SCENE_CATEGORIES);
const LABEL_DENSITY_SET = new Set(['none', 'minimal', 'dense']);
const STYLIZED_3D_MODULES = new Set(['pixar_3d', 'claymation', 'lego_3d', 'skeleton_3d', 'zack_d_3d', 'crochet_3d']);
// Empirically A/B-verified 9.5-10/10 on MiniMax-H3-Image H100 ($0.04 MXN/img vs $1.10 Nano Banana):
const H3_VERIFIED_3D_MODULES = new Set(['pixar_3d', 'skeleton_3d', 'crochet_3d']);

export const NANO_BANANA_2K_MODEL = 'gemini-3.1-flash-image-preview';
export const NANO_BANANA_1K_MODEL = 'gemini-2.5-flash-image';
export const DEFAULT_NANO_BANANA_MODEL = NANO_BANANA_2K_MODEL;
export const NANO_BANANA_CASCADE_MODELS = Object.freeze([
  NANO_BANANA_2K_MODEL,
  NANO_BANANA_1K_MODEL,
]);

const PAIN_SENSITIVE_PATTERN =
  /\b(pain|stress|stressed|fatigue|fatigued|exhausted|burnout|headache|migraine|anxiety|anxious|insomnia|depress|crying|frustrat|overwhelm|aching|sore|suffering|estr[eé]s|estresad|cansancio|agotad|dolor|ansiedad|insomnio|frustraci[oó]n|migra[nñ]a|fatiga|triste|llorando)\b/i;

const DENSE_PRODUCT_PATTERN =
  /\b(supplement|suplemento|cosmetic|cosm[eé]tico|skincare|serum|s[eé]rum|pharma|farmac|vitamin|vitamina|capsule|c[aá]psula|tablet|nutrition|nutrici[oó]n|ingredient|ingrediente|shampoo|cream|crema|lotion|loci[oó]n|bottle|frasco|dense|micro[- ]?text|supplement facts|high[- ]?detail|unknown packaging)\b/i;

const NO_LABEL_PRODUCT_PATTERN =
  /\b(apparel|clothing|ropa|shirt|camisa|playera|hoodie|sudadera|dress|vestido|jacket|chamarra|furniture|mueble|chair|silla|sofa|table|mesa|shoe|zapato|tenis|sneaker|plain object|no label|sin etiqueta)\b/i;

const COST_TABLE_MXN = {
  modal_h3_image: {
    '1K': { unitCostMxn: 0.04, coldBootMxn: 1.72, warmLatencyS: 3.5, coldBootLatencyS: 51.5 },
    '2K': { unitCostMxn: 0.17, coldBootMxn: 1.72, warmLatencyS: 6.5, coldBootLatencyS: 51.5 },
  },
  nano_banana: {
    'gemini-2.5-flash-image': { unitCostMxn: 0.78, coldBootMxn: 0, warmLatencyS: 3.0, coldBootLatencyS: 0 },
    'gemini-3.1-flash-image-preview:1K': { unitCostMxn: 1.10, coldBootMxn: 0, warmLatencyS: 5.0, coldBootLatencyS: 0 },
    'gemini-3.1-flash-image-preview:2K': { unitCostMxn: 2.04, coldBootMxn: 0, warmLatencyS: 7.5, coldBootLatencyS: 0 },
  },
  modal_qwen_image: {
    '1K': { unitCostMxn: 0.06, coldBootMxn: 0.65, warmLatencyS: 6.0, coldBootLatencyS: 35.0 },
    '2K': { unitCostMxn: 0.14, coldBootMxn: 0.65, warmLatencyS: 10.0, coldBootLatencyS: 35.0 },
  },
};

function normalizeLabelDensity(raw) {
  if (raw == null || raw === '') return null;
  const v = String(raw).trim().toLowerCase();
  return LABEL_DENSITY_SET.has(v) ? v : null;
}

function dedupeModels(models) {
  const seen = new Set();
  const out = [];
  for (const m of models) {
    if (m && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

export function isPainSensitiveBroll({ prompt = '', sceneRole = '', brollPainSensitive = false } = {}) {
  if (brollPainSensitive) return true;
  const role = String(sceneRole || '').toLowerCase();
  if (
    role.includes('pain') ||
    role.includes('stress') ||
    role.includes('fatigue') ||
    role.includes('problem') ||
    role.includes('emotional') ||
    role.includes('frustrat')
  ) {
    return true;
  }
  return PAIN_SENSITIVE_PATTERN.test(String(prompt || ''));
}

export function classifySceneCategory(opts = {}) {
  const rawCategory = opts.category ? String(opts.category).trim().toLowerCase() : '';
  const style = String(opts.styleModule ?? opts.style_module ?? 'ugc_realista').trim().toLowerCase();
  const role = String(opts.sceneRole ?? opts.scene_role ?? 'story').trim().toLowerCase();
  const prompt = String(opts.prompt || '');
  const productType = String(opts.productType ?? opts.product_type ?? '');
  const isProduct = Boolean(opts.isProduct ?? opts.is_product ?? false);
  const hasFaceRef = Boolean(
    opts.hasFaceReference ?? opts.has_face_reference ?? opts.referenceIsHumanFace ?? opts.preserveIdentity ?? false
  );
  let labelDensity = normalizeLabelDensity(opts.labelDensity ?? opts.label_density);
  let painSensitive = isPainSensitiveBroll({
    prompt,
    sceneRole: role,
    brollPainSensitive: Boolean(
      opts.brollPainSensitive ?? opts.broll_pain_sensitive ?? rawCategory === 'broll_pain_sensitive'
    ),
  });

  if (rawCategory === 'broll_pain_sensitive') {
    return { category: 'broll_lifestyle', labelDensity, brollPainSensitive: true };
  }

  if (SCENE_CATEGORY_SET.has(rawCategory)) {
    if (rawCategory === 'product_dense' && !labelDensity) labelDensity = 'dense';
    if (rawCategory === 'product_minimal' && !labelDensity) labelDensity = 'minimal';
    return { category: rawCategory, labelDensity, brollPainSensitive: painSensitive };
  }

  // 1. Human face identity preservation (i2i) is ALWAYS exclusive to H3-Image (Google rejected 4/4!)
  if (
    hasFaceRef ||
    role.includes('character_consistency') ||
    role.includes('face_lock') ||
    role.includes('identity') ||
    role.includes('avatar_i2i') ||
    role.includes('creator_i2i')
  ) {
    return { category: 'character_consistency', labelDensity, brollPainSensitive: false };
  }

  // 2. Product scenes (hero or in-hand) split by label_density
  const productCritical =
    isProduct ||
    style === 'producto_pro' ||
    role.includes('product') ||
    role.includes('hero') ||
    role.includes('label') ||
    role.includes('packaging') ||
    role.includes('unboxing');

  if (productCritical) {
    if (!labelDensity) {
      const hint = `${role} ${productType} ${prompt}`.trim();
      if (role.includes('minimal') || role.includes('clean') || role.includes('none')) {
        labelDensity = role.includes('none') ? 'none' : 'minimal';
      } else if (role.includes('dense') || role.includes('label') || DENSE_PRODUCT_PATTERN.test(hint)) {
        labelDensity = 'dense';
      } else if (NO_LABEL_PRODUCT_PATTERN.test(hint)) {
        labelDensity = 'none';
      } else {
        // Safe default for unspecified product packaging until vision OCR classifies it
        labelDensity = 'dense';
      }
    }
    return {
      category: labelDensity === 'dense' ? 'product_dense' : 'product_minimal',
      labelDensity,
      brollPainSensitive: false,
    };
  }

  // 3. Before / After split comparison with Spanish badges
  if (
    style === 'before_after' ||
    style === 'before_after_es' ||
    role.includes('before_after') ||
    role.includes('antes_despues') ||
    role.includes('comparison') ||
    role.includes('split_compare')
  ) {
    return { category: 'before_after_es', labelDensity: null, brollPainSensitive: false };
  }

  // 4. Smartphone / App / Dashboard UI mockup
  if (
    style === 'ui_mockup' ||
    style === 'ui_mockup_es' ||
    role.includes('ui_mockup') ||
    role.includes('mockup') ||
    role.includes('dashboard') ||
    role.includes('app_ui') ||
    role.includes('screen_ui')
  ) {
    return { category: 'ui_mockup_es', labelDensity: null, brollPainSensitive: false };
  }

  // 5. Bio-CGI 3D medical/scientific macro (NOTE: skeleton_3d narrative character belongs to stylized_3d_character)
  if (
    style === 'biocgi_3d' ||
    style === 'bio_cgi' ||
    style === 'medical_3d' ||
    role.includes('biocgi') ||
    role.includes('bio_cgi') ||
    role.includes('medical') ||
    role.includes('scientific') ||
    role.includes('macro_3d')
  ) {
    return { category: 'biocgi_3d', labelDensity: null, brollPainSensitive: false };
  }

  // 6. Stylized 3D narrative characters (Pixar, Claymation, LEGO, Skeleton)
  if (
    STYLIZED_3D_MODULES.has(style) ||
    role.includes('stylized_3d') ||
    role.includes('pixar') ||
    role.includes('claymation') ||
    role.includes('lego') ||
    role.includes('skeleton')
  ) {
    return { category: 'stylized_3d_character', labelDensity: null, brollPainSensitive: false };
  }

  // 7. Emotional / pain-point / cinematic B-roll
  if (
    painSensitive ||
    role.includes('broll') ||
    role.includes('b_roll') ||
    role.includes('lifestyle') ||
    role.includes('cinematic')
  ) {
    return { category: 'broll_lifestyle', labelDensity: null, brollPainSensitive: painSensitive };
  }

  // 8. Default: photorealistic UGC human face / selfie
  return { category: 'ugc_face', labelDensity: null, brollPainSensitive: false };
}

function buildStandardSteps(category, { labelDensity = null, hasReference = false, styleModule = '' } = {}) {
  const task = hasReference ? 'i2i' : 't2i';
  const styleKey = String(styleModule || '').trim().toLowerCase();
  switch (category) {
    case 'ugc_face':
      return [
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_qwen_image', resolution: '1K', highRes: false, useOcr: false, task: 't2i' },
      ];
    case 'broll_lifestyle':
      return [
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_qwen_image', resolution: '1K', highRes: false, useOcr: false, task: 't2i' },
      ];
    case 'character_consistency':
      // EXCLUSIVE: Google rejected 4/4 uploaded human-face i2i attempts
      return [
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task: 'i2i' },
      ];
    case 'biocgi_3d':
      return [
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
      ];
    case 'stylized_3d_character':
      if (H3_VERIFIED_3D_MODULES.has(styleKey)) {
        return [
          { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
          { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
          { provider: 'modal_qwen_image', resolution: '1K', highRes: false, useOcr: false, task: 't2i' },
        ];
      }
      return [
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
        { provider: 'modal_qwen_image', resolution: '1K', highRes: false, useOcr: false, task: 't2i' },
      ];
    case 'product_minimal': {
      const useOcr = labelDensity !== 'none';
      return [
        { provider: 'modal_h3_image', resolution: '2K', highRes: true, useOcr, task },
        { provider: 'nano_banana', resolution: '2K', highRes: true, useOcr, task, models: [...NANO_BANANA_CASCADE_MODELS] },
      ];
    }
    case 'product_dense':
      return [
        { provider: 'nano_banana', resolution: '2K', highRes: true, useOcr: true, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_h3_image', resolution: '2K', highRes: true, useOcr: true, task },
      ];
    case 'before_after_es':
      return [
        { provider: 'modal_h3_image', resolution: '2K', highRes: true, useOcr: false, task },
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
      ];
    case 'ui_mockup_es':
      return [
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_h3_image', resolution: '2K', highRes: true, useOcr: false, task },
      ];
    default:
      return [
        { provider: 'modal_h3_image', resolution: '1K', highRes: false, useOcr: false, task },
        { provider: 'nano_banana', resolution: '1K', highRes: false, useOcr: false, task, models: [...NANO_BANANA_CASCADE_MODELS] },
        { provider: 'modal_qwen_image', resolution: '1K', highRes: false, useOcr: false, task: 't2i' },
      ];
  }
}

export function estimateImageCostMxn({
  provider = 'modal_h3_image',
  resolution = '1K',
  model = null,
  batchSize = 1,
  containerWarm = true,
} = {}) {
  const n = Math.max(1, Number(batchSize) || 1);
  const res = resolution === '2K' ? '2K' : '1K';
  let entry;
  let resolvedModel = model;

  if (provider === 'nano_banana' || provider === 'nano_banana_2') {
    resolvedModel = model || (res === '2K' ? NANO_BANANA_2K_MODEL : NANO_BANANA_1K_MODEL);
    if (resolvedModel.includes('2.5')) {
      entry = COST_TABLE_MXN.nano_banana['gemini-2.5-flash-image'];
    } else {
      entry = COST_TABLE_MXN.nano_banana[`gemini-3.1-flash-image-preview:${res}`];
    }
  } else if (provider === 'modal_qwen_image') {
    resolvedModel = model || 'qwen-image-2.1';
    entry = COST_TABLE_MXN.modal_qwen_image[res];
  } else {
    resolvedModel = model || 'minimax-h3-image-6step';
    entry = COST_TABLE_MXN.modal_h3_image[res];
  }

  const coldStartMxn = containerWarm ? 0 : Number((entry.coldBootMxn / n).toFixed(4));
  const totalPerImageMxn = Number((entry.unitCostMxn + coldStartMxn).toFixed(4));
  const batchTotalMxn = Number((totalPerImageMxn * n).toFixed(4));
  const estimatedLatencyS = Number((entry.warmLatencyS + (containerWarm ? 0 : entry.coldBootLatencyS)).toFixed(1));

  return {
    provider: provider === 'nano_banana_2' ? 'nano_banana' : provider,
    resolution: res,
    model: resolvedModel,
    unitCostMxn: entry.unitCostMxn,
    coldStartMxn,
    totalPerImageMxn,
    batchTotalMxn,
    estimatedLatencyS,
  };
}

export function resolveSmartImageRoute(opts = {}) {
  const { category, labelDensity, brollPainSensitive } = classifySceneCategory(opts);
  const batchSize = Math.max(1, Number(opts.batchSize ?? opts.batch_size ?? 1) || 1);
  const containerWarm = opts.containerWarm !== undefined
    ? Boolean(opts.containerWarm)
    : opts.container_warm !== undefined
      ? Boolean(opts.container_warm)
      : true;
  const hasGeminiKey = Boolean(
    opts.hasGeminiKey ?? opts.has_gemini_key ?? opts.geminiApiKey ?? opts.gemini_api_key ?? false
  );
  const hasReference = Boolean(
    opts.hasReference ??
    opts.hasFaceReference ??
    opts.has_face_reference ??
    opts.referenceImageB64 ??
    opts.productImageB64 ??
    (Array.isArray(opts.referenceImagesB64) && opts.referenceImagesB64.length > 0)
  );

  const styleModule = opts.styleModule ?? opts.style_module ?? '';
  let steps = buildStandardSteps(category, { labelDensity, hasReference, styleModule });
  let coldOptimizationApplied = false;
  let reason = `standard_${category}`;

  // Cold Single-Image Optimization Rule:
  // If batchSize <= 2 AND containerWarm === false AND category !== 'character_consistency'
  // AND NOT brollPainSensitive AND Gemini API key is available:
  // Prefer nano_banana (gemini-2.5-flash-image 1K, $0.78 MXN, 3s, 0 cold start) over waking a cold H200 ($1.76 MXN, 55s).
  const primaryWakesH200 = steps[0]?.provider === 'modal_h3_image';
  if (
    primaryWakesH200 &&
    batchSize <= 2 &&
    containerWarm === false &&
    category !== 'character_consistency' &&
    !brollPainSensitive &&
    hasGeminiKey
  ) {
    coldOptimizationApplied = true;
    reason = `cold_single_image_bypass_h200_${category}`;
    const useOcr = Boolean(steps[0].useOcr);
    const task = steps[0].task || (hasReference ? 'i2i' : 't2i');
    const fastNbStep = {
      provider: 'nano_banana',
      resolution: '1K',
      highRes: false,
      useOcr,
      task,
      models: [NANO_BANANA_1K_MODEL],
    };
    const fallbackSteps = steps.filter((s) => s.provider !== 'nano_banana');
    steps = [fastNbStep, ...fallbackSteps];
  }

  const primary = steps[0];
  const estimatedCost = estimateImageCostMxn({
    provider: primary.provider,
    resolution: primary.resolution,
    model: primary.models?.[0] || null,
    batchSize,
    containerWarm,
  });

  return {
    category,
    labelDensity,
    brollPainSensitive,
    coldOptimizationApplied,
    chain: steps.map((s) => s.provider),
    steps,
    primary,
    estimatedCost,
    reason,
  };
}

export function resolveImageProviderChain(opts = {}) {
  return resolveSmartImageRoute(opts).chain;
}

export function injectOcrPrompt(prompt, { ocrPromptInjection = '', ocrLines = [], productType = '' } = {}) {
  const base = String(prompt || '').trim();
  const explicit = String(ocrPromptInjection || '').trim();
  if (explicit) {
    return `${explicit} ${base}`.trim();
  }
  const cleanLines = (Array.isArray(ocrLines) ? ocrLines : [])
    .map((l) => String(l || '').trim())
    .filter(Boolean);
  if (cleanLines.length === 0) return base;
  const quoted = cleanLines.map((l) => `"${l}"`).join(', ');
  const subject = productType ? ` ${productType}` : ' product';
  return `Preserve the exact${subject} packaging, logo, colors, and render every label text line verbatim and razor-sharp: ${quoted}. ${base}`.trim();
}

function normalizeInlineImages(req) {
  const raw = [];
  if (Array.isArray(req.inlineImages)) raw.push(...req.inlineImages);
  if (Array.isArray(req.referenceImagesB64)) raw.push(...req.referenceImagesB64);
  if (req.referenceImageB64) raw.push(req.referenceImageB64);
  if (req.productImageB64) raw.push(req.productImageB64);

  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item) continue;
    let mimeType = 'image/jpeg';
    let data = '';
    if (typeof item === 'string') {
      const m = item.match(/^data:([^;]+);base64,(.+)$/s);
      if (m) {
        mimeType = m[1];
        data = m[2].trim();
      } else {
        data = item.trim();
      }
    } else if (typeof item === 'object' && item.data) {
      mimeType = item.mimeType || 'image/jpeg';
      data = String(item.data).trim();
    }
    if (data && !seen.has(data)) {
      seen.add(data);
      out.push({ mimeType, data });
    }
  }
  return out;
}

async function callModalQwenImage(req, env, fetchImpl, step = {}) {
  if (!env.MODAL_QWEN_IMAGE_URL) return null;
  const res = await fetchImpl(env.MODAL_QWEN_IMAGE_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(env.MODAL_WORKER_SECRET ? { authorization: `Bearer ${env.MODAL_WORKER_SECRET}` } : {}),
    },
    body: JSON.stringify({
      prompt: req.effectivePrompt || req.prompt,
      aspectRatio: req.aspectRatio || '9:16',
      steps: req.steps || 20,
      seed: req.seed,
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = await res.json();
  if (!data?.ok || !data.image_jpeg_b64) throw new Error(data?.error || 'empty_image');
  return {
    ok: true,
    provider: 'modal_qwen_image',
    resolution: step.resolution || '1K',
    image_jpeg_b64: data.image_jpeg_b64,
    elapsed_s: data.elapsed_s,
  };
}

async function callModalH3Image(req, env, fetchImpl, step = {}) {
  const endpoint = env.MODAL_H3_IMAGE_URL || '';
  if (!endpoint) return null;
  const inlineImgs = normalizeInlineImages(req);
  const refB64List = inlineImgs.map((x) => x.data);
  const payload = {
    mode: 'image',
    prompt: req.effectivePrompt || req.prompt,
    aspectRatio: req.aspectRatio || '9:16',
    highRes: Boolean(step.highRes ?? req.highRes ?? false),
    referenceUrl: req.referenceUrl || null,
  };
  if (req.seed !== undefined) payload.seed = req.seed;
  if (refB64List.length === 1) payload.referenceImageB64 = refB64List[0];
  if (refB64List.length > 0) payload.referenceImagesB64 = refB64List;

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(env.MODAL_WORKER_SECRET ? { authorization: `Bearer ${env.MODAL_WORKER_SECRET}` } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = await res.json();
  if (!data?.ok || (!data.image_jpeg_b64 && !data.imageUrl)) throw new Error(data?.error || 'empty_image');
  return {
    ok: true,
    provider: 'modal_h3_image',
    resolution: step.resolution || (payload.highRes ? '2K' : '1K'),
    ...data,
  };
}

export async function callNanoBanana2(req, env = {}, fetchImpl = fetch, step = {}) {
  const apiKey = env.GEMINI_API_KEY || env.REFERENCE_FLASH_KEY || '';
  if (!apiKey) return null;

  const explicitModels = Array.isArray(step.models) && step.models.length > 0
    ? step.models
    : env.NANO_BANANA_MODEL
      ? [env.NANO_BANANA_MODEL, NANO_BANANA_1K_MODEL]
      : [...NANO_BANANA_CASCADE_MODELS];
  const models = dedupeModels(explicitModels);

  const inlineImgs = normalizeInlineImages(req);
  const parts = inlineImgs.map((img) => ({
    inlineData: { mimeType: img.mimeType, data: img.data },
  }));
  parts.push({ text: req.effectivePrompt || req.prompt });

  const resolution = step.resolution || (step.highRes || req.highRes ? '2K' : '1K');
  const aspectRatio = req.aspectRatio || '9:16';
  const modelErrors = [];

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const imageConfig = model.includes('3.1')
      ? { aspectRatio, imageSize: resolution }
      : { aspectRatio };

    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseModalities: ['IMAGE'],
            imageConfig,
          },
        }),
        signal: AbortSignal.timeout(60000),
      });
    } catch (err) {
      modelErrors.push(`${model}:${err.message || err.name}`);
      if (i < models.length - 1) continue;
      throw new Error(modelErrors.join(';'));
    }

    if (!res.ok) {
      modelErrors.push(`${model}:http_${res.status}`);
      // Automatically cascade gemini-3.1-flash-image-preview -> gemini-2.5-flash-image on 503/429
      if ((res.status === 503 || res.status === 429) && i < models.length - 1) {
        continue;
      }
      throw new Error(modelErrors.join(';'));
    }

    const data = await res.json();
    const imgPart = data?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data);
    if (!imgPart) {
      modelErrors.push(`${model}:missing_inline_image`);
      if (i < models.length - 1) continue;
      throw new Error(modelErrors.join(';'));
    }

    return {
      ok: true,
      provider: 'nano_banana',
      model,
      resolution,
      mimeType: imgPart.inlineData.mimeType || 'image/png',
      image_b64: imgPart.inlineData.data,
    };
  }

  throw new Error(modelErrors.join(';') || 'nano_banana_failed');
}

export async function generateImageWithFallback(req, env = {}, fetchImpl = fetch) {
  const hasGeminiKey =
    req.hasGeminiKey !== undefined
      ? Boolean(req.hasGeminiKey)
      : Boolean(env.GEMINI_API_KEY || env.REFERENCE_FLASH_KEY);

  const route = resolveSmartImageRoute({
    category: req.category,
    styleModule: req.styleModule,
    isProduct: req.isProduct,
    sceneRole: req.sceneRole,
    labelDensity: req.labelDensity ?? req.label_density,
    hasFaceReference: req.hasFaceReference ?? req.has_face_reference ?? req.referenceIsHumanFace,
    brollPainSensitive: req.brollPainSensitive ?? req.broll_pain_sensitive,
    prompt: req.prompt,
    productType: req.productType ?? req.product_type,
    batchSize: req.batchSize ?? req.batch_size,
    containerWarm: req.containerWarm ?? req.container_warm,
    hasGeminiKey,
    referenceImageB64: req.referenceImageB64,
    referenceImagesB64: req.referenceImagesB64,
    productImageB64: req.productImageB64,
  });

  const errors = [];
  for (const step of route.steps) {
    const provider = step.provider;
    const effectivePrompt = step.useOcr
      ? injectOcrPrompt(req.prompt, {
          ocrPromptInjection: req.ocrPromptInjection ?? req.ocr_prompt_injection ?? '',
          ocrLines: req.ocrLines ?? req.ocr_lines ?? [],
          productType: req.productType ?? req.product_type ?? '',
        })
      : req.prompt;
    const stepReq = { ...req, effectivePrompt };

    try {
      let out = null;
      if (provider === 'modal_qwen_image') out = await callModalQwenImage(stepReq, env, fetchImpl, step);
      else if (provider === 'modal_h3_image') out = await callModalH3Image(stepReq, env, fetchImpl, step);
      else if (provider === 'nano_banana' || provider === 'nano_banana_2') {
        out = await callNanoBanana2(stepReq, env, fetchImpl, step);
      }
      if (out) {
        return {
          ...out,
          category: route.category,
          labelDensity: route.labelDensity,
          coldOptimizationApplied: route.coldOptimizationApplied,
          routeReason: route.reason,
          estimatedCost: estimateImageCostMxn({
            provider: out.provider,
            resolution: out.resolution || step.resolution,
            model: out.model || null,
            batchSize: req.batchSize ?? req.batch_size ?? 1,
            containerWarm: req.containerWarm ?? req.container_warm ?? true,
          }),
        };
      }
    } catch (err) {
      errors.push(`${provider}:${err.message || err.name}`);
    }
  }

  throw Object.assign(new Error('IMAGE_ALL_PROVIDERS_FAILED'), {
    code: 'IMAGE_ALL_PROVIDERS_FAILED',
    category: route.category,
    chain: route.chain,
    attempts: errors,
  });
}
