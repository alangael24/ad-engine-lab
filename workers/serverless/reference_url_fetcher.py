"""Standalone Reference URL Validator & Fetcher for CreativeRush AI Modal workers.

Supported public URL platforms:
- meta_ad_library: facebook.com/ads/library/?id=<AD_ID>
- tiktok: tiktok.com/@.../video/..., vm.tiktok.com/..., vt.tiktok.com/...
- instagram: instagram.com/reel/..., /p/..., /tv/...
- youtube: youtube.com/shorts/..., youtube.com/watch?v=..., youtu.be/...
- direct_video: direct .mp4, .mov, .webm, .m4v URLs

Security & Safety Guardrails:
- Strict http/https scheme validation (blocks file:, javascript:, data:, etc.)
- Strict SSRF guard: rejects localhost, .local, .internal, private/loopback/link-local
  IPv4 & IPv6 literals, obfuscated numeric IPs, AND verifies every DNS-resolved IP
  with ipaddress.ip_address(ip).is_global before connecting (including every redirect hop).
- No authentication/cookie spoofing and no CAPTCHA/anti-bot bypass.
- Resource caps: 60 MB max size, 180s max duration, 35s timeout.
"""

from __future__ import annotations

import html
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

MAX_BYTES = 60 * 1024 * 1024  # 60 MB
MAX_DURATION_S = 180  # 3 minutes
TIMEOUT_S = 35
MAX_URL_LENGTH = 2048
MAX_REDIRECTS = 5
CHUNK_SIZE = 65536

USER_AGENT = "CreativeRush/1.0 (reference-url-fetcher)"
ALLOWED_VIDEO_EXTENSIONS = (".mp4", ".mov", ".webm", ".m4v")

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_BLOCKED_HOST_SUFFIXES = (
    ".localhost",
    ".local",
    ".internal",
    ".localdomain",
    ".arpa",
    ".lan",
    ".home",
    ".invalid",
    ".onion",
)
_BLOCKED_EXACT_HOSTS = frozenset(
    {
        "localhost",
        "metadata",
        "metadata.google.internal",
        "instance-data",
    }
)

USER_MESSAGES_ES: dict[str, str] = {
    "SSRF_BLOCKED": (
        "Este enlace no es una URL pública permitida por seguridad. "
        "Pega un enlace público válido o sube tu video MP4/MOV directamente."
    ),
    "UNSUPPORTED_REFERENCE_URL": (
        "Enlace no compatible. Pega un enlace público de Meta Ad Library (?id=...), "
        "TikTok, Instagram Reels, YouTube o un video directo (.mp4, .mov, .webm, .m4v), "
        "o sube tu archivo manualmente."
    ),
    "AD_LIBRARY_NEEDS_SINGLE_AD_ID": (
        "Pegaste una página de búsqueda de Meta Ad Library. Abre el anuncio específico "
        "y pega el enlace que incluye ?id=... (o sube el archivo MP4/MOV directamente)."
    ),
    "LOGIN_OR_PRIVATE_REQUIRED": (
        "Este video es privado o requiere iniciar sesión para verse. "
        "Descarga el video desde tu dispositivo y súbelo manualmente en formato MP4 o MOV."
    ),
    "PLATFORM_BLOCKED_USE_UPLOAD": (
        "La plataforma bloqueó la importación automática de este enlace. "
        "Descarga el video y súbelo manualmente en formato MP4 o MOV."
    ),
    "REFERENCE_TOO_LARGE": (
        "El video supera el límite de 60 MB. Recorta o comprime el clip "
        "y súbelo manualmente (máximo 60 MB y 3 minutos)."
    ),
    "REFERENCE_TOO_LONG": (
        "El video supera el límite de 3 minutos (180 segundos). "
        "Usa un clip más corto o súbelo manualmente."
    ),
    "REFERENCE_NOT_VIDEO": (
        "El enlace no devuelve un archivo de video válido (MP4, MOV, WebM o M4V). "
        "Verifica el enlace o sube el video manualmente."
    ),
    "DNS_RESOLUTION_FAILED": (
        "No pudimos resolver el dominio de ese enlace. Verifica que la URL esté bien escrita "
        "o sube el video MP4/MOV manualmente."
    ),
    "YTDLP_NOT_AVAILABLE": (
        "El extractor de videos sociales no está instalado en este worker. "
        "Sube tu video MP4 o MOV manualmente."
    ),
    "FFPROBE_NOT_AVAILABLE": (
        "No se pudo verificar el archivo de video en el worker. "
        "Intenta de nuevo o sube el video MP4/MOV manualmente."
    ),
    "REFERENCE_FETCH_TIMEOUT": (
        "La descarga del enlace tardó demasiado (límite de 35 segundos). "
        "Intenta de nuevo o sube el archivo MP4/MOV manualmente."
    ),
    "REFERENCE_FETCH_FAILED": (
        "No pudimos obtener el video desde ese enlace. Verifica que sea público "
        "o sube el archivo MP4/MOV manualmente."
    ),
}


