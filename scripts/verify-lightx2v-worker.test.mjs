import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const PY = '/Users/alan/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3';
const WORKER_PY = '/Users/alan/creativerush-edicion/workers/serverless/lightx2v_worker.py';
const MODAL_PY = '/Users/alan/creativerush-edicion/workers/serverless/modal_app.py';
const SEED_PY = '/Users/alan/creativerush-edicion/workers/serverless/seed_modal_volume.py';

test('Python syntax is valid for LightX2V worker, modal_app, and volume seeder', () => {
  execFileSync(PY, ['-m', 'py_compile', WORKER_PY, MODAL_PY, SEED_PY], { stdio: 'pipe' });
});

test('LightX2V default config enforces ripple-free 8-step v1.2 + shift 12.0 + AdaLN cache + Triton RoPE', () => {
  const out = execFileSync(PY, [WORKER_PY, '--check-config'], { encoding: 'utf8' });
  const cfg = JSON.parse(out);
  assert.equal(cfg.model_cls, 'minimax_h3');
  assert.equal(cfg.infer_steps, 8);
  assert.equal(cfg.video_flow_shift, 12.0);
  assert.equal(cfg.use_adaln_cache, true);
  assert.equal(cfg.rope_type, 'minimax_h3_triton_rope');
  assert.equal(cfg.scheduler_type, 'euler');
  assert.match(cfg.lora_configs[0].path, /8step_v1\.2/);
  assert.doesNotMatch(cfg.lora_configs[0].path, /4step_v1\.3/);
});

