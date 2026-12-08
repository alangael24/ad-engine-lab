import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chooseVideoResolution, generateH3ClipWithFallback } from '../src/h3-video-router.js';
import {
  DEFAULT_NANO_BANANA_MODEL,
  NANO_BANANA_1K_MODEL,
  NANO_BANANA_2K_MODEL,
  SCENE_CATEGORIES,
  resolveImageProviderChain,
  resolveSmartImageRoute,
  estimateImageCostMxn,
  generateImageWithFallback,
} from '../src/image-router.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PYTHON =
  process.env.PYTHON_BIN ||
  (fs.existsSync('/Users/alan/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3')
    ? '/Users/alan/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3'
    : 'python3');

test('modal_app.py includes H100->H200->A100-80GB and QwenImageWorker on L40S->A100-40GB->A10G', () => {
  execFileSync(
    PYTHON,
    [
      '-c',
      'import py_compile; py_compile.compile("workers/serverless/modal_app.py", doraise=True); py_compile.compile("workers/serverless/qwen_image_modal_worker.py", doraise=True); py_compile.compile("workers/serverless/image_router.py", doraise=True)',
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  const src = fs.readFileSync(path.join(ROOT, 'workers/serverless/modal_app.py'), 'utf8');
  assert.match(src, /gpu=\["H100", "H200", "A100-80GB"\]/);
  assert.match(src, /class QwenImageWorker:/);
  assert.match(src, /gpu=\["L40S", "A100-40GB", "A10G"\]/);
});

test('chooseVideoResolution routes product hero to 720p/768p and story/UGC to 480p+upscale', () => {
  assert.deepEqual(chooseVideoResolution({ isProduct: true }), {
    resolution: '720p',
    falResolution: '768p',
    upscale2d: false,
  });
  assert.deepEqual(chooseVideoResolution({ sceneRole: 'ugc_story' }), {
    resolution: '480p',
    falResolution: '480p',
    upscale2d: true,
  });
});

test('H3 video router cascades Modal LightX2V -> Modal ComfyUI -> fal.ai H3 Max Turbo automatically', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes('lightx2v')) return { ok: false, status: 503 };
    if (url.includes('comfy')) return { ok: true, json: async () => ({ error: 'OOM' }) };
    if (url.includes('fal.run')) {
      return { ok: true, json: async () => ({ video: { url: 'https://fal.media/clip.mp4' } }) };
    }
    throw new Error('unexpected url');
  };

  const out = await generateH3ClipWithFallback(
    { id: 'c1', prompt: '[Shot 1] UGC clip', isProduct: true, durationSeconds: 3.2 },
    {
      MODAL_H3_LIGHTX2V_URL: 'https://modal.run/lightx2v',
      MODAL_H3_COMFY_URL: 'https://modal.run/comfy',
      FAL_KEY: 'fal-test-key',
    },
    fakeFetch
  );
  assert.equal(out.provider, 'fal_h3_turbo');
  assert.equal(out.resolution, '768p');
  assert.equal(out.videoUrl, 'https://fal.media/clip.mp4');
  assert.equal(calls.length, 3);
});

