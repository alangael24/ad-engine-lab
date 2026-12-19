import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import test from 'node:test';

const PY_STD = '/Users/alan/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3';
const PY_TORCH = existsSync('/Users/alan/.venvs/demucs/bin/python3')
  ? '/Users/alan/.venvs/demucs/bin/python3'
  : PY_STD;

const SPECTRAL_PY = '/Users/alan/creativerush-edicion/workers/serverless/spectral_tracing.py';
const SPECTRAL_IMG_PY = '/Users/alan/creativerush-edicion/workers/serverless/spectral_tracing_image.py';
const WORKER_PY = '/Users/alan/creativerush-edicion/workers/serverless/lightx2v_worker.py';
const IDEOGRAM_PY = '/Users/alan/creativerush-edicion/workers/serverless/ideogram46_worker.py';
const H3_IMAGE_PY = '/Users/alan/creativerush-edicion/workers/serverless/h3_image_worker.py';
const MODAL_PY = '/Users/alan/creativerush-edicion/workers/serverless/modal_app.py';

test('spectral_tracing.py and spectral_tracing_image.py compile cleanly with all workers and modal_app.py', () => {
  execFileSync(PY_STD, ['-m', 'py_compile', SPECTRAL_PY, SPECTRAL_IMG_PY, WORKER_PY, IDEOGRAM_PY, H3_IMAGE_PY, MODAL_PY], { stdio: 'pipe' });
});

test('H3_SPECTRAL_TRACING defaults to OFF (false) and supports opt-in via env or job payload', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing as st
out = {
  'default': st.resolve_spectral_tracing_options({}, {}),
  'env_true': st.resolve_spectral_tracing_options({}, {'H3_SPECTRAL_TRACING': 'true'}),
  'env_speed': st.resolve_spectral_tracing_options({}, {'H3_SPECTRAL_TRACING': 'true', 'H3_SPECTRAL_TRACING_MODE': 'speed'}),
  'job_override_false': st.resolve_spectral_tracing_options({'spectralTracing': False}, {'H3_SPECTRAL_TRACING': 'true'}),
  'job_override_true': st.resolve_spectral_tracing_options({'spectralTracing': True, 'spectralTracingDelta': 0.02}, {'H3_SPECTRAL_TRACING': 'false'}),
}
print(json.dumps(out))
`;
  const r = JSON.parse(execFileSync(PY_STD, ['-c', code], { encoding: 'utf8' }));
  assert.equal(r.default.enabled, false);
  assert.equal(r.default.mode, 'off');
  assert.equal(r.env_true.enabled, true);
  assert.equal(r.env_true.mode, 'spectral_tracing');
  assert.equal(r.env_true.delta, 0.01);
  assert.equal(r.env_speed.mode, 'speed');
  assert.equal(r.job_override_false.enabled, false);
  assert.equal(r.job_override_false.mode, 'off');
  assert.equal(r.job_override_true.enabled, true);
  assert.equal(r.job_override_true.delta, 0.02);
  assert.equal(r.default.expansionMode, 'dct');
});

test('Versioned 32-clip MiniMax-H3 720p calibration JSON is valid and loads cleanly', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing as st
cal = st.SpectralTracingCalibration.load(st.DEFAULT_CALIBRATION_PATH)
assert cal.num_samples >= 30, f'expected >=30 calibration samples, got {cal.num_samples}'
assert cal.full_lh == 82 and cal.full_lw == 46
assert 30 in cal.sides and len(cal.sides[30].observed_rings) >= 4
print(json.dumps({'samples': cal.num_samples, 'sides': sorted(cal.sides.keys()), 'p15': round(cal.mean_power[15], 4)}))
`;
  const out = JSON.parse(execFileSync(PY_STD, ['-c', code], { encoding: 'utf8' }));
  assert.equal(out.samples, 32);
  assert.deepEqual(out.sides, [30, 32, 34, 36, 38, 40, 42, 44]);
});