def _error_result(code: str, **extra: Any) -> dict[str, Any]:
    return {
        "ok": False,
        "code": code,
        "fallback_action": "manual_upload",
        "user_message_es": extra.pop("user_message_es", USER_MESSAGES_ES.get(code, USER_MESSAGES_ES["REFERENCE_FETCH_FAILED"])),
        **extra,
    }


def is_global_ip(ip_str: str) -> bool:
    """Return True iff ip_str is a strictly public/global routable IPv4 or IPv6 address."""
    if not isinstance(ip_str, str):
        return False
    clean = ip_str.strip().strip("[]")
    if not clean or "%" in clean:
        return False
    try:
        ip_obj = ipaddress.ip_address(clean)
    except ValueError:
        return False

    if isinstance(ip_obj, ipaddress.IPv6Address):
        if ip_obj.ipv4_mapped is not None:
            return is_global_ip(str(ip_obj.ipv4_mapped))
        if ip_obj.sixtofour is not None:
            return False
        if ip_obj.teredo is not None:
            return False
        # NAT64 well-known prefix 64:ff9b::/96
        if ip_obj in ipaddress.ip_network("64:ff9b::/96"):
            embedded = ipaddress.IPv4Address(int(ip_obj) & 0xFFFFFFFF)
            return is_global_ip(str(embedded))
    elif isinstance(ip_obj, ipaddress.IPv4Address):
        if ip_obj in _CGNAT_NET:
            return False

    return bool(
        ip_obj.is_global
        and not ip_obj.is_private
        and not ip_obj.is_loopback
        and not ip_obj.is_link_local
        and not ip_obj.is_multicast
        and not ip_obj.is_reserved
        and not ip_obj.is_unspecified
    )


def _is_numeric_obfuscated_host(host: str) -> bool:
    labels = host.split(".")
    return bool(labels) and all(
        re.fullmatch(r"(?:0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)", lbl, re.IGNORECASE)
        for lbl in labels
    )


def _is_blocked_hostname(raw_host: str) -> bool:
    host = (raw_host or "").strip().lower().strip("[]").rstrip(".")
    if not host:
        return True
    if host in _BLOCKED_EXACT_HOSTS:
        return True
    if any(host.endswith(suffix) for suffix in _BLOCKED_HOST_SUFFIXES):
        return True

    # IPv6 or IPv4 literal check
    try:
        ipaddress.ip_address(host)
        return not is_global_ip(host)
    except ValueError:
        pass

    # Block obfuscated numeric IPv4 forms (e.g., 2130706433, 0x7f000001, 0177.0.0.1, 127.1)
    if _is_numeric_obfuscated_host(host):
        return True

    # Block single-label internal hostnames without a dot
    if "." not in host:
        return True

    return False


def _matches_domain(hostname: str, domain: str) -> bool:
    return hostname == domain or hostname.endswith("." + domain)


def verify_dns_global_ips(
    hostname: str,
    port: int = 443,
    dns_resolver: Callable[..., list[Any]] | None = None,
) -> tuple[bool, list[str], str | None]:
    """Resolve hostname via DNS and verify EVERY IP satisfies ipaddress.ip_address(ip).is_global."""
    # If hostname is already an IP literal, validate directly without DNS lookup.
    try:
        ip_obj = ipaddress.ip_address(hostname)
        ip_s = str(ip_obj)
        if not is_global_ip(ip_s):
            return False, [], "SSRF_BLOCKED"
        return True, [ip_s], None
    except ValueError:
        pass

    resolver = dns_resolver or socket.getaddrinfo
    try:
        infos = resolver(hostname, port, type=socket.SOCK_STREAM)
    except OSError:
        return False, [], "DNS_RESOLUTION_FAILED"

    resolved_ips: list[str] = []
    for entry in infos or []:
        sockaddr = entry[4] if len(entry) >= 5 else None
        if not sockaddr:
            continue
        ip_str = str(sockaddr[0])
        if ip_str not in resolved_ips:
            resolved_ips.append(ip_str)

    if not resolved_ips:
        return False, [], "DNS_RESOLUTION_FAILED"

    for ip_str in resolved_ips:
        if not is_global_ip(ip_str):
            return False, resolved_ips, "SSRF_BLOCKED"

    return True, resolved_ips, None


