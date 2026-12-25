"""Modal Serverless deployment for CreativeRush:
- Pool A (Primary Video — Palanca #3): H3LightX2VWorker on H100 -> H200 -> A100-80GB (min=0, max=4, $0.00/hr idle)
  Uses native LightX2V + SageAttention 2 + Triton RoPE + AdaLN Cache + verified ripple-free 8-step v1.2 LoRA (shift=12.0).
  Speed: ~5-13s/clip (3s 480p/720p) | ~$4.45-$5.15 MXN per 60s ad across all 3 GPUs.
- Pool B (ComfyUI Fallback): H3VideoWorker on H100 -> H200 -> A100-80GB (ALWAYS fp8_scaled + 8-step v1.2).
- Pool C (LATAM Voice Library + Zero-Shot Voice Cloning): Qwen3TTSWorker on L4 -> T4 (~$0.80/hr, min=0, max=4)
  Apache 2.0 Qwen3-TTS 1.7B loaded from /models/qwen3-tts-1.7b: ~$0.04 MXN/ad | $0.00/hr idle.
- Pool D (Fast Keyframe Images): QwenImageWorker on L40S -> A100-40GB -> A10G (min=0, max=4)
  Qwen-Image-2.1 loaded from /models/Qwen-Image-2.1: ~$0.04 MXN/image | $0.00/hr idle.
Deploy: `modal deploy workers/serverless/modal_app.py`
"""
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path

import modal

app = modal.App("creativerush-gpu")
# CPU-only lightweight orchestrator image (FFmpeg + DejaVu fonts + Pillow native overlays, $0.00/hr idle, ~$0.02 MXN per ad assembly)
orchestrator_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "fonts-dejavu-core")
    .pip_install("fastapi[standard]", "pillow", "gemini-webapi")
    .add_local_file("workers/serverless/ad_orchestrator.py", "/opt/creativerush/workers/serverless/ad_orchestrator.py")
    .add_local_file("workers/serverless/gift_orchestrator.py", "/opt/creativerush/workers/serverless/gift_orchestrator.py")
    .add_local_file("workers/serverless/gift_gemini_web.py", "/opt/creativerush/workers/serverless/gift_gemini_web.py")
    .add_local_file("workers/serverless/gift_gemini_webapi.py", "/opt/creativerush/workers/serverless/gift_gemini_webapi.py")
    .add_local_file("workers/serverless/native_overlays.py", "/opt/creativerush/workers/serverless/native_overlays.py")
    .add_local_file("workers/serverless/image_router.py", "/opt/creativerush/workers/serverless/image_router.py")
    .add_local_file("workers/serverless/editing_styles.py", "/opt/creativerush/workers/serverless/editing_styles.py")
    .add_local_dir("workers/serverless/assets", "/opt/creativerush/workers/serverless/assets")
)

models_vol = modal.Volume.from_name("creativerush-models", create_if_missing=True)

# Native LightX2V Hopper CUDA 12.8 image (sgl-kernel CUTLASS FP8 + RMSNorm + SageAttention 2 SM90 + Triton RoPE)
lightx2v_image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.8.1-cudnn-devel-ubuntu22.04",
        add_python="3.11",
    )
    .apt_install("git", "curl", "ffmpeg", "libgl1", "libglib2.0-0", "build-essential", "ninja-build")
    .env({
        "CUDA_HOME": "/usr/local/cuda",
        "TORCH_CUDA_ARCH_LIST": "9.0",
        "EXT_PARALLEL": "4",
        "NVCC_APPEND_FLAGS": "--threads 8",
        "MAX_JOBS": "8",
    })
    .run_commands(
        "pip install --no-cache-dir torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128",
        "git clone --depth 1 https://github.com/ModelTC/LightX2V.git /opt/LightX2V",
        "grep -viE '^(torch|torchvision|torchaudio)([=<>! ]|$)' /opt/LightX2V/requirements.txt > /tmp/lx2v_req.txt && pip install --no-cache-dir -r /tmp/lx2v_req.txt safetensors einops av 'imageio[ffmpeg]' 'fastapi[standard]' sgl-kernel",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/thu-ml/SageAttention.git || pip install --no-cache-dir sageattention || true",
        "python -c 'import torch; print(\"CUDA128 OK:\", torch.__version__, torch.version.cuda)'",
    )
    .add_local_file("workers/serverless/lightx2v_worker.py", "/opt/creativerush/workers/serverless/lightx2v_worker.py")
    .add_local_file("workers/serverless/spectral_tracing.py", "/opt/creativerush/workers/serverless/spectral_tracing.py")
    .add_local_file("workers/serverless/spectral_tracing_image.py", "/opt/creativerush/workers/serverless/spectral_tracing_image.py")
    .add_local_dir("workers/serverless/calibration", "/opt/creativerush/workers/serverless/calibration")
    .add_local_file("workers/serverless/h3_image_worker.py", "/opt/creativerush/workers/serverless/h3_image_worker.py")
)

