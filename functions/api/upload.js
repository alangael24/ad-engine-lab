/**
 * CreativeRush AI — Authenticated Media Upload Endpoint (`POST /api/upload`).
 *
 * Accepts raw binary payloads (`Content-Type: image/* | video/* | audio/*`) OR
 * `multipart/form-data` (field `file`), authenticates via `cr_live_...` API token
 * or Supabase JWT, enforces strict per-kind size limits and magic-byte validation,
 * and uploads directly to Supabase Storage:
 *  - Images (`<= 10 MB`) & Videos (`<= 60 MB`) -> `generation-references` at `${user.id}/uploads/${uploadId}.${ext}`
 *  - Audio (`<= 15 MB`)                        -> `studio-media` at `${user.id}/voices/${uploadId}.${ext}`
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

import { authenticateBearer } from '../../src/api-tokens.js';

export const UPLOAD_SIZE_LIMITS = Object.freeze({
  image: 10 * 1024 * 1024, // 10 MB
  audio: 15 * 1024 * 1024, // 15 MB
  video: 60 * 1024 * 1024, // 60 MB
});

const CORS_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization',
  'access-control-max-age': '86400',
});

const MEDIA_SPECS = Object.freeze({
  'image/jpeg': Object.freeze({
    mimeType: 'image/jpeg',
    ext: 'jpg',
    kind: 'image',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.image,
  }),
  'image/png': Object.freeze({
    mimeType: 'image/png',
    ext: 'png',
    kind: 'image',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.image,
  }),
  'image/webp': Object.freeze({
    mimeType: 'image/webp',
    ext: 'webp',
    kind: 'image',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.image,
  }),
  'video/mp4': Object.freeze({
    mimeType: 'video/mp4',
    ext: 'mp4',
    kind: 'video',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.video,
  }),
  'video/quicktime': Object.freeze({
    mimeType: 'video/quicktime',
    ext: 'mov',
    kind: 'video',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.video,
  }),
  'video/webm': Object.freeze({
    mimeType: 'video/webm',
    ext: 'webm',
    kind: 'video',
    bucket: 'generation-references',
    folder: 'uploads',
    maxBytes: UPLOAD_SIZE_LIMITS.video,
  }),
  'audio/wav': Object.freeze({
    mimeType: 'audio/wav',
    ext: 'wav',
    kind: 'audio',
    bucket: 'studio-media',
    folder: 'voices',
    maxBytes: UPLOAD_SIZE_LIMITS.audio,
  }),
  'audio/mpeg': Object.freeze({
    mimeType: 'audio/mpeg',
    ext: 'mp3',
    kind: 'audio',
    bucket: 'studio-media',
    folder: 'voices',
    maxBytes: UPLOAD_SIZE_LIMITS.audio,
  }),
  'audio/mp4': Object.freeze({
    mimeType: 'audio/mp4',
    ext: 'm4a',
    kind: 'audio',
    bucket: 'studio-media',
    folder: 'voices',
    maxBytes: UPLOAD_SIZE_LIMITS.audio,
  }),
});

export const ALLOWED_UPLOAD_MIMES = Object.freeze(Object.keys(MEDIA_SPECS));

const MIME_ALIASES = Object.freeze({
  'image/jpg': 'image/jpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
});

function uploadJson(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
      ...CORS_HEADERS,
    },
  });
}

function normalizeMime(rawMime) {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!base) return '';
  return MIME_ALIASES[base] || base;
}

function asciiSlice(bytes, start, end) {
  if (!bytes || bytes.length < end) return '';
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function isJpegMagic(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPngMagic(bytes) {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function isWebpMagic(bytes) {
  return (
    bytes.length >= 12 &&
    asciiSlice(bytes, 0, 4) === 'RIFF' &&
    asciiSlice(bytes, 8, 12) === 'WEBP'
  );
}

function isIsoBmffFtypMagic(bytes) {
  return bytes.length >= 8 && asciiSlice(bytes, 4, 8) === 'ftyp';
}

function isWebmMagic(bytes) {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

function isWavMagic(bytes) {
  return (
    bytes.length >= 12 &&
    asciiSlice(bytes, 0, 4) === 'RIFF' &&
    asciiSlice(bytes, 8, 12) === 'WAVE'
  );
}

function isMp3Magic(bytes) {
  if (bytes.length >= 3 && asciiSlice(bytes, 0, 3) === 'ID3') {
    return true;
  }
  return (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2)
  );
}

/**
 * Validates that `bytes` genuinely match the magic-byte signature of `mimeType`.
 */
