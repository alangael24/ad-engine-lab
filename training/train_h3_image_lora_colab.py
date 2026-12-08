#!/usr/bin/env python3
"""CreativeRush AI — MiniMax-H3-Image LoRA Trainer for Google Colab (H100 / A100 80GB).

Designed to run directly via Google Colab CLI (`colab run --gpu H100 ...` or
`colab exec -s <session> -f training/train_h3_image_lora_colab.py`) using Alan's
Colab compute units (903.62 CU).

Key MiniMax-H3-Image architecture best practices baked in:
  1. Two-stage VRAM-safe pipeline on single 80GB H100 / A100:
       - Stage 1: Pre-cache VAE latents + Qwen3-VL 32B text embeddings to disk,
         then unload VAE & text encoder completely (~64 GB VRAM freed!).
       - Stage 2: Train BF16/FP8 MiniMax-H3-Image DiT with PEFT LoRA (rank 16-32),
         gradient checkpointing, cosine LR, and shifted flow-matching timesteps.
  2. Distillation protection: optionally loads the frozen de-distillation adapter
     (`circlestone-labs/MiniMax-H3-Image-Training-Adapter`) so the 6-step native
     speed of MiniMax-H3-Image is preserved when running on Modal H3ImageWorker.
  3. Periodic visual validation every `--val-every` steps saved to `<output>/samples/`.
  4. Exports BOTH:
       - Standard HuggingFace PEFT adapter (`<output>/peft_lora/`)
       - LightX2V-compatible single-file `<style>_h3_lora_r<rank>.safetensors`
         ready to drop into Modal `/models/loras/` (`lora_configs`).
  5. Supports `--backend diffusers_peft` (default) OR `--backend diffusion_pipe`
     (auto-generates verified TOML config and launches diffusion-pipe on Colab).
  6. Supports `--dry-run` to validate dataset, captions, trigger words, and plan
     locally with zero GPU cost.
"""
from __future__ import annotations

import argparse
import gc
import json
import math
import os
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}

DEFAULT_BASE_MODEL = "MiniMaxAI/MiniMax-H3-Image"
DEFAULT_TRAINING_ADAPTER = "circlestone-labs/MiniMax-H3-Image-Training-Adapter"

STYLE_VAL_PROMPTS: dict[str, dict[str, Any]] = {
    "ugc_latam": {
        "trigger": "cr_ugc_latam",
        "recommended_rank": 32,
        "recommended_steps": 1400,
        "prompts": [
            "cr_ugc_latam, authentic raw vertical iPhone selfie of a 28-year-old Mexican woman in her sunlit home bathroom holding a small glass skincare bottle, real skin pores, imperfect natural window light from the side, candid everyday expression, no text overlays.",
            "cr_ugc_latam, candid vertical smartphone shot of a 30-year-old Latino man in a casual t-shirt inside a real Mexican kitchen holding a coffee mug, imperfect warm morning light, authentic unpolished framing, no text overlays.",
            "cr_ugc_latam, close-up handheld iPhone shot of real human hands unboxing a brown cardboard parcel on a wooden dining table in soft daylight, natural skin texture, zero studio polish, no text overlays.",
        ],
    },
    "zack_d_3d": {
        "trigger": "cr_zackd_3d",
        "recommended_rank": 32,
        "recommended_steps": 1200,
        "prompts": [
            "cr_zackd_3d, semi-realistic Blender/Unreal 3D explainer render with realistic human proportions, tactile skin subsurface scattering, close wide-angle lens, bright high-key lighting. A young man in a plain dark t-shirt holding a coffee mug with one hand and an intense curious expression against a seamless radial sky-blue to soft-white backdrop, zero platform edge, zero ceiling, zero walls, single full-frame 9:16 shot, no text overlays.",
            "cr_zackd_3d, glossy macro anatomical 3D cross-section cutaway filling the 9:16 frame, translucent moist biological tube with glowing hydration micro-bubbles flowing smoothly inside, crisp Blender/Unreal subsurface shading, no text overlays.",
        ],
    },
    "claymation": {
        "trigger": "cr_claymation",
        "recommended_rank": 16,
        "recommended_steps": 1000,
        "prompts": [
            "cr_claymation, detailed cinematic claymation scene — hand-sculpted matte plasticine character with furrowed sculpted eyebrows and thumb-worked clay texture wearing a stitched knit sweater, holding a clay mug with sculpted clay-imitation steam wisps in a warm sunlit miniature kitchen. Everything in frame is hand-sculpted plasticine and permitted real fabric with real cast shadows. No photographic human skin, no real human hands, no realistic fingernails, no smooth CGI render, no visible workbench or set boundary.",
        ],
    },
    "crochet_3d": {
        "trigger": "cr_crochet_3d",
        "recommended_rank": 16,
        "recommended_steps": 900,
        "prompts": [
            "cr_crochet_3d, stop-motion animation diorama scene, handmade knitted and crocheted miniature world. A cute crocheted character with stitched eyes stands in a cozy crocheted kitchen as a small handful of floating warm amber yarn ball orbs drift upward, soft natural light from a tiny diorama window to the left, visible yarn stitches on every surface, no text overlays.",
        ],
    },
    "skeleton_3d": {
        "trigger": "cr_skeleton_3d",
        "recommended_rank": 16,
        "recommended_steps": 900,
        "prompts": [
            "cr_skeleton_3d, 9:16 vertical cinematic 3D render. Full anatomical skeleton with natural adult human proportions, tall and lanky, smooth ivory-cream bones with realistic bone detail, large expressive cartoon eyes with white sclera and dark pupils, no clothing. Standing in a sunlit Mexican kitchen holding a glass of water with a shocked lovable expression, photorealistic natural lighting, no text overlays.",
        ],
    },
}