comfy_image = (
    modal.Image.from_registry(
        "pytorch/pytorch:2.10.0-cuda13.0-cudnn9-runtime",
        add_python="3.11",
    )
    .apt_install("git", "curl", "xz-utils", "ca-certificates", "ffmpeg", "libgl1", "libglib2.0-0")
    .run_commands(
        "curl -fsSL https://nodejs.org/dist/v22.18.0/node-v22.18.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1",
        "git clone --depth 1 https://github.com/comfyanonymous/ComfyUI.git /opt/ComfyUI",
        "pip install --no-cache-dir -r /opt/ComfyUI/requirements.txt comfy-kitchen pillow av imageio-ffmpeg 'fastapi[standard]'",
    )
    .add_local_dir("workers/serverless", "/opt/creativerush/workers/serverless")
    .add_local_file("workers/h3-adapter.mjs", "/opt/creativerush/workers/h3-adapter.mjs")
    .add_local_file("workers/workflows/h3.json", "/opt/creativerush/workers/workflows/h3.json")
)

qwen_tts_image = (
    modal.Image.from_registry(
        "pytorch/pytorch:2.10.0-cuda13.0-cudnn9-runtime",
        add_python="3.11",
    )
    .apt_install("ffmpeg", "libsndfile1")
    .pip_install("qwen-tts", "soundfile", "numpy", "transformers", "accelerate", "huggingface_hub", "fastapi[standard]")
    .add_local_file("workers/serverless/qwen3_tts_worker.py", "/opt/creativerush/workers/serverless/qwen3_tts_worker.py")
)

qwen_img_image = (
    modal.Image.from_registry(
        "pytorch/pytorch:2.10.0-cuda13.0-cudnn9-runtime",
        add_python="3.11",
    )
    .apt_install("git")
    .pip_install(
        "git+https://github.com/huggingface/diffusers.git",
        "torchvision",
        "einops",
        "transformers>=4.57.0",
        "accelerate",
        "safetensors",
        "pillow",
        "sentencepiece",
        "fastapi[standard]",
    )
    .add_local_file("workers/serverless/qwen_image_modal_worker.py", "/opt/creativerush/workers/serverless/qwen_image_modal_worker.py")
)

IDEOGRAM46_DIFFUSERS_WHL = (
    "https://huggingface.co/spaces/ideogram-ai/ideogram-4.6/resolve/main/"
    "wheels/diffusers-0.44.0.dev0-py3-none-any.whl"
)

ideogram46_image = (
    modal.Image.from_registry(
        "pytorch/pytorch:2.10.0-cuda13.0-cudnn9-runtime",
        add_python="3.12",
    )
    .apt_install("git", "curl", "libgl1", "libglib2.0-0")
    .pip_install(
        "transformers>=5.24.0",
        "accelerate",
        "safetensors",
        "sentencepiece",
        "torchvision",
        "regex",
        "huggingface_hub>=1.32.0,<2.0",
        "opencv-python-headless",
        "peft>=0.22",
        "pillow",
    )
    .run_commands(
        f"pip install --no-cache-dir --no-deps --force-reinstall '{IDEOGRAM46_DIFFUSERS_WHL}'",
        "pip install --no-cache-dir requests hf_transfer einops protobuf",
    )
    .env({"HF_XET_HIGH_PERFORMANCE": "1"})
    .add_local_file("workers/serverless/ideogram46_worker.py", "/opt/creativerush/workers/serverless/ideogram46_worker.py")
    .add_local_file("workers/serverless/spectral_tracing.py", "/opt/creativerush/workers/serverless/spectral_tracing.py")
    .add_local_file("workers/serverless/spectral_tracing_image.py", "/opt/creativerush/workers/serverless/spectral_tracing_image.py")
    .add_local_dir("workers/serverless/calibration", "/opt/creativerush/workers/serverless/calibration")
)


