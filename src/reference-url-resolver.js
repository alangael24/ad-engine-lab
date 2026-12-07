/**
 * Reference URL Classifier, SSRF Guard, and Edge Resolver for CreativeRush AI.
 *
 * Supported public platforms:
 * - meta_ad_library: facebook.com/ads/library/?id=<AD_ID>
 * - tiktok: tiktok.com/@.../video/..., vm.tiktok.com/..., vt.tiktok.com/...
 * - instagram: instagram.com/reel/..., /p/..., /tv/...
 * - youtube: youtube.com/shorts/..., youtube.com/watch?v=..., youtu.be/...
 * - direct_video: direct .mp4, .mov, .webm, .m4v URLs
 *
 * Security guarantees:
 * - Strict http/https scheme enforcement (blocks file:, javascript:, data:, etc.)
 * - Strict SSRF protection against localhost, .local, .internal, and private/loopback/link-local IPv4 & IPv6 literals
 * - Manual redirect validation (every redirect hop re-validated against SSRF rules)
 * - Resource caps: 60 MB max size, 180s max duration, 35s timeout
 * - No auth/cookie spoofing or CAPTCHA bypass; returns clean Spanish manual-upload fallbacks
 */

export const MAX_BYTES = 60 * 1024 * 1024; // 60 MB
export const MAX_DURATION_S = 180; // 3 minutes
export const TIMEOUT_S = 35;
export const TIMEOUT_MS = TIMEOUT_S * 1000;
export const MAX_URL_LENGTH = 2048;
export const MAX_REDIRECTS = 5;

export const ALLOWED_VIDEO_EXTENSIONS = Object.freeze(['.mp4', '.mov', '.webm', '.m4v']);

export const REFERENCE_URL_ERRORS = Object.freeze({
  SSRF_BLOCKED: Object.freeze({
    status: 400,
    fallbackAction: 'manual_upload',
    message: 'Este enlace no es una URL pública permitida por seguridad. Pega un enlace público válido o sube tu video MP4/MOV directamente.',
  }),
  UNSUPPORTED_REFERENCE_URL: Object.freeze({
    status: 400,
    fallbackAction: 'manual_upload',
    message: 'Enlace no compatible. Pega un enlace público de Meta Ad Library (?id=...), TikTok, Instagram Reels, YouTube o un video directo (.mp4, .mov, .webm, .m4v), o sube tu archivo manualmente.',
  }),
  AD_LIBRARY_NEEDS_SINGLE_AD_ID: Object.freeze({
    status: 400,
    fallbackAction: 'manual_upload',
    message: 'Pegaste una página de búsqueda de Meta Ad Library. Abre el anuncio específico y pega el enlace que incluye ?id=... (o sube el archivo MP4/MOV directamente).',
  }),
  LOGIN_OR_PRIVATE_REQUIRED: Object.freeze({
    status: 422,
    fallbackAction: 'manual_upload',
    message: 'Este video es privado o requiere iniciar sesión para verse. Descarga el video desde tu dispositivo y súbelo manualmente en formato MP4 o MOV.',
  }),
  PLATFORM_BLOCKED_USE_UPLOAD: Object.freeze({
    status: 422,
    fallbackAction: 'manual_upload',
    message: 'La plataforma bloqueó la importación automática de este enlace. Descarga el video y súbelo manualmente en formato MP4 o MOV.',
  }),
  REFERENCE_TOO_LARGE: Object.freeze({
    status: 413,
    fallbackAction: 'manual_upload',
    message: 'El video supera el límite de 60 MB. Recorta o comprime el clip y súbelo manualmente (máximo 60 MB y 3 minutos).',
  }),
  REFERENCE_TOO_LONG: Object.freeze({
    status: 422,
    fallbackAction: 'manual_upload',
    message: 'El video supera el límite de 3 minutos (180 segundos). Usa un clip más corto o súbelo manualmente.',
  }),
  REFERENCE_NOT_VIDEO: Object.freeze({
    status: 422,
    fallbackAction: 'manual_upload',
    message: 'El enlace no devuelve un archivo de video válido (MP4, MOV, WebM o M4V). Verifica el enlace o sube el video manualmente.',
  }),
  FETCHER_NOT_CONFIGURED: Object.freeze({
    status: 503,
    fallbackAction: 'manual_upload',
    message: 'La importación automática de enlaces sociales aún no está configurada en este entorno. Sube tu video MP4 o MOV directamente.',
  }),
  REFERENCE_FETCH_TIMEOUT: Object.freeze({
    status: 504,
    fallbackAction: 'manual_upload',
    message: 'La descarga del enlace tardó demasiado (límite de 35 segundos). Intenta de nuevo o sube el archivo MP4/MOV manualmente.',
  }),
  REFERENCE_FETCH_FAILED: Object.freeze({
    status: 502,
    fallbackAction: 'manual_upload',
    message: 'No pudimos obtener el video desde ese enlace. Verifica que sea público o sube el archivo MP4/MOV manualmente.',
  }),
});

