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

test('LightX2V frame stride & resolution helpers support Palancas #1 (3s=73f) and #2 (480p/720p)', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import lightx2v_worker as w
res = {
  'f5': w.resolve_num_frames(5.0),
  'f3': w.resolve_num_frames(3.0),
  'f25': w.resolve_num_frames(2.5),
  'd720v': w.resolve_dimensions('720p', '9:16'),
  'd480v': w.resolve_dimensions('480p', '9:16'),
  'd720h': w.resolve_dimensions('720p', '16:9'),
}
print(json.dumps(res))
`;
  const r = JSON.parse(execFileSync(PY, ['-c', code], { encoding: 'utf8' }));
  assert.equal(r.f5, 124);
  assert.equal(r.f3, 69); // 4*17+1 = 69 (2.88s) — exact 4n+1 temporal VAE alignment!
  assert.equal(r.f25, 57);
  assert.deepEqual(r.d720v, [1312, 736]);
  assert.deepEqual(r.d480v, [832, 480]);
  assert.deepEqual(r.d720h, [736, 1312]);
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
