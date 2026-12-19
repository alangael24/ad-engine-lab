#!/usr/bin/env python3
"""
Spectral Tracing (arXiv:2612.12113 — "Spectral Tracing for Fast Diffusion")
and 2-stage SPEED fallback for LightX2V MiniMax-H3 (fl2av / i2av, 16x spatial VAE, 2x2 patch).

Key design guarantees for MiniMax-H3 production compatibility:
1. Spatial-only progressive growth (num_frames and audio latents remain 100% fixed).
2. Exact AdaLN-cache & audio-schedule synchronization:
   When expanding from (h1, w1) -> (h2, w2) with area ratio r = sqrt((h2*w2)/(h1*w1))
   between scheduled noise levels sigma_k -> sigma_{k+1}, we pre-step Euler to:
       t_pre = sigma_{k+1} / (r - (r - 1) * sigma_{k+1})
   and apply orthonormal 2D DCT Spectral Noise Expansion + Eq. (S1) rescaling:
       x_tilde = (r / (1 + (r - 1) * t_pre)) * x_expanded
   which lands at t_tilde == sigma_{k+1} to machine precision -> 100% AdaLN cache hit!
3. I2V keyframe re-conditioning:
   Because VAEs are not scale-equivariant (Fig. S3), intermediate keyframes are encoded
   from the original sharp PIL image resized via Lanczos to the stage pixel resolution,
   and full-resolution steps reuse the bit-exact full-res keyframe latent.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

try:
    import numpy as np
except ImportError:  # pragma: no cover - allows pure-stdlib config/option tests without numpy
    np = None  # type: ignore[assignment]

try:
    import torch
    import torch.nn.functional as F
except ImportError:  # pragma: no cover - allows syntax/math import checks without torch
    torch = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]


DEFAULT_DELTA = 0.01
DEFAULT_START_SHORT_SIDE = 30  # 480px with 16x VAE -> 30x54 latents (480x864 px), matches paper Table S1
DEFAULT_CALIBRATION_PATH = Path(__file__).resolve().parent / "calibration" / "minimax_h3_720p_spectral_tracing.json"


# ---------------------------------------------------------------------------
# Closed-form transition time T_delta(P) & noise floor F(t) (Eq. 2 & Eq. S3)
# ---------------------------------------------------------------------------

def snr_q(t: float) -> float:
    """q(t) = ((1 - t) / t)^2 for flow-matching x_t = (1 - t) x_0 + t eps."""
    t = float(t)
    if t <= 0.0:
        return float("inf")
    if t >= 1.0:
        return 0.0
    return ((1.0 - t) / t) ** 2


def transition_time(power: float, delta: float = DEFAULT_DELTA) -> float:
    """Eq. (2): T_delta(P) = (1 + sqrt(delta / (P * (1 + P - delta))))^-1."""
    p = float(power)
    d = float(delta)
    if p <= 0.0:
        return 0.0
    denom = p * (1.0 + p - d)
    if denom <= 0.0:
        return 0.0
    return 1.0 / (1.0 + math.sqrt(d / denom))


def noise_floor(t: float, delta: float = DEFAULT_DELTA) -> float:
    """Eq. (S3): F(t) = 0.5 * (sqrt((1 - delta)^2 + 4 * delta / q(t)) - (1 - delta))."""
    t = float(t)
    d = float(delta)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return float("inf")
    q = snr_q(t)
    one_minus_d = 1.0 - d
    return 0.5 * (math.sqrt(one_minus_d * one_minus_d + (4.0 * d) / q) - one_minus_d)


def solve_pre_expansion_sigma(target_sigma: float, ratio: float) -> float:
    """Invert Eq. (S1): find t_pre in (0, target_sigma] such that
    r * t_pre / (1 + (r - 1) * t_pre) == target_sigma.
    """
    s = float(target_sigma)
    r = float(ratio)
    if r <= 1.0 or s <= 0.0 or s >= 1.0:
        return s
    denom = r - (r - 1.0) * s
    if denom <= 0.0:
        return s
    return s / denom


def eq_s1_aligned_sigma(t_pre: float, ratio: float) -> float:
    """Eq. (S1) forward map: t_tilde = r * t_pre / (1 + (r - 1) * t_pre)."""
    t = float(t_pre)
    r = float(ratio)
    return (r * t) / (1.0 + (r - 1.0) * t)


def eq_s1_rescale_factor(t_pre: float, ratio: float) -> float:
    """Eq. (S1) state rescale factor: r / (1 + (r - 1) * t_pre)."""
    t = float(t_pre)
    r = float(ratio)
    return r / (1.0 + (r - 1.0) * t)


# ---------------------------------------------------------------------------
# Resolution Ladder (patch-aligned, aspect-preserving)
# ---------------------------------------------------------------------------

def pair_latent_size_for_short_side(
    short_side: int,
    full_lh: int,
    full_lw: int,
    patch_multiple: int = 2,
) -> tuple[int, int]:
    """Map an even short side m in [min_side, min(full_lh, full_lw)] to (lh, lw)
    matching full aspect ratio and divisible by patch_multiple (2 latents = 32 px).
    """
    m = max(patch_multiple, int(short_side))
    m = (m // patch_multiple) * patch_multiple
    full_short = min(full_lh, full_lw)
    full_long = max(full_lh, full_lw)
    if m >= full_short:
        return (int(full_lh), int(full_lw))
    scaled_long = full_long * (m / float(full_short))
    long_side = int(round(scaled_long / patch_multiple) * patch_multiple)
    long_side = max(patch_multiple, min(full_long, long_side))
    if full_lh >= full_lw:
        return (long_side, m)
    return (m, long_side)


def build_candidate_sides(
    full_lh: int,
    full_lw: int,
    start_short_side: int = DEFAULT_START_SHORT_SIDE,
    step_delta: int = 2,
) -> list[int]:
    """Return ordered list of even short sides [n_1, n_1 + delta, ..., N]."""
    full_short = min(int(full_lh), int(full_lw))
    start = max(step_delta, min(full_short, (int(start_short_side) // step_delta) * step_delta))
    sides = list(range(start, full_short, step_delta))
    if not sides or sides[-1] != full_short:
        sides.append(full_short)
    return sides


# ---------------------------------------------------------------------------
# Pure-PyTorch Orthonormal 2D DCT-II / IDCT-II & Spectral Noise Expansion
# ---------------------------------------------------------------------------

@lru_cache(maxsize=64)
def _dct_matrix_cpu(n: int) -> "torch.Tensor":
    """Construct orthonormal DCT-II matrix D of shape (n, n), float32 on CPU."""
    k = torch.arange(n, dtype=torch.float64).unsqueeze(1)
    i = torch.arange(n, dtype=torch.float64).unsqueeze(0)
    mat = torch.cos(math.pi * (i + 0.5) * k / float(n))
    scale = torch.full((n, 1), math.sqrt(2.0 / n), dtype=torch.float64)
    scale[0, 0] = math.sqrt(1.0 / n)
    return (mat * scale).to(torch.float32)


def _dct_matrix(n: int, device: Any) -> "torch.Tensor":
    return _dct_matrix_cpu(int(n)).to(device=device)


def dct2_ortho(x: "torch.Tensor") -> "torch.Tensor":
    """Orthonormal 2D DCT-II over the last two dimensions (..., H, W) in float32."""
    x32 = x.float()
    h, w = x32.shape[-2], x32.shape[-1]
    dh = _dct_matrix(h, x32.device)
    dw = _dct_matrix(w, x32.device)
    # Apply along H then W: dh @ x @ dw.T
    y = torch.einsum("ij,...jk->...ik", dh, x32)
    return torch.einsum("...ij,kj->...ik", y, dw)


def idct2_ortho(X: "torch.Tensor") -> "torch.Tensor":
    """Orthonormal 2D IDCT-II over the last two dimensions (..., H, W) in float32."""
    X32 = X.float()
    h, w = X32.shape[-2], X32.shape[-1]
    dh = _dct_matrix(h, X32.device)
    dw = _dct_matrix(w, X32.device)
    # Inverse of orthonormal DCT is transpose: dh.T @ X @ dw
    y = torch.einsum("ji,...jk->...ik", dh, X32)
    return torch.einsum("...ij,jk->...ik", y, dw)


def extract_coarse_noise(dct_noise_full: "torch.Tensor", lh: int, lw: int) -> "torch.Tensor":
    """Extract matched initial unit-variance Gaussian noise at (lh, lw) from full-res DCT noise."""
    return idct2_ortho(dct_noise_full[..., :lh, :lw])


def spectral_noise_expand(
    x_tpre: "torch.Tensor",
    dct_noise_full: "torch.Tensor",
    target_lh: int,
    target_lw: int,
    t_pre: float,
) -> tuple["torch.Tensor", float, float]:
    """Appendix B.1 Spectral Noise Expansion from current (h1, w1) -> (target_lh, target_lw).

    Returns (x_tilde, t_tilde, ratio) where:
      ratio = sqrt((target_lh * target_lw) / (h1 * w1))
      t_tilde = eq_s1_aligned_sigma(t_pre, ratio)
      x_tilde = eq_s1_rescale_factor(t_pre, ratio) * IDCT2([DCT2(x_tpre) | t_pre * E_high])
    """
    h1, w1 = x_tpre.shape[-2], x_tpre.shape[-1]
    if h1 == target_lh and w1 == target_lw:
        return x_tpre.float(), float(t_pre), 1.0

    ratio = math.sqrt((float(target_lh) * float(target_lw)) / (float(h1) * float(w1)))
    low_dct = dct2_ortho(x_tpre)
    expanded_dct = (float(t_pre) * dct_noise_full[..., :target_lh, :target_lw].to(device=x_tpre.device, dtype=torch.float32)).clone()
    expanded_dct[..., :h1, :w1] = low_dct
    x_exp = idct2_ortho(expanded_dct)
    rescale = eq_s1_rescale_factor(t_pre, ratio)
    t_tilde = eq_s1_aligned_sigma(t_pre, ratio)
    return x_exp * rescale, t_tilde, ratio


# ---------------------------------------------------------------------------
# Radial 2D Orthonormal FFT Ring Products (Sec. 3.1, Eq. 4, Eq. S2)
# ---------------------------------------------------------------------------

@lru_cache(maxsize=64)
def _ring_index_map_cpu(h: int, w: int) -> tuple["torch.Tensor", "torch.Tensor", int]:
    """Precompute isotropic ring assignment for every 2D FFT bin of an (h, w) grid.

    Frequencies are measured in cycles per short-side n = min(h, w), so ring radius
    omega in {0, 1, ..., n // 2} corresponds to the EXACT same physical spatial frequency
    across every aspect-preserving latent resolution.
    """
    short_side = min(h, w)
    max_omega = short_side // 2
    fy = torch.fft.fftfreq(h, d=1.0, dtype=torch.float64) * float(short_side)
    fx = torch.fft.fftfreq(w, d=1.0, dtype=torch.float64) * float(short_side)
    # Wait: along the short side (e.g. w=short_side), fftfreq(w)*w = integer cycles [0, 1, ..., w/2].
    # Along the long side (h > w), physical cycles per short-side is (k_y / h) * short_side = fftfreq(h) * short_side!
    # Double check: at Nyquist of h (k_y = h/2), fftfreq = 0.5 -> radius = 0.5 * short_side = max_omega!
    yy, xx = torch.meshgrid(fy, fx, indexing="ij")
    radii = torch.round(torch.sqrt(xx * xx + yy * yy)).to(torch.long)
    # Clamp bins beyond max_omega (corners) into bucket max_omega + 1 (ignored)
    ring_idx = radii.clamp(min=0, max=max_omega + 1).reshape(-1)
    counts = torch.bincount(ring_idx, minlength=max_omega + 2)[: max_omega + 1].to(torch.float32)
    return ring_idx, counts, max_omega


def radial_ring_product(f: "torch.Tensor", g: "torch.Tensor") -> tuple[np.ndarray, np.ndarray]:
    """Eq. (S2): Re <f, g>_omega over all channels, frames, and pixels in ring R_omega.

    f, g have shape [B, C, F, H, W] (or [..., H, W]).
    Returns:
      values: np.ndarray shape (max_omega + 1,) float64
      n_coeffs: np.ndarray shape (max_omega + 1,) float64 (total N_omega = B*C*F*|R_omega|)
    """
    f32 = f.float()
    g32 = g.float()
    h, w = f32.shape[-2], f32.shape[-1]
    ring_idx_cpu, counts_cpu, max_omega = _ring_index_map_cpu(h, w)
    ring_idx = ring_idx_cpu.to(device=f32.device)
    counts = counts_cpu.to(device=f32.device)

    F_hat = torch.fft.fft2(f32, norm="ortho")
    if f is g:
        prod = (F_hat.real * F_hat.real + F_hat.imag * F_hat.imag)
    else:
        G_hat = torch.fft.fft2(g32, norm="ortho")
        prod = (F_hat.real * G_hat.real + F_hat.imag * G_hat.imag)

    # Mean across all leading dims (B, C, F), keep spatial (H*W)
    lead_elements = int(prod.numel() // (h * w))
    spatial_mean = prod.reshape(lead_elements, h * w).mean(dim=0)

    ring_sums = torch.zeros(max_omega + 2, device=f32.device, dtype=torch.float32)
    ring_sums.scatter_add_(0, ring_idx, spatial_mean)
    ring_sums = ring_sums[: max_omega + 1]
    ring_means = torch.where(counts > 0, ring_sums / counts.clamp(min=1.0), torch.zeros_like(ring_sums))

    values = ring_means.detach().cpu().numpy().astype(np.float64)
    n_coeffs = (counts.detach().cpu().numpy().astype(np.float64)) * float(lead_elements)
    return values, n_coeffs


# ---------------------------------------------------------------------------
# Calibration Data Structure & Offline Fitting (Appendix B.2, Table S3)
# ---------------------------------------------------------------------------

@dataclass
class SideCalibration:
    side: int
    lh: int
    lw: int
    observed_rings: list[int]  # W_n
    a: dict[int, float]        # intercept a_omega per omega in W_n
    lam: dict[int, float]      # slope lambda_omega per omega in W_n
    R: list[list[float]]       # residual covariance matrix |W_n| x |W_n|


@dataclass
class SpectralTracingCalibration:
    full_lh: int
    full_lw: int
    start_short_side: int
    step_delta: int
    delta: float
    num_samples: int
    m: dict[int, float]           # mean log P_omega for omega = 1..omega_max
    sigma: dict[int, float]       # std log P_omega
    mean_power: dict[int, float]  # P_bar_omega
    vae_error: dict[int, float]   # eps_omega (relative round-trip error)
    corr_length: dict[int, float] # ell_{omega_t} per target ring omega_t
    sides: dict[int, SideCalibration]

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": 1,
            "model": "minimax_h3_fl2av_720p",
            "full_lh": self.full_lh,
            "full_lw": self.full_lw,
            "start_short_side": self.start_short_side,
            "step_delta": self.step_delta,
            "delta": self.delta,
            "num_samples": self.num_samples,
            "m": {str(k): float(v) for k, v in self.m.items()},
            "sigma": {str(k): float(v) for k, v in self.sigma.items()},
            "mean_power": {str(k): float(v) for k, v in self.mean_power.items()},
            "vae_error": {str(k): float(v) for k, v in self.vae_error.items()},
            "corr_length": {str(k): float(v) for k, v in self.corr_length.items()},
            "sides": {
                str(s): {
                    "side": sc.side,
                    "lh": sc.lh,
                    "lw": sc.lw,
                    "observed_rings": list(sc.observed_rings),
                    "a": {str(k): float(v) for k, v in sc.a.items()},
                    "lam": {str(k): float(v) for k, v in sc.lam.items()},
                    "R": [[float(x) for x in row] for row in sc.R],
                }
                for s, sc in self.sides.items()
            },
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SpectralTracingCalibration":
        sides: dict[int, SideCalibration] = {}
        for k, sc in (data.get("sides") or {}).items():
            s = int(k)
            sides[s] = SideCalibration(
                side=int(sc["side"]),
                lh=int(sc["lh"]),
                lw=int(sc["lw"]),
                observed_rings=[int(w) for w in sc["observed_rings"]],
                a={int(w): float(v) for w, v in sc["a"].items()},
                lam={int(w): float(v) for w, v in sc["lam"].items()},
                R=[[float(x) for x in row] for row in sc["R"]],
            )
        return cls(
            full_lh=int(data["full_lh"]),
            full_lw=int(data["full_lw"]),
            start_short_side=int(data.get("start_short_side", DEFAULT_START_SHORT_SIDE)),
            step_delta=int(data.get("step_delta", 2)),
            delta=float(data.get("delta", DEFAULT_DELTA)),
            num_samples=int(data.get("num_samples", 0)),
            m={int(w): float(v) for w, v in data["m"].items()},
            sigma={int(w): float(v) for w, v in data["sigma"].items()},
            mean_power={int(w): float(v) for w, v in data["mean_power"].items()},
            vae_error={int(w): float(v) for w, v in data["vae_error"].items()},
            corr_length={int(w): float(v) for w, v in data["corr_length"].items()},
            sides=sides,
        )

    @classmethod
    def load(cls, path: str | Path) -> "SpectralTracingCalibration":
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))

    def save(self, path: str | Path) -> None:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(self.to_dict(), indent=2), encoding="utf-8")


def fit_calibration_from_spectra(
    full_powers: np.ndarray,
    roundtrip_err_powers: np.ndarray,
    coarse_powers_by_side: dict[int, np.ndarray],
    *,
    full_lh: int,
    full_lw: int,
    start_short_side: int = DEFAULT_START_SHORT_SIDE,
    step_delta: int = 2,
    delta: float = DEFAULT_DELTA,
) -> SpectralTracingCalibration:
    """Fit all Table S3 parameters from J calibration clips.

    Args:
      full_powers: shape (J, omega_max + 1), P_{omega, j} = <u_j, u_j>_omega
      roundtrip_err_powers: shape (J, omega_max + 1), <E(D(u_j)) - u_j, ...>_omega
      coarse_powers_by_side: mapping side n -> shape (J, n//2 + 1), <u_j^(n), u_j^(n)>_omega
    """
    J, n_rings = full_powers.shape
    omega_max = n_rings - 1
    eps_floor = 1e-12

    log_full = np.log(np.clip(full_powers, eps_floor, None))
    m_arr = log_full.mean(axis=0)
    sigma_arr = np.maximum(log_full.std(axis=0, ddof=1 if J > 1 else 0), 1e-4)
    mean_p_arr = np.maximum(full_powers.mean(axis=0), eps_floor)
    d_mat = log_full - m_arr[None, :]  # (J, omega_max + 1)

    # Relative VAE round-trip error eps_omega (Appendix B.2)
    err_sum = np.maximum(roundtrip_err_powers.sum(axis=0), 0.0)
    pwr_sum = np.maximum(full_powers.sum(axis=0), eps_floor)
    vae_err_arr = err_sum / pwr_sum

    # Empirical correlation matrix of deviations d_{omega, j}
    corr_length: dict[int, float] = {}
    omegas_valid = np.arange(2, omega_max + 1, dtype=np.float64)
    log_omegas = np.log(omegas_valid)

    # Candidate sides
    cand_sides = build_candidate_sides(full_lh, full_lw, start_short_side, step_delta)
    target_omegas = sorted({side // 2 for side in cand_sides})
    for wt in target_omegas:
        # Fit ell_{wt} by least squares on pairs (w, wt) for w in 2..wt-1 (and all nearby rings)
        # Eq. (S8): corr(d_w, d_{w'}) = exp(-|log w - log w'| / ell_{wt})
        if J < 3:
            corr_length[wt] = 1.0
            continue
        # Use rings up to wt (and a small neighborhood around wt) to estimate exponential decay length
        obs_ws = [w for w in range(2, min(omega_max, wt) + 1) if w != wt]
        if not obs_ws:
            corr_length[wt] = 1.0
            continue
        emp_corrs = []
        dists = []
        d_wt = d_mat[:, wt]
        std_wt = float(np.std(d_wt))
        if std_wt < 1e-8:
            corr_length[wt] = 1.0
            continue
        for w in obs_ws:
            d_w = d_mat[:, w]
            std_w = float(np.std(d_w))
            if std_w < 1e-8:
                continue
            c = float(np.mean(d_w * d_wt) / (std_w * std_wt))
            emp_corrs.append(c)
            dists.append(abs(math.log(float(w)) - math.log(float(wt))))
        if not dists:
            corr_length[wt] = 1.0
            continue
        dists_np = np.asarray(dists, dtype=np.float64)
        corrs_np = np.asarray(emp_corrs, dtype=np.float64)
        # Grid search + refinement over ell in [0.05, 10.0] minimizing squared correlation error
        grid = np.geomspace(0.05, 10.0, 200)
        best_ell = 1.0
        best_loss = float("inf")
        for ell in grid:
            pred = np.exp(-dists_np / ell)
            loss = float(np.mean((pred - corrs_np) ** 2))
            if loss < best_loss:
                best_loss = loss
                best_ell = float(ell)
        corr_length[wt] = best_ell

    # Fit per-side observed rings W_n (Eq. S4) and affine VAE map (Eq. S5)
    sides_cal: dict[int, SideCalibration] = {}
    for side in cand_sides:
        if side >= min(full_lh, full_lw):
            continue
        if side not in coarse_powers_by_side:
            continue
        lh, lw = pair_latent_size_for_short_side(side, full_lh, full_lw, step_delta)
        wc = side // 2
        # Eq. (S4): t_c = T_delta(P_bar_{wc}), W_n = {2..w_W} where q(t_c) * P_bar_w >= eps_w
        t_c = transition_time(float(mean_p_arr[wc]), delta)
        q_tc = snr_q(t_c)
        passing = [w for w in range(2, wc) if q_tc * float(mean_p_arr[w]) >= float(vae_err_arr[w])]
        if passing:
            w_max_obs = max(passing)
            obs_rings = list(range(2, w_max_obs + 1))
        else:
            # Safe fallback: use low half of rings [2 .. max(3, wc // 2)] if VAE round-trip error is high
            obs_rings = list(range(2, max(4, min(wc, max(4, (wc * 2) // 3)))))

        coarse_p = coarse_powers_by_side[side]  # (J, wc + 1)
        log_coarse = np.log(np.clip(coarse_p, eps_floor, None))

        a_map: dict[int, float] = {}
        lam_map: dict[int, float] = {}
        residuals = np.zeros((J, len(obs_rings)), dtype=np.float64)
        for idx, w in enumerate(obs_rings):
            x = d_mat[:, w]
            y = log_coarse[:, w] - m_arr[w]
            x_var = float(np.var(x))
            if J >= 2 and x_var > 1e-10:
                slope = float(np.cov(x, y, ddof=0)[0, 1] / x_var)
                slope = max(0.15, min(2.5, slope))
            else:
                slope = 1.0
            intercept = float(np.mean(y) - slope * np.mean(x))
            a_map[w] = intercept
            lam_map[w] = slope
            residuals[:, idx] = y - (intercept + slope * x)

        if J > 2:
            R_mat = np.cov(residuals, rowvar=False, ddof=1)
            if R_mat.ndim == 0:
                R_mat = np.array([[float(R_mat)]], dtype=np.float64)
            # Small ridge shrinkage for finite-sample stability (30-50 clips)
            diag_scale = max(1e-5, float(np.mean(np.diag(R_mat))) * 0.05)
            R_mat = R_mat + np.eye(len(obs_rings)) * diag_scale
        else:
            R_mat = np.eye(len(obs_rings), dtype=np.float64) * 1e-2

        sides_cal[side] = SideCalibration(
            side=side,
            lh=lh,
            lw=lw,
            observed_rings=obs_rings,
            a=a_map,
            lam=lam_map,
            R=R_mat.tolist(),
        )

    return SpectralTracingCalibration(
        full_lh=full_lh,
        full_lw=full_lw,
        start_short_side=start_short_side,
        step_delta=step_delta,
        delta=delta,
        num_samples=int(J),
        m={w: float(m_arr[w]) for w in range(1, omega_max + 1)},
        sigma={w: float(sigma_arr[w]) for w in range(1, omega_max + 1)},
        mean_power={w: float(mean_p_arr[w]) for w in range(1, omega_max + 1)},
        vae_error={w: float(vae_err_arr[w]) for w in range(1, omega_max + 1)},
        corr_length=corr_length,
        sides=sides_cal,
    )


# ---------------------------------------------------------------------------
# Online Algorithm 1 Power Estimator & Frontier Growth Rule (Eq. 4–7, S6–S11)
# ---------------------------------------------------------------------------

def estimate_target_power_alg1(
    cross_power: np.ndarray,
    x0_power: np.ndarray,
    n_coeffs: np.ndarray,
    t: float,
    cur_side: int,
    target_omega: int,
    cal: SpectralTracingCalibration,
) -> tuple[float, float, float]:
    """Algorithm 1 (Appendix B.2): infer log P_{target_omega} ~ N(mu, eta^2)
    and return point estimate P_hat = exp(mu - eta^2) (Eq. 6).

    Returns (p_hat, mu, eta).
    """
    m_wt = float(cal.m.get(target_omega, -3.0))
    sig_wt = float(cal.sigma.get(target_omega, 0.5))

    sc = cal.sides.get(cur_side)
    if sc is None or t >= 0.9995 or t <= 1e-6:
        # Fallback to conservative lognormal prior mode
        p_prior = math.exp(m_wt - sig_wt * sig_wt)
        return p_prior, m_wt, sig_wt

    q_t = snr_q(t)
    if q_t <= 1e-12:
        p_prior = math.exp(m_wt - sig_wt * sig_wt)
        return p_prior, m_wt, sig_wt

    # Line 2: W <- {w in W_n : C_w(t) > 0}
    valid_indices: list[int] = []
    valid_omegas: list[int] = []
    for idx, w in enumerate(sc.observed_rings):
        if w < len(cross_power) and cross_power[w] > 1e-12:
            valid_indices.append(idx)
            valid_omegas.append(w)

    if not valid_omegas:
        p_prior = math.exp(m_wt - sig_wt * sig_wt)
        return p_prior, m_wt, sig_wt

    k = len(valid_omegas)
    y = np.zeros(k, dtype=np.float64)
    nu = np.zeros(k, dtype=np.float64)
    lam = np.zeros(k, dtype=np.float64)
    sig_w = np.zeros(k, dtype=np.float64)

    for i, w in enumerate(valid_omegas):
        m_w = float(cal.m[w])
        a_w = float(sc.a[w])
        y[i] = math.log(float(cross_power[w])) - m_w - a_w  # Eq. (S6)
        c_bar = math.exp(m_w + a_w)
        n_w = max(1.0, float(n_coeffs[w]))
        p_x0 = max(1e-12, float(x0_power[w]))
        # Eq. (S7): nu_w = sqrt(<x0_hat, x0_hat>_w / (N_w * q(t) * c_bar^2))
        nu[i] = math.sqrt(p_x0 / (n_w * q_t * c_bar * c_bar))
        lam[i] = float(sc.lam[w])
        sig_w[i] = float(cal.sigma[w])

    # Line 7: K_{w, w'} = sig_w * sig_{w'} * exp(-|log w - log w'| / ell_{wt}) (Eq. S8)
    ell = max(0.05, float(cal.corr_length.get(target_omega, 1.0)))
    log_w = np.log(np.asarray(valid_omegas, dtype=np.float64))
    log_wt = math.log(float(target_omega))
    K_ww = np.outer(sig_w, sig_w) * np.exp(-np.abs(log_w[:, None] - log_w[None, :]) / ell)
    K_w_wt = sig_w * sig_wt * np.exp(-np.abs(log_w - log_wt) / ell)
    K_wt_wt = sig_wt * sig_wt

    # Line 8: b_w = lam_w * K_{w, wt} / K_{wt, wt} (Eq. S9)
    b = lam * (K_w_wt / max(K_wt_wt, 1e-12))

    # Line 9: Sigma = Lam (K_ww - K_w_wt K_wt_w / K_wt_wt) Lam + R_ww + diag(nu^2) (Eq. S10)
    R_full = np.asarray(sc.R, dtype=np.float64)
    R_sub = R_full[np.ix_(valid_indices, valid_indices)]
    cond_K = K_ww - np.outer(K_w_wt, K_w_wt) / max(K_wt_wt, 1e-12)
    Sigma = (lam[:, None] * cond_K * lam[None, :]) + R_sub + np.diag(nu * nu + 1e-6)

    # Lines 10-11: GLS MLE (Eq. S11)
    try:
        Sigma_inv_b = np.linalg.solve(Sigma, b)
        Sigma_inv_y = np.linalg.solve(Sigma, y)
    except np.linalg.LinAlgError:
        Sigma_inv_b = np.linalg.lstsq(Sigma, b, rcond=None)[0]
        Sigma_inv_y = np.linalg.lstsq(Sigma, y, rcond=None)[0]

    info = float(np.dot(b, Sigma_inv_b))
    if info <= 1e-12 or not math.isfinite(info):
        p_prior = math.exp(m_wt - sig_wt * sig_wt)
        return p_prior, m_wt, sig_wt

    d_hat = float(np.dot(b, Sigma_inv_y) / info)
    # Clamp extreme finite-sample log deviations to [-4*sig_wt, +4*sig_wt]
    d_hat = max(-4.0 * sig_wt, min(4.0 * sig_wt, d_hat))
    mu = m_wt + d_hat
    eta = math.sqrt(1.0 / info)
    p_hat = math.exp(mu - eta * eta)
    return p_hat, mu, eta


def select_next_side_spectral_tracing(
    x_t: "torch.Tensor",
    x0_hat: "torch.Tensor",
    t: float,
    t_next: float,
    cur_side: int,
    candidate_sides: list[int],
    cal: SpectralTracingCalibration,
    *,
    delta: float | None = None,
) -> tuple[int, dict[str, Any]]:
    """Eq. (7): n' = min { m >= n : P_hat_{m/2}(t) < F(t') }, or N if none.

    Returns (next_side, diagnostics_dict).
    """
    full_side = candidate_sides[-1]
    if cur_side >= full_side:
        return full_side, {"reason": "already_full"}
    if t_next <= 0.0:
        return full_side, {"reason": "final_step"}

    d = cal.delta if delta is None else float(delta)
    floor = noise_floor(t_next, d)

    if t >= 0.9995:
        # At pure noise (sigma == 1.0), 1 - t == 0 -> Eq. (4) undefined; stay at initial coarse size
        return cur_side, {"reason": "pure_noise_step0", "floor": floor}

    raw_cross, n_coeffs = radial_ring_product(x_t, x0_hat)
    cross_power = raw_cross / max(1e-6, 1.0 - float(t))  # Eq. (4)
    x0_power, _ = radial_ring_product(x0_hat, x0_hat)

    tested = []
    for m in candidate_sides:
        if m < cur_side:
            continue
        omega_t = m // 2
        p_hat, mu, eta = estimate_target_power_alg1(
            cross_power=cross_power,
            x0_power=x0_power,
            n_coeffs=n_coeffs,
            t=float(t),
            cur_side=cur_side,
            target_omega=omega_t,
            cal=cal,
        )
        tested.append({"side": m, "omega": omega_t, "pHat": round(p_hat, 5), "mu": round(mu, 4), "eta": round(eta, 4)})
        if p_hat < floor:
            return m, {"reason": "frontier_below_floor", "floor": round(floor, 5), "tested": tested}

    return full_side, {"reason": "frontier_exceeded_all", "floor": round(floor, 5), "tested": tested}


def select_next_side_speed_2stage(
    t_next: float,
    cur_side: int,
    full_side: int,
    cal: SpectralTracingCalibration | None,
    *,
    delta: float = DEFAULT_DELTA,
    fallback_transition_sigma: float = 0.85,
) -> tuple[int, dict[str, Any]]:
    """2-stage SPEED baseline (Sec. 3.1 / Appendix A.4):
    Expands directly from start side -> full side once t_next <= T_delta(P_bar_{wc}).
    """
    if cur_side >= full_side:
        return full_side, {"reason": "already_full"}
    if t_next <= 0.0:
        return full_side, {"reason": "final_step"}
    wc = cur_side // 2
    if cal is not None and wc in cal.mean_power:
        t_trans = transition_time(cal.mean_power[wc], delta)
    else:
        t_trans = float(fallback_transition_sigma)
    if t_next <= t_trans:
        return full_side, {"reason": "speed_threshold_crossed", "tTrans": round(t_trans, 5), "tNext": round(t_next, 5)}
    return cur_side, {"reason": "speed_wait", "tTrans": round(t_trans, 5), "tNext": round(t_next, 5)}


# ---------------------------------------------------------------------------
# LightX2V MiniMax-H3 Native Spectral Tracing Loop Runner
# ---------------------------------------------------------------------------

def resolve_spectral_tracing_options(
    job: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Parse opt-in feature flag & tuning knobs. Defaults to DISABLED (false)."""
    job = job or {}
    env = env or {}

    if "spectralTracing" in job and job["spectralTracing"] is not None:
        enabled = bool(job["spectralTracing"])
    else:
        enabled = str(env.get("H3_SPECTRAL_TRACING", "false")).strip().lower() in ("1", "true", "yes", "on")

    mode = str(job.get("spectralTracingMode") or env.get("H3_SPECTRAL_TRACING_MODE") or "spectral_tracing").strip().lower()
    if not enabled:
        mode = "off"
    elif mode not in ("spectral_tracing", "speed"):
        mode = "spectral_tracing"

    delta = float(job.get("spectralTracingDelta") or env.get("H3_SPECTRAL_TRACING_DELTA") or DEFAULT_DELTA)
    start_side = int(job.get("spectralTracingStartSide") or env.get("H3_SPECTRAL_TRACING_START_SIDE") or DEFAULT_START_SHORT_SIDE)
    min_full_steps = int(job.get("spectralTracingMinFullSteps") or env.get("H3_SPECTRAL_TRACING_MIN_FULL_STEPS") or 2)
    expansion_mode = str(job.get("spectralTracingExpansion") or env.get("H3_SPECTRAL_TRACING_EXPANSION") or "dct").strip().lower()
    if expansion_mode not in ("dct", "pixel_bridge"):
        expansion_mode = "dct"
    cal_path = str(job.get("spectralTracingCalibrationPath") or env.get("H3_SPECTRAL_TRACING_CALIBRATION") or DEFAULT_CALIBRATION_PATH)

    return {
        "enabled": enabled,
        "mode": mode,
        "delta": delta,
        "startShortSide": start_side,
        "minFullResSteps": max(1, min_full_steps),
        "expansionMode": expansion_mode,
        "calibrationPath": cal_path,
    }