function buildErrorResult(code, extra = {}) {
  const def = REFERENCE_URL_ERRORS[code] || REFERENCE_URL_ERRORS.REFERENCE_FETCH_FAILED;
  return {
    ok: false,
    code,
    status: extra.status ?? def.status,
    fallbackAction: def.fallbackAction,
    message: extra.message || def.message,
    ...extra,
  };
}

function parseIpv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isPublicIpv4Parts([a, b, c]) {
  if (a === 0) return false; // 0.0.0.0/8 unspecified
  if (a === 10) return false; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
  return true;
}

function parseIpv6(rawHost) {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host.includes(':') || host.includes('%')) return null;

  let working = host;
  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (halves.length === 2 && missing < 1) return null;
  if (halves.length === 1 && left.length !== 8) return null;

  const full = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;

  const hextets = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    hextets.push(parseInt(part, 16));
  }
  return hextets;
}

export function isPublicIpAddress(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return false;
  const clean = ip.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (clean.includes('%')) return false;

  const v4 = parseIpv4(clean);
  if (v4) return isPublicIpv4Parts(v4);

  const v6 = parseIpv6(clean);
  if (!v6) return false;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = v6;
  const allZero = v6.every((h) => h === 0);
  if (allZero) return false; // :: unspecified
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1) return false; // ::1 loopback

  // IPv4-mapped ::ffff:0:0/96
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPublicIpv4Parts([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff]);
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isPublicIpv4Parts([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff]);
  }
  // fc00::/7 unique local addresses
  if ((h0 & 0xfe00) === 0xfc00) return false;
  // fe80::/10 link-local & fec0::/10 deprecated site-local
  if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) return false;
  // ff00::/8 multicast
  if ((h0 & 0xff00) === 0xff00) return false;
  // 2001:db8::/32 documentation
  if (h0 === 0x2001 && h1 === 0x0db8) return false;
  // 2002::/16 6to4 (deprecated / can embed private IPv4)
  if (h0 === 0x2002) return false;
  // 100::/64 discard-only
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return false;

  // Must be within global unicast 2000::/3
  return (h0 & 0xe000) === 0x2000;
}

function isNumericObfuscatedHost(host) {
  const labels = host.split('.');
  return labels.length > 0 && labels.every((lbl) => /^(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(lbl));
}

function isBlockedHostname(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host === 'metadata' || host === 'instance-data') return true;
  if (/(^|\.)(localhost|local|internal|localdomain|arpa|lan|home|invalid|onion)$/.test(host)) return true;

  // IPv6 literal
  if (host.includes(':')) {
    return !isPublicIpAddress(host);
  }
  // IPv4 literal (standard or numeric/octal/hex obfuscated)
  if (parseIpv4(host) || isNumericObfuscatedHost(host)) {
    return !isPublicIpAddress(host);
  }
  // Single-label non-FQDN hostnames (e.g. intranet, redis, metadata)
  if (!host.includes('.')) return true;

  return false;
}