test('Smart Image Router implements all 9 empirical benchmark categories verbatim', () => {
  assert.equal(SCENE_CATEGORIES.length, 9);
  assert.equal(DEFAULT_NANO_BANANA_MODEL, 'gemini-3.1-flash-image-preview');

  // 1. ugc_face -> modal_h3_image (1K) -> nano_banana -> modal_qwen_image
  const ugc = resolveSmartImageRoute({ styleModule: 'ugc_realista', isProduct: false });
  assert.equal(ugc.category, 'ugc_face');
  assert.deepEqual(ugc.chain, ['modal_h3_image', 'nano_banana', 'modal_qwen_image']);
  assert.equal(ugc.primary.resolution, '1K');
  assert.equal(ugc.primary.highRes, false);

  // 2. broll_lifestyle -> modal_h3_image (1K) -> nano_banana -> modal_qwen_image
  const broll = resolveSmartImageRoute({ category: 'broll_lifestyle' });
  assert.equal(broll.category, 'broll_lifestyle');
  assert.deepEqual(broll.chain, ['modal_h3_image', 'nano_banana', 'modal_qwen_image']);
  assert.equal(broll.primary.resolution, '1K');

  // 3. character_consistency -> EXCLUSIVE modal_h3_image (1K i2i)
  const charCons = resolveSmartImageRoute({ category: 'character_consistency' });
  assert.equal(charCons.category, 'character_consistency');
  assert.deepEqual(charCons.chain, ['modal_h3_image']);
  assert.equal(charCons.primary.resolution, '1K');
  assert.equal(charCons.primary.task, 'i2i');
  assert.ok(!charCons.chain.includes('nano_banana'));

  // Auto-detection via hasFaceReference also enforces EXCLUSIVE modal_h3_image
  const faceRefRoute = resolveSmartImageRoute({
    styleModule: 'ugc_realista',
    hasFaceReference: true,
    referenceImageB64: 'ZmFjZQ==',
  });
  assert.equal(faceRefRoute.category, 'character_consistency');
  assert.deepEqual(faceRefRoute.chain, ['modal_h3_image']);

  // 4. biocgi_3d -> modal_h3_image (1K) -> nano_banana
  const bio = resolveSmartImageRoute({ category: 'biocgi_3d' });
  assert.equal(bio.category, 'biocgi_3d');
  assert.deepEqual(bio.chain, ['modal_h3_image', 'nano_banana']);
  assert.equal(bio.primary.resolution, '1K');

  // 5. stylized_3d_character:
  //    - pixar_3d, skeleton_3d, crochet_3d (verified 9.5-10/10 on H3-Image H100) -> modal_h3_image -> nano_banana -> modal_qwen_image
  //    - claymation, zack_d_3d, lego_3d -> nano_banana -> modal_h3_image -> modal_qwen_image
  for (const mod of ['pixar_3d', 'skeleton_3d', 'crochet_3d']) {
    const r = resolveSmartImageRoute({ styleModule: mod, isProduct: false });
    assert.equal(r.category, 'stylized_3d_character', `expected stylized_3d_character for ${mod}`);
    assert.deepEqual(r.chain, ['modal_h3_image', 'nano_banana', 'modal_qwen_image']);
    assert.equal(r.primary.resolution, '1K');
  }
  for (const mod of ['claymation', 'lego_3d', 'zack_d_3d']) {
    const r = resolveSmartImageRoute({ styleModule: mod, isProduct: false });
    assert.equal(r.category, 'stylized_3d_character', `expected stylized_3d_character for ${mod}`);
    assert.deepEqual(r.chain, ['nano_banana', 'modal_h3_image', 'modal_qwen_image']);
    assert.equal(r.primary.resolution, '1K');
  }

  // 6. product_minimal (label_density none | minimal) -> modal_h3_image (2K + OCR) -> nano_banana (2K)
  const prodNone = resolveSmartImageRoute({ isProduct: true, labelDensity: 'none' });
  assert.equal(prodNone.category, 'product_minimal');
  assert.deepEqual(prodNone.chain, ['modal_h3_image', 'nano_banana']);
  assert.equal(prodNone.primary.resolution, '2K');
  assert.equal(prodNone.primary.highRes, true);
  assert.equal(prodNone.primary.useOcr, false);
  assert.equal(prodNone.steps[1].resolution, '2K');

  const prodMinimal = resolveSmartImageRoute({
    isProduct: true,
    labelDensity: 'minimal',
    productImageB64: 'cHJvZA==',
  });
  assert.equal(prodMinimal.category, 'product_minimal');
  assert.deepEqual(prodMinimal.chain, ['modal_h3_image', 'nano_banana']);
  assert.equal(prodMinimal.primary.resolution, '2K');
  assert.equal(prodMinimal.primary.highRes, true);
  assert.equal(prodMinimal.primary.useOcr, true);
  assert.equal(prodMinimal.primary.task, 'i2i');
  assert.equal(prodMinimal.steps[1].resolution, '2K');

  // 7. product_dense (label_density == 'dense') -> nano_banana (2K + OCR, 3.1->2.5) -> modal_h3_image (2K + OCR)
  const prodDense = resolveSmartImageRoute({ isProduct: true, labelDensity: 'dense' });
  assert.equal(prodDense.category, 'product_dense');
  assert.deepEqual(prodDense.chain, ['nano_banana', 'modal_h3_image']);
  assert.equal(prodDense.primary.resolution, '2K');
  assert.equal(prodDense.primary.useOcr, true);
  assert.deepEqual(prodDense.primary.models, [NANO_BANANA_2K_MODEL, NANO_BANANA_1K_MODEL]);
  assert.equal(prodDense.steps[1].resolution, '2K');
  assert.equal(prodDense.steps[1].highRes, true);
  assert.equal(prodDense.steps[1].useOcr, true);

  // 8. before_after_es -> modal_h3_image (2K) -> nano_banana (1K)
  const beforeAfter = resolveSmartImageRoute({ category: 'before_after_es' });
  assert.equal(beforeAfter.category, 'before_after_es');
  assert.deepEqual(beforeAfter.chain, ['modal_h3_image', 'nano_banana']);
  assert.equal(beforeAfter.primary.resolution, '2K');
  assert.equal(beforeAfter.primary.highRes, true);
  assert.equal(beforeAfter.steps[1].resolution, '1K');

  // 9. ui_mockup_es -> nano_banana (1K) -> modal_h3_image (2K)
  const uiMockup = resolveSmartImageRoute({ category: 'ui_mockup_es' });
  assert.equal(uiMockup.category, 'ui_mockup_es');
  assert.deepEqual(uiMockup.chain, ['nano_banana', 'modal_h3_image']);
  assert.equal(uiMockup.primary.resolution, '1K');
  assert.equal(uiMockup.steps[1].resolution, '2K');
  assert.equal(uiMockup.steps[1].highRes, true);

  // Legacy helper resolveImageProviderChain matches resolveSmartImageRoute.chain
  assert.deepEqual(
    resolveImageProviderChain({ isProduct: true, labelDensity: 'minimal' }),
    ['modal_h3_image', 'nano_banana']
  );
  assert.deepEqual(
    resolveImageProviderChain({ isProduct: true, labelDensity: 'dense' }),
    ['nano_banana', 'modal_h3_image']
  );
});