def _encode_keyframe_at_size(
    runner: Any,
    pil_images: list[Any],
    pixel_h: int,
    pixel_w: int,
    patch_size: tuple[int, int, int],
    seed: int,
    device: Any,
) -> "torch.Tensor":
    """Encode original sharp PIL keyframes at (pixel_h, pixel_w) and apply H3 KEYFRAME_NOISE_AUG."""
    from lightx2v.models.networks.minimax_h3.packing import (
        KEYFRAME_NOISE_AUG,
        patchify_video_latents,
        prepare_keyframe_image,
    )

    cond_rows = []
    gen = torch.Generator(device="cpu").manual_seed(int(seed) + 17 * pixel_h + pixel_w)
    for idx, orig_img in enumerate(pil_images):
        resized = prepare_keyframe_image(orig_img, pixel_h, pixel_w, stretch=(idx == 0))
        pixels = torch.from_numpy(np.asarray(resized).copy()).permute(2, 0, 1)[None, :, None].float().div_(255.0)
        clean = runner.video_vae.encode_condition(pixels, video=False)
        clean_rows = patchify_video_latents(clean.float(), patch_size).to(device)
        noise = torch.randn(clean.shape, generator=gen, device="cpu", dtype=torch.float32)
        noise_rows = patchify_video_latents(noise.to(device), patch_size)
        ts = torch.tensor(KEYFRAME_NOISE_AUG, dtype=clean_rows.dtype, device=clean_rows.device)
        cond_rows.append(ts * clean_rows + (1.0 - ts) * noise_rows)
    if not cond_rows:
        return torch.empty((0, 0), device=device, dtype=torch.float32)
    return torch.cat(cond_rows, dim=0)


