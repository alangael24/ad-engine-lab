/**
 * CreativeRush AI — Personal API Tokens (`cr_live_...`) & Unified Bearer Auth.
 *
 * 100% WebCrypto / Cloudflare Workers compatible (zero Node built-ins).
 * Raw tokens are returned ONCE on creation and NEVER stored; only SHA-256
 * hex digests are persisted in `public.api_tokens`.
 */

import { getAuthenticatedUser, getBearerToken, getSupabaseAdmin, json } from './backend.js';
import { UUID, readBounded } from './generations.js';

export const TOKEN_PREFIX = 'cr_live_';
export const TOKEN_HEX_BYTES = 32; // 64 lowercase hex chars
export const TOKEN_PREFIX_VISIBLE_HEX = 4; // e.g. cr_live_a1b2
export const MAX_ACTIVE_TOKENS = 10;
export const DEFAULT_TOKEN_NAME = 'Default MCP / CLI Token';
export const ALLOWED_TOKEN_SCOPES = Object.freeze(['mcp', 'cli', 'ads']);

const RAW_TOKEN_RE = /^cr_live_[0-9a-f]{64}$/i;
const encoder = new TextEncoder();

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Generates a cryptographically random API token: `cr_live_<64 hex chars>`.
 */
export function generateApiToken() {
  const randomBytes = new Uint8Array(TOKEN_HEX_BYTES);
  crypto.getRandomValues(randomBytes);
  return `${TOKEN_PREFIX}${bytesToHex(randomBytes)}`;
}

/**
 * Computes the lowercase hex SHA-256 digest of a raw token using WebCrypto.
 */
export async function hashApiToken(rawToken) {
  const input = String(rawToken || '');
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Extracts the safe public prefix (`cr_live_a1b2`) from a raw token.
 */
export function extractTokenPrefix(rawToken) {
  const value = String(rawToken || '').trim();
  if (!value.startsWith(TOKEN_PREFIX)) {
    return value.slice(0, TOKEN_PREFIX.length + TOKEN_PREFIX_VISIBLE_HEX);
  }
  return value.slice(0, TOKEN_PREFIX.length + TOKEN_PREFIX_VISIBLE_HEX);
}

/**
 * Formats a token prefix (or raw token) for safe display, e.g. `cr_live_a1b2...`.
 */
export function maskToken(prefix) {
  const value = String(prefix || '').trim();
  if (!value) return `${TOKEN_PREFIX}...`;
  if (value.endsWith('...')) return value;
  const maxLen = TOKEN_PREFIX.length + TOKEN_PREFIX_VISIBLE_HEX;
  const shortened = value.length > maxLen ? value.slice(0, maxLen) : value;
  return `${shortened}...`;
}

function normalizeTokenName(rawName) {
  if (typeof rawName !== 'string') return DEFAULT_TOKEN_NAME;
  const clean = rawName.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
  return clean || DEFAULT_TOKEN_NAME;
}

function normalizeTokenScopes(rawScopes) {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    return [...ALLOWED_TOKEN_SCOPES];
  }
  const filtered = [...new Set(
    rawScopes
      .map((s) => String(s || '').trim().toLowerCase())
      .filter((s) => ALLOWED_TOKEN_SCOPES.includes(s)),
  )];
  return filtered.length > 0 ? filtered : [...ALLOWED_TOKEN_SCOPES];
}

function formatPublicTokenRecord(row) {
  const prefix = row.token_prefix || TOKEN_PREFIX;
  return {
    id: row.id,
    name: row.name || DEFAULT_TOKEN_NAME,
    prefix,
    masked: maskToken(prefix),
    scopes: Array.isArray(row.scopes) && row.scopes.length ? row.scopes : [...ALLOWED_TOKEN_SCOPES],
    lastUsedAt: row.last_used_at || null,
    createdAt: row.created_at || null,
  };
}

async function readOptionalJsonBody(request, maxBytes = 4096) {
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json') || !request.body) {
    return {};
  }
  const bytes = await readBounded(request, maxBytes);
  if (!bytes || bytes.length === 0) return {};
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw Object.assign(new Error('INVALID_JSON'), { code: 'INVALID_JSON' });
  }
}

/**
 * Authenticates an incoming HTTP request using either:
 *  1. Personal API token (`Authorization: Bearer cr_live_...`) via SHA-256 lookup in `public.api_tokens`
 *  2. Standard Supabase JWT (`Authorization: Bearer <jwt>`) via `supabase.auth.getUser()`
 *
 * Returns `{ user, authType, tokenId, scopes, db }` or `null` when unauthenticated/revoked.
 */
export async function authenticateBearer(request, env = {}, { db = null, waitUntil = null } = {}) {
  const rawToken = getBearerToken(request);
  if (!rawToken) return null;

  const supabase = db || getSupabaseAdmin(env);

  if (rawToken.startsWith(TOKEN_PREFIX)) {
    if (!RAW_TOKEN_RE.test(rawToken)) {
      return null;
    }

    const tokenHash = await hashApiToken(rawToken);
    const { data, error } = await supabase
      .from('api_tokens')
      .select('id, user_id, name, token_prefix, scopes, revoked_at')
      .eq('token_hash', tokenHash)
      .is('revoked_at', null)
      .maybeSingle();

    if (error || !data || data.revoked_at) {
      return null;
    }

    // Best-effort non-blocking update of last_used_at
    const touchLastUsed = async () => {
      try {
        await supabase
          .from('api_tokens')
          .update({ last_used_at: new Date().toISOString() })
          .eq('id', data.id)
          .is('revoked_at', null);
      } catch {
        // Non-fatal telemetry update
      }
    };
    const touchPromise = touchLastUsed();
    if (typeof waitUntil === 'function') {
      try {
        waitUntil(touchPromise);
      } catch {
        // Ignore waitUntil hook errors in non-Workers test environments
      }
    }

    return {
      user: { id: data.user_id },
      authType: 'api_token',
      tokenId: data.id,
      scopes: Array.isArray(data.scopes) && data.scopes.length ? data.scopes : [...ALLOWED_TOKEN_SCOPES],
      db: supabase,
    };
  }

  // Fallback to Supabase JWT authentication (matches src/generations.js authContext)
  const user = await getAuthenticatedUser(supabase, request);
  if (!user) return null;

  return {
    user,
    authType: 'supabase_jwt',
    tokenId: null,
    scopes: [...ALLOWED_TOKEN_SCOPES],
    db: supabase,
  };
}