test('Cold single-image optimization rule bypasses cold H200 except for character_consistency and broll_pain_sensitive', () => {
  // batchSize <= 2 + cold + gemini key -> prefers nano_banana (gemini-2.5-flash-image 1K, $0.78 MXN)
  const coldSingle = resolveSmartImageRoute({
    category: 'ugc_face',
    batchSize: 1,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldSingle.coldOptimizationApplied, true);
  assert.equal(coldSingle.primary.provider, 'nano_banana');
  assert.deepEqual(coldSingle.primary.models, ['gemini-2.5-flash-image']);
  assert.equal(coldSingle.primary.resolution, '1K');
  assert.equal(coldSingle.estimatedCost.totalPerImageMxn, 0.78);
  assert.equal(coldSingle.estimatedCost.estimatedLatencyS, 3.0);

  // batchSize === 2 also qualifies
  const coldPair = resolveSmartImageRoute({
    category: 'biocgi_3d',
    batchSize: 2,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldPair.coldOptimizationApplied, true);
  assert.equal(coldPair.primary.provider, 'nano_banana');

  // batchSize >= 3 follows standard policy (H3-Image primary)
  const coldBatch = resolveSmartImageRoute({
    category: 'ugc_face',
    batchSize: 3,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldBatch.coldOptimizationApplied, false);
  assert.equal(coldBatch.primary.provider, 'modal_h3_image');

  // containerWarm === true follows standard policy (H3-Image primary at $0.04 MXN)
  const warmSingle = resolveSmartImageRoute({
    category: 'ugc_face',
    batchSize: 1,
    containerWarm: true,
    hasGeminiKey: true,
  });
  assert.equal(warmSingle.coldOptimizationApplied, false);
  assert.equal(warmSingle.primary.provider, 'modal_h3_image');
  assert.equal(warmSingle.estimatedCost.totalPerImageMxn, 0.04);

  // Missing Gemini key cannot apply cold optimization
  const coldNoKey = resolveSmartImageRoute({
    category: 'ugc_face',
    batchSize: 1,
    containerWarm: false,
    hasGeminiKey: false,
  });
  assert.equal(coldNoKey.coldOptimizationApplied, false);
  assert.equal(coldNoKey.primary.provider, 'modal_h3_image');

  // character_consistency NEVER routes to Nano Banana even when cold single-image
  const coldChar = resolveSmartImageRoute({
    category: 'character_consistency',
    batchSize: 1,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldChar.coldOptimizationApplied, false);
  assert.deepEqual(coldChar.chain, ['modal_h3_image']);

  // broll_pain_sensitive NEVER routes to Nano Banana on cold single-image (Google falsely blocked stress/fatigue 3x)
  const coldPainFlag = resolveSmartImageRoute({
    category: 'broll_lifestyle',
    brollPainSensitive: true,
    batchSize: 1,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldPainFlag.coldOptimizationApplied, false);
  assert.equal(coldPainFlag.primary.provider, 'modal_h3_image');

  const coldPainPrompt = resolveSmartImageRoute({
    category: 'broll_lifestyle',
    prompt: 'Exhausted office worker suffering from burnout and severe stress migraine at desk',
    batchSize: 1,
    containerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(coldPainPrompt.brollPainSensitive, true);
  assert.equal(coldPainPrompt.coldOptimizationApplied, false);
  assert.equal(coldPainPrompt.primary.provider, 'modal_h3_image');

  // Cost estimator sanity checks
  assert.equal(
    estimateImageCostMxn({ provider: 'modal_h3_image', resolution: '1K', batchSize: 1, containerWarm: false }).totalPerImageMxn,
    1.76
  );
  assert.equal(
    estimateImageCostMxn({ provider: 'modal_h3_image', resolution: '2K', batchSize: 1, containerWarm: true }).totalPerImageMxn,
    0.17
  );
  assert.equal(
    estimateImageCostMxn({ provider: 'nano_banana', resolution: '2K', model: NANO_BANANA_2K_MODEL }).totalPerImageMxn,
    2.04
  );
});

test('Nano Banana cascades 3.1 -> 2.5 on 503/429 with inlineData, and product_dense falls back to H3-Image 2K + OCR', async () => {
  // Case A: 3.1 returns 503 -> cascades to 2.5 with inlineData reference image
  const urlsA = [];
  const bodiesA = [];
  const fakeFetchA = async (url, init) => {
    urlsA.push(url);
    bodiesA.push(JSON.parse(init.body));
    if (url.includes('gemini-3.1-flash-image-preview')) {
      return { ok: false, status: 503 };
    }
    if (url.includes('gemini-2.5-flash-image')) {
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'TkIyNQ==' } }] } }],
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  };

  const outA = await generateImageWithFallback(
    {
      prompt: 'Studio hero shot of RESILIA bottle',
      isProduct: true,
      labelDensity: 'dense',
      productImageB64: 'data:image/jpeg;base64,UkVGQklH',
      ocrLines: ['RESILIA', '60 CAPSULES', 'SUPPLEMENT FACTS'],
    },
    { GEMINI_API_KEY: 'gem-test', MODAL_H3_IMAGE_URL: 'https://modal.run/h3-img' },
    fakeFetchA
  );
  assert.equal(outA.provider, 'nano_banana');
  assert.equal(outA.model, 'gemini-2.5-flash-image');
  assert.equal(outA.image_b64, 'TkIyNQ==');
  assert.equal(urlsA.length, 2);
  assert.equal(bodiesA[0].contents[0].parts[0].inlineData.data, 'UkVGQklH');
  assert.match(bodiesA[0].contents[0].parts[1].text, /RESILIA/);
  assert.equal(bodiesA[0].generationConfig.imageConfig.imageSize, '2K');
  assert.equal(bodiesA[1].generationConfig.imageConfig.imageSize, undefined);

  // Case B: Both 3.1 (503) and 2.5 (429) fail -> automatic fallback to Modal H3-Image 2K + OCR
  const urlsB = [];
  let h3Body = null;
  const fakeFetchB = async (url, init) => {
    urlsB.push(url);
    if (url.includes('gemini-3.1-flash-image-preview')) return { ok: false, status: 503 };
    if (url.includes('gemini-2.5-flash-image')) return { ok: false, status: 429 };
    if (url.includes('h3-img')) {
      h3Body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ ok: true, image_jpeg_b64: 'SDMySw==' }) };
    }
    throw new Error(`unexpected url ${url}`);
  };

  const outB = await generateImageWithFallback(
    {
      prompt: 'Holding PRYME supplement bottle',
      isProduct: true,
      labelDensity: 'dense',
      productImageB64: 'UFJZTUVSRUY=',
      ocrLines: ['PRYME', 'ELECTROLYTES'],
    },
    { GEMINI_API_KEY: 'gem-test', MODAL_H3_IMAGE_URL: 'https://modal.run/h3-img' },
    fakeFetchB
  );
  assert.equal(outB.provider, 'modal_h3_image');
  assert.equal(outB.resolution, '2K');
  assert.equal(h3Body.highRes, true);
  assert.equal(h3Body.referenceImageB64, 'UFJZTUVSRUY=');
  assert.match(h3Body.prompt, /PRYME/);
  assert.equal(urlsB.length, 3);

  // Case C: character_consistency NEVER calls Nano Banana even if H3-Image fails
  const calledGoogle = [];
  const fakeFetchC = async (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      calledGoogle.push(url);
      return { ok: true, json: async () => ({}) };
    }
    return { ok: false, status: 503 };
  };

  await assert.rejects(
    () =>
      generateImageWithFallback(
        {
          prompt: 'Same creator smiling in kitchen',
          category: 'character_consistency',
          hasFaceReference: true,
          referenceImageB64: 'RkFDRQ==',
          batchSize: 1,
          containerWarm: false,
        },
        { GEMINI_API_KEY: 'gem-test', MODAL_H3_IMAGE_URL: 'https://modal.run/h3-img' },
        fakeFetchC
      ),
    (err) => err.code === 'IMAGE_ALL_PROVIDERS_FAILED' && err.chain.length === 1 && err.chain[0] === 'modal_h3_image'
  );
  assert.equal(calledGoogle.length, 0);
});