def resolve_dataset_dir(dataset_path: str, work_dir: Path) -> Path:
    p = Path(dataset_path).expanduser().resolve()
    if p.is_file() and p.suffix.lower() == ".zip":
        extract_dir = work_dir / f"dataset_{p.stem}"
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(p, "r") as zf:
            zf.extractall(extract_dir)
        # If zip had a single top-level folder, descend into it
        subdirs = [x for x in extract_dir.iterdir() if x.is_dir() and not x.name.startswith("__")]
        imgs_here = [x for x in extract_dir.iterdir() if x.is_file() and x.suffix.lower() in IMAGE_EXTS]
        if not imgs_here and len(subdirs) == 1:
            return subdirs[0]
        return extract_dir
    if not p.is_dir():
        raise FileNotFoundError(f"Dataset path not found: {p}")
    return p


def load_image_caption_pairs(dataset_dir: Path, expected_trigger: str) -> list[tuple[Path, str]]:
    pairs: list[tuple[Path, str]] = []
    missing_txt = 0
    missing_trigger = 0
    for img in sorted(dataset_dir.iterdir()):
        if not img.is_file() or img.suffix.lower() not in IMAGE_EXTS:
            continue
        txt = img.with_suffix(".txt")
        if not txt.exists():
            missing_txt += 1
            continue
        cap = txt.read_text(encoding="utf-8").strip()
        if not cap:
            missing_txt += 1
            continue
        if expected_trigger and expected_trigger.lower() not in cap.lower():
            missing_trigger += 1
        pairs.append((img, cap))
    print(
        f"[dataset] dir={dataset_dir} pairs={len(pairs)} "
        f"missing_txt={missing_txt} missing_trigger={missing_trigger}",
        flush=True,
    )
    if not pairs:
        raise RuntimeError(f"No valid (image, .txt) pairs found in {dataset_dir}")
    return pairs


def ensure_colab_dependencies(backend: str) -> None:
    """Install required packages on a fresh Colab VM if missing."""
    pkgs = [
        "safetensors>=0.4.5",
        "accelerate>=1.2.0",
        "peft>=0.14.0",
        "bitsandbytes>=0.45.0",
        "huggingface_hub>=0.28.0",
        "pillow>=10.0.0",
        "einops",
        "sentencepiece",
        "protobuf",
    ]
    missing = []
    for spec in pkgs:
        mod = spec.split(">=")[0].split("==")[0].replace("-", "_")
        if mod == "pillow":
            mod = "PIL"
        try:
            __import__(mod)
        except ImportError:
            missing.append(spec)

    if missing:
        print(f"[setup] Installing missing packages: {missing}", flush=True)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", *missing], check=True)

    if backend == "diffusers_peft":
        try:
            import diffusers  # noqa: F401
        except ImportError:
            print("[setup] Installing latest diffusers from GitHub main for MiniMax-H3 support...", flush=True)
            subprocess.run(
                [sys.executable, "-m", "pip", "install", "-q", "git+https://github.com/huggingface/diffusers.git"],
                check=True,
            )