export function checkUrlSafety(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return buildErrorResult('UNSUPPORTED_REFERENCE_URL', { platform: 'unsupported' });
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return buildErrorResult('UNSUPPORTED_REFERENCE_URL', { platform: 'unsupported' });
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return buildErrorResult('UNSUPPORTED_REFERENCE_URL', { platform: 'unsupported' });
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return buildErrorResult('SSRF_BLOCKED', { platform: 'blocked', reason: 'disallowed_scheme' });
  }

  if (parsed.username || parsed.password) {
    return buildErrorResult('SSRF_BLOCKED', { platform: 'blocked', reason: 'embedded_credentials' });
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isBlockedHostname(hostname)) {
    return buildErrorResult('SSRF_BLOCKED', { platform: 'blocked', reason: 'private_or_local_host' });
  }

  parsed.hash = '';
  return {
    ok: true,
    url: parsed,
    hostname,
    normalizedUrl: parsed.href,
  };
}

function matchesDomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Validates SSRF safety and classifies a public reference ad/video URL.
 *
 * Returns `{ ok: true, platform, normalizedUrl, ... }` or `{ ok: false, platform, code, status, fallbackAction, message }`.
 */
export function classifyReferenceUrl(rawUrl) {
  const safe = checkUrlSafety(rawUrl);
  if (!safe.ok) return safe;

  const { url, hostname, normalizedUrl } = safe;
  const pathname = url.pathname || '/';

  // 1. Meta Ad Library: facebook.com/ads/library/?id=<AD_ID>
  if ((matchesDomain(hostname, 'facebook.com') || matchesDomain(hostname, 'fb.com')) && /^\/ads\/library(?:\/|$)/i.test(pathname)) {
    const adId = (url.searchParams.get('id') || '').trim();
    if (/^\d{4,32}$/.test(adId)) {
      return {
        ok: true,
        platform: 'meta_ad_library',
        adId,
        normalizedUrl,
        canonicalUrl: `https://www.facebook.com/ads/library/?id=${adId}`,
      };
    }
    return buildErrorResult('AD_LIBRARY_NEEDS_SINGLE_AD_ID', {
      platform: 'meta_ad_library',
      normalizedUrl,
    });
  }

  // 2. TikTok: tiktok.com/@.../video/..., vm.tiktok.com/..., vt.tiktok.com/...
  if (hostname === 'vm.tiktok.com' || hostname === 'vt.tiktok.com') {
    const shortMatch = pathname.match(/^\/([A-Za-z0-9_-]{4,64})(?:\/|$)/);
    if (shortMatch) {
      return {
        ok: true,
        platform: 'tiktok',
        shortCode: shortMatch[1],
        normalizedUrl,
      };
    }
  }
  if (matchesDomain(hostname, 'tiktok.com')) {
    const videoMatch = pathname.match(/^\/@[^/]+\/video\/(\d{4,32})(?:\/|$)/i);
    if (videoMatch) {
      return {
        ok: true,
        platform: 'tiktok',
        videoId: videoMatch[1],
        normalizedUrl,
      };
    }
    const altMatch = pathname.match(/^\/(?:t\/([A-Za-z0-9_-]{4,64})|v\/(\d{4,32})(?:\.html)?|embed\/v2\/(\d{4,32}))(?:\/|$)/i);
    if (altMatch) {
      return {
        ok: true,
        platform: 'tiktok',
        videoId: altMatch[2] || altMatch[3] || null,
        shortCode: altMatch[1] || null,
        normalizedUrl,
      };
    }
  }

  // 3. Instagram: instagram.com/reel/..., /p/..., /tv/...
  if (matchesDomain(hostname, 'instagram.com') || matchesDomain(hostname, 'instagr.am')) {
    const igMatch = pathname.match(/^\/(?:[^/]+\/)?(reel|reels|p|tv)\/([A-Za-z0-9_-]{4,64})(?:\/|$)/i);
    if (igMatch) {
      return {
        ok: true,
        platform: 'instagram',
        mediaType: igMatch[1].toLowerCase() === 'reels' ? 'reel' : igMatch[1].toLowerCase(),
        shortCode: igMatch[2],
        normalizedUrl,
      };
    }
  }

  // 4. YouTube: youtube.com/shorts/..., youtube.com/watch?v=..., youtu.be/...
  if (hostname === 'youtu.be' || hostname === 'www.youtu.be') {
    const ytShort = pathname.match(/^\/([A-Za-z0-9_-]{6,32})(?:\/|$)/);
    if (ytShort) {
      return {
        ok: true,
        platform: 'youtube',
        videoId: ytShort[1],
        isShort: false,
        normalizedUrl,
      };
    }
  }
  if (matchesDomain(hostname, 'youtube.com')) {
    const shortsMatch = pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,32})(?:\/|$)/i);
    if (shortsMatch) {
      return {
        ok: true,
        platform: 'youtube',
        videoId: shortsMatch[1],
        isShort: true,
        normalizedUrl,
      };
    }
    if (/^\/watch\/?$/i.test(pathname)) {
      const videoId = (url.searchParams.get('v') || '').trim();
      if (/^[A-Za-z0-9_-]{6,32}$/.test(videoId)) {
        return {
          ok: true,
          platform: 'youtube',
          videoId,
          isShort: false,
          normalizedUrl,
        };
      }
    }
  }

  // 5. Direct Video: .mp4, .mov, .webm, .m4v
  const extMatch = pathname.match(/\.(mp4|mov|webm|m4v)$/i);
  if (extMatch) {
    return {
      ok: true,
      platform: 'direct_video',
      extension: extMatch[1].toLowerCase(),
      normalizedUrl,
    };
  }

  return buildErrorResult('UNSUPPORTED_REFERENCE_URL', {
    platform: 'unsupported',
    normalizedUrl,
  });
}