export function matchesMagicBytes(mimeType, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return false;
  switch (mimeType) {
    case 'image/jpeg':
      return isJpegMagic(bytes);
    case 'image/png':
      return isPngMagic(bytes);
    case 'image/webp':
      return isWebpMagic(bytes);
    case 'video/mp4':
    case 'video/quicktime':
    case 'audio/mp4':
      return isIsoBmffFtypMagic(bytes);
    case 'video/webm':
      return isWebmMagic(bytes);
    case 'audio/wav':
      return isWavMagic(bytes);
    case 'audio/mpeg':
      return isMp3Magic(bytes);
    default:
      return false;
  }
}

/**
 * Infers a canonical MIME type from magic bytes (and optional filename hint for ISO BMFF).
 */
function sniffMimeFromBytes(bytes, fileName = '') {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return '';
  if (isJpegMagic(bytes)) return 'image/jpeg';
  if (isPngMagic(bytes)) return 'image/png';
  if (isWebpMagic(bytes)) return 'image/webp';
  if (isWavMagic(bytes)) return 'audio/wav';
  if (isMp3Magic(bytes)) return 'audio/mpeg';
  if (isWebmMagic(bytes)) return 'video/webm';
  if (isIsoBmffFtypMagic(bytes)) {
    const brand = asciiSlice(bytes, 8, 12).toLowerCase();
    const lowerName = String(fileName || '').toLowerCase();
    if (brand === 'qt  ' || lowerName.endsWith('.mov')) return 'video/quicktime';
    if (brand === 'm4a ' || lowerName.endsWith('.m4a')) return 'audio/mp4';
    return 'video/mp4';
  }
  return '';
}

async function readStreamBounded(request, maxBytes) {
  const contentLengthRaw = request.headers.get('content-length');
  if (contentLengthRaw !== null) {
    const contentLength = Number(contentLengthRaw);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' });
    }
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    total += value.length;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore stream cancellation error
      }
      throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' });
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * Core handler for `/api/upload` (supports injected `db` for unit tests).
 */