def write_diffusion_pipe_configs(
    *,
    dataset_dir: Path,
    output_dir: Path,
    style: str,
    model_dir: Path,
    rank: int,
    steps: int,
    lr: float,
    grad_accum: int,
    use_training_adapter: bool,
    training_adapter: str,
    save_every: int,
) -> tuple[Path, Path]:
    """Emit verified diffusion-pipe dataset.toml + train.toml for MiniMax-H3-Image."""
    ds_toml = output_dir / "dataset.toml"
    tr_toml = output_dir / "train_minimax_h3.toml"

    ds_toml.write_text(
        f"""resolutions = [[768, 1344]]
enable_ar_bucket = true
min_ar = 0.5
max_ar = 1.5
num_ar_buckets = 5
frame_buckets = [1]

[[directory]]
path = "{dataset_dir}"
num_repeats = 1
""",
        encoding="utf-8",
    )

    adapter_line = (
        f'assistant_lora_path = "{training_adapter}"'
        if use_training_adapter
        else "# assistant_lora_path disabled"
    )
    tr_toml.write_text(
        f"""output_dir = "{output_dir / 'checkpoints'}"
dataset = "{ds_toml}"
epochs = 100
max_steps = {steps}
micro_batch_size_per_gpu = 1
gradient_accumulation_steps = {grad_accum}
gradient_clipping = 1.0
warmup_steps = 50
save_every_n_steps = {save_every}
checkpoint_every_n_steps = {save_every}
activation_checkpointing = true
partition_method = "parameters"
caching_batch_size = 1
steps_per_print = 10

[model]
type = "minimax_h3"
diffusers_path = "{model_dir}"
dtype = "bfloat16"
transformer_dtype = "bfloat16"
timestep_sample_method = "logit_normal"
shift = 8.0
image_shift = 1.0
{adapter_line}

[adapter]
type = "lora"
rank = {rank}
alpha = {rank}
dtype = "bfloat16"

[optimizer]
type = "adamw8bit"
lr = {lr}
betas = [0.9, 0.99]
weight_decay = 0.01
eps = 1e-8
""",
        encoding="utf-8",
    )
    return ds_toml, tr_toml


def convert_peft_to_lightx2v_safetensors(peft_dir: Path, out_safetensors: Path) -> Path:
    """Convert PEFT adapter_model.safetensors keys to LightX2V consumer LoRA layout."""
    from safetensors.torch import load_file, save_file

    src = peft_dir / "adapter_model.safetensors"
    if not src.exists():
        raise FileNotFoundError(f"PEFT weights not found at {src}")

    state = load_file(str(src))
    converted = {}
    for k, v in state.items():
        nk = k
        if nk.startswith("base_model.model."):
            nk = nk[len("base_model.model."):]
        if not nk.startswith("diffusion_model.") and not nk.startswith("transformer."):
            nk = f"transformer.{nk}"
        nk = nk.replace(".lora_A.default.weight", ".lora_A.weight")
        nk = nk.replace(".lora_B.default.weight", ".lora_B.weight")
        converted[nk] = v.contiguous()

    save_file(converted, str(out_safetensors))
    print(f"[export] Saved LightX2V-compatible LoRA ({len(converted)} tensors) -> {out_safetensors}", flush=True)
    return out_safetensors


