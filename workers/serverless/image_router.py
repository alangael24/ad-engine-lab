#!/usr/bin/env python3
"""CreativeRush Smart Image Router (Empirical 15-Scenario Benchmark Policy).

Drop-in Python routing & execution module for `ad_orchestrator.py` and serverless workers.

Proven routing table (MiniMax-H3-Image on Modal H200 vs Nano Banana Gemini):
  1. ugc_face              -> modal_h3_image (1K) -> nano_banana (1K) -> modal_qwen_image
  2. broll_lifestyle       -> modal_h3_image (1K) -> nano_banana (1K) -> modal_qwen_image
  3. character_consistency -> modal_h3_image (1K i2i) EXCLUSIVE (NEVER route to Nano Banana!)
  4. biocgi_3d             -> modal_h3_image (1K) -> nano_banana (1K)
  5. stylized_3d_character -> nano_banana (1K) -> modal_h3_image (1K) -> modal_qwen_image
  6. product_minimal       -> modal_h3_image (2K + OCR) -> nano_banana (2K + OCR)
  7. product_dense         -> nano_banana (2K + OCR, 3.1 -> 2.5 cascade) -> modal_h3_image (2K + OCR)
  8. before_after_es       -> modal_h3_image (2K) -> nano_banana (1K)
  9. ui_mockup_es          -> nano_banana (1K) -> modal_h3_image (2K)

Cold Single-Image Optimization:
  If batch_size <= 2 AND container_warm is False AND category != "character_consistency"
  AND not broll_pain_sensitive AND gemini_api_key is available:
    Prefer nano_banana (gemini-2.5-flash-image 1K, $0.78 MXN, 3s, 0 cold start)
    over waking a cold H200 ($1.76 MXN, 55s).
"""
from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

SCENE_CATEGORIES: tuple[str, ...] = (
    "ugc_face",
    "broll_lifestyle",
    "character_consistency",
    "biocgi_3d",
    "stylized_3d_character",
    "product_minimal",
    "product_dense",
    "before_after_es",
    "ui_mockup_es",
)

SCENE_CATEGORY_SET: frozenset[str] = frozenset(SCENE_CATEGORIES)
LABEL_DENSITIES: tuple[str, ...] = ("none", "minimal", "dense")
LABEL_DENSITY_SET: frozenset[str] = frozenset(LABEL_DENSITIES)
STYLIZED_3D_MODULES: frozenset[str] = frozenset({"pixar_3d", "claymation", "lego_3d", "skeleton_3d", "zack_d_3d", "crochet_3d"})
# Empirically A/B-verified 9.5-10/10 on MiniMax-H3-Image H100 ($0.04 MXN/img vs $1.10 Nano Banana):
H3_VERIFIED_3D_MODULES: frozenset[str] = frozenset({"pixar_3d", "skeleton_3d", "crochet_3d"})

NANO_BANANA_2K_MODEL = "gemini-3.1-flash-image-preview"
NANO_BANANA_1K_MODEL = "gemini-2.5-flash-image"
DEFAULT_NANO_BANANA_MODEL = NANO_BANANA_2K_MODEL
NANO_BANANA_CASCADE_MODELS: tuple[str, ...] = (
    NANO_BANANA_2K_MODEL,
    NANO_BANANA_1K_MODEL,
)
DEFAULT_GEMINI_VISION_MODEL = "gemini-4-neon"

_PAIN_SENSITIVE_RE = re.compile(
    r"\b(pain|stress|stressed|fatigue|fatigued|exhausted|burnout|headache|migraine|anxiety|anxious|"
    r"insomnia|depress|crying|frustrat|overwhelm|aching|sore|suffering|"
    r"estr[eé]s|estresad|cansancio|agotad|dolor|ansiedad|insomnio|frustraci[oó]n|migra[nñ]a|fatiga|triste|llorando)\b",
    re.IGNORECASE,
)

_DENSE_PRODUCT_RE = re.compile(
    r"\b(supplement|suplemento|cosmetic|cosm[eé]tico|skincare|serum|s[eé]rum|pharma|farmac|"
    r"vitamin|vitamina|capsule|c[aá]psula|tablet|nutrition|nutrici[oó]n|ingredient|ingrediente|"
    r"shampoo|cream|crema|lotion|loci[oó]n|bottle|frasco|dense|micro[- ]?text|supplement facts|"
    r"high[- ]?detail|unknown packaging)\b",
    re.IGNORECASE,
)