def run_minimax_h3_with_spectral_tracing(
    runner: Any,
    input_info: Any,
    options: dict[str, Any],
) -> tuple[Any, list[dict[str, Any]]]:
    """Execute one MiniMax-H3 request with optional Spectral Tracing or 2-stage SPEED.

    When options['enabled'] is False, executes the exact unmodified baseline loop while
    still recording per-step stageSchedule telemetry so A/B runs are 100% comparable.
    """
    import time
    from lightx2v.models.networks.minimax_h3.packing import (
        KEYFRAME_NOISE_AUG,
        build_packed_sequence,
        patchify_video_latents,
        unpatchify_video_tokens,
    )
    from lightx2v.models.schedulers.minimax_h3.scheduler import _layout_to_device
    from lightx2v_platform.base.global_var import AI_DEVICE

    enabled = bool(options.get("enabled", False))
    mode = str(options.get("mode", "off"))
    stage_schedule: list[dict[str, Any]] = []

    # Prepare runner state (exact match to BaseRunner.run_request -> DefaultRunner.run_pipeline)
    runner._outputs = []
    if getattr(input_info, "seed", None) is not None:
        try:
            from lightx2v.utils.utils import seed_all
            seed_all(int(input_info.seed))
        except Exception:
            pass
    runner.input_info = input_info
    runner.inputs = runner.run_input_encoder()

    # Capture original sharp PIL keyframes BEFORE init_run so intermediate stages can re-encode cleanly
    orig_keyframes: list[Any] = []
    if getattr(runner, "keyframe_anchors", ()):
        from lightx2v.utils.image_io import load_rgb_image
        if input_info.task == "i2av" and input_info.image_path:
            orig_keyframes = [load_rgb_image(input_info.image_path)]
        elif input_info.task == "l2av" and input_info.last_frame_path:
            orig_keyframes = [load_rgb_image(input_info.last_frame_path)]
        elif input_info.task == "fl2av" and input_info.image_path and input_info.last_frame_path:
            orig_keyframes = [load_rgb_image(input_info.image_path), load_rgb_image(input_info.last_frame_path)]

    should_offload = runner.config.get("cpu_offload", False)
    transformer_offloaded = not should_offload
    vae_scale = int(runner.config.get("vae_spatial_scale_factor", 16))
    in_channels = int(runner.config.get("in_channels", 24))
    patch_size = tuple(runner.config.get("patch_size", (1, 2, 2)))

    try:
        runner._prepare_resampling_source()
        runner.init_run()

        sched = runner.scheduler
        infer_steps = sched.infer_steps
        start_index = sched.start_step_index
        end_index = sched.draft_steps if sched.draft_steps is not None else infer_steps

        full_lh = int(sched.latent_height)
        full_lw = int(sched.latent_width)
        full_short = min(full_lh, full_lw)
        num_latent_frames = int(sched.num_latent_frames)
        num_audio_latents = int(sched.num_audio_latents)
        text_token_tags = runner.inputs["text_encoder_output"]["text_token_tags"]

        # Only apply progressive spatial growth when requested resolution is strictly larger than start side
        start_short = int(options.get("startShortSide", DEFAULT_START_SHORT_SIDE))
        use_progressive = enabled and full_short > start_short and runner.prepared_references is None

        cal: SpectralTracingCalibration | None = None
        if use_progressive:
            cal_path = Path(options.get("calibrationPath", DEFAULT_CALIBRATION_PATH))
            if cal_path.is_file():
                cal = SpectralTracingCalibration.load(cal_path)
            elif mode == "spectral_tracing":
                # Without a calibration JSON, fall back gracefully to 2-stage SPEED so it never crashes
                mode = "speed"

        # Cache full-resolution condition rows so the final full-res stage is BIT-EXACT
        full_cond_video_rows = (
            sched.video_latents[: sched.num_condition_video_rows].clone()
            if sched.num_condition_video_rows > 0
            else None
        )
        cond_cache: dict[tuple[int, int], torch.Tensor] = {}
        if full_cond_video_rows is not None:
            cond_cache[(full_lh, full_lw)] = full_cond_video_rows

        dct_noise_full: torch.Tensor | None = None
        candidate_sides = build_candidate_sides(full_lh, full_lw, start_short, step_delta=2)
        cur_side = full_short
        cur_lh, cur_lw = full_lh, full_lw
        min_full_steps = max(1, min(infer_steps, int(options.get("minFullResSteps", 2))))

        if use_progressive:
            # Extract full-res initial target noise from scheduler (exact same seed!) and compute its 2D DCT
            full_target_rows = sched.video_latents[sched.num_condition_video_rows :]
            full_noise = unpatchify_video_tokens(
                full_target_rows,
                num_latent_frames,
                full_lh,
                full_lw,
                channels=in_channels,
                patch_size=patch_size,
            )
            dct_noise_full = dct2_ortho(full_noise)

            # Initialize trajectory at coarse start resolution (n_1)
            cur_side = candidate_sides[0]
            cur_lh, cur_lw = pair_latent_size_for_short_side(cur_side, full_lh, full_lw, patch_multiple=2)
            coarse_noise = extract_coarse_noise(dct_noise_full, cur_lh, cur_lw)
            coarse_target_rows = patchify_video_latents(coarse_noise, patch_size).to(AI_DEVICE)

            if orig_keyframes:
                coarse_cond_rows = _encode_keyframe_at_size(
                    runner, orig_keyframes, cur_lh * vae_scale, cur_lw * vae_scale,
                    patch_size, int(input_info.seed), AI_DEVICE,
                )
                cond_cache[(cur_lh, cur_lw)] = coarse_cond_rows
                sched.video_latents = torch.cat([coarse_cond_rows, coarse_target_rows], dim=0)
            else:
                sched.video_latents = coarse_target_rows

            sched.layout_cpu = build_packed_sequence(
                text_token_tags.cpu(),
                num_latent_frames,
                cur_lh,
                cur_lw,
                num_audio_latents,
                patch_size,
                runner.keyframe_anchors,
            )
            sched.layout = _layout_to_device(sched.layout_cpu, AI_DEVICE)
            sched.latent_height = cur_lh
            sched.latent_width = cur_lw
            sched.num_condition_video_rows = sched.layout_cpu.num_condition_video_rows

        try:
            for step_index in range(start_index, end_index):
                runner.check_stop()
                if torch.cuda.is_available():
                    torch.cuda.synchronize()
                t_step0 = time.perf_counter()

                step_lh = int(sched.latent_height)
                step_lw = int(sched.latent_width)
                step_tokens = int(sched.layout.sequence_length)
                sigma_k = float(sched.video_sigmas[step_index])
                sigma_next = float(sched.video_sigmas[step_index + 1])

                sched.step_pre(step_index)
                runner.model.infer(runner.inputs)

                expanded_to: list[int] | None = None
                decision_info: dict[str, Any] = {}

                if use_progressive and cur_side < full_short and step_index < end_index - 1:
                    cond_v = sched.num_condition_video_rows
                    x_k = unpatchify_video_tokens(
                        sched.video_latents[cond_v:],
                        num_latent_frames,
                        cur_lh,
                        cur_lw,
                        channels=in_channels,
                        patch_size=patch_size,
                    ).float()
                    u_k = unpatchify_video_tokens(
                        sched.video_noise_pred[cond_v:],
                        num_latent_frames,
                        cur_lh,
                        cur_lw,
                        channels=in_channels,
                        patch_size=patch_size,
                    ).float()
                    # MiniMax-H3 data-ward velocity: x0_hat = x_k + sigma_k * u_k
                    x0_hat = x_k + sigma_k * u_k

                    # Enforce minimum full-resolution refinement steps at end of trajectory
                    steps_remaining_after_this = (end_index - 1) - step_index
                    if steps_remaining_after_this <= min_full_steps:
                        next_side = full_short
                        decision_info = {"reason": "min_full_res_steps_guard"}
                    elif mode == "spectral_tracing" and cal is not None:
                        next_side, decision_info = select_next_side_spectral_tracing(
                            x_t=x_k,
                            x0_hat=x0_hat,
                            t=sigma_k,
                            t_next=sigma_next,
                            cur_side=cur_side,
                            candidate_sides=candidate_sides,
                            cal=cal,
                            delta=float(options.get("delta", DEFAULT_DELTA)),
                        )
                    else:
                        next_side, decision_info = select_next_side_speed_2stage(
                            t_next=sigma_next,
                            cur_side=cur_side,
                            full_side=full_short,
                            cal=cal,
                            delta=float(options.get("delta", DEFAULT_DELTA)),
                        )

                    if next_side > cur_side:
                        new_lh, new_lw = pair_latent_size_for_short_side(next_side, full_lh, full_lw, patch_multiple=2)
                        ratio = math.sqrt((float(new_lh) * float(new_lw)) / (float(cur_lh) * float(cur_lw)))
                        expansion_mode = str(options.get("expansionMode", "dct"))
                        assert dct_noise_full is not None

                        if expansion_mode == "pixel_bridge":
                            # Decode clean estimate x0_hat at coarse res -> bicubic upsample RGB -> VAE re-encode on exact 720p ViT manifold -> re-noise to sigma_next
                            rgb_coarse = runner.video_vae.decode(x0_hat, return_cpu=False)
                            rgb_frames = rgb_coarse[0].permute(1, 0, 2, 3).contiguous()  # [F, 3, H, W]
                            rgb_up = F.interpolate(
                                rgb_frames,
                                size=(new_lh * vae_scale, new_lw * vae_scale),
                                mode="bicubic",
                                align_corners=False,
                            ).clamp_(0.0, 1.0)
                            rgb_up_5d = rgb_up.permute(1, 0, 2, 3).unsqueeze(0).contiguous()
                            x0_up = runner.video_vae.encode_condition(rgb_up_5d, video=True, return_cpu=False).float()
                            eps_up = extract_coarse_noise(dct_noise_full, new_lh, new_lw).to(device=x0_up.device, dtype=torch.float32)
                            x_expanded = (1.0 - sigma_next) * x0_up + sigma_next * eps_up
                            t_pre = sigma_next
                            t_tilde = sigma_next
                            del rgb_coarse, rgb_frames, rgb_up, rgb_up_5d, x0_up, eps_up
                        else:
                            t_pre = solve_pre_expansion_sigma(sigma_next, ratio)
                            # Step Euler from sigma_k -> t_pre, then DCT-expand + Eq. (S1) rescale to exact sigma_next!
                            x_tpre = x_k + (sigma_k - t_pre) * u_k
                            x_expanded, t_tilde, _ = spectral_noise_expand(x_tpre, dct_noise_full, new_lh, new_lw, t_pre)

                        new_target_rows = patchify_video_latents(x_expanded, patch_size).to(AI_DEVICE)

                        # Update audio latents via exact untouched Euler step
                        cond_a = sched.layout.num_condition_audio_rows
                        sched.audio_latents[cond_a:] = sched._step(
                            sched.audio_latents[cond_a:],
                            sched.audio_noise_pred[cond_a:].float(),
                            sched.audio_timesteps[step_index],
                            sched.audio_sigmas,
                            step_index,
                            sched.scheduler_type,
                            None,
                        )

                        # Re-condition keyframe at new resolution (or reuse exact full-res cache)
                        if orig_keyframes:
                            if (new_lh, new_lw) not in cond_cache:
                                cond_cache[(new_lh, new_lw)] = _encode_keyframe_at_size(
                                    runner, orig_keyframes, new_lh * vae_scale, new_lw * vae_scale,
                                    patch_size, int(input_info.seed), AI_DEVICE,
                                )
                            sched.video_latents = torch.cat([cond_cache[(new_lh, new_lw)], new_target_rows], dim=0)
                        else:
                            sched.video_latents = new_target_rows

                        # Rebuild 3D RoPE & packed layout for new spatial size
                        sched.layout_cpu = build_packed_sequence(
                            text_token_tags.cpu(),
                            num_latent_frames,
                            new_lh,
                            new_lw,
                            num_audio_latents,
                            patch_size,
                            runner.keyframe_anchors,
                        )
                        sched.layout = _layout_to_device(sched.layout_cpu, AI_DEVICE)
                        sched.latent_height = new_lh
                        sched.latent_width = new_lw
                        sched.num_condition_video_rows = sched.layout_cpu.num_condition_video_rows

                        expanded_to = [new_lh, new_lw]
                        decision_info["ratio"] = round(ratio, 4)
                        decision_info["tPre"] = round(t_pre, 5)
                        decision_info["tTilde"] = round(t_tilde, 5)
                        cur_side = next_side
                        cur_lh, cur_lw = new_lh, new_lw
                    else:
                        sched.step_post()
                else:
                    if sched.draft_steps is not None and step_index == end_index - 1:
                        sched.project_clean()
                    else:
                        sched.step_post()

                if torch.cuda.is_available():
                    torch.cuda.synchronize()
                step_ms = round((time.perf_counter() - t_step0) * 1000.0, 1)

                stage_entry: dict[str, Any] = {
                    "step": step_index,
                    "sigma": round(sigma_k, 5),
                    "sigmaNext": round(sigma_next, 5),
                    "latentSize": [step_lh, step_lw],
                    "pixelSize": [step_lh * vae_scale, step_lw * vae_scale],
                    "tokens": step_tokens,
                    "stepMs": step_ms,
                }
                if expanded_to is not None:
                    stage_entry["expandedTo"] = expanded_to
                if decision_info:
                    stage_entry["decision"] = decision_info
                stage_schedule.append(stage_entry)

            video_rows, audio_rows = sched.video_latents, sched.audio_latents
        finally:
            if should_offload:
                runner._offload_transformer()
                transformer_offloaded = True

        runner.gen_video, runner.gen_audio = runner.run_vae_decoder(video_rows, audio_rows)
        output = runner.process_images_after_vae_decoder()
        return output, stage_schedule
    finally:
        if should_offload and not transformer_offloaded:
            try:
                runner._offload_transformer()
            except Exception:
                pass
        try:
            runner._release_low_memory_vae()
        finally:
            runner.end_run()


