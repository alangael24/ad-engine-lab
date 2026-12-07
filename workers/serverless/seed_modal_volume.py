"""One-time Modal Volume seeder for Palanca #3 (LightX2V MiniMax-H3 + 8-step v1.2 LoRAs).
Skips duplicate FL2VA/, Ref2VA/, and transformer_ref/ copies inside MiniMaxAI/MiniMax-H3
and uses hf_transfer for fast multi-Gbps seeding directly into `creativerush-models`.
Run:
    modal run workers/serverless/seed_modal_volume.py
"""
import os
import subprocess
from pathlib import Path
import modal

app = modal.App("creativerush-seed-models")
models_vol = modal.Volume.from_name("creativerush-models", create_if_missing=True)

seed_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("curl", "git")
    .pip_install("huggingface_hub", "hf_transfer")
)


@app.function(
    image=seed_image,
    volumes={"/models": models_vol},
    cpu=4.0,
    memory=8192,
    timeout=3600,
)
def seed_lightx2v_h3():
    os.environ["HF_HUB_DISABLE_XET"] = "1"
    os.environ["HF_HUB_ENABLE_HF_TRANSFER"] = "1"
    from huggingface_hub import snapshot_download

    model_dir = Path("/models/MiniMax-H3")
    loras_dir = Path("/models/loras")
    model_dir.mkdir(parents=True, exist_ok=True)
    loras_dir.mkdir(parents=True, exist_ok=True)

    # 1. Download verified ripple-free 8-step v1.2 LoRAs first (fast, ~3.6 GB total)
    for lora_name in (
        "minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16.safetensors",
        "minimax_h3_fl2v_turbo_8step_v1.2_768p_comfyui_bf16.safetensors",
    ):
        lora_dst = loras_dir / lora_name
        if not lora_dst.exists() or lora_dst.stat().st_size < 1_000_000_000:
            print(f"[LoRA] Downloading verified ripple-free {lora_name} ...", flush=True)
            url = f"https://huggingface.co/lightx2v/Minimax-h3-Turbo/resolve/main/{lora_name}"
            subprocess.run(["curl", "-fSL", "--retry", "5", "-C", "-", "-o", str(lora_dst), url], check=True)
    models_vol.commit()
    print("[LoRA] Both 8-step v1.2 LoRAs committed!", flush=True)

    # 2. Download ONLY the core MiniMax-H3 FL2V pipeline (skipping 180+ GB of duplicate FL2VA/Ref2VA/transformer_ref copies)
    print("[H3] Downloading core MiniMaxAI/MiniMax-H3 (excluding duplicate subfolders) ...", flush=True)
    snapshot_download(
        repo_id="MiniMaxAI/MiniMax-H3",
        local_dir=str(model_dir),
        ignore_patterns=[
            "FL2VA/*",
            "Ref2VA/*",
            "transformer_ref/*",
            "assets/*",
            "docs/*",
        ],
    )
    models_vol.commit()
    print("[DONE] Modal Volume 'creativerush-models' seeded and committed cleanly!", flush=True)


@app.local_entrypoint()
def main():
    seed_lightx2v_h3.remote()