_NO_LABEL_PRODUCT_RE = re.compile(
    r"\b(apparel|clothing|ropa|shirt|camisa|playera|hoodie|sudadera|dress|vestido|jacket|chamarra|"
    r"furniture|mueble|chair|silla|sofa|table|mesa|shoe|zapato|tenis|sneaker|plain object|no label|sin etiqueta)\b",
    re.IGNORECASE,
)

_COST_TABLE_MXN: dict[str, dict[str, dict[str, float]]] = {
    "modal_h3_image": {
        "1K": {"unit_cost_mxn": 0.04, "cold_boot_mxn": 1.72, "warm_latency_s": 3.5, "cold_boot_latency_s": 51.5},
        "2K": {"unit_cost_mxn": 0.17, "cold_boot_mxn": 1.72, "warm_latency_s": 6.5, "cold_boot_latency_s": 51.5},
    },
    "nano_banana": {
        "gemini-2.5-flash-image": {"unit_cost_mxn": 0.78, "cold_boot_mxn": 0.0, "warm_latency_s": 3.0, "cold_boot_latency_s": 0.0},
        "gemini-3.1-flash-image-preview:1K": {"unit_cost_mxn": 1.10, "cold_boot_mxn": 0.0, "warm_latency_s": 5.0, "cold_boot_latency_s": 0.0},
        "gemini-3.1-flash-image-preview:2K": {"unit_cost_mxn": 2.04, "cold_boot_mxn": 0.0, "warm_latency_s": 7.5, "cold_boot_latency_s": 0.0},
    },
    "modal_qwen_image": {
        "1K": {"unit_cost_mxn": 0.06, "cold_boot_mxn": 0.65, "warm_latency_s": 6.0, "cold_boot_latency_s": 35.0},
        "2K": {"unit_cost_mxn": 0.14, "cold_boot_mxn": 0.65, "warm_latency_s": 10.0, "cold_boot_latency_s": 35.0},
    },
}


class HttpStatusError(RuntimeError):
    """Raised when an HTTP request returns a non-2xx status code."""

    def __init__(self, status_code: int, message: str = ""):
        self.status_code = int(status_code)
        super().__init__(message or f"http_{self.status_code}")