export async function handleUploadRequest(context, { db = null } = {}) {
  const method = String(context?.request?.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS_HEADERS,
        'cache-control': 'public, max-age=86400',
      },
    });
  }

  if (method !== 'POST') {
    return uploadJson(
      {
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        error: 'Método no permitido. Usa POST para subir archivos multimedia.',
      },
      405,
    );
  }

  let auth;
  try {
    auth = await authenticateBearer(context.request, context.env, {
      db,
      waitUntil: context.waitUntil,
    });
  } catch (err) {
    console.error('upload_auth_error', err?.message || 'unknown');
    return uploadJson(
      { ok: false, code: 'SERVICE_UNAVAILABLE', error: 'No pudimos verificar tu sesión.' },
      503,
    );
  }

  if (!auth?.user?.id) {
    return uploadJson(
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Autenticación requerida. Envía un token `cr_live_...` o sesión válida en `Authorization: Bearer ...`.',
      },
      401,
    );
  }

  const rawContentType = String(context.request.headers.get('content-type') || '');
  const baseContentType = rawContentType.split(';')[0].trim().toLowerCase();

  let bytes;
  let spec;

  if (baseContentType === 'multipart/form-data') {
    // Reject obviously oversized multipart bodies before parsing
    const contentLength = Number(context.request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > UPLOAD_SIZE_LIMITS.video + 2 * 1024 * 1024) {
      return uploadJson(
        {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          error: 'El archivo excede el límite máximo permitido (60 MB para video, 15 MB para audio, 10 MB para imagen).',
        },
        413,
      );
    }

    let formData;
    try {
      formData = await context.request.formData();
    } catch {
      return uploadJson(
        {
          ok: false,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: 'No pudimos leer el cuerpo multipart/form-data. Envía el archivo en el campo "file".',
        },
        400,
      );
    }

    const file = formData.get('file');
    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      return uploadJson(
        {
          ok: false,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: 'Falta el archivo en el campo "file" de multipart/form-data.',
        },
        400,
      );
    }

    const declaredMime = normalizeMime(file.type);
    const hasExplicitMime = Boolean(declaredMime && declaredMime !== 'application/octet-stream');

    if (hasExplicitMime) {
      spec = MEDIA_SPECS[declaredMime] || null;
      if (!spec) {
        return uploadJson(
          {
            ok: false,
            code: 'UNSUPPORTED_MEDIA_TYPE',
            error: `Tipo MIME no soportado ("${declaredMime}"). Usa JPEG, PNG, WebP, MP4, MOV, WebM, WAV, MP3 o M4A.`,
          },
          400,
        );
      }
      if (Number.isFinite(file.size) && file.size > spec.maxBytes) {
        return uploadJson(
          {
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            kind: spec.kind,
            maxBytes: spec.maxBytes,
            error: `El archivo de ${spec.kind} excede el límite de ${Math.round(spec.maxBytes / (1024 * 1024))} MB.`,
          },
          413,
        );
      }
    } else if (Number.isFinite(file.size) && file.size > UPLOAD_SIZE_LIMITS.video) {
      return uploadJson(
        {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          maxBytes: UPLOAD_SIZE_LIMITS.video,
          error: 'El archivo excede el tamaño máximo permitido (60 MB).',
        },
        413,
      );
    }

    bytes = new Uint8Array(await file.arrayBuffer());
    if (!spec) {
      const sniffed = sniffMimeFromBytes(bytes, file.name);
      spec = MEDIA_SPECS[sniffed] || null;
      if (!spec) {
        return uploadJson(
          {
            ok: false,
            code: 'UNSUPPORTED_MEDIA_TYPE',
            error: 'Formato de archivo no reconocido o firma binaria inválida.',
          },
          400,
        );
      }
    }

    if (bytes.length > spec.maxBytes) {
      return uploadJson(
        {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          kind: spec.kind,
          maxBytes: spec.maxBytes,
          error: `El archivo de ${spec.kind} excede el límite de ${Math.round(spec.maxBytes / (1024 * 1024))} MB.`,
        },
        413,
      );
    }
  } else {
    const normalizedMime = normalizeMime(baseContentType);
    spec = MEDIA_SPECS[normalizedMime] || null;
    if (!spec) {
      return uploadJson(
        {
          ok: false,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: `Content-Type no soportado ("${baseContentType || 'none'}"). Usa JPEG, PNG, WebP, MP4, MOV, WebM, WAV, MP3, M4A o multipart/form-data.`,
        },
        400,
      );
    }

    try {
      bytes = await readStreamBounded(context.request, spec.maxBytes);
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        return uploadJson(
          {
            ok: false,
            code: 'PAYLOAD_TOO_LARGE',
            kind: spec.kind,
            maxBytes: spec.maxBytes,
            error: `El archivo de ${spec.kind} excede el límite de ${Math.round(spec.maxBytes / (1024 * 1024))} MB.`,
          },
          413,
        );
      }
      return uploadJson(
        { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'No pudimos leer el archivo enviado.' },
        400,
      );
    }
  }

  if (!bytes || bytes.length === 0 || !matchesMagicBytes(spec.mimeType, bytes)) {
    return uploadJson(
      {
        ok: false,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        error: `El contenido del archivo no coincide con una firma válida para ${spec.mimeType}.`,
      },
      400,
    );
  }

  const uploadId = crypto.randomUUID();
  const storagePath = `${auth.user.id}/${spec.folder}/${uploadId}.${spec.ext}`;

  try {
    const upload = await auth.db.storage.from(spec.bucket).upload(storagePath, bytes, {
      contentType: spec.mimeType,
      upsert: false,
    });
    if (upload?.error) {
      throw upload.error;
    }

    return uploadJson(
      {
        ok: true,
        uploadId,
        kind: spec.kind,
        bucket: spec.bucket,
        storagePath,
        mimeType: spec.mimeType,
        sizeBytes: bytes.length,
      },
      201,
    );
  } catch (err) {
    console.error('upload_storage_error', err?.code || err?.message || 'unknown');
    return uploadJson(
      {
        ok: false,
        code: 'UPLOAD_FAILED',
        error: 'No pudimos guardar el archivo en almacenamiento. Inténtalo de nuevo.',
      },
      503,
    );
  }
}

export const onRequestPost = (context) => handleUploadRequest(context);
export const onRequestOptions = (context) => handleUploadRequest(context);
export const onRequest = (context) => handleUploadRequest(context);