def _boot_comfy_server():
    attn = "--use-pytorch-cross-attention"
    try:
        import flash_attn  # noqa: F401
        attn = "--use-flash-attention"
    except Exception:
        pass
    vol_models = Path("/models")
    comfy_models = Path("/opt/ComfyUI/models")
    for sub in ("diffusion_models", "text_encoders", "vae", "loras"):
        src_dir = vol_models / sub
        dst_dir = comfy_models / sub
        dst_dir.mkdir(parents=True, exist_ok=True)
        if src_dir.exists():
            for f in src_dir.iterdir():
                target = dst_dir / f.name
                if not target.exists():
                    target.symlink_to(f)
    # Keep models warm in VRAM across clips (NO --cache-none).
    # NOTE: When using Turbo LoRA in ComfyUI, ALWAYS use fp8_scaled + 8-step v1.2 (NEVER 4-step v1.3 or int8_convrot+LoRA).
    proc = subprocess.Popen(
        ["python", "main.py", "--listen", "127.0.0.1", "--port", "8188",
         "--disable-pinned-memory", "--fp16-intermediates", attn],
        cwd="/opt/ComfyUI",
    )
    for _ in range(120):
        try:
            urllib.request.urlopen("http://127.0.0.1:8188/system_stats", timeout=2).close()
            return proc
        except OSError:
            time.sleep(1.5)
    proc.terminate()
    raise RuntimeError("COMFY_STARTUP_TIMEOUT")