def _default_http_json(
    url: str,
    *,
    method: str = "POST",
    headers: dict[str, str] | None = None,
    body: Any = None,
    timeout: int = 60,
) -> Any:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    hdrs = {"accept": "application/json", **(headers or {})}
    if data is not None and "content-type" not in {k.lower() for k in hdrs}:
        hdrs["content-type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as err:
        raise HttpStatusError(err.code, f"http_{err.code}") from err


def _strip_data_uri(raw_b64: str, default_mime: str = "image/jpeg") -> tuple[str, str]:
    text = str(raw_b64 or "").strip()
    m = re.match(r"^data:([^;]+);base64,(.+)$", text, flags=re.DOTALL)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return default_mime, text


def _normalize_label_density(raw: Any) -> str | None:
    if raw is None or raw == "":
        return None
    val = str(raw).strip().lower()
    return val if val in LABEL_DENSITY_SET else None


def _dedupe_models(models: list[str] | tuple[str, ...]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for m in models:
        if m and m not in seen:
            seen.add(m)
            out.append(m)
    return out


def format_ocr_prompt_injection(
    ocr_lines: list[str] | tuple[str, ...],
    product_type: str = "",
    label_density: str = "minimal",
) -> str:
    """Build a crisp OCR typography preservation prompt prefix."""
    clean = [str(line).strip() for line in (ocr_lines or []) if str(line).strip()]
    subject = f" {product_type.strip()}" if product_type and product_type.strip() else " product"
    if label_density == "none":
        return f"Preserve the exact{subject} shape, material texture, silhouette, and colors from the reference photo with no invented text."
    if not clean:
        return (
            f"Preserve the exact{subject} packaging, logo, colors, and crisp legible label typography "
            "from the reference photo without hallucinating or misspelling any text."
        )
    quoted = ", ".join(f'"{line}"' for line in clean[:24])
    return (
        f"Preserve the exact{subject} packaging, logo, colors, and render every label text line "
        f"verbatim and razor-sharp: {quoted}."
    )


def inject_ocr_prompt(
    prompt: str,
    *,
    ocr_prompt_injection: str = "",
    prompt_injection: str = "",
    ocr_lines: list[str] | tuple[str, ...] | None = None,
    product_type: str = "",
    label_density: str = "minimal",
) -> str:
    base = str(prompt or "").strip()
    explicit = str(ocr_prompt_injection or prompt_injection or "").strip()
    if explicit:
        return f"{explicit} {base}".strip()
    if ocr_lines:
        prefix = format_ocr_prompt_injection(ocr_lines, product_type=product_type, label_density=label_density)
        return f"{prefix} {base}".strip()
    return base


def _heuristic_product_label_fallback(product_hint: str = "") -> dict[str, Any]:
    hint = str(product_hint or "").strip()
    if _DENSE_PRODUCT_RE.search(hint):
        density = "dense"
        product_type = hint[:80] if hint else "supplement/cosmetic packaging"
    elif _NO_LABEL_PRODUCT_RE.search(hint):
        density = "none"
        product_type = hint[:80] if hint else "plain product"
    else:
        density = "minimal"
        product_type = hint[:80] if hint else "packaged consumer product"

    return {
        "label_density": density,
        "ocr_lines": [],
        "prompt_injection": format_ocr_prompt_injection([], product_type=product_type, label_density=density),
        "product_type": product_type,
        "source": "heuristic_fallback",
    }


def analyze_product_label(
    image_b64: str | None,
    gemini_api_key: str = "",
    *,
    product_hint: str = "",
    mime_type: str = "image/jpeg",
    model: str | None = None,
    timeout: int = 30,
    http_json_fn: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Classify product packaging label density & extract OCR lines via Gemini Flash Vision.

    Returns:
        {
            "label_density": "none" | "minimal" | "dense",
            "ocr_lines": list[str],
            "prompt_injection": str,
            "product_type": str,
            "source": "gemini_vision" | "heuristic_fallback",
        }
    """
    if not gemini_api_key or not image_b64:
        return _heuristic_product_label_fallback(product_hint)

    resolved_mime, clean_b64 = _strip_data_uri(image_b64, default_mime=mime_type)
    if not clean_b64:
        return _heuristic_product_label_fallback(product_hint)

    vision_model = model or os.environ.get("GEMINI_VISION_MODEL", DEFAULT_GEMINI_VISION_MODEL)
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{vision_model}:generateContent"
        f"?key={urllib.parse.quote(gemini_api_key)}"
    )

    instruction = (
        "Analyze the product in this image for commercial ad image-generation routing.\n"
        "Classify `label_density` using these exact rules:\n"
        '- "none": apparel, furniture, plain objects without readable printed label text.\n'
        '- "minimal": <= 5 short readable text lines, clean large brand wordmark (e.g. "SONA", "CAFÉ SIERRA · OAXACA · ALTURA · 250g").\n'
        '- "dense": > 5 text lines, supplement facts, tiny 4pt bullet lists, cylindrical curved micro-text, skincare/cosmetic ingredient blocks.\n'
        "Extract every readable front-facing text line verbatim in `ocr_lines`.\n"
        "Provide a concise `product_type` (e.g. 'coffee bag', 'supplement bottle', 'ceramic mug', 'cotton hoodie').\n"
        "Provide `prompt_injection`: a single concise English sentence instructing an image generator to preserve the exact packaging, logo, colors, and verbatim label lines."
    )
    if product_hint:
        instruction += f"\nOptional user product hint: {product_hint[:160]}"

    body = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"inlineData": {"mimeType": resolved_mime, "data": clean_b64}},
                    {"text": instruction},
                ],
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "label_density": {"type": "STRING", "enum": ["none", "minimal", "dense"]},
                    "ocr_lines": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "prompt_injection": {"type": "STRING"},
                    "product_type": {"type": "STRING"},
                },
                "required": ["label_density", "ocr_lines", "prompt_injection", "product_type"],
            },
        },
    }

    caller = http_json_fn or _default_http_json
    try:
        res = caller(url, method="POST", body=body, timeout=timeout)
        text = ""
        for cand in res.get("candidates") or []:
            for part in (cand.get("content") or {}).get("parts") or []:
                if part.get("text"):
                    text = str(part["text"]).strip()
                    break
            if text:
                break
        if not text:
            return _heuristic_product_label_fallback(product_hint)

        parsed = json.loads(text)
        ocr_lines = [str(x).strip() for x in (parsed.get("ocr_lines") or []) if str(x).strip()]
        density = _normalize_label_density(parsed.get("label_density"))
        if density is None:
            if len(ocr_lines) == 0:
                density = "none"
            elif len(ocr_lines) <= 5:
                density = "minimal"
            else:
                density = "dense"
        elif len(ocr_lines) > 5 and density != "dense":
            # Enforce empirical >5 lines rule
            density = "dense"

        product_type = str(parsed.get("product_type") or product_hint or "product").strip()[:120]
        prompt_injection = str(parsed.get("prompt_injection") or "").strip()
        if not prompt_injection:
            prompt_injection = format_ocr_prompt_injection(ocr_lines, product_type=product_type, label_density=density)

        return {
            "label_density": density,
            "ocr_lines": ocr_lines,
            "prompt_injection": prompt_injection,
            "product_type": product_type,
            "source": "gemini_vision",
        }
    except Exception:
        return _heuristic_product_label_fallback(product_hint)


def is_pain_sensitive_broll(
    prompt: str = "",
    scene_role: str = "",
    broll_pain_sensitive: bool = False,
) -> bool:
    if broll_pain_sensitive:
        return True
    role = str(scene_role or "").lower()
    if any(tok in role for tok in ("pain", "stress", "fatigue", "problem", "emotional", "frustrat")):
        return True
    return bool(_PAIN_SENSITIVE_RE.search(str(prompt or "")))


def classify_scene_category(
    *,
    category: str | None = None,
    style_module: str = "ugc_realista",
    is_product: bool = False,
    scene_role: str = "story",
    label_density: str | None = None,
    has_face_reference: bool = False,
    broll_pain_sensitive: bool = False,
    prompt: str = "",
    product_type: str = "",
) -> tuple[str, str | None, bool]:
    """Classify a scene into one of the 9 canonical benchmark categories.

    Returns (category, resolved_label_density, is_broll_pain_sensitive).
    """
    raw_cat = str(category or "").strip().lower()
    style = str(style_module or "ugc_realista").strip().lower()
    role = str(scene_role or "story").strip().lower()
    density = _normalize_label_density(label_density)
    pain_sensitive = is_pain_sensitive_broll(
        prompt=prompt,
        scene_role=role,
        broll_pain_sensitive=bool(broll_pain_sensitive or raw_cat == "broll_pain_sensitive"),
    )

    if raw_cat == "broll_pain_sensitive":
        return "broll_lifestyle", density, True

    if raw_cat in SCENE_CATEGORY_SET:
        if raw_cat == "product_dense" and density is None:
            density = "dense"
        elif raw_cat == "product_minimal" and density is None:
            density = "minimal"
        return raw_cat, density, pain_sensitive

    # 1. Human face identity preservation (i2i) — EXCLUSIVE to modal_h3_image
    if has_face_reference or any(
        tok in role for tok in ("character_consistency", "face_lock", "identity", "avatar_i2i", "creator_i2i")
    ):
        return "character_consistency", density, False

    # 2. Product scenes (hero or in-hand) split by label_density
    product_critical = (
        bool(is_product)
        or style == "producto_pro"
        or any(tok in role for tok in ("product", "hero", "label", "packaging", "unboxing"))
    )
    if product_critical:
        if density is None:
            hint = f"{role} {product_type} {prompt}".strip()
            if "minimal" in role or "clean" in role or "none" in role:
                density = "none" if "none" in role else "minimal"
            elif "dense" in role or "label" in role or _DENSE_PRODUCT_RE.search(hint):
                density = "dense"
            elif _NO_LABEL_PRODUCT_RE.search(hint):
                density = "none"
            else:
                density = "dense"
        return ("product_dense" if density == "dense" else "product_minimal"), density, False

    # 3. Before / After split comparison with Spanish badges
    if style in ("before_after", "before_after_es") or any(
        tok in role for tok in ("before_after", "antes_despues", "comparison", "split_compare")
    ):
        return "before_after_es", None, False

    # 4. Smartphone / App / Dashboard UI mockup
    if style in ("ui_mockup", "ui_mockup_es") or any(
        tok in role for tok in ("ui_mockup", "mockup", "dashboard", "app_ui", "screen_ui")
    ):
        return "ui_mockup_es", None, False

    # 5. Bio-CGI 3D medical/scientific macro (skeleton_3d narrative character belongs to stylized_3d_character)
    if style in ("biocgi_3d", "bio_cgi", "medical_3d") or any(
        tok in role for tok in ("biocgi", "bio_cgi", "medical", "scientific", "macro_3d")
    ):
        return "biocgi_3d", None, False

    # 6. Stylized 3D narrative characters (Pixar, Claymation, LEGO, Skeleton)
    if style in STYLIZED_3D_MODULES or any(
        tok in role for tok in ("stylized_3d", "pixar", "claymation", "lego", "skeleton")
    ):
        return "stylized_3d_character", None, False

    # 7. Emotional / pain-point / cinematic B-roll
    if pain_sensitive or any(tok in role for tok in ("broll", "b_roll", "lifestyle", "cinematic")):
        return "broll_lifestyle", None, pain_sensitive

    # 8. Default: photorealistic UGC human face / selfie
    return "ugc_face", None, False


def _build_standard_steps(
    category: str,
    *,
    label_density: str | None = None,
    has_reference: bool = False,
    style_module: str = "",
) -> list[dict[str, Any]]:
    task = "i2i" if has_reference else "t2i"
    style_key = str(style_module or "").strip().lower()
    if category == "ugc_face":
        return [
            {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
            {"provider": "modal_qwen_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "t2i"},
        ]
    if category == "broll_lifestyle":
        return [
            {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
            {"provider": "modal_qwen_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "t2i"},
        ]
    if category == "character_consistency":
        # EXCLUSIVE: Google rejected 4/4 uploaded human-face i2i attempts
        return [
            {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "i2i"},
        ]
    if category == "biocgi_3d":
        return [
            {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
        ]
    if category == "stylized_3d_character":
        if style_key in H3_VERIFIED_3D_MODULES:
            return [
                {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
                {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
                {"provider": "modal_qwen_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "t2i"},
            ]
        return [
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
            {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
            {"provider": "modal_qwen_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "t2i"},
        ]
    if category == "product_minimal":
        use_ocr = label_density != "none"
        return [
            {"provider": "modal_h3_image", "resolution": "2K", "high_res": True, "use_ocr": use_ocr, "task": task},
            {"provider": "nano_banana", "resolution": "2K", "high_res": True, "use_ocr": use_ocr, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
        ]
    if category == "product_dense":
        return [
            {"provider": "nano_banana", "resolution": "2K", "high_res": True, "use_ocr": True, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
            {"provider": "modal_h3_image", "resolution": "2K", "high_res": True, "use_ocr": True, "task": task},
        ]
    if category == "before_after_es":
        return [
            {"provider": "modal_h3_image", "resolution": "2K", "high_res": True, "use_ocr": False, "task": task},
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
        ]
    if category == "ui_mockup_es":
        return [
            {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
            {"provider": "modal_h3_image", "resolution": "2K", "high_res": True, "use_ocr": False, "task": task},
        ]
    return [
        {"provider": "modal_h3_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task},
        {"provider": "nano_banana", "resolution": "1K", "high_res": False, "use_ocr": False, "task": task, "models": list(NANO_BANANA_CASCADE_MODELS)},
        {"provider": "modal_qwen_image", "resolution": "1K", "high_res": False, "use_ocr": False, "task": "t2i"},
    ]


def estimate_image_cost_mxn(
    *,
    provider: str = "modal_h3_image",
    resolution: str = "1K",
    model: str | None = None,
    batch_size: int = 1,
    container_warm: bool = True,
) -> dict[str, Any]:
    n = max(1, int(batch_size or 1))
    res = "2K" if str(resolution).upper() == "2K" else "1K"

    if provider in ("nano_banana", "nano_banana_2"):
        resolved_model = model or (NANO_BANANA_2K_MODEL if res == "2K" else NANO_BANANA_1K_MODEL)
        if "2.5" in resolved_model:
            entry = _COST_TABLE_MXN["nano_banana"]["gemini-2.5-flash-image"]
        else:
            entry = _COST_TABLE_MXN["nano_banana"][f"gemini-3.1-flash-image-preview:{res}"]
        canonical_provider = "nano_banana"
    elif provider == "modal_qwen_image":
        resolved_model = model or "qwen-image-2.1"
        entry = _COST_TABLE_MXN["modal_qwen_image"][res]
        canonical_provider = "modal_qwen_image"
    else:
        resolved_model = model or "minimax-h3-image-6step"
        entry = _COST_TABLE_MXN["modal_h3_image"][res]
        canonical_provider = "modal_h3_image"

    cold_start_mxn = 0.0 if container_warm else round(entry["cold_boot_mxn"] / n, 4)
    total_per_image_mxn = round(entry["unit_cost_mxn"] + cold_start_mxn, 4)
    batch_total_mxn = round(total_per_image_mxn * n, 4)
    estimated_latency_s = round(entry["warm_latency_s"] + (0.0 if container_warm else entry["cold_boot_latency_s"]), 1)

    return {
        "provider": canonical_provider,
        "resolution": res,
        "model": resolved_model,
        "unit_cost_mxn": entry["unit_cost_mxn"],
        "cold_start_mxn": cold_start_mxn,
        "total_per_image_mxn": total_per_image_mxn,
        "batch_total_mxn": batch_total_mxn,
        "estimated_latency_s": estimated_latency_s,
    }


def resolve_image_route(
    *,
    category: str | None = None,
    style_module: str = "ugc_realista",
    is_product: bool = False,
    scene_role: str = "story",
    label_density: str | None = None,
    has_face_reference: bool = False,
    has_product_reference: bool = False,
    broll_pain_sensitive: bool = False,
    prompt: str = "",
    product_type: str = "",
    batch_size: int = 1,
    container_warm: bool = True,
    gemini_api_key: str = "",
    has_gemini_key: bool | None = None,
) -> dict[str, Any]:
    """Resolve optimal image provider chain, resolution, OCR flag, and cost estimate."""
    resolved_category, resolved_density, pain_sensitive = classify_scene_category(
        category=category,
        style_module=style_module,
        is_product=is_product,
        scene_role=scene_role,
        label_density=label_density,
        has_face_reference=has_face_reference,
        broll_pain_sensitive=broll_pain_sensitive,
        prompt=prompt,
        product_type=product_type,
    )

    n_batch = max(1, int(batch_size or 1))
    gemini_available = bool(has_gemini_key) if has_gemini_key is not None else bool(gemini_api_key)
    has_reference = bool(has_face_reference or has_product_reference)

    steps = _build_standard_steps(
        resolved_category,
        label_density=resolved_density,
        has_reference=has_reference,
        style_module=style_module,
    )
    cold_applied = False
    reason = f"standard_{resolved_category}"

    # Cold Single-Image Optimization Rule:
    # Avoid waking a cold H200 ($1.76 MXN, 55s) for 1-2 non-sensitive images when Gemini is available.
    if (
        steps[0]["provider"] == "modal_h3_image"
        and n_batch <= 2
        and container_warm is False
        and resolved_category != "character_consistency"
        and not pain_sensitive
        and gemini_available
    ):
        cold_applied = True
        reason = f"cold_single_image_bypass_h200_{resolved_category}"
        fast_nb_step = {
            "provider": "nano_banana",
            "resolution": "1K",
            "high_res": False,
            "use_ocr": bool(steps[0]["use_ocr"]),
            "task": steps[0]["task"],
            "models": [NANO_BANANA_1K_MODEL],
        }
        fallback_steps = [s for s in steps if s["provider"] != "nano_banana"]
        steps = [fast_nb_step, *fallback_steps]

    primary = steps[0]
    estimated_cost = estimate_image_cost_mxn(
        provider=primary["provider"],
        resolution=primary["resolution"],
        model=(primary.get("models") or [None])[0],
        batch_size=n_batch,
        container_warm=container_warm,
    )

    return {
        "category": resolved_category,
        "label_density": resolved_density,
        "broll_pain_sensitive": pain_sensitive,
        "cold_optimization_applied": cold_applied,
        "chain": [s["provider"] for s in steps],
        "steps": steps,
        "primary": primary,
        "estimated_cost": estimated_cost,
        "reason": reason,
    }


def call_nano_banana(
    prompt: str,
    *,
    gemini_api_key: str,
    aspect_ratio: str = "9:16",
    resolution: str = "1K",
    models: list[str] | tuple[str, ...] | None = None,
    reference_images_b64: list[str] | None = None,
    timeout: int = 60,
    http_json_fn: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Call Gemini Nano Banana with reference inlineData and automatic 503/429 model cascade."""
    if not gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY_MISSING")

    if models:
        cascade = _dedupe_models(list(models))
    else:
        env_model = os.environ.get("NANO_BANANA_MODEL")
        cascade = _dedupe_models([env_model, NANO_BANANA_1K_MODEL] if env_model else list(NANO_BANANA_CASCADE_MODELS))

    parts: list[dict[str, Any]] = []
    for raw_b64 in (reference_images_b64 or []):
        if not raw_b64:
            continue
        mime, data = _strip_data_uri(raw_b64, default_mime="image/jpeg")
        if data:
            parts.append({"inlineData": {"mimeType": mime, "data": data}})
    parts.append({"text": str(prompt).strip()})

    caller = http_json_fn or _default_http_json
    errors: list[str] = []

    for idx, model in enumerate(cascade):
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            f"?key={urllib.parse.quote(gemini_api_key)}"
        )
        image_config: dict[str, Any] = {"aspectRatio": aspect_ratio}
        if "3.1" in model or "nano-banana-3" in model:
            image_config["imageSize"] = "2K" if str(resolution).upper() == "2K" else "1K"

        body = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "responseModalities": ["IMAGE"],
                "imageConfig": image_config,
            },
        }
        try:
            res = caller(url, method="POST", body=body, timeout=timeout)
        except HttpStatusError as err:
            errors.append(f"{model}:http_{err.status_code}")
            if err.status_code in (503, 429) and idx < len(cascade) - 1:
                continue
            raise RuntimeError(";".join(errors)) from err
        except Exception as err:
            errors.append(f"{model}:{err}")
            if idx < len(cascade) - 1:
                continue
            raise RuntimeError(";".join(errors)) from err

        for cand in res.get("candidates") or []:
            for part in (cand.get("content") or {}).get("parts") or []:
                inline = part.get("inlineData") or {}
                b64 = inline.get("data")
                if b64:
                    return {
                        "ok": True,
                        "provider": "nano_banana",
                        "model": model,
                        "resolution": "2K" if str(resolution).upper() == "2K" else "1K",
                        "mime_type": inline.get("mimeType") or "image/png",
                        "image_b64": b64,
                        "image_bytes": base64.b64decode(b64),
                    }

        errors.append(f"{model}:missing_inline_image")
        if idx < len(cascade) - 1:
            continue
        raise RuntimeError(";".join(errors))

    raise RuntimeError(";".join(errors) or "nano_banana_failed")


