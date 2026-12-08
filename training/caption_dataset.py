#!/usr/bin/env python3
"""CreativeRush AI — Consistent Caption Generator & Playbook Enforcer for MiniMax-H3-Image LoRAs.

Tailored for Qwen3-VL 32B text encoder + MiniMax-H3-Image DiT LoRA training.
Enforces every production playbook invariant from `src/concept-playbooks.js`:

  Trigger words (exact):
    - ugc_latam   -> `cr_ugc_latam`
    - zack_d_3d   -> `cr_zackd_3d`     (BANS "stage"; enforces infinite sky-blue backdrop / cutaway rules)
    - claymation  -> `cr_claymation`   (ENFORCES matte plasticine physicality tail & zero realistic fingernails)
    - crochet_3d  -> `cr_crochet_3d`   (BANS "knitted skin", "studio lighting", "ring light", "HDR")
    - skeleton_3d -> `cr_skeleton_3d`  (ENFORCES anatomical ivory-cream skeleton + cartoon eyes character bible)

Modes:
  --mode structured : Zero-cost deterministic captioning from manifest / filename cues + rich style anchors
  --mode gemini     : Uses GEMINI_API_KEY (gemini-2.5-flash) vision captioning with strict budget cap (--max-usd)
                      followed by deterministic playbook sanitization
  --mode verify     : Audits all `.txt` captions in a dataset folder (trigger presence, length, 0 banned tokens)
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}

CLAYMATION_PHYSICALITY_TAIL = (
    "Everything in frame is hand-sculpted plasticine and permitted real fabric with real cast shadows. "
    "No photographic human skin, no real human hands, no realistic fingernails, no smooth CGI render, "
    "no visible workbench or set boundary."
)

SKELETON_ANCHOR = (
    "full anatomical skeleton with natural adult human proportions, tall and lanky, "
    "smooth ivory-cream bones with realistic bone detail, large expressive cartoon eyes "
    "with white sclera and dark pupils set in the eye sockets, no clothing"
)

STYLE_SPECS: dict[str, dict[str, Any]] = {
    "ugc_latam": {
        "trigger": "cr_ugc_latam",
        "banned_regex": [
            r"\b3d render\b",
            r"\bplastic skin\b",
            r"\bairbrushed\b",
            r"\bwatermark\b",
            r"\bsubtitles?\b",
        ],
        "replacements": [],
        "style_prefix": (
            "cr_ugc_latam, authentic raw vertical smartphone UGC photograph shot handheld on iPhone, "
            "natural imperfect ambient window lighting, realistic human skin texture with subtle pores "
            "and candid everyday expression, genuine Mexican/LATAM home or everyday setting, "
            "subtle natural grain, unpolished real-life framing"
        ),
        "style_suffix": (
            "natural iPhone front or rear camera color science, realistic depth of field, "
            "zero studio polish, zero plastic AI sheen, no text overlays, no watermarks."
        ),
        "gemini_instruction": (
            "Describe this realistic vertical UGC photograph in 2-3 concise English sentences for image LoRA training. "
            "Focus on the subject (age range, appearance, clothing, expression, pose, hand interaction with any object), "
            "exact authentic everyday setting (bathroom, kitchen, bedroom, car, street, barbershop, cafe, office), "
            "imperfect natural lighting direction, and candid iPhone camera framing. "
            "Do NOT mention text, watermarks, or generic buzzwords. Output plain descriptive text only."
        ),
    },
    "zack_d_3d": {
        "trigger": "cr_zackd_3d",
        "banned_regex": [r"\bstage\b"],
        "replacements": [
            (r"\bstage\b", "seamless sky-blue backdrop"),
            (r"\bsplit[- ]screen\b", "single full-frame 9:16 composition"),
        ],
        "style_prefix": (
            "cr_zackd_3d, semi-realistic Blender/Unreal 3D explainer render with realistic human proportions, "
            "tactile skin subsurface scattering, close wide-angle lens, bright high-key lighting"
        ),
        "style_suffix": (
            "seamless radial sky-blue to soft-white backdrop or contextual 3D explainer environment, "
            "zero platform edge, zero ceiling, zero walls, single full-frame 9:16 shot, no text overlays."
        ),
        "gemini_instruction": (
            "Describe this 3D explainer render in 2-3 crisp English sentences for LoRA training. "
            "State whether it is (A) a semi-realistic 3D character in action against a seamless radial sky-blue to soft-white backdrop, "
            "(B) a glossy macro anatomical 3D cross-section cutaway showing internal mechanism/particles, or "
            "(C) a contextual 3D interior/product reveal. Describe pose, facial expression, lighting, and textures accurately. "
            "NEVER use the word 'stage'. Output plain descriptive text only."
        ),
    },
    "claymation": {
        "trigger": "cr_claymation",
        "banned_regex": [
            r"(?<!no )\brealistic fingernails\b",
            r"\bstop[\s-]*motion jitter\b",
        ],
        "replacements": [],
        "style_prefix": (
            "cr_claymation, detailed handcrafted claymation miniature scene, hand-sculpted matte plasticine "
            "characters carrying subtle thumb-worked smoothing and fine tool striations, chunky rounded clay hands "
            "with softly tapered fingertips, real woven fabric clothing with stitched seams, macro lens shallow depth of field, "
            "warm practical miniature lighting"
        ),
        "style_suffix": CLAYMATION_PHYSICALITY_TAIL,
        "gemini_instruction": (
            "Describe this handcrafted claymation miniature scene in 2-3 vivid English sentences for LoRA training. "
            "Focus on the hand-sculpted plasticine character's visible facial mechanics (furrowed clay eyebrows, mouth, eyes), "
            "stitched fabric clothing, chunky clay hands, miniature props, and warm macro lighting. "
            "Describe liquids/glass/steam as clay imitations if present. Output plain descriptive text only."
        ),
    },
    "crochet_3d": {
        "trigger": "cr_crochet_3d",
        "banned_regex": [
            r"\bknitted skin\b",
            r"\bstudio lighting\b",
            r"\bring light\b",
            r"\bHDR\b",
        ],
        "replacements": [
            (r"\bknitted skin\b", "yarn-textured crocheted character"),
            (r"\b(studio lighting|ring light|HDR)\b", "soft natural diorama window light"),
        ],
        "style_prefix": (
            "cr_crochet_3d, stop-motion animation diorama scene, handmade knitted and crocheted miniature world "
            "where every surface, character, prop, and background displays visible yarn stitches and wool loops"
        ),
        "style_suffix": (
            "soft natural motivated diorama window lighting casting gentle shadows across yarn textures, "
            "simple expressive pose, no smooth CGI surfaces, no photographic textures, no text overlays."
        ),
        "gemini_instruction": (
            "Describe this handmade crocheted and knitted miniature diorama in 2-3 English sentences for LoRA training. "
            "Focus on the crocheted character, visible yarn stitch textures on walls/objects, any floating yarn ball orbs, "
            "simple pose, and single natural motivated diorama light source. "
            "NEVER write 'knitted skin', 'studio lighting', 'ring light', or 'HDR'. Output plain descriptive text only."
        ),
    },
    "skeleton_3d": {
        "trigger": "cr_skeleton_3d",
        "banned_regex": [r"\bchibi\b", r"\bhorror\b"],
        "replacements": [],
        "style_prefix": (
            f"cr_skeleton_3d, cinematic 9:16 3D render featuring a {SKELETON_ANCHOR}"
        ),
        "style_suffix": (
            "photorealistic real-world environment and cinematic natural lighting, crisp 3D bone shading, "
            "single full-frame vertical shot, no text overlays."
        ),
        "gemini_instruction": (
            "Describe this 3D animated scene featuring an anatomical ivory-cream skeleton with large expressive cartoon eyes "
            "in 2-3 crisp English sentences for LoRA training. Describe the skeleton's pose, shocked or expressive face, "
            "action, props, real-world environment, and cinematic lighting. Output plain descriptive text only."
        ),
    },
}

# Rich filename-cue -> scene descriptions for zero-cost structured captioning
SCENE_HINTS: list[tuple[str, str]] = [
    ("barber", "young Latino barber smiling naturally inside a real neighborhood barbershop with mirrors and clippers in the background"),
    ("nutritionist", "young Latina nutritionist in casual attire speaking candidly to camera in a sunlit Mexican kitchen or office"),
    ("market", "Latina creator walking through a lively sunlit outdoor local produce market with fresh fruit stalls behind her"),
    ("cafe", "Latino creator sitting casually at a warm neighborhood coffee shop table with natural window light"),
    ("kitchen", "person in a real sunlit home kitchen preparing a drink or healthy daily routine by the counter"),
    ("bathroom", "person standing in a sunlit everyday home bathroom near a ceramic sink and mirror with natural daylight"),
    ("shower", "person standing inside a modern tiled bathroom next to a stainless steel shower head with natural water mist"),
    ("mirror", "young woman filming a candid mirror selfie in a bright home bathroom holding a skincare bottle near her cheek"),
    ("serum", "young Latina woman holding a small dropper serum bottle in a naturally lit home bathroom"),
    ("selfie", "young Latina creator filming a close-up handheld iPhone selfie facing camera with warm natural window light"),
    ("unboxing", "hands opening a cardboard delivery box on a wooden home table in candid natural daylight"),
    ("warehouse", "authentic behind-the-scenes founder filming inside a small local fulfillment room with cardboard shipping boxes"),
    ("hospital", "dramatic candid indoor corridor scene with realistic overhead ambient lighting and human emotion"),
    ("restaurant", "person seated at a busy casual neighborhood restaurant table in warm ambient interior lighting"),
    ("rain_runner", "athletic runner outdoors on a wet urban street under natural overcast rain light"),
    ("coffee_hand", "natural close-up of a real human hand holding an artisanal coffee cup in soft daylight"),
    ("hand", "close-up candid shot of a real human hand holding an everyday wellness product in natural indoor window light"),
    ("lifestyle", "young adult enjoying a relaxed morning routine at home bathed in warm natural window light"),
    ("editorial", "candid natural portrait of a young adult in an airy home living space with soft daylight"),
    ("podcast", "creator speaking naturally into a desk microphone in a cozy home studio setup with warm practical lamps"),
    ("artery", "glossy macro anatomical 3D cross-section cutaway showing microscopic flow, bubbles, and translucent biological walls"),
    ("muscle", "glossy macro anatomical 3D cross-section showing muscle fibers and cellular hydration particles inside"),
    ("skeleton", "expressive anatomical ivory-cream skeleton reacting dynamically inside a photorealistic everyday room"),
    ("zack", "semi-realistic 3D explainer character with expressive face and tactile skin pores set against a seamless radial sky-blue to soft-white backdrop"),
    ("clay", "hand-sculpted matte plasticine character with furrowed sculpted eyebrows and stitched fabric clothing inside a cozy sunlit miniature room"),
    ("crochet", "cute handmade crocheted character with stitched eyes standing inside a fully knitted yarn miniature diorama with floating yarn ball orbs"),
]


def sanitize_caption(text: str, style: str) -> str:
    spec = STYLE_SPECS[style]
    trigger = spec["trigger"]
    cleaned = re.sub(r"\s+", " ", (text or "").strip())

    # Apply deterministic playbook replacements
    for pat, repl in spec["replacements"]:
        cleaned = re.sub(pat, repl, cleaned, flags=re.IGNORECASE)

    # Ensure trigger word is the very first token
    if not cleaned.lower().startswith(trigger.lower()):
        cleaned = f"{trigger}, {cleaned}"

    # Enforce mandatory physicality tail for claymation
    if style == "claymation" and "no realistic fingernails" not in cleaned.lower():
        cleaned = f"{cleaned.rstrip('. ')}. {CLAYMATION_PHYSICALITY_TAIL}"

    # Enforce infinite-world guard for zack_d_3d
    if style == "zack_d_3d" and "zero platform edge" not in cleaned.lower() and "cross-section" not in cleaned.lower():
        cleaned = f"{cleaned.rstrip('. ')}. Zero platform edge, zero ceiling, zero walls."

    # Enforce crochet yarn-stitch invariant
    if style == "crochet_3d" and "yarn stitch" not in cleaned.lower():
        cleaned = (
            f"{cleaned.rstrip('. ')}. Every surface, character, and object displays visible hand-crocheted "
            "yarn stitches and wool loops under soft natural diorama window light."
        )

    # Enforce skeleton bible core tokens
    if style == "skeleton_3d" and "ivory-cream" not in cleaned.lower():
        cleaned = f"{trigger}, {SKELETON_ANCHOR}, {cleaned[len(trigger):].lstrip(', ')}"

    return re.sub(r"\s+", " ", cleaned).strip()


def build_structured_caption(
    img_path: Path,
    style: str,
    manifest_lookup: dict[str, str],
) -> str:
    spec = STYLE_SPECS[style]
    # Check exact stem or normalized stem in optional prompt manifest
    stem = img_path.stem
    custom_desc = manifest_lookup.get(img_path.name) or manifest_lookup.get(stem)
    if not custom_desc:
        # Match by known hints in filename
        low = stem.lower()
        matched_parts = [desc for key, desc in SCENE_HINTS if key in low]
        if matched_parts:
            custom_desc = "; ".join(matched_parts[:2])
        else:
            if style == "ugc_latam":
                custom_desc = (
                    "everyday Mexican/LATAM creator speaking or demonstrating a daily habit indoors "
                    "in candid natural window light with authentic posture and expression"
                )
            elif style == "zack_d_3d":
                custom_desc = (
                    "expressive semi-realistic 3D explainer character demonstrating an everyday physical "
                    "mechanism close to a wide-angle lens against a seamless radial sky-blue to soft-white backdrop"
                )
            elif style == "claymation":
                custom_desc = (
                    "hand-sculpted plasticine character wearing stitched woven clothing with expressive sculpted "
                    "eyebrows inside a warm sunlit miniature home interior"
                )
            elif style == "crochet_3d":
                custom_desc = (
                    "handmade crocheted miniature character with stitched eyes inside a cozy fully knitted room "
                    "diorama with floating yarn ball orbs and warm window light from the side"
                )
            else:
                custom_desc = (
                    "anatomical ivory-cream skeleton with large expressive cartoon eyes reacting inside a "
                    "photorealistic sunlit everyday room"
                )

    raw = f"{spec['style_prefix']}. {custom_desc}. {spec['style_suffix']}"
    return sanitize_caption(raw, style)


def call_gemini_caption(
    img_path: Path,
    style: str,
    api_key: str,
    model: str = "gemini-2.5-flash",
) -> str:
    spec = STYLE_SPECS[style]
    b64 = base64.b64encode(img_path.read_bytes()).decode("ascii")
    mime = "image/png" if img_path.suffix.lower() == ".png" else "image/jpeg"
    body = {
        "contents": [
            {
                "parts": [
                    {"text": spec["gemini_instruction"]},
                    {"inline_data": {"mime_type": mime, "data": b64}},
                ]
            }
        ],
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 220},
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    parts = data["candidates"][0]["content"]["parts"]
    desc = " ".join(p.get("text", "") for p in parts).strip()
    combined = f"{spec['trigger']}, {desc}. {spec['style_suffix']}"
    return sanitize_caption(combined, style)


def verify_dataset_captions(dataset_dir: Path, style: str) -> dict[str, Any]:
    spec = STYLE_SPECS[style]
    trigger = spec["trigger"]
    images = sorted(p for p in dataset_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
    issues: list[dict[str, Any]] = []
    valid = 0

    for img in images:
        txt = img.with_suffix(".txt")
        if not txt.exists():
            issues.append({"file": img.name, "error": "missing_caption_txt"})
            continue
        content = txt.read_text(encoding="utf-8").strip()
        file_errs: list[str] = []
        if not content.lower().startswith(trigger.lower()):
            file_errs.append(f"missing_trigger:{trigger}")
        if len(content) < 60:
            file_errs.append(f"too_short:{len(content)}chars")
        if len(content) > 1200:
            file_errs.append(f"too_long:{len(content)}chars")
        for pat in spec["banned_regex"]:
            if re.search(pat, content, flags=re.IGNORECASE):
                file_errs.append(f"banned_token:{pat}")
        if style == "claymation" and "no realistic fingernails" not in content.lower():
            file_errs.append("missing_claymation_physicality_tail")
        if file_errs:
            issues.append({"file": txt.name, "errors": file_errs})
        else:
            valid += 1

    return {
        "dataset_dir": str(dataset_dir),
        "style": style,
        "trigger": trigger,
        "total_images": len(images),
        "valid_captions": valid,
        "issue_count": len(issues),
        "issues": issues,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="CreativeRush LoRA Caption Generator & Playbook Enforcer")
    ap.add_argument("--dataset-dir", "-d", required=True, help="Directory containing QC-passed training images")
    ap.add_argument("--style", "-s", required=True, choices=sorted(STYLE_SPECS.keys()), help="Target LoRA style")
    ap.add_argument("--mode", choices=["structured", "gemini", "verify"], default="structured")
    ap.add_argument("--manifest", default=None, help="Optional JSON mapping filename/stem -> scene description")
    ap.add_argument("--overwrite", action="store_true", help="Overwrite existing .txt captions")
    ap.add_argument("--max-usd", type=float, default=0.35, help="Hard USD safety cap for --mode gemini (~$0.0005/img)")
    ap.add_argument("--gemini-model", default="gemini-2.5-flash")
    args = ap.parse_args()

    dataset_dir = Path(args.dataset_dir).expanduser().resolve()
    if not dataset_dir.is_dir():
        print(f"[caption] Directory not found: {dataset_dir}", file=sys.stderr)
        sys.exit(1)

    if args.mode == "verify":
        audit = verify_dataset_captions(dataset_dir, args.style)
        print(json.dumps(audit, indent=2, ensure_ascii=False))
        sys.exit(0 if audit["issue_count"] == 0 else 2)

    manifest_lookup: dict[str, str] = {}
    if args.manifest:
        mpath = Path(args.manifest).expanduser().resolve()
        if mpath.exists():
            raw_m = json.loads(mpath.read_text(encoding="utf-8"))
            if isinstance(raw_m, dict):
                manifest_lookup = {str(k): str(v) for k, v in raw_m.items()}

    images = sorted(p for p in dataset_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    est_cost_per_img = 0.0005  # Gemini 2.5 Flash vision ~258 image tokens + ~200 text tokens
    spent_usd = 0.0
    written = 0
    skipped = 0

    if args.mode == "gemini" and not api_key:
        print("[caption] GEMINI_API_KEY not set — falling back to zero-cost --mode structured.", file=sys.stderr)
        args.mode = "structured"

    for img in images:
        txt = img.with_suffix(".txt")
        if txt.exists() and not args.overwrite:
            # Always sanitize existing caption so banned tokens can never slip in
            sanitized = sanitize_caption(txt.read_text(encoding="utf-8"), args.style)
            txt.write_text(sanitized + "\n", encoding="utf-8")
            skipped += 1
            continue

        if args.mode == "gemini" and (spent_usd + est_cost_per_img) <= args.max_usd:
            try:
                cap = call_gemini_caption(img, args.style, api_key, model=args.gemini_model)
                spent_usd += est_cost_per_img
                time.sleep(0.15)
            except (urllib.error.URLError, KeyError, TimeoutError) as err:
                print(f"[caption] Gemini fallback on {img.name}: {err}", file=sys.stderr)
                cap = build_structured_caption(img, args.style, manifest_lookup)
        else:
            cap = build_structured_caption(img, args.style, manifest_lookup)

        txt.write_text(cap + "\n", encoding="utf-8")
        written += 1

    audit = verify_dataset_captions(dataset_dir, args.style)
    print(
        f"[caption] style={args.style} trigger={audit['trigger']} written={written} "
        f"sanitized_existing={skipped} valid={audit['valid_captions']}/{audit['total_images']} "
        f"issues={audit['issue_count']} est_usd=${spent_usd:.4f}"
    )
    if audit["issue_count"] > 0:
        print(json.dumps(audit["issues"], indent=2, ensure_ascii=False), file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