test('Closed-form noise floor F(t), transition time T_delta(P), and Eq. (S1) inverse sigma solver are exact', () => {
  const code = `
import json, math, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing as st

# Verify F(T_delta(P)) == P round-trip across power scales
for P in [0.02, 0.1, 0.5, 2.0, 10.0]:
    t = st.transition_time(P, delta=0.01)
    F_t = st.noise_floor(t, delta=0.01)
    assert abs(F_t - P) < 1e-9, f'F(T({P}))={F_t} != {P}'

# Verify noise floor strictly decreases as t decreases from 1 -> 0
sigmas = [0.9882, 0.9730, 0.9524, 0.9231, 0.8780, 0.8000, 0.6316]
floors = [st.noise_floor(s, 0.01) for s in sigmas]
assert all(floors[i] > floors[i+1] for i in range(len(floors)-1))

# Verify Eq. (S1) inverse lands on exact scheduled sigma_next for every ratio r
for s_next in sigmas:
    for r in [1.06, 1.25, 1.555]:
        t_pre = st.solve_pre_expansion_sigma(s_next, r)
        assert 0.0 < t_pre < s_next
        t_tilde = st.eq_s1_aligned_sigma(t_pre, r)
        assert abs(t_tilde - s_next) < 1e-12, f't_tilde={t_tilde} != {s_next}'

# Verify resolution ladder for 720p 9:16 (82x46) and 16:9 (46x82)
sides = st.build_candidate_sides(82, 46, start_short_side=30, step_delta=2)
assert sides == [30, 32, 34, 36, 38, 40, 42, 44, 46]
assert st.pair_latent_size_for_short_side(30, 82, 46) == (54, 30)
assert st.pair_latent_size_for_short_side(46, 82, 46) == (82, 46)
assert st.pair_latent_size_for_short_side(30, 46, 82) == (30, 54)
print('CLOSED_FORM_OK')
`;
  const out = execFileSync(PY_STD, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'CLOSED_FORM_OK');
});

test('2D orthonormal DCT, Spectral Noise Expansion, radial FFT rings, and Algorithm 1 estimator', () => {
  const code = `
import math, sys
import numpy as np
import torch
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing as st

torch.manual_seed(123)

# 1. Orthonormal 2D DCT-II exact round-trip & Parseval energy preservation
x = torch.randn(1, 24, 5, 54, 30, dtype=torch.float32)
X = st.dct2_ortho(x)
x_rec = st.idct2_ortho(X)
assert (x - x_rec).abs().max().item() < 1e-4
assert abs(x.pow(2).sum().item() - X.pow(2).sum().item()) / x.pow(2).sum().item() < 1e-5

# 2. Spectral Noise Expansion preserves unit noise variance AND exact Eq. (S1) signal/noise mix
eps_full = torch.randn(1, 24, 12, 82, 46, dtype=torch.float32)
E_full = st.dct2_ortho(eps_full)
eps_coarse = st.extract_coarse_noise(E_full, 54, 30)
assert abs(eps_coarse.var().item() - 1.0) < 0.03

# Pure constant signal x0 = 2.0 + white noise at t_pre -> expanded should have mean (1 - t_tilde)*2.0 and std t_tilde!
sigma_target = 0.8000
ratio = math.sqrt((82 * 46) / (54 * 30))
t_pre = st.solve_pre_expansion_sigma(sigma_target, ratio)
x0_const = torch.full((1, 24, 12, 54, 30), 2.0)
x_tpre = (1.0 - t_pre) * x0_const + t_pre * eps_coarse
x_tilde, t_tilde, r_out = st.spectral_noise_expand(x_tpre, E_full, 82, 46, t_pre)
assert abs(t_tilde - sigma_target) < 1e-6
expected_mean = (1.0 - sigma_target) * 2.0
actual_mean = x_tilde.mean().item()
actual_std = (x_tilde - expected_mean).std().item()
assert abs(actual_mean - expected_mean) < 0.03, f'mean {actual_mean} vs {expected_mean}'
assert abs(actual_std - sigma_target) < 0.03, f'std {actual_std} vs {sigma_target}'

# 3. Radial 2D FFT ring product: white noise has unit power in every ring
p_white, n_coeffs = st.radial_ring_product(eps_full, eps_full)
assert len(p_white) == 24  # 0..23 for short_side=46
assert np.all(np.abs(p_white[2:22] - 1.0) < 0.08), f'white noise ring powers: {p_white[2:22]}'

# 4. End-to-end synthetic calibration + Algorithm 1 content-adaptive frontier check:
#    High-detail sample (higher spectral power) MUST trigger earlier/larger growth than smooth sample!
rng = np.random.default_rng(7)
J = 40
omegas = np.arange(0, 24, dtype=np.float64)
base_spec = 4.0 / np.maximum(omegas, 1.0) ** 1.4
full_p = np.zeros((J, 24))
rt_err = np.zeros((J, 24))
coarse_by_side = {s: np.zeros((J, s // 2 + 1)) for s in [30, 32, 34, 36, 38, 40, 42, 44]}
for j in range(J):
    amp = np.exp(rng.normal(0.0, 0.7))
    full_p[j] = base_spec * amp * np.exp(rng.normal(0.0, 0.08, size=24))
    rt_err[j] = full_p[j] * 0.005
    for s in coarse_by_side:
        wc = s // 2
        coarse_by_side[s][j] = full_p[j, :wc+1] * 0.6 * np.exp(rng.normal(0.0, 0.05, size=wc+1))

cal = st.fit_calibration_from_spectra(
    full_p, rt_err, coarse_by_side, full_lh=82, full_lw=46, start_short_side=30, step_delta=2, delta=0.01
)
cal_rt = st.SpectralTracingCalibration.from_dict(cal.to_dict())
assert cal_rt.num_samples == J
assert 30 in cal_rt.sides

# Compare high-power vs low-power sample at sigma=0.8780 -> sigma_next=0.8000
t_cur, t_nxt = 0.8780, 0.8000
# Build synthetic clean x0 with high vs low amplitude
x0_hi = torch.randn(1, 24, 10, 54, 30) * 3.0
x0_lo = torch.randn(1, 24, 10, 54, 30) * 0.2
noise = torch.randn(1, 24, 10, 54, 30)
xt_hi = (1.0 - t_cur) * x0_hi + t_cur * noise
xt_lo = (1.0 - t_cur) * x0_lo + t_cur * noise
cands = st.build_candidate_sides(82, 46, 30, 2)
side_hi, _ = st.select_next_side_spectral_tracing(xt_hi, x0_hi, t_cur, t_nxt, 30, cands, cal_rt)
side_lo, _ = st.select_next_side_spectral_tracing(xt_lo, x0_lo, t_cur, t_nxt, 30, cands, cal_rt)
assert side_hi > side_lo, f'Expected high-detail side ({side_hi}) > low-detail side ({side_lo})'

# 5. SPEED 2-stage fallback mode
s_wait, _ = st.select_next_side_speed_2stage(0.99, 30, 46, cal_rt, delta=0.01)
s_grow, _ = st.select_next_side_speed_2stage(0.20, 30, 46, cal_rt, delta=0.01)
assert s_wait == 30 and s_grow == 46
print('TORCH_MATH_OK')
`;
  const out = execFileSync(PY_TORCH, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'TORCH_MATH_OK');
});