/**
 * Handles `/api/tokens` CRUD lifecycle:
 *  - GET    /api/tokens            -> list active tokens (never hashes)
 *  - POST   /api/tokens            -> create a new `cr_live_...` token (max 10 active)
 *  - DELETE /api/tokens?id=<uuid>  -> revoke a token scoped to the authenticated user
 */
export async function handleTokensRequest(context, { db = null } = {}) {
  const method = String(context?.request?.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Método no permitido.' }, 405);
  }

  let auth;
  try {
    auth = await authenticateBearer(context.request, context.env, {
      db,
      waitUntil: context.waitUntil,
    });
  } catch (err) {
    console.error('api_tokens_auth_error', err?.message || 'unknown');
    return json({ ok: false, code: 'SERVICE_UNAVAILABLE', error: 'No pudimos verificar tu sesión.' }, 503);
  }

  if (!auth?.user?.id) {
    return json(
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Inicia sesión o envía un token Bearer válido para administrar tus API tokens.',
      },
      401,
    );
  }

  const supabase = auth.db;
  const userId = auth.user.id;

  try {
    if (method === 'GET') {
      const { data, error } = await supabase
        .from('api_tokens')
        .select('id, name, token_prefix, scopes, last_used_at, created_at')
        .eq('user_id', userId)
        .is('revoked_at', null)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const tokens = (data || []).map(formatPublicTokenRecord);
      return json({ ok: true, tokens }, 200);
    }

    if (method === 'POST') {
      let body;
      try {
        body = await readOptionalJsonBody(context.request, 4096);
      } catch {
        return json({ ok: false, code: 'INVALID_JSON', error: 'El cuerpo JSON no es válido.' }, 400);
      }

      const name = normalizeTokenName(body.name);
      const scopes = normalizeTokenScopes(body.scopes);

      const { count, error: countError } = await supabase
        .from('api_tokens')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('revoked_at', null);

      if (countError) throw countError;
      if (Number(count || 0) >= MAX_ACTIVE_TOKENS) {
        return json(
          {
            ok: false,
            code: 'TOKEN_LIMIT_REACHED',
            error: `Alcanzaste el máximo de ${MAX_ACTIVE_TOKENS} tokens activos. Revoca uno antes de crear otro.`,
          },
          429,
        );
      }

      const rawToken = generateApiToken();
      const tokenHash = await hashApiToken(rawToken);
      const tokenPrefix = extractTokenPrefix(rawToken);

      const { data: inserted, error: insertError } = await supabase
        .from('api_tokens')
        .insert({
          user_id: userId,
          name,
          token_prefix: tokenPrefix,
          token_hash: tokenHash,
          scopes,
        })
        .select('id, name, token_prefix, scopes, created_at')
        .single();

      if (insertError) throw insertError;

      return json(
        {
          ok: true,
          token: rawToken,
          record: {
            id: inserted.id,
            name: inserted.name,
            prefix: inserted.token_prefix,
            masked: maskToken(inserted.token_prefix),
            scopes: inserted.scopes,
            createdAt: inserted.created_at,
          },
          warning: 'Guarda este token ahora; no se volverá a mostrar.',
        },
        201,
      );
    }

    if (method === 'DELETE') {
      const url = new URL(context.request.url);
      let tokenId = (url.searchParams.get('id') || '').trim();
      if (!tokenId) {
        try {
          const body = await readOptionalJsonBody(context.request, 2048);
          tokenId = String(body.id || '').trim();
        } catch {
          return json({ ok: false, code: 'INVALID_JSON', error: 'El cuerpo JSON no es válido.' }, 400);
        }
      }

      if (!UUID.test(tokenId)) {
        return json(
          { ok: false, code: 'INVALID_TOKEN_ID', error: 'Proporciona un UUID de token válido.' },
          400,
        );
      }

      const revokedAt = new Date().toISOString();
      const { data: updated, error: updateError } = await supabase
        .from('api_tokens')
        .update({ revoked_at: revokedAt })
        .eq('id', tokenId)
        .eq('user_id', userId)
        .is('revoked_at', null)
        .select('id, revoked_at')
        .maybeSingle();

      if (updateError) throw updateError;
      if (!updated) {
        return json(
          { ok: false, code: 'TOKEN_NOT_FOUND', error: 'No encontramos ese token activo en tu cuenta.' },
          404,
        );
      }

      return json({ ok: true, id: updated.id, revokedAt: updated.revoked_at }, 200);
    }

    return json({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Método no permitido.' }, 405);
  } catch (err) {
    console.error('api_tokens_handler_error', err?.code || err?.message || 'unknown');
    return json(
      { ok: false, code: 'SERVICE_UNAVAILABLE', error: 'No pudimos completar la operación de tokens.' },
      503,
    );
  }
}
