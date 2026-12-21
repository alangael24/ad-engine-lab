#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["modal==1.7.0", "gemini-webapi", "playwright==1.66.1", "pillow==13.0.0"]
# ///
"""Serverless 24/7 Gemini Web poster generator running directly inside Modal (no Chrome, no Mac).

Cookies are stored in Modal Dict `creativerush-gemini-web-cookies` (never in git) and refreshed
back to Modal Dict after each successful request.

Refresh cookies from your Mac anytime with:
    npm run gift:sync-cookies
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

PROVIDER = "gemini_web"
COOKIE_DICT_NAME = "creativerush-gemini-web-cookies"
COOKIE_DICT_KEY = "cookies_v1"
PROFILE = Path.home() / "Library/Application Support/CreativeRush/Gemini-Regalos"
OVERLOADED_TOKENS = (
    "temporarily overloaded",
    "try again in a moment",
    "try again later",
    "sobrecargado",
    "intenta de nuevo",
)


def _cookie_dict():
    import modal

    return modal.Dict.from_name(COOKIE_DICT_NAME, create_if_missing=True)


def load_stored_cookies() -> list[dict[str, Any]]:
    raw_env = str(os.environ.get("GEMINI_WEB_COOKIES_JSON") or "").strip()
    if raw_env:
        parsed = json.loads(raw_env)
        if isinstance(parsed, list) and parsed:
            return parsed
    d = _cookie_dict()
    raw = d.get(COOKIE_DICT_KEY)
    if not raw:
        raise RuntimeError("GEMINI_WEB_COOKIES_MISSING")
    parsed = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(parsed, list) or not parsed:
        raise RuntimeError("GEMINI_WEB_COOKIES_MISSING")
    return parsed


def save_stored_cookies(cookies_list: list[dict[str, Any]]) -> None:
    if not cookies_list:
        return
    d = _cookie_dict()
    d[COOKIE_DICT_KEY] = json.dumps(cookies_list)


def _merge_refreshed_cookies(base_cookies: list[dict[str, Any]], session_cookies: Any) -> list[dict[str, Any]]:
    """Update rotated tokens (__Secure-1PSIDTS, SIDCC, etc.) from live session back into stored jar."""
    if not session_cookies:
        return base_cookies
    updated: dict[str, str] = {}
    try:
        if hasattr(session_cookies, "items"):
            for k, v in session_cookies.items():
                if k and v:
                    updated[str(k)] = str(v)
        elif hasattr(session_cookies, "jar"):
            for c in session_cookies.jar:
                if getattr(c, "name", None) and getattr(c, "value", None):
                    updated[str(c.name)] = str(c.value)
    except Exception:
        return base_cookies
    if not updated:
        return base_cookies
    seen = set()
    merged: list[dict[str, Any]] = []
    for item in base_cookies:
        c = dict(item)
        name = str(c.get("name") or "")
        dom = str(c.get("domain") or "")
        if name in updated and dom in (".google.com", "gemini.google.com", ".gemini.google.com"):
            c["value"] = updated[name]
            seen.add(name)
        merged.append(c)
    for name in ("__Secure-1PSID", "__Secure-1PSIDTS", "__Secure-1PSIDCC", "SIDCC", "NID"):
        if name in updated and name not in seen:
            merged.append({
                "name": name,
                "value": updated[name],
                "domain": ".google.com",
                "path": "/",
                "secure": name.startswith("__Secure"),
            })
    return merged


def _normalize_jpeg(raw: bytes, ratio: str = "3:4") -> bytes:
    with Image.open(io.BytesIO(raw)) as pil_img:
        if pil_img.format not in {"JPEG", "WEBP", "PNG"} or pil_img.width * pil_img.height > 40_000_000:
            raise RuntimeError("GEMINI_WEB_INVALID_IMAGE")
        img = ImageOps.exif_transpose(pil_img).convert("RGB")
        if min(img.size) < 320:
            raise RuntimeError("GEMINI_WEB_IMAGE_TOO_SMALL")
        rw, rh = map(int, ratio.split(":"))
        target_ratio = rw / rh
        current_ratio = img.width / img.height
        if abs(current_ratio / target_ratio - 1.0) > 0.05:
            if current_ratio > target_ratio:
                out_h = img.height
                out_w = max(320, int(round(out_h * target_ratio)))
            else:
                out_w = img.width
                out_h = max(320, int(round(out_w / target_ratio)))
            img = ImageOps.fit(
                img,
                (out_w, out_h),
                method=Image.Resampling.LANCZOS,
                centering=(0.5, 0.35),
            )
        out = io.BytesIO()
        img.save(out, format="JPEG", quality=94)
        return out.getvalue()


def _prepare_reference_files(td: str, reference_images_b64: list[str]) -> list[str]:
    paths: list[str] = []
    for idx, encoded in enumerate(reference_images_b64[:4], start=1):
        raw = base64.b64decode(encoded.split(",", 1)[-1], validate=True)
        with Image.open(io.BytesIO(raw)) as im:
            clean = ImageOps.exif_transpose(im).convert("RGB")
            clean.thumbnail((1600, 1600))
            p = Path(td) / f"ref-{idx:02d}.jpg"
            clean.save(p, format="JPEG", quality=93)
            paths.append(str(p))
    return paths


async def _download_generated_image(img_url: str, cookies_list: list[dict[str, Any]]) -> bytes:
    from curl_cffi.requests import AsyncSession
    from gemini_webapi.constants import Headers

    base = img_url.split("=s", 1)[0] if "=s" in img_url else img_url
    candidates = [f"{base}=s1536-rj", f"{base}=s1024-rj", img_url]
    async with AsyncSession(impersonate="chrome", allow_redirects=True, timeout=30) as s:
        for c in cookies_list:
            try:
                s.cookies.set(
                    str(c["name"]),
                    str(c["value"]),
                    domain=str(c.get("domain") or ".google.com"),
                    path=str(c.get("path") or "/"),
                    secure=bool(c.get("secure")),
                )
            except Exception:
                continue
        last_status = 0
        for url in candidates:
            r = await s.get(url, headers=Headers.REFERER.value)
            last_status = r.status_code
            ctype = str(r.headers.get("content-type") or "").lower()
            if r.status_code == 200 and ctype.startswith("image/") and len(r.content) > 5000:
                return r.content
        raise RuntimeError(f"GEMINI_WEB_DOWNLOAD_HTTP_{last_status}")


async def _generate_async(
    prompt: str,
    *,
    aspect_ratio: str = "3:4",
    reference_images_b64: list[str] | None = None,
    cookies_list: list[dict[str, Any]] | None = None,
    persist_cookies: bool = True,
) -> dict[str, Any]:
    import gemini_webapi.utils.get_access_token as gat
    from gemini_webapi import GeminiClient

    # Never scan local OS browser keychains inside serverless containers or headless runs.
    gat.load_browser_cookies = lambda **kw: {}

    stored = cookies_list if cookies_list is not None else load_stored_cookies()
    by_name = {
        str(c.get("name") or ""): str(c.get("value") or "")
        for c in stored
        if str(c.get("domain") or "") in (".google.com", "gemini.google.com", ".gemini.google.com")
    }
    psid = by_name.get("__Secure-1PSID", "")
    psidts = by_name.get("__Secure-1PSIDTS", "")
    if not psid:
        raise RuntimeError("GEMINI_WEB_COOKIES_INVALID")

    orient = "vertical portrait" if aspect_ratio in {"3:4", "9:16"} else "horizontal widescreen"
    shape_hint = "taller than wide" if aspect_ratio in {"3:4", "9:16"} else "wider than tall"
    instruction = (
        f"Generate ONE full-bleed {orient} image in {aspect_ratio} aspect ratio "
        f"({shape_hint}, no borders, no white margins, no text). "
        "Return only the generated image.\n\n" + prompt
    )

    client = GeminiClient(psid, psidts)
    for c in stored:
        try:
            client._cookies.set(
                str(c["name"]),
                str(c["value"]),
                domain=str(c.get("domain") or ".google.com"),
                path=str(c.get("path") or "/"),
                secure=bool(c.get("secure")),
            )
        except Exception:
            continue

    try:
        await asyncio.wait_for(
            client.init(timeout=120, watchdog_timeout=120, auto_close=False, auto_refresh=False),
            timeout=30,
        )
        with tempfile.TemporaryDirectory(prefix="gift-webapi-") as td:
            ref_files = _prepare_reference_files(td, reference_images_b64 or [])
            resp = None
            for attempt in range(2):
                resp = await asyncio.wait_for(
                    client.generate_content(instruction, files=ref_files or None),
                    timeout=90,
                )
                if resp and getattr(resp, "images", None):
                    break
                txt_low = str(getattr(resp, "text", "") or "").lower()
                if attempt == 0 and any(tok in txt_low for tok in OVERLOADED_TOKENS):
                    await asyncio.sleep(2.5)
                    continue
                break

        if not resp or not getattr(resp, "images", None):
            txt = str(getattr(resp, "text", "") or "").lower()
            if "limit" in txt or "límite" in txt:
                raise RuntimeError("GEMINI_WEB_LIMIT_REACHED")
            raise RuntimeError("GEMINI_WEB_NO_IMAGE")

        img0 = resp.images[0]
        live_cookies = _merge_refreshed_cookies(stored, getattr(client.client, "cookies", None))
        raw_bytes = await _download_generated_image(img0.url, live_cookies)
        jpeg_bytes = _normalize_jpeg(raw_bytes, ratio=aspect_ratio)

        if persist_cookies:
            try:
                save_stored_cookies(live_cookies)
            except Exception as save_err:
                print(f"[gift-gemini-webapi] cookie refresh save skipped: {save_err}", flush=True)

        return {
            "image_bytes": jpeg_bytes,
            "image_b64": base64.b64encode(jpeg_bytes).decode("ascii"),
            "mime_type": "image/jpeg",
            "model": PROVIDER,
        }
    finally:
        try:
            await client.close()
        except Exception:
            pass


async def _generate_text_async(
    prompt: str,
    *,
    reference_images_b64: list[str] | None = None,
    cookies_list: list[dict[str, Any]] | None = None,
    persist_cookies: bool = True,
) -> dict[str, Any]:
    import gemini_webapi.utils.get_access_token as gat
    from gemini_webapi import GeminiClient

    gat.load_browser_cookies = lambda **kw: {}

    stored = cookies_list if cookies_list is not None else load_stored_cookies()
    by_name = {
        str(c.get("name") or ""): str(c.get("value") or "")
        for c in stored
        if str(c.get("domain") or "") in (".google.com", "gemini.google.com", ".gemini.google.com")
    }
    psid = by_name.get("__Secure-1PSID", "")
    psidts = by_name.get("__Secure-1PSIDTS", "")
    if not psid:
        raise RuntimeError("GEMINI_WEB_COOKIES_INVALID")

    client = GeminiClient(psid, psidts)
    for c in stored:
        try:
            client._cookies.set(
                str(c["name"]),
                str(c["value"]),
                domain=str(c.get("domain") or ".google.com"),
                path=str(c.get("path") or "/"),
                secure=bool(c.get("secure")),
            )
        except Exception:
            continue

    try:
        await asyncio.wait_for(
            client.init(timeout=120, watchdog_timeout=120, auto_close=False, auto_refresh=False),
            timeout=30,
        )
        with tempfile.TemporaryDirectory(prefix="gift-webapi-txt-") as td:
            ref_files = _prepare_reference_files(td, reference_images_b64 or [])
            resp = None
            for attempt in range(2):
                resp = await asyncio.wait_for(
                    client.generate_content(prompt, files=ref_files or None),
                    timeout=90,
                )
                txt = str(getattr(resp, "text", "") or "").strip()
                if txt and not any(tok in txt.lower() for tok in OVERLOADED_TOKENS):
                    break
                if attempt == 0:
                    await asyncio.sleep(2.5)

        txt = str(getattr(resp, "text", "") or "").strip()
        if not txt:
            raise RuntimeError("GEMINI_WEB_NO_TEXT")
        live_cookies = _merge_refreshed_cookies(stored, getattr(client.client, "cookies", None))
        if persist_cookies:
            try:
                save_stored_cookies(live_cookies)
            except Exception as save_err:
                print(f"[gift-gemini-webapi] cookie refresh save skipped: {save_err}", flush=True)
        return {"text": txt, "model": PROVIDER}
    finally:
        try:
            await client.close()
        except Exception:
            pass


def generate_text(
    prompt: str,
    *,
    reference_images_b64: list[str] | None = None,
    cookies_list: list[dict[str, Any]] | None = None,
    persist_cookies: bool = True,
) -> dict[str, Any]:
    """Synchronous text/JSON script generator using Google AI Ultra web cookies in Modal Dict."""
    return asyncio.run(
        _generate_text_async(
            prompt,
            reference_images_b64=reference_images_b64,
            cookies_list=cookies_list,
            persist_cookies=persist_cookies,
        )
    )


def generate_image(
    prompt: str,
    *,
    aspect_ratio: str = "3:4",
    reference_images_b64: list[str] | None = None,
    cookies_list: list[dict[str, Any]] | None = None,
    persist_cookies: bool = True,
) -> dict[str, Any]:
    """Synchronous entry point called by Modal's gift_orchestrator.run_gift_draft_preview."""
    return asyncio.run(
        _generate_async(
            prompt,
            aspect_ratio=aspect_ratio,
            reference_images_b64=reference_images_b64,
            cookies_list=cookies_list,
            persist_cookies=persist_cookies,
        )
    )