test('LightX2V frame stride & resolution helpers align exactly to MiniMax-H3 physical 17n+5 rungs', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w
res = {
  'f5': w.resolve_num_frames(5.0),
  'f5_nat': w.resolve_num_frames(5.0, native_audio=True),
  'f45': w.resolve_num_frames(4.5),
  'f45_nat': w.resolve_num_frames(4.5, native_audio=True),
  'f3': w.resolve_num_frames(3.0),
  'f25': w.resolve_num_frames(2.5),
  'f25_nat': w.resolve_num_frames(2.5, native_audio=True),
  'f23': w.resolve_num_frames(2.33),
  'f16': w.resolve_num_frames(1.62),
  'd720v': w.resolve_dimensions('720p', '9:16'),
  'd480v': w.resolve_dimensions('480p', '9:16'),
  'd720h': w.resolve_dimensions('720p', '16:9'),
}
print(json.dumps(res))
`;
  const r = JSON.parse(execFileSync(PY, ['-c', code], { encoding: 'utf8' }));
  for (const k of ['f5', 'f5_nat', 'f45', 'f45_nat', 'f3', 'f25', 'f25_nat', 'f23', 'f16']) {
    assert.equal(r[k] % 17, 5, `${k}=${r[k]} must satisfy 17n+5`);
  }
  assert.equal(r.f5, 107);       // 5.0s B-roll snaps to 107f (4.46s, +12% stretch) saving +17f H100 rung!
  assert.equal(r.f5_nat, 124);   // 5.0s nativeAudio rounds UP strictly to 124f (5.17s)
  assert.equal(r.f45, 107);      // 4.5s B-roll snaps to 107f (4.46s) instead of jumping to 124f
  assert.equal(r.f45_nat, 124);  // 4.5s nativeAudio rounds UP to 124f (5.17s) to protect lip-sync
  assert.equal(r.f3, 73);        // exact 17*4+5 = 73f (3.04s)
  assert.equal(r.f25, 56);       // 2.5s B-roll snaps to 56f (2.33s, +7% stretch) instead of jumping to 73f
  assert.equal(r.f25_nat, 73);   // 2.5s nativeAudio rounds UP to 73f
  assert.equal(r.f23, 56);       // exact 17*3+5 = 56f (2.33s)
  assert.equal(r.f16, 39);       // exact 17*2+5 = 39f (1.62s)
  assert.deepEqual(r.d720v, [1312, 736]);
  assert.deepEqual(r.d480v, [832, 480]);
  assert.deepEqual(r.d720h, [736, 1312]);
});

test('Smart 720p router avoids false promotion on boilerplate full-body B-roll while keeping 720p on products, nativeAudio, and podcast', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w

assert w.choose_smart_resolution('auto', prompt='Dynamic full-body action running in kitchen')['renderResolution'] == '480p'
assert w.choose_smart_resolution('auto', prompt='Wide angle sunny living room B-roll')['renderResolution'] == '480p'
assert w.choose_smart_resolution('auto', prompt='Holding bottle closely', uses_product_ref=True)['renderResolution'] == '720p'
assert w.choose_smart_resolution('auto', prompt='Woman talking naturally', uses_native_audio=True)['renderResolution'] == '720p'
assert w.choose_smart_resolution('auto', prompt='Host next to Shure SM7B podcast mic')['renderResolution'] == '720p'
print('ROUTER_720P_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'ROUTER_720P_OK');
});

test('H100 bucket planner uses 1x H100 for 30s ads and 2x H100 for heavy/60s ads', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import ad_orchestrator as o

ad_30s_hybrid = [('720p', 2.5)] * 3 + [('480p', 2.5)] * 9
ad_30s_ugc = [('720p', 4.46)] * 3 + [('720p', 2.4)] * 3
ad_60s_hybrid = [('720p', 3.75)] * 4 + [('480p', 3.75)] * 12
ad_60s_full720 = [('720p', 3.75)] * 16

assert o.choose_h100_bucket_count(ad_30s_hybrid) == 1, ad_30s_hybrid
assert o.choose_h100_bucket_count(ad_30s_ugc) == 1, ad_30s_ugc
assert o.choose_h100_bucket_count(ad_60s_hybrid) == 2, ad_60s_hybrid
assert o.choose_h100_bucket_count(ad_60s_full720) == 2, ad_60s_full720
print('BUCKET_PLANNER_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'BUCKET_PLANNER_OK');
});

test('Dynamic per-ad Hero Sheet helper triggers for >=2 character scenes and excludes cutaway/macro/packshot shots', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import ad_orchestrator as o

scenes = [
    {'id': 's1', 'imagePrompt': 'Pixar 3D Mexican grandma smiling in sunny kitchen'},
    {'id': 's2', 'imagePrompt': 'Clean 3D anatomical cutaway cross-section of stomach with glowing acid'},
    {'id': 's3', 'imagePrompt': 'Macro packshot bottle only on marble counter'},
    {'id': 's4', 'imagePrompt': 'Pixar 3D grandma laughing with coffee mug', 'useHeroCharacter': True},
    {'id': 's5', 'imagePrompt': 'End card product promo', 'isEndCard': True},
]
assert o.scene_uses_hero_character(scenes[0]) is True
assert o.scene_uses_hero_character(scenes[1]) is False   # anatomical cutaway excluded
assert o.scene_uses_hero_character(scenes[2]) is False   # macro packshot excluded
assert o.scene_uses_hero_character(scenes[3]) is True
assert o.scene_uses_hero_character(scenes[4]) is False   # end card excluded

prompt = 'Warm 3D Pixar portrait of a joyful 70-year-old Mexican grandma with glasses and floral apron'
assert o.should_generate_dynamic_hero_sheet(scenes, prompt) is True
assert o.should_generate_dynamic_hero_sheet(scenes, prompt, existing_hero_b64='abc') is False
assert o.should_generate_dynamic_hero_sheet(scenes, prompt, disable_auto=True) is False
assert o.should_generate_dynamic_hero_sheet(scenes, None) is False
# Product-only ad (<2 character scenes) should NOT generate a hero character sheet
assert o.should_generate_dynamic_hero_sheet([scenes[1], scenes[2], scenes[4]], prompt) is False
print('DYNAMIC_HERO_SHEET_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'DYNAMIC_HERO_SHEET_OK');
});

test('Skeleton playbook allows custom prompt-driven skeletons without forcing naked default bible', async () => {
  const { enforcePlaybookPromptGuards } = await import('../src/concept-playbooks.js');
  const custom = enforcePlaybookPromptGuards(
    [
      { imagePrompt: 'A glowing neon cyan x-ray skeleton wearing a mustard skater hoodie riding a skateboard', motionPrompt: 'smooth tracking' },
      { imagePrompt: 'Macro product packshot bottle only on kitchen marble', motionPrompt: 'slow push-in', useHeroCharacter: false },
      { imagePrompt: 'Walking tired into a sunny kitchen holding a coffee mug', motionPrompt: 'gentle walk' },
    ],
    'skeleton_3d',
  );
  // Custom skeleton keeps its hoodie & neon x-ray design without injecting "No clothing."
  assert.doesNotMatch(custom[0].imagePrompt, /No clothing/i);
  assert.match(custom[0].imagePrompt, /skater hoodie/i);
  // Product-only shot does not get skeleton injected
  assert.doesNotMatch(custom[1].imagePrompt, /anatomical skeleton/i);
  // Generic scene with no skeleton description falls back cleanly to default skeleton bible
  assert.match(custom[2].imagePrompt, /anatomical skeleton/i);
});

test('LightX2V storage URL validator rejects non-HTTPS, wrong origin, credentials, and bad paths', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w
origin = 'https://abc.supabase.co'
ok_dl = w.validate_storage_url('https://abc.supabase.co/storage/v1/object/sign/bucket/a.png?t=1', origin, upload=False)
ok_up = w.validate_storage_url('https://abc.supabase.co/storage/v1/object/upload/sign/bucket/a.mp4?t=1', origin, upload=True)
assert ok_dl and ok_up
for bad in [
  'http://abc.supabase.co/storage/v1/object/sign/bucket/a.png',
  'https://evil.com/storage/v1/object/sign/bucket/a.png',
  'https://user:pass@abc.supabase.co/storage/v1/object/sign/bucket/a.png',
  'https://abc.supabase.co/storage/v1/object/public/bucket/a.png',
]:
  try:
    w.validate_storage_url(bad, origin, upload=False)
    raise AssertionError('should have rejected ' + bad)
  except ValueError:
    pass
print('ALL_SECURITY_CHECKS_PASSED')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'ALL_SECURITY_CHECKS_PASSED');
});

test('Motion prompt sanitizer preserves expressive actions and only rewrites 12Hz jitter triggers', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w

lively = 'The young man stretches his arms joyfully and lifts a glowing purple gummy while golden sparkles float upward.'
p0_lively = w.sanitize_video_motion_prompt(lively, attempt=0)
assert p0_lively == lively, f'Expressive prompt should stay intact on attempt 0: {p0_lively}'

jittery = 'The vintage red alarm clock hops and rattles vigorously on the desk with camera shake while he flinches.'
p0_jit = w.sanitize_video_motion_prompt(jittery, attempt=0)
assert 'rattles vigorously' not in p0_jit.lower()
assert 'camera shake' not in p0_jit.lower()
assert 'pulses briskly' in p0_jit.lower()
assert 'steady cinema camera' in p0_jit.lower()
assert 'flinches' in p0_jit.lower()

p1_retry = w.sanitize_video_motion_prompt('The bell rattles wildly while he jolts backward.', attempt=1)
assert 'rattles' not in p1_retry.lower()
assert 'wildly' not in p1_retry.lower()
assert 'zero motion blur' in p1_retry.lower()
print('SANITIZER_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'SANITIZER_OK');
});

test('Clip QC gates detect vibration, blur drop vs Frame 0, and jump-cuts while passing lively sharp motion', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w

W, H = 16, 16
def make_checker(shift=0, contrast=40):
    buf = bytearray(W * H)
    for y in range(H):
        for x in range(W):
            val = 128 + (contrast if ((x + y + shift) % 2 == 0) else -contrast)
            buf[y * W + x] = max(0, min(255, val))
    return bytes(buf)

def make_smooth_pan(offset):
    import math
    buf = bytearray(W * H)
    for y in range(H):
        for x in range(W):
            # Smooth textured scene panning across the frame (crisp gradient, ~4 luma/frame shift)
            v = int(128 + 60 * math.sin((x + offset * 0.25) * 0.8) + 25 * math.cos(y * 0.9))
            buf[y * W + x] = max(0, min(255, v))
    return bytes(buf)

# 1) Clean lively sharp panning motion -> PASS
clean_raw = b''.join(make_smooth_pan(i) for i in range(12))
m_clean = w.compute_vibration_metrics(clean_raw, width=W, height=H)
assert m_clean['needsFix'] is False, m_clean
assert m_clean['blurDrop'] is False, m_clean
assert m_clean['jumpCut'] is False, m_clean

# 2) Sudden blur/defocus drop in later frames (Frame 0 sharp, later frames blurred to low contrast) -> FAIL blur_drop
blur_frames = [make_checker(0, 60)] * 4 + [make_checker(0, 20)] * 8
m_blur = w.compute_vibration_metrics(b''.join(blur_frames), width=W, height=H)
assert m_blur['blurDrop'] is True, m_blur
assert 'blur_drop' in m_blur['reasons'], m_blur
assert m_blur['needsFix'] is True, m_blur

# 3) Abrupt hallucinated jump-cut between frames -> FAIL jump_cut
jump_frames = [bytes([40] * (W * H))] * 5 + [bytes([200] * (W * H))] * 7
m_jump = w.compute_vibration_metrics(b''.join(jump_frames), width=W, height=H)
assert m_jump['jumpCut'] is True, m_jump
assert 'jump_cut' in m_jump['reasons'], m_jump
assert m_jump['needsFix'] is True, m_jump

# 4) 12Hz ping-pong oscillation -> FAIL vibration
osc_vals = [40, 80, 42, 82, 44, 84, 46, 86]
osc_frames = [bytes([v] * (W * H)) for v in osc_vals]
m_osc = w.compute_vibration_metrics(b''.join(osc_frames), width=W, height=H)
assert 'vibration' in m_osc['reasons'], m_osc
assert m_osc['needsFix'] is True, m_osc

# 5) Optical-flow heal is disabled by default so clips are never smeared into 6fps blur
from pathlib import Path
orig_probe = w.probe_vibration_metrics
w.probe_vibration_metrics = lambda _p, width=92, height=164: {'frames': 90, 'vibFrames': 10, 'maxOsc': 8.0, 'needsFix': True, 'reasons': ['vibration']}
try:
    rep = w.heal_vibration_if_needed(Path('/tmp/dummy_never_touched.mp4'))
    assert rep['healed'] is False, rep
    assert rep['opticalFlowSkipped'] is True, rep
finally:
    w.probe_vibration_metrics = orig_probe

print('QC_GATES_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'QC_GATES_OK');
});

test('Localized talking-head mouth/hand oscillation passes QC without false retry while global 12Hz flicker fails', () => {
  const code = `
import sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w

W, H = 32, 32
frames = []
for i in range(12):
    buf = bytearray([120] * (W * H))
    val = 230 if (i % 2 == 0) else 20
    for y in range(12, 20):
        for x in range(12, 20):
            buf[y * W + x] = val
    frames.append(bytes(buf))
m_local = w.compute_vibration_metrics(b''.join(frames), width=W, height=H, native_audio=True)
assert m_local['needsFix'] is False, f'Localized mouth/hand motion should NOT false-retry: {m_local}'

g_frames = [bytes([(180 if i % 2 == 0 else 80)] * (W * H)) for i in range(12)]
m_global = w.compute_vibration_metrics(b''.join(g_frames), width=W, height=H, native_audio=True)
assert m_global['needsFix'] is True and 'vibration' in m_global['reasons'], m_global
print('LOCAL_VS_GLOBAL_QC_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'LOCAL_VS_GLOBAL_QC_OK');
});

