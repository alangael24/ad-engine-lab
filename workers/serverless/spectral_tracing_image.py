#!/usr/bin/env python3
"""
Spectral Tracing (arXiv:2612.12113) & 2-stage SPEED for CreativeRush Image Workflows:
1. Ideogram 4.6 Dev (9.3B single-stream DiT + AutoencoderKLFlux2 8x CNN VAE, 12 steps)
2. MiniMax-H3-Image (LightX2V 6-step PDD + MiniMaxH3ImageViTDecoder2d 16x ViT VAE)

Both are strictly opt-in behind feature flags (`IDEOGRAM46_SPECTRAL_TRACING=false`,
`H3_IMAGE_SPECTRAL_TRACING=false`) and expose full per-step `stageSchedule` + `vramPeakGb` telemetry.
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None  # type: ignore[assignment]

try:
    import torch
    import torch.nn.functional as F
    _no_grad = torch.no_grad
except ImportError:  # pragma: no cover
    torch = None  # type: ignore[assignment]
    F = None  # type: ignore[assignment]

    def _no_grad():  # type: ignore[misc]
        def _wrap(fn):
            return fn
        return _wrap

from spectral_tracing import (
    DEFAULT_DELTA,
    SpectralTracingCalibration,
    build_candidate_sides,
    dct2_ortho,
    extract_coarse_noise,
    fit_calibration_from_spectra,
    pair_latent_size_for_short_side,
    radial_ring_product,
    select_next_side_spectral_tracing,
    select_next_side_speed_2stage,
    solve_pre_expansion_sigma,
    spectral_noise_expand,
)

CALIBRATION_DIR = Path(__file__).resolve().parent / "calibration"
DEFAULT_IDEOGRAM46_CAL_PATH = CALIBRATION_DIR / "ideogram46_2mp_spectral_tracing.json"


# ---------------------------------------------------------------------------
# Feature-flag option parsers (strictly OFF by default)
# ---------------------------------------------------------------------------

def resolve_ideogram46_st_options(
    payload: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    payload = payload or {}
    env = env or {}
    if "spectralTracing" in payload and payload["spectralTracing"] is not None:
        enabled = bool(payload["spectralTracing"])
    else:
        enabled = str(env.get("IDEOGRAM46_SPECTRAL_TRACING", "false")).strip().lower() in ("1", "true", "yes", "on")

    mode = str(payload.get("spectralTracingMode") or env.get("IDEOGRAM46_SPECTRAL_TRACING_MODE") or "spectral_tracing").strip().lower()
    if not enabled:
        mode = "off"
    elif mode not in ("spectral_tracing", "speed"):
        mode = "spectral_tracing"

    delta = float(payload.get("spectralTracingDelta") or env.get("IDEOGRAM46_SPECTRAL_TRACING_DELTA") or DEFAULT_DELTA)
    min_full_raw = payload.get("spectralTracingMinFullSteps") or env.get("IDEOGRAM46_SPECTRAL_TRACING_MIN_FULL_STEPS")
    min_full_steps = int(min_full_raw) if min_full_raw else None
    start_side = payload.get("spectralTracingStartSide") or env.get("IDEOGRAM46_SPECTRAL_TRACING_START_SIDE")
    start_side_int = int(start_side) if start_side else None
    step_delta = int(payload.get("spectralTracingStepDelta") or env.get("IDEOGRAM46_SPECTRAL_TRACING_STEP_DELTA") or 8)
    cal_path = str(payload.get("spectralTracingCalibrationPath") or env.get("IDEOGRAM46_SPECTRAL_TRACING_CALIBRATION") or DEFAULT_IDEOGRAM46_CAL_PATH)

    return {
        "enabled": enabled,
        "mode": mode,
        "delta": delta,
        "startShortSide": start_side_int,
        "stepDelta": max(2, (step_delta // 2) * 2),
        "minFullResSteps": max(1, min_full_steps) if min_full_steps is not None else None,
        "calibrationPath": cal_path,
    }


def resolve_h3_image_st_options(
    payload: dict[str, Any] | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    payload = payload or {}
    env = env or {}
    if "spectralTracing" in payload and payload["spectralTracing"] is not None:
        enabled = bool(payload["spectralTracing"])
    else:
        enabled = str(env.get("H3_IMAGE_SPECTRAL_TRACING", "false")).strip().lower() in ("1", "true", "yes", "on")

    mode = str(payload.get("spectralTracingMode") or env.get("H3_IMAGE_SPECTRAL_TRACING_MODE") or "speed").strip().lower()
    if not enabled:
        mode = "off"
    elif mode not in ("spectral_tracing", "speed"):
        mode = "speed"

    expansion = str(payload.get("spectralTracingExpansion") or env.get("H3_IMAGE_SPECTRAL_TRACING_EXPANSION") or "dct").strip().lower()
    if expansion not in ("dct", "pixel_bridge"):
        expansion = "dct"

    min_full_steps = int(payload.get("spectralTracingMinFullSteps") or env.get("H3_IMAGE_SPECTRAL_TRACING_MIN_FULL_STEPS") or 2)
    start_side = payload.get("spectralTracingStartSide") or env.get("H3_IMAGE_SPECTRAL_TRACING_START_SIDE")
    start_side_int = int(start_side) if start_side else None
    delta = float(payload.get("spectralTracingDelta") or env.get("H3_IMAGE_SPECTRAL_TRACING_DELTA") or DEFAULT_DELTA)

    return {
        "enabled": enabled,
        "mode": mode,
        "expansionMode": expansion,
        "delta": delta,
        "startShortSide": start_side_int,
        "minFullResSteps": max(1, min_full_steps),
    }


# ---------------------------------------------------------------------------
# Ideogram 4.6 Dev (9.3B + AutoencoderKLFlux2) Pack / Unpack / VAE Helpers
# ---------------------------------------------------------------------------

def unpack_ideogram_latents(packed: "torch.Tensor", grid_h: int, grid_w: int, patch: int = 2) -> "torch.Tensor":
    """Convert Ideogram 4.6 packed (B, grid_h*grid_w, patch*patch*C) -> (B, C, grid_h*patch, grid_w*patch)."""
    b, _, dim = packed.shape
    ae_ch = dim // (patch * patch)
    z = packed.view(b, grid_h, grid_w, patch, patch, ae_ch)
    z = z.permute(0, 5, 1, 3, 2, 4).contiguous()
    return z.view(b, ae_ch, grid_h * patch, grid_w * patch)


def pack_ideogram_latents(z: "torch.Tensor", patch: int = 2) -> "torch.Tensor":
    """Convert Ideogram 4.6 (B, C, lh, lw) -> packed (B, (lh//patch)*(lw//patch), patch*patch*C)."""
    b, c, lh, lw = z.shape
    gh, gw = lh // patch, lw // patch
    z = z.view(b, c, gh, patch, gw, patch)
    z = z.permute(0, 2, 4, 3, 5, 1).contiguous()
    return z.view(b, gh * gw, patch * patch * c)


def _ideogram_bn_stats(pipe: Any, device: Any) -> tuple["torch.Tensor", "torch.Tensor"]:
    bn_mean = pipe.vae.bn.running_mean.view(1, 1, -1).to(device=device, dtype=torch.float32)
    bn_std = torch.sqrt(pipe.vae.bn.running_var + pipe.vae.config.batch_norm_eps).view(1, 1, -1).to(device=device, dtype=torch.float32)
    return bn_mean, bn_std


def ideogram_decode_diffusion_latent(pipe: Any, z_diff: "torch.Tensor") -> "torch.Tensor":
    """Decode normalized diffusion-space latent [B, 32, lh, lw] -> RGB tensor in [-1, 1]."""
    patch = pipe.patch_size
    gh, gw = z_diff.shape[-2] // patch, z_diff.shape[-1] // patch
    packed = pack_ideogram_latents(z_diff.float(), patch)
    bn_mean, bn_std = _ideogram_bn_stats(pipe, packed.device)
    packed_denorm = packed * bn_std + bn_mean
    z_vae = unpack_ideogram_latents(packed_denorm, gh, gw, patch)
    return pipe.vae.decode(z_vae.to(pipe.vae.dtype), return_dict=False)[0].float()


def ideogram_encode_to_diffusion_latent(pipe: Any, rgb_neg1_1: "torch.Tensor") -> "torch.Tensor":
    """Encode RGB tensor in [-1, 1] -> normalized diffusion-space latent [B, 32, lh, lw]."""
    patch = pipe.patch_size
    z_vae = pipe.vae.encode(rgb_neg1_1.to(pipe.vae.dtype)).latent_dist.mode().float()
    lh, lw = z_vae.shape[-2], z_vae.shape[-1]
    gh, gw = lh // patch, lw // patch
    packed = pack_ideogram_latents(z_vae, patch)
    bn_mean, bn_std = _ideogram_bn_stats(pipe, packed.device)
    packed_norm = (packed - bn_mean) / bn_std
    return unpack_ideogram_latents(packed_norm, gh, gw, patch)


def _ideogram_stage_conditioning(
    llm_cond: "torch.Tensor",
    ref_cond: "torch.Tensor",
    pos_cond: "torch.Tensor",
    seg_cond: "torch.Tensor",
    ind_cond: "torch.Tensor",
    grid_h: int,
    grid_w: int,
) -> tuple["torch.Tensor", "torch.Tensor", "torch.Tensor", "torch.Tensor", "torch.Tensor"]:
    """Rebuild Ideogram 4.6 packed conditioning tensors for current output image grid (grid_h, grid_w)."""
    from diffusers.models.transformers.transformer_ideogram4_6 import (
        IMAGE_POSITION_OFFSET,
        OUTPUT_IMAGE_INDICATOR,
    )

    device = pos_cond.device
    b = pos_cond.shape[0]
    num_tokens = grid_h * grid_w

    h_idx = torch.arange(grid_h, device=device, dtype=torch.long).view(-1, 1).expand(grid_h, grid_w).reshape(-1)
    w_idx = torch.arange(grid_w, device=device, dtype=torch.long).view(1, -1).expand(grid_h, grid_w).reshape(-1)
    t_idx = torch.zeros_like(h_idx)
    img_pos = (torch.stack([t_idx, h_idx, w_idx], dim=1) + IMAGE_POSITION_OFFSET).unsqueeze(0).expand(b, -1, -1)

    pos_cur = torch.cat([pos_cond, img_pos], dim=1)
    seg_cur = torch.cat([seg_cond, torch.ones((b, num_tokens), dtype=seg_cond.dtype, device=device)], dim=1)
    ind_cur = torch.cat([ind_cond, torch.full((b, num_tokens), OUTPUT_IMAGE_INDICATOR, dtype=ind_cond.dtype, device=device)], dim=1)
    llm_cur = torch.cat([llm_cond, llm_cond.new_zeros((b, num_tokens, llm_cond.shape[-1]))], dim=1)
    ref_cur = torch.cat([ref_cond, ref_cond.new_zeros((b, num_tokens, ref_cond.shape[-1]))], dim=1)
    return llm_cur, ref_cur, pos_cur, seg_cur, ind_cur


@_no_grad()
def run_ideogram46_with_spectral_tracing(
    pipe: Any,
    *,
    prompt: str,
    width: int,
    height: int,
    num_inference_steps: int = 12,
    seed: int = 42,
    reference_images: list[Any] | None = None,
    snapback: bool = False,
    options: dict[str, Any] | None = None,
) -> tuple[Any, list[dict[str, Any]]]:
    """Run Ideogram 4.6 Dev (9.3B + AutoencoderKLFlux2) with optional Spectral Tracing / 2-stage SPEED.

    When options['enabled'] is False, executes the exact unmodified 12-step full-resolution loop
    while recording per-step `stageSchedule` timings so A/B comparisons are 100% apples-to-apples.
    """
    from diffusers.pipelines.ideogram4_6.pipeline_ideogram4_6 import (
        _logit_normal_sigmas,
        _resolution_aware_mu,
    )
    from diffusers.pipelines.ideogram4_6.snapback import postprocess_with_snapback

    opts = options or resolve_ideogram46_st_options()
    enabled = bool(opts.get("enabled", False))
    mode = str(opts.get("mode", "off"))
    device = pipe._execution_device
    patch = int(pipe.patch_size)
    vae_scale = int(pipe.vae_scale_factor)  # 8
    tok_px = vae_scale * patch  # 16

    ref_lists = [list(reference_images)] if reference_images else [[]]
    full_lh = height // vae_scale
    full_lw = width // vae_scale
    full_gh = full_lh // patch
    full_gw = full_lw // patch
    full_short = min(full_lh, full_lw)

    # 1. Encode prompt + reference images ONCE (resolution-independent conditioning prefix)
    llm_features, reference_latents, position_ids, segment_ids, indicator, cond_len = pipe.encode_prompt(
        prompt=prompt,
        reference_images=ref_lists,
        grid_h=full_gh,
        grid_w=full_gw,
        max_sequence_length=pipe.config.max_sequence_length,
        device=device,
    )
    llm_cond = llm_features[:, :cond_len].to(pipe.transformer.dtype)
    ref_cond = reference_latents[:, :cond_len].to(pipe.transformer.dtype)
    pos_cond = position_ids[:, :cond_len]
    seg_cond = segment_ids[:, :cond_len]
    ind_cond = indicator[:, :cond_len]

    # 2. Resolution-aware logit-normal schedule for the TARGET full resolution
    schedule_mu = _resolution_aware_mu(height=height, width=width, base_mu=pipe.config.mu, alpha=pipe.config.alpha)
    sigmas_t = _logit_normal_sigmas(num_inference_steps, schedule_mu, std=pipe.config.std, device=device)
    sigmas = [float(s) for s in sigmas_t.tolist()] + [0.0]

    # 3. Draw deterministic full-resolution initial Gaussian noise
    latent_dim = int(pipe.transformer.config.in_channels)  # 128
    gen = torch.Generator(device=device).manual_seed(int(seed))
    full_packed_noise = pipe.prepare_latents(
        batch_size=1,
        num_image_tokens=full_gh * full_gw,
        latent_dim=latent_dim,
        dtype=torch.float32,
        device=device,
        generator=gen,
        latents=None,
    )
    cond_z_padding = torch.zeros((1, cond_len, latent_dim), dtype=torch.float32, device=device)

    # Determine start short side (minimum 40 latents = 320 px to match calibrated Ideogram 4.6 spectrum)
    req_start = opts.get("startShortSide")
    if req_start is None:
        if full_short >= 192:
            start_short = 64  # 512 px for 2048px (4MP)
        elif full_short >= 80:
            start_short = 40  # 320 px for 1MP (768x1344) & 2MP (1088x1920)
        else:
            start_short = 32  # 256 px fallback
    else:
        start_short = max(32, (int(req_start) // 2) * 2)

    step_delta = int(opts.get("stepDelta", 8))
    default_min_full = 6 if reference_images else 3
    raw_min_full = opts.get("minFullResSteps")
    min_full_steps = max(1, min(num_inference_steps, int(raw_min_full if raw_min_full is not None else default_min_full)))
    max_step_ratio = float(opts.get("maxStepRatio", 1.65))
    use_progressive = enabled and full_short > start_short

    cal: SpectralTracingCalibration | None = None
    if use_progressive:
        cal_path = Path(opts.get("calibrationPath", DEFAULT_IDEOGRAM46_CAL_PATH))
        if cal_path.is_file():
            loaded = SpectralTracingCalibration.load(cal_path)
            if loaded.sides and start_short >= min(loaded.sides.keys()):
                cal = loaded
        if cal is None and mode == "spectral_tracing":
            mode = "speed"

    candidate_sides = build_candidate_sides(full_lh, full_lw, start_short, step_delta=step_delta)
    cur_side = full_short
    cur_lh, cur_lw = full_lh, full_lw
    dct_noise_full: torch.Tensor | None = None

    if use_progressive:
        full_noise_4d = unpack_ideogram_latents(full_packed_noise, full_gh, full_gw, patch)
        dct_noise_full = dct2_ortho(full_noise_4d)
        cur_side = candidate_sides[0]
        cur_lh, cur_lw = pair_latent_size_for_short_side(cur_side, full_lh, full_lw, patch_multiple=patch)
        coarse_noise_4d = extract_coarse_noise(dct_noise_full, cur_lh, cur_lw)
        latents_packed = pack_ideogram_latents(coarse_noise_4d, patch)
    else:
        latents_packed = full_packed_noise

    cur_gh, cur_gw = cur_lh // patch, cur_lw // patch
    llm_cur, ref_cur, pos_cur, seg_cur, ind_cur = _ideogram_stage_conditioning(
        llm_cond, ref_cond, pos_cond, seg_cond, ind_cond, cur_gh, cur_gw
    )

    stage_schedule: list[dict[str, Any]] = []
    for step_idx in range(num_inference_steps):
        if torch.cuda.is_available():
            torch.cuda.synchronize()
        t_step0 = time.perf_counter()

        sigma_k = sigmas[step_idx]
        sigma_next = sigmas[step_idx + 1]
        step_lh, step_lw = cur_lh, cur_lw
        step_tokens = int(pos_cur.shape[1])

        t_model = torch.full((1,), 1.0 - sigma_k, device=device, dtype=pipe.transformer.dtype)
        packed_in = torch.cat([cond_z_padding, latents_packed], dim=1).to(pipe.transformer.dtype)
        model_out = pipe.transformer(
            hidden_states=packed_in,
            timestep=t_model,
            encoder_hidden_states=llm_cur,
            reference_hidden_states=ref_cur,
            position_ids=pos_cur,
            segment_ids=seg_cur,
            indicator=ind_cur,
            return_dict=False,
        )[0]
        # Ideogram 4.6 predicts data-ward velocity v = x0 - eps (since original pipe calls scheduler.step(-v, ...))
        v_packed = model_out[:, cond_len:].to(torch.float32)

        expanded_to: list[int] | None = None
        decision_info: dict[str, Any] = {}

        if use_progressive and cur_side < full_short and step_idx < num_inference_steps - 1:
            x_k = unpack_ideogram_latents(latents_packed, cur_gh, cur_gw, patch).float()
            v_k = unpack_ideogram_latents(v_packed, cur_gh, cur_gw, patch).float()
            x0_hat = x_k + sigma_k * v_k

            steps_remaining_after_this = (num_inference_steps - 1) - step_idx
            # Count how many smooth jumps (<= max_step_ratio) are still needed to reach full_short
            jumps_needed = 1
            tmp_s = float(cur_side)
            while tmp_s * max_step_ratio < float(full_short) - 1e-6:
                tmp_s *= max_step_ratio
                jumps_needed += 1

            if steps_remaining_after_this <= min_full_steps + (jumps_needed - 1):
                next_side = full_short
                decision_info = {"reason": "min_full_res_steps_guard"}
            elif mode == "spectral_tracing" and cal is not None and cur_side in cal.sides:
                next_side, decision_info = select_next_side_spectral_tracing(
                    x_t=x_k.unsqueeze(2),
                    x0_hat=x0_hat.unsqueeze(2),
                    t=sigma_k,
                    t_next=sigma_next,
                    cur_side=cur_side,
                    candidate_sides=candidate_sides,
                    cal=cal,
                    delta=float(opts.get("delta", DEFAULT_DELTA)),
                )
            else:
                next_side, decision_info = select_next_side_speed_2stage(
                    t_next=sigma_next,
                    cur_side=cur_side,
                    full_side=full_short,
                    cal=cal,
                    delta=float(opts.get("delta", DEFAULT_DELTA)),
                    fallback_transition_sigma=0.82,
                )

            # Cap single-step expansion ratio to avoid 3x-4x Euler overshoot & Gibbs ringing
            if next_side > cur_side and steps_remaining_after_this > 1 and float(next_side) / float(cur_side) > max_step_ratio:
                capped_target = int(cur_side * max_step_ratio)
                capped_candidates = [s for s in candidate_sides if cur_side < s <= capped_target]
                if capped_candidates:
                    next_side = capped_candidates[-1]
                    decision_info["cappedRatioTo"] = next_side

            if next_side > cur_side:
                new_lh, new_lw = pair_latent_size_for_short_side(next_side, full_lh, full_lw, patch_multiple=patch)
                ratio = math.sqrt((float(new_lh) * float(new_lw)) / (float(cur_lh) * float(cur_lw)))
                t_pre = solve_pre_expansion_sigma(sigma_next, ratio)
                x_tpre = x_k + (sigma_k - t_pre) * v_k
                assert dct_noise_full is not None
                x_exp, t_tilde, _ = spectral_noise_expand(x_tpre, dct_noise_full, new_lh, new_lw, t_pre)
                cur_side = next_side
                cur_lh, cur_lw = new_lh, new_lw
                cur_gh, cur_gw = cur_lh // patch, cur_lw // patch
                latents_packed = pack_ideogram_latents(x_exp, patch)
                llm_cur, ref_cur, pos_cur, seg_cur, ind_cur = _ideogram_stage_conditioning(
                    llm_cond, ref_cond, pos_cond, seg_cond, ind_cond, cur_gh, cur_gw
                )
                expanded_to = [new_lh, new_lw]
                decision_info["ratio"] = round(ratio, 4)
                decision_info["tPre"] = round(t_pre, 5)
                decision_info["tTilde"] = round(t_tilde, 5)
            else:
                latents_packed = latents_packed + (sigma_k - sigma_next) * v_packed
        else:
            latents_packed = latents_packed + (sigma_k - sigma_next) * v_packed

        if torch.cuda.is_available():
            torch.cuda.synchronize()
        step_ms = round((time.perf_counter() - t_step0) * 1000.0, 1)
        entry: dict[str, Any] = {
            "step": step_idx,
            "sigma": round(sigma_k, 5),
            "sigmaNext": round(sigma_next, 5),
            "latentSize": [step_lh, step_lw],
            "pixelSize": [step_lh * vae_scale, step_lw * vae_scale],
            "tokens": step_tokens,
            "stepMs": step_ms,
        }
        if expanded_to is not None:
            entry["expandedTo"] = expanded_to
        if decision_info:
            entry["decision"] = decision_info
        stage_schedule.append(entry)

    # Decode final full-resolution latents via AutoencoderKLFlux2
    z_final = unpack_ideogram_latents(latents_packed, full_gh, full_gw, patch)
    decoded = ideogram_decode_diffusion_latent(pipe, z_final)
    if snapback and reference_images:
        out_img = postprocess_with_snapback(pipe.image_processor, decoded, ref_lists, 1, "pil")[0]
    else:
        out_img = pipe.image_processor.postprocess(decoded, output_type="pil")[0]
    return out_img, stage_schedule


@_no_grad()
def calibrate_ideogram46_on_pipe(
    pipe: Any,
    prompts: list[str],
    *,
    width: int = 1088,
    height: int = 1920,
    start_short_side: int = 40,
    step_delta: int = 8,
    delta: float = DEFAULT_DELTA,
    base_seed: int = 3000,
) -> dict[str, Any]:
    """Calibrate Ideogram 4.6 Dev (AutoencoderKLFlux2) Table S3 statistics on J full-res generations."""
    t0 = time.perf_counter()
    vae_scale = int(pipe.vae_scale_factor)  # 8
    patch = int(pipe.patch_size)  # 2
    full_lh, full_lw = height // vae_scale, width // vae_scale
    full_gh, full_gw = full_lh // patch, full_lw // patch
    full_short = min(full_lh, full_lw)
    omega_max = full_short // 2
    candidate_sides = build_candidate_sides(full_lh, full_lw, start_short_side, step_delta=step_delta)
    coarse_sides = [s for s in candidate_sides if s < full_short]

    J = len(prompts)
    full_powers = np.zeros((J, omega_max + 1), dtype=np.float64)
    rt_err_powers = np.zeros((J, omega_max + 1), dtype=np.float64)
    coarse_powers_by_side = {s: np.zeros((J, s // 2 + 1), dtype=np.float64) for s in coarse_sides}

    for j, prompt in enumerate(prompts):
        t_img = time.perf_counter()
        gen = torch.Generator(device=pipe._execution_device).manual_seed(int(base_seed + j * 97))
        out = pipe(
            prompt=prompt,
            width=width,
            height=height,
            num_inference_steps=12,
            generator=gen,
            snapback=False,
            output_type="latent",
        )
        z_packed = out.images.float()  # (1, full_gh * full_gw, 128)
        z_j = unpack_ideogram_latents(z_packed, full_gh, full_gw, patch)

        # Full-res decode & re-encode: u_j = E(D(z_j))
        rgb_j = ideogram_decode_diffusion_latent(pipe, z_j)  # [1, 3, H, W] in [-1, 1]
        u_j = ideogram_encode_to_diffusion_latent(pipe, rgb_j)
        p_full, _ = radial_ring_product(u_j, u_j)
        full_powers[j] = p_full

        # Round-trip error: E(D(u_j)) - u_j
        rgb_rt = ideogram_decode_diffusion_latent(pipe, u_j)
        u_rt = ideogram_encode_to_diffusion_latent(pipe, rgb_rt)
        p_err, _ = radial_ring_product(u_rt - u_j, u_rt - u_j)
        rt_err_powers[j] = p_err
        del rgb_rt, u_rt, z_j, u_j, z_packed

        # Coarse area-downsampled round-trips u_j^(n) = E(A_n D(z_j))
        for s in coarse_sides:
            lh_s, lw_s = pair_latent_size_for_short_side(s, full_lh, full_lw, patch_multiple=patch)
            rgb_down = F.interpolate(rgb_j, size=(lh_s * vae_scale, lw_s * vae_scale), mode="area")
            u_s = ideogram_encode_to_diffusion_latent(pipe, rgb_down)
            p_s, _ = radial_ring_product(u_s, u_s)
            coarse_powers_by_side[s][j] = p_s
            del rgb_down, u_s
        del rgb_j
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

        print(
            f"[IdeogramCalib] img {j + 1}/{J} done in {time.perf_counter() - t_img:.1f}s "
            f"(P_w20={full_powers[j, 20]:.4f}, P_nyq={full_powers[j, omega_max]:.4f})",
            flush=True,
        )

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
    out_dict = cal.to_dict()
    out_dict["model"] = f"ideogram46_{width}x{height}"
    out_dict["calibrationSeconds"] = round(time.perf_counter() - t0, 2)
    return out_dict


# ---------------------------------------------------------------------------
# MiniMax-H3-Image (6-step PDD + 16x ViT VAE) Progressive Runner (DCT & Pixel Bridge)
# ---------------------------------------------------------------------------

@_no_grad()
def run_h3_image_with_spectral_tracing(
    runner: Any,
    input_info: Any,
    options: dict[str, Any] | None = None,
) -> tuple[Any, list[dict[str, Any]]]:
    """Run MiniMax-H3-Image (6-step PDD) with optional progressive resolution (DCT or Pixel-Space VAE Bridge)."""
    from dataclasses import replace
    from torch.nn.attention import SDPBackend, sdpa_kernel
    from lightx2v.models.networks.minimax_h3_image.packing import (
        build_image_packed_sequence,
        patchify_video_latents,
        unpatchify_video_tokens,
    )
    from lightx2v.utils.utils import seed_all
    from lightx2v_platform.base.global_var import AI_DEVICE

    opts = options or resolve_h3_image_st_options()
    enabled = bool(opts.get("enabled", False))
    expansion_mode = str(opts.get("expansionMode", "dct"))
    min_full_steps = max(1, min(6, int(opts.get("minFullResSteps", 2))))
    stage_schedule: list[dict[str, Any]] = []

    runner._outputs = []
    if getattr(input_info, "seed", None) is not None:
        seed_all(int(input_info.seed))
    runner.input_info = input_info

    try:
        with sdpa_kernel([SDPBackend.CUDNN_ATTENTION, SDPBackend.FLASH_ATTENTION, SDPBackend.EFFICIENT_ATTENTION, SDPBackend.MATH]):
            runner.inputs = runner.run_input_encoder()
            runner.init_run()

            sched = runner.scheduler
            infer_steps = int(sched.infer_steps)
            full_lh = int(sched.latent_height)
            full_lw = int(sched.latent_width)
            full_short = min(full_lh, full_lw)
            patch_size = tuple(sched.patch_size)
            in_channels = int(runner.config.get("in_channels", 24))
            vae_scale = int(runner.config.get("vae_spatial_scale_factor", 16))
            text_token_tags = runner.inputs["text_encoder_output"]["text_token_tags"]
            ref_grids = [tuple(lat.shape[-2:]) for lat in runner.inputs["reference_latents"]]

            req_start = opts.get("startShortSide")
            start_short = max(24, (int(req_start) // 2) * 2) if req_start else max(28, (full_short // 2) // 2 * 2)
            use_progressive = enabled and full_short > start_short

            cur_lh, cur_lw = full_lh, full_lw
            cur_side = full_short
            dct_noise_full: torch.Tensor | None = None

            if use_progressive:
                full_noise = sched.unpack_target_latents().float()  # [1, 24, 1, full_lh, full_lw]
                dct_noise_full = dct2_ortho(full_noise)
                cur_side = start_short
                cur_lh, cur_lw = pair_latent_size_for_short_side(cur_side, full_lh, full_lw, patch_multiple=2)
                coarse_noise = extract_coarse_noise(dct_noise_full, cur_lh, cur_lw)
                coarse_target_rows = patchify_video_latents(coarse_noise, patch_size).to(AI_DEVICE)
                sched.layout_cpu = build_image_packed_sequence(text_token_tags.cpu(), ref_grids, cur_lh, cur_lw, patch_size)
                sched.layout = replace(
                    sched.layout_cpu,
                    **{name: getattr(sched.layout_cpu, name).to(AI_DEVICE) for name in ("position_ids", "token_tags", "video_indices", "audio_indices", "text_indices")},
                )
                sched.latent_height = cur_lh
                sched.latent_width = cur_lw
                sched.num_condition_video_rows = sched.layout.num_condition_video_rows
                if sched.num_condition_video_rows > 0:
                    sched.video_latents = torch.cat([sched.reference_anchors, coarse_target_rows], dim=0)
                else:
                    sched.video_latents = coarse_target_rows
                sched.latents = sched.video_latents

            for step_index in range(infer_steps):
                runner.check_stop()
                if torch.cuda.is_available():
                    torch.cuda.synchronize()
                t_step0 = time.perf_counter()

                step_lh, step_lw = int(sched.latent_height), int(sched.latent_width)
                step_tokens = int(sched.layout.sequence_length)
                sigma_k = float(sched.sigmas[step_index])
                sigma_next = float(sched.sigmas[step_index + 1])

                sched.step_pre(step_index)
                runner.model.infer(runner.inputs)

                expanded_to: list[int] | None = None
                decision_info: dict[str, Any] = {}
                steps_remaining_after_this = (infer_steps - 1) - step_index

                if use_progressive and cur_side < full_short and steps_remaining_after_this <= min_full_steps:
                    start = sched.num_condition_video_rows
                    x_k = unpatchify_video_tokens(sched.video_latents[start:], 1, cur_lh, cur_lw, channels=in_channels, patch_size=patch_size).float()
                    u_k = unpatchify_video_tokens(sched.video_noise_pred[start:], 1, cur_lh, cur_lw, channels=in_channels, patch_size=patch_size).float()
                    ratio = math.sqrt((float(full_lh) * float(full_lw)) / (float(cur_lh) * float(cur_lw)))
                    assert dct_noise_full is not None

                    if expansion_mode == "pixel_bridge":
                        # Single-image VAE decode (480p) -> bicubic RGB upsample -> VAE encode (full res) -> exact sigma_next re-noise!
                        x0_hat = x_k + sigma_k * u_k
                        rgb_coarse = runner.vae.decode(x0_hat)  # [1, 3, 1, H_c, W_c] in [0, 1]
                        rgb_2d = rgb_coarse[:, :, 0].float()
                        rgb_up = F.interpolate(rgb_2d, size=(full_lh * vae_scale, full_lw * vae_scale), mode="bicubic", align_corners=False).clamp_(0.0, 1.0)
                        rgb_u8 = (rgb_up * 255.0).round().to(torch.uint8).unsqueeze(2)  # [1, 3, 1, H, W] uint8 expected by image VAE
                        gen_enc = torch.Generator(device="cpu").manual_seed(int(input_info.seed or 42))
                        x0_up = runner.vae.encode_condition(rgb_u8, generator=gen_enc).float().to(AI_DEVICE)
                        eps_up = extract_coarse_noise(dct_noise_full, full_lh, full_lw).to(device=AI_DEVICE, dtype=torch.float32)
                        x_exp = (1.0 - sigma_next) * x0_up + sigma_next * eps_up
                        t_pre = sigma_next
                        t_tilde = sigma_next
                        del rgb_coarse, rgb_2d, rgb_up, rgb_u8, x0_up, eps_up
                    else:
                        t_pre = solve_pre_expansion_sigma(sigma_next, ratio)
                        x_tpre = x_k + (sigma_k - t_pre) * u_k
                        x_exp, t_tilde, _ = spectral_noise_expand(x_tpre, dct_noise_full, full_lh, full_lw, t_pre)

                    new_target_rows = patchify_video_latents(x_exp, patch_size).to(AI_DEVICE)
                    sched.layout_cpu = build_image_packed_sequence(text_token_tags.cpu(), ref_grids, full_lh, full_lw, patch_size)
                    sched.layout = replace(
                        sched.layout_cpu,
                        **{name: getattr(sched.layout_cpu, name).to(AI_DEVICE) for name in ("position_ids", "token_tags", "video_indices", "audio_indices", "text_indices")},
                    )
                    # Refresh cached RoPE table in MiniMaxH3ImagePreInfer for the expanded token count
                    sched.rotary_emb = runner.model.pre_infer._rotary_embedding(sched.layout.position_ids)
                    sched.latent_height = full_lh
                    sched.latent_width = full_lw
                    sched.num_condition_video_rows = sched.layout.num_condition_video_rows
                    if sched.num_condition_video_rows > 0:
                        sched.video_latents = torch.cat([sched.reference_anchors, new_target_rows], dim=0)
                    else:
                        sched.video_latents = new_target_rows
                    sched.latents = sched.video_latents
                    cur_side = full_short
                    cur_lh, cur_lw = full_lh, full_lw
                    expanded_to = [full_lh, full_lw]
                    decision_info = {"expansionMode": expansion_mode, "ratio": round(ratio, 4), "tPre": round(t_pre, 5), "tTilde": round(t_tilde, 5)}
                else:
                    sched.step_post()

                if torch.cuda.is_available():
                    torch.cuda.synchronize()
                step_ms = round((time.perf_counter() - t_step0) * 1000.0, 1)
                entry = {
                    "step": step_index,
                    "sigma": round(sigma_k, 5),
                    "sigmaNext": round(sigma_next, 5),
                    "latentSize": [step_lh, step_lw],
                    "pixelSize": [step_lh * vae_scale, step_lw * vae_scale],
                    "tokens": step_tokens,
                    "stepMs": step_ms,
                }
                if expanded_to is not None:
                    entry["expandedTo"] = expanded_to
                if decision_info:
                    entry["decision"] = decision_info
                stage_schedule.append(entry)

            latents = sched.unpack_target_latents()
            runner._offload_transformer()
            result = runner._decode_output(latents)
            return runner._broadcast_output(result), stage_schedule
    finally:
        runner.scheduler.clear()
        runner.inputs = None
        runner.input_info = None