function parseContentLength(headers) {
  const range = headers.get('content-range');
  if (range) {
    const m = range.match(/\/(\d+)\s*$/);
    if (m) {
      const total = Number(m[1]);
      if (Number.isFinite(total) && total >= 0) return total;
    }
  }
  const raw = headers.get('content-length');
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function extractMimeType(headers) {
  const raw = headers.get('content-type') || '';
  return raw.split(';')[0].trim().toLowerCase();
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchWithSafeRedirects(initialUrl, init, fetchImpl, maxRedirects = MAX_REDIRECTS) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safe = checkUrlSafety(currentUrl);
    if (!safe.ok) return { error: safe };

    const response = await fetchImpl(safe.normalizedUrl, {
      ...init,
      redirect: 'manual',
    });

    if (isRedirectStatus(response.status)) {
      await response.body?.cancel?.().catch?.(() => {});
      const location = response.headers.get('location');
      if (!location || hop === maxRedirects) {
        return { error: buildErrorResult('REFERENCE_FETCH_FAILED', { platform: 'direct_video', reason: 'too_many_redirects' }) };
      }
      let resolvedNext;
      try {
        resolvedNext = new URL(location, safe.normalizedUrl).href;
      } catch {
        return { error: buildErrorResult('SSRF_BLOCKED', { platform: 'blocked', reason: 'invalid_redirect' }) };
      }
      currentUrl = resolvedNext;
      continue;
    }

    return { response, finalUrl: safe.normalizedUrl };
  }
  return { error: buildErrorResult('REFERENCE_FETCH_FAILED', { platform: 'direct_video' }) };
}

function resolveModalFetcherEndpoint(env) {
  const dedicated = String(env?.MODAL_REFERENCE_FETCHER_URL || '').trim();
  if (dedicated.startsWith('https://')) {
    return { endpoint: dedicated, isOrchestratorDispatch: false };
  }
  const orchestrator = String(env?.MODAL_ORCHESTRATOR_URL || '').trim();
  if (orchestrator.startsWith('https://')) {
    return { endpoint: orchestrator, isOrchestratorDispatch: true };
  }
  return null;
}

function modalAuthHeaders(env) {
  const headers = { 'content-type': 'application/json' };
  if (env?.MODAL_WORKER_SECRET) {
    headers.authorization = `Bearer ${env.MODAL_WORKER_SECRET}`;
  }
  if (env?.MODAL_PROXY_KEY && env?.MODAL_PROXY_SECRET) {
    headers['Modal-Key'] = env.MODAL_PROXY_KEY;
    headers['Modal-Secret'] = env.MODAL_PROXY_SECRET;
  }
  return headers;
}