test('LightX2V config enables vae_attn_type, pinned memory, FP8 VAE when available, and modal_app removes slow 55GB GPU snapshots', () => {
  const code = `
import sys
from pathlib import Path
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w

cfg = w.build_lightx2v_config(
    '/models/MiniMax-H3',
    '/models/loras/minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16.safetensors',
    '/models/adaln_cache',
    fp8_dit_ckpt='/models/MiniMax-H3-FP8/dit.safetensors',
    fp8_te_ckpt='/models/MiniMax-H3-FP8/te.safetensors',
    fp8_vae_ckpt='/models/MiniMax-H3-FP8/vae.safetensors',
    quant_scheme='fp8-sgl',
)
assert cfg['vae_attn_type'] == cfg['attn_type']
assert cfg['vae_rgb_pinned_memory'] is True
assert cfg['video_vae_quantized'] is True
assert cfg['video_vae_quantized_ckpt'] == '/models/MiniMax-H3-FP8/vae.safetensors'

modal_src = Path('/Users/alan/creativerush-edicion/workers/serverless/modal_app.py').read_text(encoding='utf-8')
h3_block = modal_src.split('class H3LightX2VWorker')[0].split('@app.cls')[-1]
h3_img_block = modal_src.split('class H3ImageWorker')[0].split('@app.cls')[-1]
assert 'enable_gpu_snapshot' not in h3_block, 'Broken 55GB GPU snapshot should be removed from H3LightX2VWorker'
assert 'enable_gpu_snapshot' not in h3_img_block, 'Broken 69GB GPU snapshot should be removed from H3ImageWorker'
print('LX2V_AND_MODAL_OPT_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'LX2V_AND_MODAL_OPT_OK');
});

test('Ideogram46Runner.generate_batch groups compatible prompts into true GPU micro-batches and preserves order', () => {
  const code = `
import sys, types, base64
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import ideogram46_worker as iw

class FakeImg:
    def __init__(self, label, size=(768, 1344)):
        self.label = label
        self.size = size
    def save(self, buf, format='JPEG', **kwargs):
        buf.write(f'FAKEJPEG:{self.label}'.encode('utf-8'))

class FakePipe:
    def __init__(self):
        self.calls = []
    def __call__(self, **kwargs):
        prompts = kwargs['prompt']
        if isinstance(prompts, list):
            self.calls.append(len(prompts))
            imgs = [FakeImg(p) for p in prompts]
        else:
            self.calls.append(1)
            imgs = [FakeImg(prompts)]
        return type('Out', (), {'images': imgs})()

r = iw.Ideogram46Runner('/tmp/fake')
r.pipe = FakePipe()
fake_gen = type('G', (), {'manual_seed': lambda self, s: s})
fake_cuda = type('C', (), {'is_available': staticmethod(lambda: False)})
sys.modules.setdefault('torch', types.SimpleNamespace(Generator=lambda device='cuda': fake_gen(), cuda=fake_cuda))

items = [
    {'prompt': 'P0_std', 'aspectRatio': '9:16', 'highRes': False, 'seed': 1},
    {'prompt': 'P1_hd',  'aspectRatio': '9:16', 'highRes': True,  'seed': 2},
    {'prompt': 'P2_std', 'aspectRatio': '9:16', 'highRes': False, 'seed': 3},
    {'prompt': 'P3_std', 'aspectRatio': '9:16', 'highRes': False, 'seed': 4},
    {'prompt': 'P4_hd',  'aspectRatio': '9:16', 'highRes': True,  'seed': 5},
    {'prompt': 'P5_std', 'aspectRatio': '9:16', 'highRes': False, 'seed': 6},
]
out = r.generate_batch(items)
assert len(out) == 6 and all(x['ok'] for x in out), out
assert sorted(r.pipe.calls) == [2, 4], f'Expected [2, 4] batched calls, got {r.pipe.calls}'
for idx, item in enumerate(items):
    raw = base64.b64decode(out[idx]['image_jpeg_b64']).decode('utf-8')
    assert item['prompt'] in raw, (idx, raw)
    assert out[idx]['batched'] is True
print('IDEOGRAM_TRUE_BATCH_OK')
`;
  const out = execFileSync(PY, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'IDEOGRAM_TRUE_BATCH_OK');
});