def generate_image_with_route(
    prompt: str,
    *,
    category: str | None = None,
    style_module: str = "ugc_realista",
    is_product: bool = False,
    scene_role: str = "story",
    label_density: str | None = None,
    label_analysis: dict[str, Any] | None = None,
    ocr_prompt_injection: str = "",
    product_image_b64: str | None = None,
    face_reference_b64: str | None = None,
    reference_images_b64: list[str] | None = None,
    broll_pain_sensitive: bool = False,
    aspect_ratio: str = "9:16",
    seed: int = 42,
    batch_size: int = 1,
    container_warm: bool = True,
    gemini_api_key: str = "",
    h3_image_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    qwen_image_fn: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    http_json_fn: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Execute Smart Image Routing end-to-end with OCR injection and full fallback."""
    analysis = label_analysis or {}
    effective_density = label_density or analysis.get("label_density")
    effective_ocr_injection = ocr_prompt_injection or str(analysis.get("prompt_injection") or "")
    effective_ocr_lines = analysis.get("ocr_lines") or []
    effective_product_type = str(analysis.get("product_type") or "")

    has_face_ref = bool(face_reference_b64)
    has_product_ref = bool(product_image_b64)

    route = resolve_image_route(
        category=category,
        style_module=style_module,
        is_product=is_product,
        scene_role=scene_role,
        label_density=effective_density,
        has_face_reference=has_face_ref,
        has_product_reference=has_product_ref,
        broll_pain_sensitive=broll_pain_sensitive,
        prompt=prompt,
        product_type=effective_product_type,
        batch_size=batch_size,
        container_warm=container_warm,
        gemini_api_key=gemini_api_key,
    )

    all_refs: list[str] = []
    for ref in [face_reference_b64, product_image_b64, *(reference_images_b64 or [])]:
        if ref and ref not in all_refs:
            all_refs.append(ref)

    attempts: list[str] = []
    for step in route["steps"]:
        provider = step["provider"]
        effective_prompt = (
            inject_ocr_prompt(
                prompt,
                ocr_prompt_injection=effective_ocr_injection,
                ocr_lines=effective_ocr_lines,
                product_type=effective_product_type,
                label_density=route["label_density"] or "minimal",
            )
            if step["use_ocr"]
            else prompt
        )

        try:
            if provider == "nano_banana":
                # Hard safety guard: NEVER send uploaded human face i2i to Nano Banana
                if route["category"] == "character_consistency" or has_face_ref:
                    attempts.append("nano_banana:blocked_human_face_i2i")
                    continue
                if not gemini_api_key:
                    attempts.append("nano_banana:skipped_no_key")
                    continue
                nb_refs = [r for r in all_refs if r != face_reference_b64]
                out = call_nano_banana(
                    effective_prompt,
                    gemini_api_key=gemini_api_key,
                    aspect_ratio=aspect_ratio,
                    resolution=step["resolution"],
                    models=step.get("models"),
                    reference_images_b64=nb_refs,
                    http_json_fn=http_json_fn,
                )
                return {
                    **out,
                    "category": route["category"],
                    "label_density": route["label_density"],
                    "cold_optimization_applied": route["cold_optimization_applied"],
                    "route": route,
                    "attempts": attempts,
                }

            if provider == "modal_h3_image":
                if h3_image_fn is None:
                    attempts.append("modal_h3_image:skipped_no_fn")
                    continue
                req: dict[str, Any] = {
                    "prompt": effective_prompt,
                    "aspectRatio": aspect_ratio,
                    "highRes": bool(step["high_res"]),
                    "seed": seed,
                }
                if len(all_refs) == 1:
                    req["referenceImageB64"] = all_refs[0]
                elif len(all_refs) > 1:
                    req["referenceImagesB64"] = all_refs
                res = h3_image_fn(req)
                if res and res.get("ok") and res.get("image_jpeg_b64"):
                    b64 = res["image_jpeg_b64"]
                    return {
                        "ok": True,
                        "provider": "modal_h3_image",
                        "model": res.get("engine") or "minimax_h3_image_6step",
                        "resolution": step["resolution"],
                        "mime_type": "image/jpeg",
                        "image_b64": b64,
                        "image_bytes": base64.b64decode(b64),
                        "category": route["category"],
                        "label_density": route["label_density"],
                        "cold_optimization_applied": route["cold_optimization_applied"],
                        "route": route,
                        "attempts": attempts,
                    }
                attempts.append(f"modal_h3_image:{(res or {}).get('error', 'empty_image')}")

            if provider == "modal_qwen_image":
                if qwen_image_fn is None:
                    attempts.append("modal_qwen_image:skipped_no_fn")
                    continue
                res = qwen_image_fn({
                    "prompt": effective_prompt,
                    "aspectRatio": aspect_ratio,
                    "steps": 14,
                    "seed": seed,
                })
                if res and res.get("ok") and res.get("image_jpeg_b64"):
                    b64 = res["image_jpeg_b64"]
                    return {
                        "ok": True,
                        "provider": "modal_qwen_image",
                        "model": "qwen_image_2.1",
                        "resolution": step["resolution"],
                        "mime_type": "image/jpeg",
                        "image_b64": b64,
                        "image_bytes": base64.b64decode(b64),
                        "category": route["category"],
                        "label_density": route["label_density"],
                        "cold_optimization_applied": route["cold_optimization_applied"],
                        "route": route,
                        "attempts": attempts,
                    }
                attempts.append(f"modal_qwen_image:{(res or {}).get('error', 'empty_image')}")
        except Exception as err:
            attempts.append(f"{provider}:{err}")

    raise RuntimeError(f"IMAGE_ALL_PROVIDERS_FAILED: category={route['category']} attempts={attempts}")