def validate_and_classify_url(
    raw_url: str,
    *,
    verify_dns: bool = True,
    dns_resolver: Callable[..., list[Any]] | None = None,
) -> dict[str, Any]:
    """Validate SSRF safety (including DNS + ipaddress.is_global check) and classify reference URL."""
    if not isinstance(raw_url, str):
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")

    trimmed = raw_url.strip()
    if not trimmed or len(trimmed) > MAX_URL_LENGTH:
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")

    try:
        parsed = urllib.parse.urlsplit(trimmed)
    except ValueError:
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")

    scheme = (parsed.scheme or "").lower()
    if not scheme:
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")
    if scheme not in ("http", "https"):
        return _error_result("SSRF_BLOCKED", platform="blocked", reason="disallowed_scheme")

    if parsed.username or parsed.password:
        return _error_result("SSRF_BLOCKED", platform="blocked", reason="embedded_credentials")

    try:
        port = parsed.port
    except ValueError:
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")

    hostname = (parsed.hostname or "").lower().rstrip(".")
    if not hostname:
        return _error_result("UNSUPPORTED_REFERENCE_URL", platform="unsupported")

    if _is_blocked_hostname(hostname):
        return _error_result("SSRF_BLOCKED", platform="blocked", reason="private_or_local_host")

    normalized_url = urllib.parse.urlunsplit(
        (scheme, parsed.netloc, parsed.path or "/", parsed.query, "")
    )
    pathname = parsed.path or "/"
    query_params = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)

    classified: dict[str, Any] | None = None

    # 1. Meta Ad Library
    if (_matches_domain(hostname, "facebook.com") or _matches_domain(hostname, "fb.com")) and re.match(
        r"^/ads/library(?:/|$)", pathname, re.IGNORECASE
    ):
        ad_id = (query_params.get("id", [""])[0] or "").strip()
        if re.fullmatch(r"\d{4,32}", ad_id):
            classified = {
                "ok": True,
                "platform": "meta_ad_library",
                "ad_id": ad_id,
                "normalized_url": normalized_url,
                "canonical_url": f"https://www.facebook.com/ads/library/?id={ad_id}",
                "hostname": hostname,
            }
        else:
            return _error_result(
                "AD_LIBRARY_NEEDS_SINGLE_AD_ID",
                platform="meta_ad_library",
                normalized_url=normalized_url,
            )

    # 2. TikTok
    if classified is None and hostname in ("vm.tiktok.com", "vt.tiktok.com"):
        m = re.match(r"^/([A-Za-z0-9_-]{4,64})(?:/|$)", pathname)
        if m:
            classified = {
                "ok": True,
                "platform": "tiktok",
                "short_code": m.group(1),
                "normalized_url": normalized_url,
                "hostname": hostname,
            }
    if classified is None and _matches_domain(hostname, "tiktok.com"):
        m = re.match(r"^/@[^/]+/video/(\d{4,32})(?:/|$)", pathname, re.IGNORECASE)
        if m:
            classified = {
                "ok": True,
                "platform": "tiktok",
                "video_id": m.group(1),
                "normalized_url": normalized_url,
                "hostname": hostname,
            }
        else:
            m2 = re.match(
                r"^/(?:t/([A-Za-z0-9_-]{4,64})|v/(\d{4,32})(?:\.html)?|embed/v2/(\d{4,32}))(?:/|$)",
                pathname,
                re.IGNORECASE,
            )
            if m2:
                classified = {
                    "ok": True,
                    "platform": "tiktok",
                    "video_id": m2.group(2) or m2.group(3),
                    "short_code": m2.group(1),
                    "normalized_url": normalized_url,
                    "hostname": hostname,
                }

    # 3. Instagram
    if classified is None and (
        _matches_domain(hostname, "instagram.com") or _matches_domain(hostname, "instagr.am")
    ):
        m = re.match(r"^/(?:[^/]+/)?(reel|reels|p|tv)/([A-Za-z0-9_-]{4,64})(?:/|$)", pathname, re.IGNORECASE)
        if m:
            media_type = m.group(1).lower()
            classified = {
                "ok": True,
                "platform": "instagram",
                "media_type": "reel" if media_type == "reels" else media_type,
                "short_code": m.group(2),
                "normalized_url": normalized_url,
                "hostname": hostname,
            }

    # 4. YouTube
    if classified is None and hostname in ("youtu.be", "www.youtu.be"):
        m = re.match(r"^/([A-Za-z0-9_-]{6,32})(?:/|$)", pathname)
        if m:
            classified = {
                "ok": True,
                "platform": "youtube",
                "video_id": m.group(1),
                "is_short": False,
                "normalized_url": normalized_url,
                "hostname": hostname,
            }
    if classified is None and _matches_domain(hostname, "youtube.com"):
        m = re.match(r"^/shorts/([A-Za-z0-9_-]{6,32})(?:/|$)", pathname, re.IGNORECASE)
        if m:
            classified = {
                "ok": True,
                "platform": "youtube",
                "video_id": m.group(1),
                "is_short": True,
                "normalized_url": normalized_url,
                "hostname": hostname,
            }
        elif re.fullmatch(r"/watch/?", pathname, re.IGNORECASE):
            vid = (query_params.get("v", [""])[0] or "").strip()
            if re.fullmatch(r"[A-Za-z0-9_-]{6,32}", vid):
                classified = {
                    "ok": True,
                    "platform": "youtube",
                    "video_id": vid,
                    "is_short": False,
                    "normalized_url": normalized_url,
                    "hostname": hostname,
                }

    # 5. Direct Video (.mp4, .mov, .webm, .m4v)
    if classified is None:
        m = re.search(r"\.(mp4|mov|webm|m4v)$", pathname, re.IGNORECASE)
        if m:
            classified = {
                "ok": True,
                "platform": "direct_video",
                "extension": m.group(1).lower(),
                "normalized_url": normalized_url,
                "hostname": hostname,
            }

    if classified is None:
        return _error_result(
            "UNSUPPORTED_REFERENCE_URL",
            platform="unsupported",
            normalized_url=normalized_url,
        )

    if verify_dns:
        target_port = port or (443 if scheme == "https" else 80)
        dns_ok, ips, dns_err = verify_dns_global_ips(hostname, target_port, dns_resolver=dns_resolver)
        if not dns_ok:
            if dns_err == "SSRF_BLOCKED":
                return _error_result(
                    "SSRF_BLOCKED",
                    platform="blocked",
                    reason="dns_resolved_non_global_ip",
                    normalized_url=normalized_url,
                )
            return _error_result(
                "DNS_RESOLUTION_FAILED",
                platform=classified["platform"],
                normalized_url=normalized_url,
            )
        classified["resolved_ips"] = ips

    return classified