def sync_cookies_from_chrome() -> int:
    """Read signed-in Google cookies from local Gemini-Regalos Chrome profile and store in Modal Dict."""
    from playwright.sync_api import sync_playwright

    if not PROFILE.exists():
        raise SystemExit("No existe el perfil Gemini-Regalos. Corre primero: npm run gift:browser -- --login")
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            PROFILE,
            channel="chrome",
            headless=True,
            locale="es-MX",
            ignore_default_args=["--use-mock-keychain", "--password-store=basic"],
        )
        raw = ctx.cookies()
        ctx.close()
    filtered = [
        {
            "name": c["name"],
            "value": c["value"],
            "domain": c["domain"],
            "path": c.get("path", "/"),
            "secure": bool(c.get("secure")),
        }
        for c in raw
        if "google" in str(c.get("domain") or "")
    ]
    names = {c["name"] for c in filtered}
    if "__Secure-1PSID" not in names:
        raise SystemExit("No se encontró sesión activa en Gemini-Regalos. Corre: npm run gift:browser -- --login")
    save_stored_cookies(filtered)
    return len(filtered)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--sync-from-chrome", action="store_true", help="Sube las cookies del perfil Chrome local a Modal Dict")
    modes.add_argument("--smoke", type=Path, metavar="SALIDA.jpg", help="Prueba un póster 3:4 usando las cookies de Modal Dict")
    args = parser.parse_args()
    if args.sync_from_chrome:
        count = sync_cookies_from_chrome()
        print(f"OK: {count} cookies de Google sincronizadas a Modal Dict '{COOKIE_DICT_NAME}'.")
        return
    if args.smoke:
        t0 = time.time()
        res = generate_image(
            "Full-bleed 3:4 Pixar Turning Red 3D movie scene of a happy golden retriever puppy wearing a tiny red scarf in a sunlit park, no text, no borders.",
            aspect_ratio="3:4",
        )
        args.smoke.write_bytes(res["image_bytes"])
        with Image.open(io.BytesIO(res["image_bytes"])) as im:
            print(f"OK: {args.smoke} ({im.size[0]}x{im.size[1]}, {len(res['image_bytes'])} bytes) en {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