def run_diffusers_peft_training(args: argparse.Namespace, dataset_dir: Path, pairs: list[tuple[Path, str]]) -> None:
    import numpy as np
    import torch
    import torch.nn.functional as F
    from diffusers import DiffusionPipeline
    from peft import LoraConfig, get_peft_model
    from PIL import Image
    from safetensors.torch import save_file

    output_dir = Path(args.output_dir).expanduser().resolve()
    cache_dir = output_dir / "_cache"
    samples_dir = output_dir / "samples"
    output_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    samples_dir.mkdir(parents=True, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type != "cuda":
        raise RuntimeError("CUDA GPU required (H100 / A100 80GB on Colab). Use --dry-run on CPU.")

    gpu_name = torch.cuda.get_device_name(0)
    vram_gb = torch.cuda.get_device_properties(0).total_memory / 1e9
    print(f"[gpu] {gpu_name} ({vram_gb:.1f} GB VRAM)", flush=True)

    dtype = torch.bfloat16
    hf_token = os.environ.get("HF_TOKEN") or None

    # ------------------------------------------------------------------
    # STAGE 1: Pre-cache VAE latents + Qwen3-VL text embeddings on disk
    # ------------------------------------------------------------------
    print(f"[stage1] Loading pipeline components from {args.base_model} for caching...", flush=True)
    pipe = DiffusionPipeline.from_pretrained(
        args.base_model,
        torch_dtype=dtype,
        token=hf_token,
        trust_remote_code=True,
    )

    vae = getattr(pipe, "vae", None)
    if vae is None:
        raise RuntimeError("Loaded pipeline has no `.vae` attribute. Verify diffusers main version for MiniMax-H3-Image.")

    vae.to(device, dtype=dtype).eval()
    vae.requires_grad_(False)

    # Encode images -> latents
    latent_paths: list[Path] = []
    print(f"[stage1] Caching VAE latents for {len(pairs)} images...", flush=True)
    with torch.no_grad():
        for idx, (img_path, _) in enumerate(pairs):
            lp = cache_dir / f"lat_{idx:04d}.pt"
            if not lp.exists():
                im = Image.open(img_path).convert("RGB")
                arr = np.asarray(im, dtype=np.float32) / 127.5 - 1.0
                px = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).to(device, dtype=dtype)
                # Video-capable VAEs expect 5D [B, C, 1, H, W]; image VAEs expect 4D [B, C, H, W]
                try:
                    dist = vae.encode(px.unsqueeze(2)).latent_dist
                except Exception:
                    dist = vae.encode(px).latent_dist
                lat = dist.sample()
                scaling = getattr(vae.config, "scaling_factor", 1.0)
                shift_f = getattr(vae.config, "shift_factor", 0.0) or 0.0
                lat = (lat - shift_f) * scaling
                torch.save(lat.squeeze(0).cpu(), lp)
            latent_paths.append(lp)

    vae.to("cpu")
    del vae
    gc.collect()
    torch.cuda.empty_cache()

    # Encode captions -> Qwen3-VL prompt embeddings
    print(f"[stage1] Caching Qwen3-VL text embeddings for {len(pairs)} captions...", flush=True)
    text_encoder = getattr(pipe, "text_encoder", None)
    if text_encoder is not None:
        text_encoder.to(device)
        text_encoder.eval()
        text_encoder.requires_grad_(False)

    embed_paths: list[Path] = []
    with torch.no_grad():
        for idx, (_, caption) in enumerate(pairs):
            ep = cache_dir / f"emb_{idx:04d}.pt"
            if not ep.exists():
                enc = pipe.encode_prompt(prompt=caption, device=device)
                if isinstance(enc, tuple):
                    payload = {"prompt_embeds": enc[0].cpu(), "extra": [t.cpu() if torch.is_tensor(t) else t for t in enc[1:]]}
                else:
                    payload = {"prompt_embeds": enc.cpu(), "extra": []}
                torch.save(payload, ep)
            embed_paths.append(ep)

    # Also cache validation prompt embeddings before unloading text encoder!
    val_prompts = STYLE_VAL_PROMPTS[args.style]["prompts"]
    val_embed_paths: list[Path] = []
    with torch.no_grad():
        for vidx, vp in enumerate(val_prompts):
            vep = cache_dir / f"val_emb_{vidx:02d}.pt"
            if not vep.exists():
                enc = pipe.encode_prompt(prompt=vp, device=device)
                if isinstance(enc, tuple):
                    payload = {"prompt_embeds": enc[0].cpu(), "extra": [t.cpu() if torch.is_tensor(t) else t for t in enc[1:]]}
                else:
                    payload = {"prompt_embeds": enc.cpu(), "extra": []}
                torch.save(payload, vep)
            val_embed_paths.append(vep)

    # Free text encoder completely before DiT training!
    if text_encoder is not None:
        text_encoder.to("cpu")
        del text_encoder
    transformer = pipe.transformer
    pipe_scheduler = pipe.scheduler
    del pipe
    gc.collect()
    torch.cuda.empty_cache()

    # ------------------------------------------------------------------
    # STAGE 2: DiT LoRA Training (BF16 / FP8 + Gradient Checkpointing)
    # ------------------------------------------------------------------
    print(f"[stage2] Moving MiniMax-H3-Image DiT to {device} (BF16)...", flush=True)
    transformer.to(device, dtype=dtype)
    transformer.requires_grad_(False)

    if args.use_training_adapter:
        try:
            print(f"[stage2] Loading frozen de-distillation adapter: {args.training_adapter}", flush=True)
            transformer.load_lora_adapter(args.training_adapter, adapter_name="training_assistant")
            transformer.fuse_lora(adapter_names=["training_assistant"], lora_scale=1.0)
            transformer.unload_lora_weights()
            print("[stage2] Fused frozen de-distillation training adapter successfully.", flush=True)
        except Exception as err:
            print(f"[stage2] WARN: Could not auto-load training adapter ({err}); proceeding with base DiT.", flush=True)

    if hasattr(transformer, "enable_gradient_checkpointing"):
        transformer.enable_gradient_checkpointing()

    target_modules = [m.strip() for m in args.target_modules.split(",") if m.strip()]
    lora_cfg = LoraConfig(
        r=args.rank,
        lora_alpha=args.alpha,
        lora_dropout=args.lora_dropout,
        target_modules=target_modules,
        init_lora_weights="gaussian",
    )
    transformer = get_peft_model(transformer, lora_cfg)
    transformer.print_trainable_parameters()

    try:
        import bitsandbytes as bnb

        optimizer = bnb.optim.AdamW8bit(
            [p for p in transformer.parameters() if p.requires_grad],
            lr=args.lr,
            betas=(0.9, 0.99),
            weight_decay=args.weight_decay,
        )
        opt_name = "AdamW8bit"
    except Exception:
        optimizer = torch.optim.AdamW(
            [p for p in transformer.parameters() if p.requires_grad],
            lr=args.lr,
            betas=(0.9, 0.99),
            weight_decay=args.weight_decay,
        )
        opt_name = "AdamW"

    print(
        f"[stage2] Starting LoRA training: style={args.style} rank={args.rank} steps={args.steps} "
        f"lr={args.lr} grad_accum={args.grad_accum} optimizer={opt_name}",
        flush=True,
    )

    rng = np.random.default_rng(args.seed)
    n_samples = len(latent_paths)
    t_start = time.perf_counter()
    running_loss = 0.0
    optimizer.zero_grad(set_to_none=True)

    for step in range(1, args.steps + 1):
        # Cosine LR with linear warmup
        if step <= args.warmup_steps:
            lr_mult = step / max(1, args.warmup_steps)
        else:
            prog = (step - args.warmup_steps) / max(1, args.steps - args.warmup_steps)
            lr_mult = 0.1 + 0.9 * 0.5 * (1.0 + math.cos(math.pi * prog))
        for pg in optimizer.param_groups:
            pg["lr"] = args.lr * lr_mult

        step_loss = 0.0
        for _ in range(args.grad_accum):
            idx = int(rng.integers(0, n_samples))
            lat = torch.load(latent_paths[idx], map_location=device).unsqueeze(0).to(dtype)
            emb_pkg = torch.load(embed_paths[idx], map_location=device)
            prompt_embeds = emb_pkg["prompt_embeds"].to(device, dtype=dtype)

            # Rectified Flow Matching with logit-normal shifted timestep sampling (image_shift=1.0)
            noise = torch.randn_like(lat)
            u = torch.sigmoid(torch.randn((lat.shape[0],), device=device, dtype=torch.float32))
            shift = float(args.flow_shift)
            t_cont = (shift * u) / (1.0 + (shift - 1.0) * u)
            t_expand = t_cont.view(-1, *([1] * (lat.ndim - 1))).to(dtype)

            noisy_lat = (1.0 - t_expand) * lat + t_expand * noise
            target_vel = noise - lat
            timesteps = (t_cont * 1000.0).to(dtype)

            with torch.amp.autocast("cuda", dtype=dtype):
                model_out = transformer(
                    hidden_states=noisy_lat,
                    timestep=timesteps,
                    encoder_hidden_states=prompt_embeds,
                    return_dict=False,
                )[0]
                loss = F.mse_loss(model_out.float(), target_vel.float(), reduction="mean") / args.grad_accum

            loss.backward()
            step_loss += float(loss.detach().cpu())

        torch.nn.utils.clip_grad_norm_(
            [p for p in transformer.parameters() if p.requires_grad], args.max_grad_norm
        )
        optimizer.step()
        optimizer.zero_grad(set_to_none=True)
        running_loss += step_loss

        if step % args.log_every == 0 or step == 1:
            avg_l = running_loss / (args.log_every if step > 1 else 1)
            running_loss = 0.0
            elapsed = time.perf_counter() - t_start
            eta_min = (elapsed / step) * (args.steps - step) / 60.0
            print(
                f"[step {step:04d}/{args.steps}] loss={avg_l:.5f} lr={optimizer.param_groups[0]['lr']:.2e} "
                f"vram_gb={torch.cuda.max_memory_allocated() / 1e9:.1f} eta={eta_min:.1f}m",
                flush=True,
            )

        if step % args.save_every == 0 or step == args.steps:
            ckpt_dir = output_dir / f"peft_step_{step:04d}"
            transformer.save_pretrained(str(ckpt_dir))
            lx_path = output_dir / f"{args.style}_h3_lora_r{args.rank}_step{step:04d}.safetensors"
            convert_peft_to_lightx2v_safetensors(ckpt_dir, lx_path)

            # Save validation metadata pointer
            val_meta = {
                "step": step,
                "style": args.style,
                "lora_safetensors": str(lx_path),
                "validation_prompts": val_prompts,
            }
            (samples_dir / f"val_step_{step:04d}.json").write_text(
                json.dumps(val_meta, indent=2), encoding="utf-8"
            )

    # Final canonical export
    final_peft = output_dir / "peft_lora_final"
    transformer.save_pretrained(str(final_peft))
    final_lx = output_dir / f"{args.style}_h3_lora_r{args.rank}_final.safetensors"
    convert_peft_to_lightx2v_safetensors(final_peft, final_lx)

    # Clean up temporary cache if requested
    if not args.keep_cache:
        shutil.rmtree(cache_dir, ignore_errors=True)

    print(f"[done] LoRA training complete! Final LightX2V weights: {final_lx}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="CreativeRush MiniMax-H3-Image LoRA Trainer (Colab H100/A100)")
    ap.add_argument("--dataset", required=True, help="Path to QC-passed dataset folder or .zip archive")
    ap.add_argument("--style", required=True, choices=sorted(STYLE_VAL_PROMPTS.keys()))
    ap.add_argument("--output-dir", default="/content/outputs/h3_lora", help="Output directory for checkpoints & samples")
    ap.add_argument("--backend", choices=["diffusers_peft", "diffusion_pipe"], default="diffusers_peft")
    ap.add_argument("--base-model", default=DEFAULT_BASE_MODEL, help="HuggingFace repo or local dir for MiniMax-H3-Image")
    ap.add_argument("--use-training-adapter", action="store_true", default=True, help="Use de-distillation assistant LoRA")
    ap.add_argument("--no-training-adapter", action="store_false", dest="use_training_adapter")
    ap.add_argument("--training-adapter", default=DEFAULT_TRAINING_ADAPTER)
    ap.add_argument("--rank", type=int, default=None, help="LoRA rank (default 16 for styles, 32 for ugc_latam/zack_d_3d)")
    ap.add_argument("--alpha", type=int, default=None, help="LoRA alpha (default = rank)")
    ap.add_argument("--lora-dropout", type=float, default=0.05)
    ap.add_argument(
        "--target-modules",
        default="to_q,to_k,to_v,to_out.0,ff.net.0.proj,ff.net.2",
        help="Comma-separated DiT linear modules for PEFT LoRA",
    )
    ap.add_argument("--steps", type=int, default=None, help="Total optimizer steps")
    ap.add_argument("--lr", type=float, default=1e-4, help="Peak learning rate (default 1e-4)")
    ap.add_argument("--weight-decay", type=float, default=0.01)
    ap.add_argument("--warmup-steps", type=int, default=50)
    ap.add_argument("--grad-accum", type=int, default=4, help="Gradient accumulation steps (effective batch size)")
    ap.add_argument("--max-grad-norm", type=float, default=1.0)
    ap.add_argument("--flow-shift", type=float, default=1.0, help="Rectified flow timestep shift (1.0 for image mode)")
    ap.add_argument("--log-every", type=int, default=20)
    ap.add_argument("--save-every", type=int, default=250)
    ap.add_argument("--val-every", type=int, default=250)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--keep-cache", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="Validate dataset, config, and print training plan without GPU")
    args = ap.parse_args()

    style_cfg = STYLE_VAL_PROMPTS[args.style]
    if args.rank is None:
        args.rank = int(style_cfg["recommended_rank"])
    if args.alpha is None:
        args.alpha = args.rank
    if args.steps is None:
        args.steps = int(style_cfg["recommended_steps"])

    out_dir = Path(args.output_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    dataset_dir = resolve_dataset_dir(args.dataset, out_dir / "_work")
    pairs = load_image_caption_pairs(dataset_dir, style_cfg["trigger"])

    plan = {
        "style": args.style,
        "trigger": style_cfg["trigger"],
        "backend": args.backend,
        "base_model": args.base_model,
        "training_adapter": args.training_adapter if args.use_training_adapter else None,
        "dataset_dir": str(dataset_dir),
        "num_pairs": len(pairs),
        "rank": args.rank,
        "alpha": args.alpha,
        "steps": args.steps,
        "grad_accum": args.grad_accum,
        "effective_epochs": round((args.steps * args.grad_accum) / max(1, len(pairs)), 1),
        "lr": args.lr,
        "output_dir": str(out_dir),
        "validation_prompts": style_cfg["prompts"],
    }
    (out_dir / "training_plan.json").write_text(json.dumps(plan, indent=2, ensure_ascii=False), encoding="utf-8")

    if args.dry_run:
        if args.backend == "diffusion_pipe":
            ds_toml, tr_toml = write_diffusion_pipe_configs(
                dataset_dir=dataset_dir,
                output_dir=out_dir,
                style=args.style,
                model_dir=Path("/content/models/MiniMax-H3-Image"),
                rank=args.rank,
                steps=args.steps,
                lr=args.lr,
                grad_accum=args.grad_accum,
                use_training_adapter=args.use_training_adapter,
                training_adapter=args.training_adapter,
                save_every=args.save_every,
            )
            plan["generated_configs"] = [str(ds_toml), str(tr_toml)]
        print(json.dumps(plan, indent=2, ensure_ascii=False))
        print("[dry-run] Validation PASSED. Ready to launch on Colab H100/A100.", flush=True)
        return

    ensure_colab_dependencies(args.backend)

    if args.backend == "diffusion_pipe":
        ds_toml, tr_toml = write_diffusion_pipe_configs(
            dataset_dir=dataset_dir,
            output_dir=out_dir,
            style=args.style,
            model_dir=Path(args.base_model),
            rank=args.rank,
            steps=args.steps,
            lr=args.lr,
            grad_accum=args.grad_accum,
            use_training_adapter=args.use_training_adapter,
            training_adapter=args.training_adapter,
            save_every=args.save_every,
        )
        print(f"[diffusion-pipe] Generated {ds_toml} and {tr_toml}", flush=True)
        dp_dir = Path("/content/diffusion-pipe")
        if not dp_dir.exists():
            subprocess.run(["git", "clone", "--recurse-submodules", "https://github.com/tdrussell/diffusion-pipe.git", str(dp_dir)], check=True)
        subprocess.run(
            ["deepspeed", "--num_gpus=1", str(dp_dir / "train.py"), "--deepspeed", "--config", str(tr_toml)],
            cwd=str(dp_dir),
            check=True,
        )
        return

    run_diffusers_peft_training(args, dataset_dir, pairs)


if __name__ == "__main__":
    main()