def _parse_fps(rate_str: str | None) -> float | None:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return None
    if "/" in rate_str:
        num_s, den_s = rate_str.split("/", 1)
        try:
            num, den = float(num_s), float(den_s)
            return round(num / den, 3) if den > 0 else None
        except ValueError:
            return None
    try:
        return round(float(rate_str), 3)
    except ValueError:
        return None


def probe_video(
    video_path: str | Path,
    *,
    ffprobe_bin: str | None = None,
    timeout_s: int = 15,
) -> dict[str, Any]:
    """Extract duration_s, width, height, fps, and size_bytes via ffprobe."""
    path = Path(video_path)
    if not path.is_file():
        return _error_result("REFERENCE_NOT_VIDEO", reason="file_missing")

    probe_exe = ffprobe_bin or shutil.which("ffprobe")
    if not probe_exe:
        return _error_result("FFPROBE_NOT_AVAILABLE")

    cmd = [
        probe_exe,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired:
        return _error_result("REFERENCE_FETCH_TIMEOUT", reason="ffprobe_timeout")
    except OSError:
        return _error_result("FFPROBE_NOT_AVAILABLE")

    if proc.returncode != 0:
        return _error_result("REFERENCE_NOT_VIDEO", reason="ffprobe_failed")

    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return _error_result("REFERENCE_NOT_VIDEO", reason="ffprobe_invalid_json")

    streams = data.get("streams") or []
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video_stream:
        return _error_result("REFERENCE_NOT_VIDEO", reason="no_video_stream")

    fmt = data.get("format") or {}
    raw_duration = fmt.get("duration") or video_stream.get("duration")
    try:
        duration_s = float(raw_duration) if raw_duration is not None else 0.0
    except (TypeError, ValueError):
        duration_s = 0.0

    width = int(video_stream.get("width") or 0)
    height = int(video_stream.get("height") or 0)
    if width <= 0 or height <= 0:
        return _error_result("REFERENCE_NOT_VIDEO", reason="invalid_dimensions")

    fps = _parse_fps(video_stream.get("avg_frame_rate")) or _parse_fps(video_stream.get("r_frame_rate"))
    size_bytes = path.stat().st_size

    return {
        "ok": True,
        "duration_s": round(duration_s, 3),
        "width": width,
        "height": height,
        "fps": fps,
        "codec": video_stream.get("codec_name"),
        "size_bytes": size_bytes,
    }


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _open_with_ssrf_redirects(
    initial_url: str,
    *,
    timeout_s: int,
    verify_dns: bool,
    dns_resolver: Callable[..., list[Any]] | None,
    url_opener: Callable[..., Any] | None = None,
    accept: str = "*/*",
) -> tuple[Any | None, str | None, dict[str, Any] | None]:
    """Open URL with manual redirect following, validating SSRF + DNS on every single hop."""
    opener = url_opener or urllib.request.build_opener(_NoRedirectHandler()).open
    current_url = initial_url

    for hop in range(MAX_REDIRECTS + 1):
        # Validate SSRF & DNS before connecting on every hop (do not restrict redirect path extension).
        parsed = urllib.parse.urlsplit(current_url)
        scheme = (parsed.scheme or "").lower()
        if scheme not in ("http", "https") or parsed.username or parsed.password:
            return None, None, _error_result("SSRF_BLOCKED", reason="unsafe_redirect")
        hostname = (parsed.hostname or "").lower().rstrip(".")
        if _is_blocked_hostname(hostname):
            return None, None, _error_result("SSRF_BLOCKED", reason="unsafe_redirect_host")
        if verify_dns:
            port = parsed.port or (443 if scheme == "https" else 80)
            dns_ok, _, dns_err = verify_dns_global_ips(hostname, port, dns_resolver=dns_resolver)
            if not dns_ok:
                return None, None, _error_result(dns_err or "DNS_RESOLUTION_FAILED")

        req = urllib.request.Request(
            current_url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": accept,
            },
            method="GET",
        )
        try:
            resp = opener(req, timeout=timeout_s)
            return resp, current_url, None
        except urllib.error.HTTPError as exc:
            status = exc.code
            if status in (301, 302, 303, 307, 308):
                location = exc.headers.get("Location") if exc.headers else None
                exc.close()
                if not location or hop == MAX_REDIRECTS:
                    return None, None, _error_result("REFERENCE_FETCH_FAILED", reason="too_many_redirects")
                current_url = urllib.parse.urljoin(current_url, location)
                continue
            exc.close()
            if status in (401, 403):
                return None, None, _error_result("LOGIN_OR_PRIVATE_REQUIRED", upstream_status=status)
            if status == 429:
                return None, None, _error_result("PLATFORM_BLOCKED_USE_UPLOAD", upstream_status=status)
            return None, None, _error_result("REFERENCE_FETCH_FAILED", upstream_status=status)
        except TimeoutError:
            return None, None, _error_result("REFERENCE_FETCH_TIMEOUT")
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                return None, None, _error_result("REFERENCE_FETCH_TIMEOUT")
            return None, None, _error_result("REFERENCE_FETCH_FAILED", reason="network_error")

    return None, None, _error_result("REFERENCE_FETCH_FAILED", reason="too_many_redirects")


