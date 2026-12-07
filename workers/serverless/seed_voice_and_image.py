"""One-time Modal Volume seeder for Voice (Qwen3-TTS 1.7B) + Image (Qwen-Image-2.1).
Runs on cheap Modal CPU in parallel with the H3 Video seeder and commits to `creativerush-models`.
Run:
    modal run workers/serverless/seed_voice_and_image.py
"""
import os
from pathlib import Path
import modal

app = modal.App("creativerush-seed-voice-image")
models_vol = modal.Volume.from_name("creativerush-models", create_if_missing=True)

seed_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("curl", "git")
    .pip_install("huggingface_hub")
)


@app.function(image=seed_image, volumes={"/models": models_vol}, timeout=3600)
def seed_voice_and_image():
    os.environ["HF_HUB_DISABLE_XET"] = "1"
    from huggingface_hub import snapshot_download

    tts_dir = Path("/models/qwen3-tts-1.7b")
    img_dir = Path("/models/Qwen-Image-2.1")
    voices_dir = Path("/models/voices/latam")
    tts_dir.mkdir(parents=True, exist_ok=True)
    img_dir.mkdir(parents=True, exist_ok=True)
    voices_dir.mkdir(parents=True, exist_ok=True)

    print("[1/2] Downloading Qwen/Qwen3-TTS-12Hz-1.7B-Base to /models/qwen3-tts-1.7b ...", flush=True)
    snapshot_download(
        repo_id="Qwen/Qwen3-TTS-12Hz-1.7B-Base",
        local_dir=str(tts_dir),
        local_dir_use_symlinks=False,
    )
    models_vol.commit()
    print("[1/2] Qwen3-TTS 1.7B committed!", flush=True)

    print("[2/2] Downloading Qwen/Qwen-Image-2.1 to /models/Qwen-Image-2.1 ...", flush=True)
    snapshot_download(
        repo_id="Qwen/Qwen-Image-2.1",
        revision="b3179ad355be050328e483a9dfdd9e60cd62adfa",
        local_dir=str(img_dir),
        local_dir_use_symlinks=False,
    )
    models_vol.commit()
    print("[DONE] Voice (Qwen3-TTS 1.7B) + Image (Qwen-Image-2.1) committed to 'creativerush-models'!", flush=True)


@app.local_entrypoint()
def main():
    seed_voice_and_image.remote()