test('Python image_router.py matches all 9 benchmark categories, label OCR analyzer, cold rule, and 503 fallback', () => {
  const pyScript = `
import base64, json, sys
sys.path.insert(0, "workers/serverless")
import image_router as ir

assert len(ir.SCENE_CATEGORIES) == 9

# 1. All 9 categories routing policy
assert ir.resolve_image_route(category="ugc_face")["chain"] == ["modal_h3_image", "nano_banana", "modal_qwen_image"]
assert ir.resolve_image_route(category="broll_lifestyle")["chain"] == ["modal_h3_image", "nano_banana", "modal_qwen_image"]
assert ir.resolve_image_route(category="character_consistency")["chain"] == ["modal_h3_image"]
assert ir.resolve_image_route(category="biocgi_3d")["chain"] == ["modal_h3_image", "nano_banana"]

for mod in ("pixar_3d", "skeleton_3d", "crochet_3d"):
    r = ir.resolve_image_route(style_module=mod, is_product=False)
    assert r["category"] == "stylized_3d_character", mod
    assert r["chain"] == ["modal_h3_image", "nano_banana", "modal_qwen_image"], mod
    assert r["primary"]["resolution"] == "1K"

for mod in ("claymation", "lego_3d", "zack_d_3d"):
    r = ir.resolve_image_route(style_module=mod, is_product=False)
    assert r["category"] == "stylized_3d_character", mod
    assert r["chain"] == ["nano_banana", "modal_h3_image", "modal_qwen_image"], mod
    assert r["primary"]["resolution"] == "1K"

r_none = ir.resolve_image_route(is_product=True, label_density="none")
assert r_none["category"] == "product_minimal"
assert r_none["chain"] == ["modal_h3_image", "nano_banana"]
assert r_none["primary"]["high_res"] is True
assert r_none["primary"]["use_ocr"] is False

r_min = ir.resolve_image_route(is_product=True, label_density="minimal", has_product_reference=True)
assert r_min["category"] == "product_minimal"
assert r_min["chain"] == ["modal_h3_image", "nano_banana"]
assert r_min["primary"]["resolution"] == "2K"
assert r_min["primary"]["high_res"] is True
assert r_min["primary"]["use_ocr"] is True
assert r_min["primary"]["task"] == "i2i"
assert r_min["steps"][1]["resolution"] == "2K"

r_dense = ir.resolve_image_route(is_product=True, label_density="dense")
assert r_dense["category"] == "product_dense"
assert r_dense["chain"] == ["nano_banana", "modal_h3_image"]
assert r_dense["primary"]["resolution"] == "2K"
assert r_dense["primary"]["use_ocr"] is True
assert r_dense["primary"]["models"] == ["gemini-3.1-flash-image-preview", "gemini-2.5-flash-image"]
assert r_dense["steps"][1]["resolution"] == "2K"
assert r_dense["steps"][1]["high_res"] is True
assert r_dense["steps"][1]["use_ocr"] is True

r_ba = ir.resolve_image_route(category="before_after_es")
assert r_ba["chain"] == ["modal_h3_image", "nano_banana"]
assert r_ba["primary"]["resolution"] == "2K"
assert r_ba["steps"][1]["resolution"] == "1K"

r_ui = ir.resolve_image_route(category="ui_mockup_es")
assert r_ui["chain"] == ["nano_banana", "modal_h3_image"]
assert r_ui["primary"]["resolution"] == "1K"
assert r_ui["steps"][1]["resolution"] == "2K"

# 2. Cold single-image optimization rule
r_cold = ir.resolve_image_route(category="ugc_face", batch_size=1, container_warm=False, gemini_api_key="k")
assert r_cold["cold_optimization_applied"] is True
assert r_cold["primary"]["provider"] == "nano_banana"
assert r_cold["primary"]["models"] == ["gemini-2.5-flash-image"]
assert r_cold["estimated_cost"]["total_per_image_mxn"] == 0.78

r_batch = ir.resolve_image_route(category="ugc_face", batch_size=3, container_warm=False, gemini_api_key="k")
assert r_batch["cold_optimization_applied"] is False
assert r_batch["primary"]["provider"] == "modal_h3_image"

r_char_cold = ir.resolve_image_route(category="character_consistency", batch_size=1, container_warm=False, gemini_api_key="k")
assert r_char_cold["cold_optimization_applied"] is False
assert r_char_cold["chain"] == ["modal_h3_image"]

r_pain_cold = ir.resolve_image_route(category="broll_lifestyle", broll_pain_sensitive=True, batch_size=1, container_warm=False, gemini_api_key="k")
assert r_pain_cold["cold_optimization_applied"] is False
assert r_pain_cold["primary"]["provider"] == "modal_h3_image"

# 3. analyze_product_label heuristic fallback + Gemini Vision JSON mock
fb_dense = ir.analyze_product_label("QUJD", gemini_api_key="", product_hint="vitamin supplement bottle")
assert fb_dense["label_density"] == "dense"
assert fb_dense["source"] == "heuristic_fallback"

fb_none = ir.analyze_product_label("QUJD", gemini_api_key="", product_hint="cotton hoodie apparel")
assert fb_none["label_density"] == "none"

fb_min = ir.analyze_product_label("QUJD", gemini_api_key="", product_hint="artisan coffee bag")
assert fb_min["label_density"] == "minimal"

def fake_vision_http(url, **kwargs):
    assert "gemini-4-neon" in url or "gemini-2.5-flash" in url
    return {
        "candidates": [{
            "content": {
                "parts": [{
                    "text": json.dumps({
                        "label_density": "minimal",
                        "ocr_lines": ["CAFÉ SIERRA", "OAXACA", "ALTURA", "250g"],
                        "prompt_injection": 'Preserve exact coffee bag text: "CAFÉ SIERRA", "OAXACA", "ALTURA", "250g".',
                        "product_type": "coffee bag",
                    })
                }]
            }
        }]
    }

vis = ir.analyze_product_label("QUJD", gemini_api_key="gem-k", http_json_fn=fake_vision_http)
assert vis["source"] == "gemini_vision"
assert vis["label_density"] == "minimal"
assert len(vis["ocr_lines"]) == 4

# 4. End-to-end 503 cascade (3.1 -> 2.5 -> modal_h3_image 2K + OCR)
nb_urls = []
def failing_nb_http(url, **kwargs):
    nb_urls.append(url)
    raise ir.HttpStatusError(503)

h3_seen = {}
def fake_h3(req):
    h3_seen.update(req)
    return {"ok": True, "image_jpeg_b64": base64.b64encode(b"h3-2k-jpg").decode("ascii")}

res = ir.generate_image_with_route(
    "Studio photo of RESILIA supplement bottle",
    is_product=True,
    label_density="dense",
    ocr_prompt_injection='Preserve verbatim label: "RESILIA", "60 CAPSULES".',
    product_image_b64="UkVG",
    gemini_api_key="gem-k",
    h3_image_fn=fake_h3,
    http_json_fn=failing_nb_http,
)
assert len(nb_urls) == 2
assert "gemini-3.1-flash-image-preview" in nb_urls[0]
assert "gemini-2.5-flash-image" in nb_urls[1]
assert res["provider"] == "modal_h3_image"
assert res["resolution"] == "2K"
assert h3_seen["highRes"] is True
assert "RESILIA" in h3_seen["prompt"]
assert h3_seen["referenceImageB64"] == "UkVG"
print("PY_IMAGE_ROUTER_OK")
`;

  const out = execFileSync(PYTHON, ['-c', pyScript], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /PY_IMAGE_ROUTER_OK/);
});