def _download_direct_video(
    url: str,
    dest_dir: Path,
    *,
    platform: str,
    extension: str,
    max_bytes: int,
    max_duration_s: int,
    timeout_s: int,
    verify_dns: bool,
    dns_resolver: Callable[..., list[Any]] | None,
    ffprobe_bin: str | None,
    url_opener: Callable[..., Any] | None,
) -> dict[str, Any]:
    resp, final_url, err = _open_with_ssrf_redirects(
        url,
        timeout_s=timeout_s,
        verify_dns=verify_dns,
        dns_resolver=dns_resolver,
        url_opener=url_opener,
        accept="video/*, application/octet-stream;q=0.5",
    )
    if err:
        return {**err, "platform": platform}

    assert resp is not None
    out_path = dest_dir / f"ref_{uuid.uuid4().hex[:12]}.{extension.lstrip('.')}"
    deadline = time.monotonic() + timeout_s

    try:
        headers = resp.headers
        raw_ct = (headers.get("Content-Type") or "") if headers else ""
        mime = raw_ct.split(";")[0].strip().lower()
        if mime and not (mime.startswith("video/") or mime == "application/octet-stream"):
            return _error_result("REFERENCE_NOT_VIDEO", platform=platform, content_type=mime)

        raw_cl = headers.get("Content-Length") if headers else None
        if raw_cl:
            try:
                declared_len = int(raw_cl)
                if declared_len > max_bytes:
                    return _error_result(
                        "REFERENCE_TOO_LARGE",
                        platform=platform,
                        size_bytes=declared_len,
                        max_bytes=max_bytes,
                    )
            except ValueError:
                pass

        total = 0
        with out_path.open("wb") as fh:
            while True:
                if time.monotonic() > deadline:
                    fh.close()
                    out_path.unlink(missing_ok=True)
                    return _error_result("REFERENCE_FETCH_TIMEOUT", platform=platform)
                chunk = resp.read(CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    fh.close()
                    out_path.unlink(missing_ok=True)
                    return _error_result(
                        "REFERENCE_TOO_LARGE",
                        platform=platform,
                        size_bytes=total,
                        max_bytes=max_bytes,
                    )
                fh.write(chunk)
    except TimeoutError:
        out_path.unlink(missing_ok=True)
        return _error_result("REFERENCE_FETCH_TIMEOUT", platform=platform)
    except OSError:
        out_path.unlink(missing_ok=True)
        return _error_result("REFERENCE_FETCH_FAILED", platform=platform)
    finally:
        try:
            resp.close()
        except Exception:
            pass

    if not out_path.exists() or out_path.stat().st_size == 0:
        out_path.unlink(missing_ok=True)
        return _error_result("REFERENCE_NOT_VIDEO", platform=platform)

    # Check if we exited due to size cap (handled before probe, ensure cleanup on any error)
    meta = probe_video(out_path, ffprobe_bin=ffprobe_bin)
    if not meta.get("ok"):
        out_path.unlink(missing_ok=True)
        return {**meta, "platform": platform}

    if meta["duration_s"] > max_duration_s:
        out_path.unlink(missing_ok=True)
        return _error_result(
            "REFERENCE_TOO_LONG",
            platform=platform,
            duration_s=meta["duration_s"],
            max_duration_s=max_duration_s,
        )

    return {
        "ok": True,
        "platform": platform,
        "source_url": final_url or url,
        "video_path": str(out_path),
        "duration_s": meta["duration_s"],
        "width": meta["width"],
        "height": meta["height"],
        "fps": meta["fps"],
        "size_bytes": meta["size_bytes"],
    }


def _classify_platform_stderr(output_text: str) -> str:
    lower = (output_text or "").lower()
    if any(
        needle in lower
        for needle in (
            "file is larger than max-filesize",
            "max-filesize",
            "larger than max",
        )
    ):
        return "REFERENCE_TOO_LARGE"
    if any(
        needle in lower
        for needle in (
            "does not pass filter (duration",
            "duration <=",
            "duration >",
        )
    ):
        return "REFERENCE_TOO_LONG"
    if any(
        needle in lower
        for needle in (
            "login required",
            "sign in",
            "private video",
            "this video is private",
            "account is private",
            "members-only",
            "age-restricted",
            "confirm your age",
            "use --cookies",
            "cookies",
            "authentication",
            "http error 401",
            "401 unauthorized",
            "requested content is not available",
        )
    ):
        return "LOGIN_OR_PRIVATE_REQUIRED"
    if any(
        needle in lower
        for needle in (
            "captcha",
            "verify you are human",
            "cloudflare",
            "checkpoint",
            "bot",
            "challenge",
            "http error 403",
            "http error 429",
            "too many requests",
            "rate limit",
            "blocked",
            "unable to extract",
            "unsupported url",
        )
    ):
        return "PLATFORM_BLOCKED_USE_UPLOAD"
    return "PLATFORM_BLOCKED_USE_UPLOAD"


def _extract_meta_ad_library_public_video_url(html_body: str) -> tuple[str | None, str | None]:
    """Inspect public Meta Ad Library HTML for an exposed video CDN URL without any bypass."""
    lower = html_body.lower()
    if any(marker in lower for marker in ("captcha", "verify you are human", "checkpoint", "security check")):
        return None, "PLATFORM_BLOCKED_USE_UPLOAD"
    if any(marker in lower for marker in ('name="login"', "log in to facebook", "iniciar sesión en facebook")) and "video_hd_url" not in lower and "video_sd_url" not in lower and "og:video" not in lower:
        return None, "LOGIN_OR_PRIVATE_REQUIRED"

    # Look for og:video meta tag
    og_match = re.search(
        r'<meta[^>]+property=["\']og:video(?::secure_url)?["\'][^>]+content=["\']([^"\']+)["\']',
        html_body,
        re.IGNORECASE,
    )
    if og_match:
        candidate = html.unescape(og_match.group(1)).strip()
        if candidate.startswith(("http://", "https://")):
            return candidate, None

    # Look for public JSON fields embedded in the Ad Library snapshot payload
    for field in ("video_hd_url", "video_sd_url", "watermarked_video_hd_url", "watermarked_video_sd_url"):
        m = re.search(rf'"{field}"\s*:\s*"(https?:\\?/\\?/[^"]+)"', html_body)
        if m:
            raw = m.group(1).replace("\\/", "/")
            try:
                decoded = json.loads(f'"{raw}"')
            except json.JSONDecodeError:
                decoded = html.unescape(raw)
            if isinstance(decoded, str) and decoded.startswith(("http://", "https://")):
                return decoded, None

    return None, "PLATFORM_BLOCKED_USE_UPLOAD"


def _fetch_meta_ad_library_public_page(
    canonical_url: str,
    dest_dir: Path,
    *,
    max_bytes: int,
    max_duration_s: int,
    timeout_s: int,
    verify_dns: bool,
    dns_resolver: Callable[..., list[Any]] | None,
    ffprobe_bin: str | None,
    url_opener: Callable[..., Any] | None,
) -> dict[str, Any]:
    resp, _, err = _open_with_ssrf_redirects(
        canonical_url,
        timeout_s=min(15, timeout_s),
        verify_dns=verify_dns,
        dns_resolver=dns_resolver,
        url_opener=url_opener,
        accept="text/html,application/xhtml+xml",
    )
    if err:
        return {**err, "platform": "meta_ad_library"}

    assert resp is not None
    try:
        # Cap HTML inspection read to 2 MB
        raw_html = resp.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
    except TimeoutError:
        return _error_result("REFERENCE_FETCH_TIMEOUT", platform="meta_ad_library")
    except OSError:
        return _error_result("PLATFORM_BLOCKED_USE_UPLOAD", platform="meta_ad_library")
    finally:
        try:
            resp.close()
        except Exception:
            pass

    video_url, inspect_err = _extract_meta_ad_library_public_video_url(raw_html)
    if inspect_err or not video_url:
        return _error_result(inspect_err or "PLATFORM_BLOCKED_USE_UPLOAD", platform="meta_ad_library")

    return _download_direct_video(
        video_url,
        dest_dir,
        platform="meta_ad_library",
        extension="mp4",
        max_bytes=max_bytes,
        max_duration_s=max_duration_s,
        timeout_s=timeout_s,
        verify_dns=verify_dns,
        dns_resolver=dns_resolver,
        ffprobe_bin=ffprobe_bin,
        url_opener=url_opener,
    )


def _fetch_via_ytdlp(
    classified: dict[str, Any],
    dest_dir: Path,
    *,
    max_bytes: int,
    max_duration_s: int,
    timeout_s: int,
    ytdlp_bin: str | None,
    ffprobe_bin: str | None,
) -> dict[str, Any]:
    platform = classified["platform"]
    exe = ytdlp_bin or shutil.which("yt-dlp")
    if not exe:
        return _error_result("YTDLP_NOT_AVAILABLE", platform=platform)

    token = uuid.uuid4().hex[:12]
    out_template = str(dest_dir / f"ref_{token}.%(ext)s")
    target_url = classified.get("canonical_url") or classified["normalized_url"]

    # Strictly public extraction: NO --cookies, NO --cookies-from-browser, NO auth/CAPTCHA bypass.
    cmd = [
        exe,
        "--no-playlist",
        "--no-warnings",
        "--max-filesize",
        str(int(max_bytes)),
        "--match-filter",
        f"duration <= {int(max_duration_s)}",
        "--format",
        "mp4/best[ext=mp4]/best",
        "--merge-output-format",
        "mp4",
        "--socket-timeout",
        str(min(15, max(5, int(timeout_s)))),
        "--retries",
        "1",
        "--output",
        out_template,
        "--",
        target_url,
    ]

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired:
        for leftover in dest_dir.glob(f"ref_{token}.*"):
            leftover.unlink(missing_ok=True)
        return _error_result("REFERENCE_FETCH_TIMEOUT", platform=platform)
    except OSError:
        return _error_result("YTDLP_NOT_AVAILABLE", platform=platform)

    combined_output = f"{proc.stdout or ''}\n{proc.stderr or ''}".strip()
    candidates = [
        p
        for p in sorted(dest_dir.glob(f"ref_{token}.*"))
        if p.is_file() and not p.name.endswith((".part", ".ytdl", ".json", ".temp"))
    ]

    if proc.returncode != 0 or not candidates:
        for leftover in dest_dir.glob(f"ref_{token}.*"):
            leftover.unlink(missing_ok=True)
        err_code = _classify_platform_stderr(combined_output)
        return _error_result(err_code, platform=platform)

    downloaded = candidates[0]
    actual_size = downloaded.stat().st_size
    if actual_size > max_bytes:
        downloaded.unlink(missing_ok=True)
        return _error_result(
            "REFERENCE_TOO_LARGE",
            platform=platform,
            size_bytes=actual_size,
            max_bytes=max_bytes,
        )

    meta = probe_video(downloaded, ffprobe_bin=ffprobe_bin)
    if not meta.get("ok"):
        downloaded.unlink(missing_ok=True)
        return {**meta, "platform": platform}

    if meta["duration_s"] > max_duration_s:
        downloaded.unlink(missing_ok=True)
        return _error_result(
            "REFERENCE_TOO_LONG",
            platform=platform,
            duration_s=meta["duration_s"],
            max_duration_s=max_duration_s,
        )

    return {
        "ok": True,
        "platform": platform,
        "source_url": target_url,
        "video_path": str(downloaded),
        "duration_s": meta["duration_s"],
        "width": meta["width"],
        "height": meta["height"],
        "fps": meta["fps"],
        "size_bytes": meta["size_bytes"],
    }


def fetch_reference_video(
    raw_url: str,
    dest_dir: str | Path,
    max_bytes: int = MAX_BYTES,
    max_duration_s: int = MAX_DURATION_S,
    timeout_s: int = TIMEOUT_S,
    *,
    verify_dns: bool = True,
    dns_resolver: Callable[..., list[Any]] | None = None,
    ytdlp_bin: str | None = None,
    ffprobe_bin: str | None = None,
    url_opener: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Validate, safely fetch, and probe a public reference ad video into dest_dir."""
    classified = validate_and_classify_url(
        raw_url,
        verify_dns=verify_dns,
        dns_resolver=dns_resolver,
    )
    if not classified.get("ok"):
        return classified

    target_dir = Path(dest_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    platform = classified["platform"]
    if platform == "direct_video":
        return _download_direct_video(
            classified["normalized_url"],
            target_dir,
            platform="direct_video",
            extension=classified.get("extension", "mp4"),
            max_bytes=max_bytes,
            max_duration_s=max_duration_s,
            timeout_s=timeout_s,
            verify_dns=verify_dns,
            dns_resolver=dns_resolver,
            ffprobe_bin=ffprobe_bin,
            url_opener=url_opener,
        )

    if platform == "meta_ad_library":
        # Prefer yt-dlp if available; if yt-dlp doesn't support/extract it cleanly, try public HTML metadata inspection.
        if ytdlp_bin or shutil.which("yt-dlp"):
            ytdlp_res = _fetch_via_ytdlp(
                classified,
                target_dir,
                max_bytes=max_bytes,
                max_duration_s=max_duration_s,
                timeout_s=timeout_s,
                ytdlp_bin=ytdlp_bin,
                ffprobe_bin=ffprobe_bin,
            )
            if ytdlp_res.get("ok") or ytdlp_res.get("code") in (
                "LOGIN_OR_PRIVATE_REQUIRED",
                "REFERENCE_TOO_LARGE",
                "REFERENCE_TOO_LONG",
            ):
                return ytdlp_res

        return _fetch_meta_ad_library_public_page(
            classified["canonical_url"],
            target_dir,
            max_bytes=max_bytes,
            max_duration_s=max_duration_s,
            timeout_s=timeout_s,
            verify_dns=verify_dns,
            dns_resolver=dns_resolver,
            ffprobe_bin=ffprobe_bin,
            url_opener=url_opener,
        )

    return _fetch_via_ytdlp(
        classified,
        target_dir,
        max_bytes=max_bytes,
        max_duration_s=max_duration_s,
        timeout_s=timeout_s,
        ytdlp_bin=ytdlp_bin,
        ffprobe_bin=ffprobe_bin,
    )