@app.cls(
    gpu="H100",           # Dedicated H100 80GB + SageAttention 2.2.0 SM90 + FP8 + AdaLN cache (54.5 GB VRAM, ~34s direct NVMe boot — 2.4x faster than 83.7s 55GB GPU snapshot!)
    cpu=4.0,
    memory=(32768, 65536),
    image=lightx2v_image,
    volumes={"/models": models_vol},
    min_containers=0,     # Guaranteed $0.00/hr at idle
    scaledown_window=5,   # Cuts idle GPU tail (-75% vs 20s) — batches execute in 1 RPC ($0.00/hr after 5s)
    max_containers=10,    # Up to 10 parallel GPUs (5 simultaneous 60s ads on 2x H100 each!)
    retries=0,            # Never auto-retry crashing GPU jobs in a hidden burn loop
    timeout=1800,         # 30-min cap for single-H100 12-clip (60s) & 24-clip (120s) gift movie batches
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class H3LightX2VWorker:
    """Primary Palanca #3 worker: native LightX2V + SageAttention 2 + AdaLN Cache + 8-step v1.2."""

    @modal.enter()
    def start(self):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from lightx2v_worker import LightX2VH3Runner
        self.worker = LightX2VH3Runner(
            model_dir=os.environ.get("MINIMAX_H3_MODEL_DIR", "/models/MiniMax-H3"),
            lora_path=os.environ.get(
                "MINIMAX_H3_LORA_PATH",
                "/models/loras/minimax_h3_fl2v_turbo_8step_v1.2_768p_bf16.safetensors",
            ),
            adaln_cache_dir=os.environ.get("MINIMAX_H3_ADALN_CACHE", "/models/adaln_cache"),
            lightx2v_dir="/opt/LightX2V",
        )
        self.worker.start()

    @modal.exit()
    def stop(self):
        if getattr(self, "worker", None):
            self.worker.close()

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def run_clip(self, payload: dict):
        try:
            return self.worker.run_job(payload)
        except Exception as err:
            return {"error": f"LIGHTX2V_JOB_FAILED: {type(err).__name__}"}

    @modal.method()
    def smoke_clip(self, payload: dict):
        """Authenticated Modal-RPC only (not public HTTP) for direct live GPU QC verification."""
        env = dict(os.environ)
        env["H3_ALLOW_SMOKE_OUTPUT"] = "true"
        return self.worker.run_job(payload, env=env)

    @modal.method()
    def snapshot_status(self):
        return {
            "ok": True,
            "worker": "H3LightX2VWorker",
            "gpu_name": getattr(self.worker, "gpu_name", None),
            "quant": getattr(self.worker, "quant_label", None),
            "load_seconds": getattr(self.worker, "load_seconds", None),
            "vram_alloc_gb": getattr(self.worker, "vram_alloc_gb", None),
            "vram_reserved_gb": getattr(self.worker, "vram_reserved_gb", None),
            "boot_ts": getattr(self.worker, "boot_ts", None),
            "now_ts": round(time.time(), 2),
        }

    @modal.method()
    def calibrate_spectral_tracing(self, payload: dict):
        """Offline Spectral Tracing calibration (Appendix B.2) on pruebas-e2e-2."""
        prompts = list((payload or {}).get("prompts") or [])
        return self.worker.calibrate_spectral_tracing(
            prompts,
            height=int(payload.get("height", 1312)),
            width=int(payload.get("width", 736)),
            num_frames=int(payload.get("numFrames", 22)),
            start_short_side=int(payload.get("startShortSide", 30)),
            delta=float(payload.get("delta", 0.01)),
            base_seed=int(payload.get("baseSeed", 1000)),
            return_raw_spectra=bool(payload.get("returnRawSpectra", False)),
        )

    @modal.method()
    def run_batch_clips(self, jobs: list[dict]):
        """Run a balanced LPT batch of clips back-to-back on ONE warm H200 (0 inter-clip network/cold overhead)."""
        env = dict(os.environ)
        env["H3_ALLOW_SMOKE_OUTPUT"] = "true"
        out = []
        for item in jobs:
            try:
                res = self.worker.run_job(item, env=env)
                out.append({"ok": True, "sceneIndex": item.get("sceneIndex"), "resolution": item.get("resolution"), "result": res})
            except Exception as err:
                out.append({"ok": False, "sceneIndex": item.get("sceneIndex"), "error": f"{type(err).__name__}: {err}"})
        return out


@app.cls(
    gpu=["H100", "H200", "A100-80GB"],
    image=comfy_image,
    volumes={"/models": models_vol},
    min_containers=0,
    scaledown_window=30,
    max_containers=4,
    retries=0,
    timeout=1800,
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class H3VideoWorker:
    """ComfyUI fallback worker."""

    @modal.enter()
    def start(self):
        self.comfy = _boot_comfy_server()

    @modal.exit()
    def stop(self):
        if getattr(self, "comfy", None):
            self.comfy.terminate()

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def run_clip(self, payload: dict):
        proc = subprocess.run(
            ["node", "/opt/creativerush/workers/serverless/run-job.mjs"],
            input=json.dumps(payload),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=600,
            cwd="/opt/creativerush",
        )
        if proc.returncode != 0:
            return {"error": "H3_JOB_FAILED"}
        return json.loads(proc.stdout)


@app.cls(
    gpu="L4",             # Dedicated L4 (~$0.80/hr) + tiny ~4 GB GPU Snapshot for instant ~4s cold TTS start!
    image=qwen_tts_image,
    volumes={"/models": models_vol},
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
    min_containers=0,
    scaledown_window=5,
    max_containers=8,
    retries=0,
    timeout=240,
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class Qwen3TTSWorker:
    """LATAM Voice Library + 10s Zero-Shot Voice Cloning (Qwen3-TTS, Apache 2.0)."""

    @modal.enter(snap=True)
    def start(self):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from qwen3_tts_worker import Qwen3TTSRunner
        t0 = time.perf_counter()
        local_tts = Path("/models/qwen3-tts-1.7b")
        env_tts = os.environ.get("QWEN3_TTS_MODEL_ID", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
        resolved_tts = str(local_tts) if (local_tts / "config.json").exists() and env_tts == "Qwen/Qwen3-TTS-12Hz-1.7B-Base" else env_tts
        self.runner = Qwen3TTSRunner(
            model_id=resolved_tts,
            voices_dir=os.environ.get("LATAM_VOICES_DIR", "/models/voices/latam"),
        )
        self.runner.start()
        self.load_seconds = round(time.perf_counter() - t0, 2)
        self.boot_ts = round(time.time(), 2)
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.synchronize()
                torch.cuda.empty_cache()
                self.gpu_name = torch.cuda.get_device_name(0)
                self.vram_alloc_gb = round(torch.cuda.memory_allocated() / 1e9, 2)
        except Exception:
            self.gpu_name = None
            self.vram_alloc_gb = None

    @modal.method()
    def snapshot_status(self):
        return {
            "ok": True,
            "worker": "Qwen3TTSWorker",
            "gpu_name": getattr(self, "gpu_name", None),
            "load_seconds": getattr(self, "load_seconds", None),
            "vram_alloc_gb": getattr(self, "vram_alloc_gb", None),
            "boot_ts": getattr(self, "boot_ts", None),
            "now_ts": round(time.time(), 2),
        }

    @modal.exit()
    def stop(self):
        if getattr(self, "runner", None):
            self.runner.close()

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def synthesize(self, payload: dict):
        try:
            return self.runner.synthesize(payload)
        except ValueError as err:
            return {"ok": False, "error": str(err)}
        except Exception as err:
            return {"ok": False, "error": f"QWEN3_TTS_FAILED: {type(err).__name__}"}

    @modal.method()
    def synthesize_rpc(self, payload: dict):
        return self.runner.synthesize(payload)


@app.cls(
    gpu=["L40S", "A100-40GB", "A10G"],  # Fast image GPU fallback (~$0.04 MXN/image), scales to $0.00/hr idle
    cpu=4.0,
    memory=(49152, 65536),
    image=qwen_img_image,
    volumes={"/models": models_vol},
    min_containers=0,
    scaledown_window=5,
    max_containers=8,
    retries=0,
    timeout=240,
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class QwenImageWorker:
    """Fast keyframe generator using Qwen-Image-2.1 from /models/Qwen-Image-2.1."""

    @modal.enter()
    def start(self):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from qwen_image_modal_worker import QwenImageRunner
        self.runner = QwenImageRunner(
            model_dir=os.environ.get("QWEN_IMAGE_MODEL_DIR", "/models/Qwen-Image-2.1"),
        )
        self.runner.start()

    @modal.exit()
    def stop(self):
        if getattr(self, "runner", None):
            self.runner.close()

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def generate(self, payload: dict):
        try:
            return self.runner.generate(payload)
        except ValueError as err:
            return {"ok": False, "error": str(err)}
        except Exception as err:
            return {"ok": False, "error": f"QWEN_IMAGE_FAILED: {type(err).__name__}"}

    @modal.method()
    def generate_rpc(self, payload: dict):
        return self.runner.generate(payload)


@app.cls(
    gpu="H100",           # MiniMax-H3-Image 6-step (68.99 GB VRAM via FP8 TE + bit-exact AdaLN cache + BF16 DiT; direct NVMe boot beats 69GB GPU snapshot!)
    cpu=4.0,
    memory=(32768, 65536),
    image=lightx2v_image,
    volumes={"/models": models_vol},
    min_containers=0,
    scaledown_window=5,   # Previews run in 1 batch call; scale to $0.00/hr fast after 5s idle
    max_containers=4,
    retries=0,
    timeout=300,
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class H3ImageWorker:
    """Photorealistic human faces, UGC & multi-reference i2i via MiniMax-H3-Image (6 steps)."""

    @modal.enter()
    def start(self):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from h3_image_worker import H3ImageRunner
        self.runner = H3ImageRunner(
            model_dir=os.environ.get("MINIMAX_H3_IMAGE_DIR", "/models/MiniMax-H3-Image"),
            lightx2v_dir="/opt/LightX2V",
            adaln_cache_dir=os.environ.get("MINIMAX_H3_IMAGE_ADALN_DIR", "/models/adaln_cache_img"),
        )
        self.runner.start()

    @modal.exit()
    def stop(self):
        if getattr(self, "runner", None):
            self.runner.close()

    @modal.method()
    def snapshot_status(self):
        return {
            "ok": True,
            "worker": "H3ImageWorker",
            "gpu_name": getattr(self.runner, "gpu_name", None),
            "quant": getattr(self.runner, "quant_label", None),
            "load_seconds": getattr(self.runner, "load_seconds", None),
            "vram_alloc_gb": getattr(self.runner, "vram_alloc_gb", None),
            "vram_reserved_gb": getattr(self.runner, "vram_reserved_gb", None),
            "boot_ts": getattr(self.runner, "boot_ts", None),
            "now_ts": round(time.time(), 2),
        }

    @modal.method()
    def generate_rpc(self, payload: dict):
        return self.runner.generate(payload)

    @modal.method()
    def generate_batch_rpc(self, items: list[dict]):
        return self.runner.generate_batch(items)


@app.cls(
    gpu="H100",           # Ideogram 4.6 Dev BF16 (~32.6 GB VRAM, 17.6s NVMe load with local_files_only=True — faster than 30.8s 32GB GPU snapshot!)
    cpu=4.0,
    memory=(32768, 98304),
    image=ideogram46_image,
    volumes={"/models": models_vol},
    min_containers=0,
    scaledown_window=5,
    max_containers=4,
    retries=0,
    timeout=300,
    secrets=[modal.Secret.from_name("creativerush-worker-secrets")],
)
class Ideogram46Worker:
    """Primary Web-UI still generator & zero-drift snapback editor (Ideogram 4.6 Dev BF16).

    Internal RPC-only (no public third-party API endpoint), compliant with Ideogram 4.6
    Small Business Commercial Use (<$1M USD annual revenue, Sec. 1(i) & 2(b)).
    """

    @modal.enter()
    def start(self):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from ideogram46_worker import Ideogram46Runner
        self.runner = Ideogram46Runner(
            model_dir=os.environ.get("IDEOGRAM46_MODEL_DIR", "/models/ideogram-4.6-dev"),
        )
        self.runner.start()

    @modal.exit()
    def stop(self):
        if getattr(self, "runner", None):
            self.runner.close()

    @modal.method()
    def snapshot_status(self):
        return {
            "ok": True,
            "worker": "Ideogram46Worker",
            "gpu_name": getattr(self.runner, "gpu_name", None),
            "load_seconds": getattr(self.runner, "load_seconds", None),
            "vram_alloc_gb": getattr(self.runner, "vram_alloc_gb", None),
            "boot_ts": getattr(self.runner, "boot_ts", None),
            "now_ts": round(time.time(), 2),
        }

    @modal.method()
    def generate_rpc(self, payload: dict):
        return self.runner.generate(payload)

    @modal.method()
    def generate_batch_rpc(self, items: list[dict]):
        return self.runner.generate_batch(items)

    @modal.method()
    def edit_still_rpc(self, payload: dict):
        return self.runner.edit_still(payload)

    @modal.method()
    def calibrate_spectral_tracing(self, payload: dict):
        """Offline Spectral Tracing calibration for Ideogram 4.6 Dev on pruebas-e2e-2."""
        return self.runner.calibrate_spectral_tracing(payload)


@app.cls(
    cpu=4.0,
    memory=4096,
    image=orchestrator_image,
    min_containers=0,
    scaledown_window=65,  # Stay warm across consecutive previews & QC regens, $0.00/hr idle after 65s
    max_containers=10,
    retries=0,
    timeout=1800,         # Up to 30 min for full zero-click autopilot gift movies (Phase 1 + Phase 2)
    secrets=[
        modal.Secret.from_name("creativerush-worker-secrets"),
        modal.Secret.from_name("creativerush-supabase-secrets"),
    ],
)
class AdPipelineWorker:
    """Serverless CPU orchestrator + FFmpeg assembler ($0.00/hr idle, replaces $25/mo Render server)."""

    @modal.method()
    def run_preview_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from ad_orchestrator import run_prepare_preview
        tts_cls = Qwen3TTSWorker()
        ideogram_cls = Ideogram46Worker()
        h3_img_cls = H3ImageWorker()
        qwen_img_cls = QwenImageWorker()
        return run_prepare_preview(
            payload,
            tts_fn=lambda req: tts_cls.synthesize_rpc.remote(req),
            qwen_image_fn=lambda req: qwen_img_cls.generate_rpc.remote(req),
            h3_image_fn=lambda req: h3_img_cls.generate_rpc.remote(req),
            h3_image_batch_fn=lambda items: h3_img_cls.generate_batch_rpc.remote(items),
            ideogram_image_fn=lambda req: ideogram_cls.generate_rpc.remote(req),
            ideogram_image_batch_fn=lambda items: ideogram_cls.generate_batch_rpc.remote(items),
        )

    @modal.method()
    def run_edit_still_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from ad_orchestrator import run_edit_still
        ideogram_cls = Ideogram46Worker()
        h3_img_cls = H3ImageWorker()
        return run_edit_still(
            payload,
            ideogram_edit_fn=lambda req: ideogram_cls.edit_still_rpc.remote(req),
            h3_image_fn=lambda req: h3_img_cls.generate_rpc.remote(req),
        )

    @modal.method()
    def run_render_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from ad_orchestrator import run_render_final
        h3_cls = H3LightX2VWorker()
        tts_cls = Qwen3TTSWorker()
        ideogram_cls = Ideogram46Worker()
        h3_img_cls = H3ImageWorker()
        return run_render_final(
            payload,
            h3_modal_fn=lambda req: h3_cls.smoke_clip.remote(req),
            h3_batch_spawn_fn=lambda jobs: h3_cls.run_batch_clips.spawn(jobs),
            tts_fn=lambda req: tts_cls.synthesize_rpc.remote(req),
            h3_image_batch_fn=lambda items: h3_img_cls.generate_batch_rpc.remote(items),
            ideogram_image_batch_fn=lambda items: ideogram_cls.generate_batch_rpc.remote(items),
        )

    @modal.method()
    def run_gift_autopilot_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from gift_orchestrator import run_gift_autopilot
        tts_cls = Qwen3TTSWorker()
        h3_img_cls = H3ImageWorker()
        h3_cls = H3LightX2VWorker()
        return run_gift_autopilot(
            payload,
            tts_fn=lambda req: tts_cls.synthesize_rpc.remote(req),
            h3_image_fn=lambda req: h3_img_cls.generate_rpc.remote(req),
            h3_image_batch_fn=lambda items: h3_img_cls.generate_batch_rpc.remote(items),
            h3_batch_spawn_fn=lambda jobs: h3_cls.run_batch_clips.spawn(jobs),
            h3_modal_fn=lambda req: h3_cls.smoke_clip.remote(req),
        )

    @modal.method()
    def run_gift_draft_preview_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from gift_orchestrator import run_gift_draft_preview
        return run_gift_draft_preview(payload)

    @modal.method()
    def smoke_webapi_poster(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from PIL import Image
        import io
        from gift_gemini_webapi import generate_image
        res = generate_image(
            str(payload.get("prompt") or "Full-bleed 3:4 Pixar Turning Red 3D scene of a warm couple smiling under golden lights, no text."),
            aspect_ratio="3:4",
            reference_images_b64=payload.get("references") or None,
        )
        with Image.open(io.BytesIO(res["image_bytes"])) as im:
            dims = im.size
        return {"ok": True, "model": res["model"], "bytes": len(res["image_bytes"]), "dims": dims}

    @modal.method()
    def run_gift_preview_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from gift_orchestrator import run_gift_prepare_preview
        tts_cls = Qwen3TTSWorker()
        h3_img_cls = H3ImageWorker()
        return run_gift_prepare_preview(
            payload,
            tts_fn=lambda req: tts_cls.synthesize_rpc.remote(req),
            h3_image_fn=lambda req: h3_img_cls.generate_rpc.remote(req),
            h3_image_batch_fn=lambda items: h3_img_cls.generate_batch_rpc.remote(items),
        )

    @modal.method()
    def run_gift_regen_still_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from gift_orchestrator import run_gift_regen_still
        h3_img_cls = H3ImageWorker()
        return run_gift_regen_still(
            payload,
            h3_image_fn=lambda req: h3_img_cls.generate_rpc.remote(req),
        )

    @modal.method()
    def run_gift_render_async(self, payload: dict):
        sys.path.insert(0, "/opt/creativerush/workers/serverless")
        from gift_orchestrator import run_gift_render_movie
        h3_cls = H3LightX2VWorker()
        tts_cls = Qwen3TTSWorker()
        return run_gift_render_movie(
            payload,
            h3_batch_spawn_fn=lambda jobs: h3_cls.run_batch_clips.spawn(jobs),
            h3_modal_fn=lambda req: h3_cls.smoke_clip.remote(req),
            tts_fn=lambda req: tts_cls.synthesize_rpc.remote(req),
        )

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def dispatch(self, payload: dict):
        """Non-blocking dispatcher called by Cloudflare Pages — spawns background Modal job and returns 202 immediately."""
        action = str((payload or {}).get("action") or "").strip()
        if action == "prepare_preview":
            call = self.run_preview_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "edit_still":
            call = self.run_edit_still_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "render_final":
            call = self.run_render_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "gift_autopilot":
            call = self.run_gift_autopilot_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "gift_draft_preview":
            call = self.run_gift_draft_preview_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "gift_prepare_preview":
            call = self.run_gift_preview_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "gift_regen_still":
            call = self.run_gift_regen_still_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        if action == "gift_render_movie":
            call = self.run_gift_render_async.spawn(payload)
            return {"ok": True, "queued": True, "action": action, "callId": call.object_id}
        return {"ok": False, "error": "ORCHESTRATOR_INVALID_ACTION"}