function isAbortOrTimeout(err) {
  return err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timeout|aborted/i.test(String(err?.message || ''));
}

async function delegateToModalFetcher(classified, modalConfig, env, fetchImpl) {
  try {
    const response = await fetchImpl(modalConfig.endpoint, {
      method: 'POST',
      headers: modalAuthHeaders(env),
      body: JSON.stringify({
        action: 'fetch_reference_url',
        url: classified.canonicalUrl || classified.normalizedUrl,
        platform: classified.platform,
        adId: classified.adId || null,
        maxBytes: MAX_BYTES,
        maxDurationSeconds: MAX_DURATION_S,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const data = await response.json().catch(() => null);

    if (data?.error === 'ORCHESTRATOR_INVALID_ACTION' || data?.code === 'ORCHESTRATOR_INVALID_ACTION') {
      return buildErrorResult('FETCHER_NOT_CONFIGURED', {
        platform: classified.platform,
        normalizedUrl: classified.normalizedUrl,
      });
    }

    if (response.ok && data?.ok) {
      return {
        ok: true,
        status: data.queued ? 202 : 200,
        mode: 'modal_fetcher',
        platform: data.platform || classified.platform,
        normalizedUrl: classified.normalizedUrl,
        ...(classified.adId ? { adId: classified.adId } : {}),
        ...(data.callId ? { callId: data.callId, queued: Boolean(data.queued) } : {}),
        ...(data.video_path || data.videoPath ? { videoPath: data.video_path || data.videoPath } : {}),
        ...(data.video_url || data.videoUrl ? { videoUrl: data.video_url || data.videoUrl } : {}),
        ...(data.storage_path || data.storagePath ? { storagePath: data.storage_path || data.storagePath } : {}),
        ...(Number.isFinite(data.duration_s ?? data.durationSeconds) ? { durationSeconds: data.duration_s ?? data.durationSeconds } : {}),
        ...(Number.isFinite(data.width) ? { width: data.width } : {}),
        ...(Number.isFinite(data.height) ? { height: data.height } : {}),
        ...(Number.isFinite(data.size_bytes ?? data.sizeBytes) ? { sizeBytes: data.size_bytes ?? data.sizeBytes } : {}),
      };
    }

    const remoteCode = data?.code && REFERENCE_URL_ERRORS[data.code] ? data.code : null;
    if (remoteCode) {
      return buildErrorResult(remoteCode, {
        platform: classified.platform,
        normalizedUrl: classified.normalizedUrl,
        ...(data?.user_message_es || data?.message ? { message: data.user_message_es || data.message } : {}),
      });
    }

    if (response.status === 401 || response.status === 403) {
      return buildErrorResult('LOGIN_OR_PRIVATE_REQUIRED', {
        platform: classified.platform,
        normalizedUrl: classified.normalizedUrl,
      });
    }
    if (response.status === 429) {
      return buildErrorResult('PLATFORM_BLOCKED_USE_UPLOAD', {
        platform: classified.platform,
        normalizedUrl: classified.normalizedUrl,
      });
    }

    return buildErrorResult('REFERENCE_FETCH_FAILED', {
      platform: classified.platform,
      normalizedUrl: classified.normalizedUrl,
    });
  } catch (err) {
    if (isAbortOrTimeout(err)) {
      return buildErrorResult('REFERENCE_FETCH_TIMEOUT', {
        platform: classified.platform,
        normalizedUrl: classified.normalizedUrl,
      });
    }
    return buildErrorResult('REFERENCE_FETCH_FAILED', {
      platform: classified.platform,
      normalizedUrl: classified.normalizedUrl,
    });
  }
}

async function inspectDirectVideo(classified, fetchImpl) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const headers = { 'user-agent': 'CreativeRush/1.0 (reference-url)' };

  try {
    let outcome = await fetchWithSafeRedirects(
      classified.normalizedUrl,
      { method: 'HEAD', headers, signal },
      fetchImpl,
    );
    if (outcome.error) return outcome.error;

    let { response, finalUrl } = outcome;

    // Some CDNs/object stores disallow HEAD; probe header metadata safely via 1-byte Range GET.
    if (response.status === 405 || response.status === 501) {
      await response.body?.cancel?.().catch?.(() => {});
      outcome = await fetchWithSafeRedirects(
        finalUrl,
        { method: 'GET', headers: { ...headers, range: 'bytes=0-0' }, signal },
        fetchImpl,
      );
      if (outcome.error) return outcome.error;
      response = outcome.response;
      finalUrl = outcome.finalUrl;
      await response.body?.cancel?.().catch?.(() => {});
    }

    if (response.status === 401 || response.status === 403) {
      return buildErrorResult('LOGIN_OR_PRIVATE_REQUIRED', {
        platform: 'direct_video',
        normalizedUrl: finalUrl,
      });
    }
    if (response.status === 429) {
      return buildErrorResult('PLATFORM_BLOCKED_USE_UPLOAD', {
        platform: 'direct_video',
        normalizedUrl: finalUrl,
      });
    }
    if (!response.ok) {
      return buildErrorResult('REFERENCE_FETCH_FAILED', {
        platform: 'direct_video',
        normalizedUrl: finalUrl,
        upstreamStatus: response.status,
      });
    }

    const contentType = extractMimeType(response.headers);
    if (!contentType.startsWith('video/')) {
      return buildErrorResult('REFERENCE_NOT_VIDEO', {
        platform: 'direct_video',
        normalizedUrl: finalUrl,
        contentType: contentType || null,
      });
    }

    const sizeBytes = parseContentLength(response.headers);
    if (sizeBytes !== null && sizeBytes > MAX_BYTES) {
      return buildErrorResult('REFERENCE_TOO_LARGE', {
        platform: 'direct_video',
        normalizedUrl: finalUrl,
        sizeBytes,
        maxBytes: MAX_BYTES,
      });
    }

    return {
      ok: true,
      status: 200,
      mode: 'direct_video',
      platform: 'direct_video',
      extension: classified.extension,
      normalizedUrl: classified.normalizedUrl,
      videoUrl: finalUrl,
      contentType,
      sizeBytes,
      maxBytes: MAX_BYTES,
      maxDurationSeconds: MAX_DURATION_S,
    };
  } catch (err) {
    if (isAbortOrTimeout(err)) {
      return buildErrorResult('REFERENCE_FETCH_TIMEOUT', {
        platform: 'direct_video',
        normalizedUrl: classified.normalizedUrl,
      });
    }
    return buildErrorResult('REFERENCE_FETCH_FAILED', {
      platform: 'direct_video',
      normalizedUrl: classified.normalizedUrl,
    });
  }
}

/**
 * Edge resolver for pasted reference ad links.
 * - Validates & classifies URL with strict SSRF checks.
 * - For direct_video: verifies via HEAD (video/* content-type & <= 60 MB cap), or hands off to Modal if `options.preferModal` is set.
 * - For meta_ad_library, tiktok, instagram, youtube: delegates cleanly to the Modal reference fetcher endpoint (or returns structured FETCHER_NOT_CONFIGURED fallback).
 */
export async function resolveReferenceLinkRequest(url, env = {}, fetchImpl = fetch, options = {}) {
  const classified = classifyReferenceUrl(url);
  if (!classified.ok) return classified;

  const modalConfig = resolveModalFetcherEndpoint(env);

  if (classified.platform === 'direct_video') {
    if (options.preferModal && modalConfig) {
      return delegateToModalFetcher(classified, modalConfig, env, fetchImpl);
    }
    return inspectDirectVideo(classified, fetchImpl);
  }

  // Social platforms (meta_ad_library, tiktok, instagram, youtube) must never run yt-dlp on Cloudflare Workers.
  if (!modalConfig) {
    return buildErrorResult('FETCHER_NOT_CONFIGURED', {
      platform: classified.platform,
      normalizedUrl: classified.normalizedUrl,
      ...(classified.adId ? { adId: classified.adId } : {}),
    });
  }

  return delegateToModalFetcher(classified, modalConfig, env, fetchImpl);
}