test('Image Spectral Tracing flags (IDEOGRAM46_SPECTRAL_TRACING & H3_IMAGE_SPECTRAL_TRACING) default OFF and 24-image Ideogram 4.6 calibration JSON loads cleanly', () => {
  const code = `
import json, sys
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing as st
import spectral_tracing_image as sti

ideo_def = sti.resolve_ideogram46_st_options({}, {})
ideo_on = sti.resolve_ideogram46_st_options({}, {'IDEOGRAM46_SPECTRAL_TRACING': 'true'})
ideo_job = sti.resolve_ideogram46_st_options({'spectralTracing': True, 'spectralTracingMinFullSteps': 5}, {})
h3i_def = sti.resolve_h3_image_st_options({}, {})
h3i_pb = sti.resolve_h3_image_st_options({'spectralTracing': True, 'spectralTracingExpansion': 'pixel_bridge'}, {})
cal = st.SpectralTracingCalibration.load(sti.DEFAULT_IDEOGRAM46_CAL_PATH)

print(json.dumps({
  'ideo_def': ideo_def,
  'ideo_on': ideo_on,
  'ideo_job': ideo_job,
  'h3i_def': h3i_def,
  'h3i_pb': h3i_pb,
  'cal_samples': cal.num_samples,
  'cal_full': [cal.full_lh, cal.full_lw],
  'cal_sides': sorted(cal.sides.keys()),
}))
`;
  const r = JSON.parse(execFileSync(PY_STD, ['-c', code], { encoding: 'utf8' }));
  assert.equal(r.ideo_def.enabled, false);
  assert.equal(r.ideo_def.mode, 'off');
  assert.equal(r.ideo_on.enabled, true);
  assert.equal(r.ideo_on.mode, 'spectral_tracing');
  assert.equal(r.ideo_job.minFullResSteps, 5);
  assert.equal(r.h3i_def.enabled, false);
  assert.equal(r.h3i_def.mode, 'off');
  assert.equal(r.h3i_pb.enabled, true);
  assert.equal(r.h3i_pb.expansionMode, 'pixel_bridge');
  assert.equal(r.cal_samples, 24);
  assert.deepEqual(r.cal_full, [240, 136]);
  assert.ok(r.cal_sides.includes(40) && r.cal_sides.includes(96) && r.cal_sides.includes(128));
});

test('Ideogram 4.6 2x2 latent pack/unpack round-trip is exact', () => {
  const code = `
import sys, torch
sys.path.insert(0, '/Users/alan/creativerush-edicion/workers/serverless')
import spectral_tracing_image as sti
torch.manual_seed(7)
z = torch.randn(1, 32, 240, 136, dtype=torch.float32)
packed = sti.pack_ideogram_latents(z, patch=2)
assert tuple(packed.shape) == (1, 120 * 68, 128), f'unexpected packed shape {packed.shape}'
unpacked = sti.unpack_ideogram_latents(packed, grid_h=120, grid_w=68, patch=2)
assert torch.equal(z, unpacked), 'pack/unpack must be bit-exact'
print('IDEOGRAM_PACK_OK')
`;
  const out = execFileSync(PY_TORCH, ['-c', code], { encoding: 'utf8' }).trim();
  assert.equal(out, 'IDEOGRAM_PACK_OK');
});