# ---------------------------------------------------------------------------
# Live Calibration Driver (Appendix B.2: Full-Res Generations + VAE Round-Trips)
# ---------------------------------------------------------------------------

def calibrate_spectral_tracing_on_runner(
    runner: Any,
    prompts: list[str],
    *,
    height: int = 1312,
    width: int = 736,
    num_frames: int = 22,
    start_short_side: int = DEFAULT_START_SHORT_SIDE,
    step_delta: int = 2,
    delta: float = DEFAULT_DELTA,
    base_seed: int = 1000,
    return_raw_spectra: bool = False,
) -> dict[str, Any]:
    """Run J short full-resolution MiniMax-H3 clips + VAE round-trips to fit Table S3 statistics."""
    import time
    from lightx2v.models.networks.minimax_h3.packing import unpatchify_video_tokens

    vae_scale = int(runner.config.get("vae_spatial_scale_factor", 16))
    in_channels = int(runner.config.get("in_channels", 24))
    patch_size = tuple(runner.config.get("patch_size", (1, 2, 2)))
    full_lh = height // vae_scale
    full_lw = width // vae_scale
    full_short = min(full_lh, full_lw)
    omega_max = full_short // 2
    candidate_sides = build_candidate_sides(full_lh, full_lw, start_short_side, step_delta)
    coarse_sides = [s for s in candidate_sides if s < full_short]

    J = len(prompts)
    full_powers = np.zeros((J, omega_max + 1), dtype=np.float64)
    rt_err_powers = np.zeros((J, omega_max + 1), dtype=np.float64)
    coarse_powers_by_side = {s: np.zeros((J, s // 2 + 1), dtype=np.float64) for s in coarse_sides}

    t0 = time.perf_counter()
    with torch.no_grad():
        for j, prompt in enumerate(prompts):
            t_clip = time.perf_counter()
            req_data = {
                "task": "t2av",
                "prompt": prompt,
                "seed": int(base_seed + j * 137),
                "num_frames": int(num_frames),
                "size": [int(height), int(width)],
                "return_result_tensor": True,
            }
            input_info = runner.prepare_request(req_data)
            runner._outputs = []
            runner.input_info = input_info
            runner.inputs = runner.run_input_encoder()
            try:
                runner._prepare_resampling_source()
                runner.init_run()
                video_rows, _ = runner.run_segment(0)
                target_rows = video_rows[runner.scheduler.num_condition_video_rows :]
                z_j = unpatchify_video_tokens(
                    target_rows,
                    runner.scheduler.num_latent_frames,
                    runner.scheduler.latent_height,
                    runner.scheduler.latent_width,
                    channels=in_channels,
                    patch_size=patch_size,
                )
                # Decode final latent z_j -> RGB x_j in [0, 1], shape [1, 3, F, H, W]
                x_j = runner.video_vae.decode(z_j, return_cpu=False)
                # Full-res re-encode: u_j = E(D(z_j))
                u_j = runner.video_vae.encode_condition(x_j, video=True, return_cpu=False)
                p_full, _ = radial_ring_product(u_j, u_j)
                full_powers[j] = p_full

                # VAE round-trip error: E(D(u_j)) - u_j
                x_rt = runner.video_vae.decode(u_j, return_cpu=False)
                u_rt = runner.video_vae.encode_condition(x_rt, video=True, return_cpu=False)
                p_err, _ = radial_ring_product(u_rt - u_j, u_rt - u_j)
                rt_err_powers[j] = p_err
                del x_rt, u_rt, z_j, u_j

                # Coarse area-downsampled round-trips u_j^(n) = E(A_n D(z_j))
                x_frames = x_j[0].permute(1, 0, 2, 3).contiguous()  # [F, 3, H, W]
                for s in coarse_sides:
                    lh_s, lw_s = pair_latent_size_for_short_side(s, full_lh, full_lw, step_delta)
                    pix_h, pix_w = lh_s * vae_scale, lw_s * vae_scale
                    x_down = F.interpolate(x_frames, size=(pix_h, pix_w), mode="area")
                    x_down_5d = x_down.permute(1, 0, 2, 3).unsqueeze(0).contiguous()
                    u_s = runner.video_vae.encode_condition(x_down_5d, video=True, return_cpu=False)
                    p_s, _ = radial_ring_product(u_s, u_s)
                    coarse_powers_by_side[s][j] = p_s
                    del x_down, x_down_5d, u_s
                del x_j, x_frames
            finally:
                runner.end_run()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

            print(
                f"[SpectralCalib] clip {j + 1}/{J} done in {time.perf_counter() - t_clip:.1f}s "
                f"(P_nyq30={full_powers[j, 15]:.4f}, P_nyq46={full_powers[j, 23]:.4f})",
                flush=True,
            )

    if return_raw_spectra:
        return {
            "full_lh": full_lh,
            "full_lw": full_lw,
            "start_short_side": start_short_side,
            "step_delta": step_delta,
            "delta": delta,
            "num_samples": int(J),
            "num_frames": int(num_frames),
            "calibrationSeconds": round(time.perf_counter() - t0, 2),
            "full_powers": full_powers.tolist(),
            "rt_err_powers": rt_err_powers.tolist(),
            "coarse_powers_by_side": {str(s): coarse_powers_by_side[s].tolist() for s in coarse_sides},
        }

    cal = fit_calibration_from_spectra(
        full_powers=full_powers,
        roundtrip_err_powers=rt_err_powers,
        coarse_powers_by_side=coarse_powers_by_side,
        full_lh=full_lh,
        full_lw=full_lw,
        start_short_side=start_short_side,
        step_delta=step_delta,
        delta=delta,
    )
    out = cal.to_dict()
    out["calibrationSeconds"] = round(time.perf_counter() - t0, 2)
    out["numFramesPerClip"] = int(num_frames)
    return out
