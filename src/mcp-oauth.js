/**
 * CreativeRush AI — Hosted MCP OAuth 2.1 + PKCE (S256) + Dynamic Client Registration.
 *
 * Implements the official MCP Authorization specification (RFC 9728, RFC 8414,
 * RFC 7591, RFC 7636) using 100% WebCrypto stateless HMAC-signed client/code
 * envelopes and persists issued access tokens in existing `public.api_tokens`
 * (`cr_live_...`) so every connected AI assistant is revocable in 1 click from `/cuenta/`.
 */

import {
  authenticateBearer,
  extractTokenPrefix,
  generateApiToken,
  hashApiToken,
} from './api-tokens.js';
import { getSupabaseAdmin } from './backend.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CODE_TTL_SECONDS = 300;
const CLIENT_ID_PREFIX = 'croa_';
const AUTH_CODE_PREFIX = 'crac_';

const CORS_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, accept',
  'cache-control': 'no-store',
});

function jsonResp(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

export function oauthPreflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function resolveOrigin(request, env = {}) {
  const configured = String(env?.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured.startsWith('https://')) return configured;
  try {
    const u = new URL(request.url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'https://creativerushai.com';
  }
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function getSigningKey(env = {}) {
  const secret = String(
    env?.OAUTH_SIGNING_SECRET ||
      env?.SUPABASE_SERVICE_ROLE_KEY ||
      env?.MODAL_WORKER_SECRET ||
      '',
  ).trim();
  if (!secret) throw new Error('OAUTH_SIGNING_SECRET_MISSING');
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(`creativerush-mcp-oauth-v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function signPayload(prefix, obj, env) {
  const key = await getSigningKey(env);
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(obj)));
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(`${prefix}${payloadB64}`));
  return `${prefix}${payloadB64}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

async function verifyPayload(prefix, token, env) {
  const raw = String(token || '').trim();
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = rest.slice(0, dot);
  const sigB64 = rest.slice(dot + 1);
  if (!payloadB64 || !sigB64) return null;
  try {
    const key = await getSigningKey(env);
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(sigB64),
      encoder.encode(`${prefix}${payloadB64}`),
    );
    if (!ok) return null;
    return JSON.parse(decoder.decode(fromBase64Url(payloadB64)));
  } catch {
    return null;
  }
}

export function isValidRedirectUri(rawUri) {
  const s = String(rawUri || '').trim();
  if (!s || s.length > 512) return false;
  try {
    const u = new URL(s);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    ) {
      return true;
    }
    if (['cursor:', 'vscode:', 'claude:', 'creativerush:'].includes(u.protocol)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function verifyPkceS256(codeVerifier, expectedChallenge) {
  const verifier = String(codeVerifier || '').trim();
  const challenge = String(expectedChallenge || '').trim();
  if (verifier.length < 43 || verifier.length > 128 || !challenge) return false;
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  const computed = toBase64Url(new Uint8Array(digest));
  return computed === challenge;
}

// ---------------------------------------------------------------------------
// 1. RFC 9728 — Protected Resource Metadata
// ---------------------------------------------------------------------------
export function handleProtectedResourceMetadata(context) {
  if (context.request.method === 'OPTIONS') return oauthPreflight();
  const origin = resolveOrigin(context.request, context.env);
  return jsonResp({
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp', 'ads'],
    resource_name: 'CreativeRush AI MCP',
    resource_documentation: `${origin}/mcp/`,
  });
}

// ---------------------------------------------------------------------------
// 2. RFC 8414 — Authorization Server Metadata
// ---------------------------------------------------------------------------
export function handleAuthorizationServerMetadata(context) {
  if (context.request.method === 'OPTIONS') return oauthPreflight();
  const origin = resolveOrigin(context.request, context.env);
  return jsonResp({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['mcp', 'ads'],
    service_documentation: `${origin}/mcp/`,
  });
}

// ---------------------------------------------------------------------------
// 3. RFC 7591 — Dynamic Client Registration (`POST /oauth/register`)
// ---------------------------------------------------------------------------
export async function handleOAuthRegister(context) {
  if (context.request.method === 'OPTIONS') return oauthPreflight();
  if (context.request.method !== 'POST') {
    return jsonResp({ error: 'invalid_request', error_description: 'POST required' }, 405);
  }
  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResp({ error: 'invalid_client_metadata', error_description: 'Invalid JSON body' }, 400);
  }

  const rawRedirects = Array.isArray(body?.redirect_uris) ? body.redirect_uris : [];
  const redirectUris = [...new Set(rawRedirects.map((u) => String(u || '').trim()).filter(isValidRedirectUri))].slice(0, 8);
  if (redirectUris.length === 0) {
    return jsonResp(
      { error: 'invalid_redirect_uri', error_description: 'At least one valid HTTPS or localhost redirect_uri is required.' },
      400,
    );
  }

  const clientName = String(body?.client_name || 'AI Assistant')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 48) || 'AI Assistant';

  const issuedAt = Math.floor(Date.now() / 1000);
  const clientId = await signPayload(
    CLIENT_ID_PREFIX,
    { n: clientName, r: redirectUris, iat: issuedAt },
    context.env,
  );

  return jsonResp(
    {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// 4. Consent Approval (`POST /api/oauth/approve`)
// ---------------------------------------------------------------------------
export async function handleOAuthApprove(context) {
  if (context.request.method === 'OPTIONS') return oauthPreflight();
  if (context.request.method !== 'POST') {
    return jsonResp({ ok: false, error: 'method_not_allowed' }, 405);
  }

  const auth = await authenticateBearer(context.request, context.env, {
    waitUntil: context.waitUntil,
  });
  if (!auth?.user?.id) {
    return jsonResp({ ok: false, error: 'unauthorized', message: 'Inicia sesión para autorizar el conector.' }, 401);
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResp({ ok: false, error: 'invalid_json' }, 400);
  }

  const clientId = String(body?.client_id || '').trim();
  const redirectUri = String(body?.redirect_uri || '').trim();
  const codeChallenge = String(body?.code_challenge || '').trim();
  const codeChallengeMethod = String(body?.code_challenge_method || 'S256').trim();
  const state = typeof body?.state === 'string' ? body.state.slice(0, 512) : '';
  const scope = String(body?.scope || 'mcp ads').trim().slice(0, 64) || 'mcp ads';

  if (!clientId || !isValidRedirectUri(redirectUri)) {
    return jsonResp({ ok: false, error: 'invalid_request', message: 'client_id o redirect_uri inválido.' }, 400);
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return jsonResp({ ok: false, error: 'invalid_request', message: 'Se requiere PKCE con método S256.' }, 400);
  }

  let clientName = 'AI Assistant';
  if (clientId.startsWith(CLIENT_ID_PREFIX)) {
    const clientData = await verifyPayload(CLIENT_ID_PREFIX, clientId, context.env);
    if (!clientData || !Array.isArray(clientData.r) || !clientData.r.includes(redirectUri)) {
      return jsonResp({ ok: false, error: 'invalid_client', message: 'redirect_uri no coincide con el cliente registrado.' }, 400);
    }
    clientName = String(clientData.n || 'AI Assistant').slice(0, 48);
  } else {
    // Allow clean first-party CLI/IDE client IDs with strict localhost/known redirect URIs
    const u = new URL(redirectUri);
    const allowedFirstParty =
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1' ||
      u.hostname.endsWith('.claude.ai') ||
      u.hostname === 'claude.ai' ||
      u.hostname === 'chatgpt.com' ||
      u.hostname.endsWith('.openai.com') ||
      u.hostname === 'cursor.com' ||
      u.protocol === 'cursor:';
    if (!allowedFirstParty) {
      return jsonResp({ ok: false, error: 'invalid_client', message: 'Cliente OAuth no registrado.' }, 400);
    }
    clientName = clientId.replace(/[^a-zA-Z0-9 _.-]/g, '').slice(0, 40) || 'AI Assistant';
  }

  const now = Math.floor(Date.now() / 1000);
  const code = await signPayload(
    AUTH_CODE_PREFIX,
    {
      uid: auth.user.id,
      cid: clientId,
      cn: clientName,
      ru: redirectUri,
      cc: codeChallenge,
      sc: scope,
      exp: now + CODE_TTL_SECONDS,
      jti: crypto.randomUUID(),
    },
    context.env,
  );

  const dest = new URL(redirectUri);
  dest.searchParams.set('code', code);
  if (state) dest.searchParams.set('state', state);

  return jsonResp({
    ok: true,
    clientName,
    redirectTo: dest.toString(),
  });
}

// ---------------------------------------------------------------------------
// 5. Token Exchange (`POST /oauth/token`)
// ---------------------------------------------------------------------------
async function parseTokenRequestBody(request) {
  const ct = String(request.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    return await request.json();
  }
  const raw = await request.text();
  const params = new URLSearchParams(raw);
  return Object.fromEntries(params.entries());
}

export async function handleOAuthToken(context) {
  if (context.request.method === 'OPTIONS') return oauthPreflight();
  if (context.request.method !== 'POST') {
    return jsonResp({ error: 'invalid_request', error_description: 'POST required' }, 405);
  }

  let body;
  try {
    body = await parseTokenRequestBody(context.request);
  } catch {
    return jsonResp({ error: 'invalid_request', error_description: 'Malformed request body' }, 400);
  }

  const grantType = String(body?.grant_type || '').trim();
  if (grantType !== 'authorization_code') {
    return jsonResp({ error: 'unsupported_grant_type', error_description: 'Only authorization_code is supported.' }, 400);
  }

  const code = String(body?.code || '').trim();
  const redirectUri = String(body?.redirect_uri || '').trim();
  const clientId = String(body?.client_id || '').trim();
  const codeVerifier = String(body?.code_verifier || '').trim();

  const payload = await verifyPayload(AUTH_CODE_PREFIX, code, context.env);
  const now = Math.floor(Date.now() / 1000);
  if (!payload || !payload.uid || !payload.exp || payload.exp < now) {
    return jsonResp({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired.' }, 400);
  }
  if (redirectUri && payload.ru !== redirectUri) {
    return jsonResp({ error: 'invalid_grant', error_description: 'redirect_uri mismatch.' }, 400);
  }
  if (clientId && payload.cid !== clientId) {
    return jsonResp({ error: 'invalid_grant', error_description: 'client_id mismatch.' }, 400);
  }

  const pkceOk = await verifyPkceS256(codeVerifier, payload.cc);
  if (!pkceOk) {
    return jsonResp({ error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' }, 400);
  }

  const db = getSupabaseAdmin(context.env);
  const tokenName = `MCP OAuth · ${String(payload.cn || 'AI Assistant').slice(0, 48)}`;

  // Keep active tokens cleanly under cap by revoking older OAuth tokens for the same client
  try {
    const existing = await db
      .from('api_tokens')
      .select('id, name, created_at')
      .eq('user_id', payload.uid)
      .is('revoked_at', null)
      .order('created_at', { ascending: true });
    const rows = existing?.data || [];
    if (rows.length >= 10) {
      const candidate = rows.find((r) => r.name === tokenName) || rows.find((r) => String(r.name || '').startsWith('MCP OAuth'));
      if (candidate?.id) {
        await db
          .from('api_tokens')
          .update({ revoked_at: new Date().toISOString() })
          .eq('id', candidate.id);
      }
    }
  } catch {}

  const rawToken = generateApiToken();
  const tokenHash = await hashApiToken(rawToken);
  const tokenPrefix = extractTokenPrefix(rawToken);

  const ins = await db.from('api_tokens').insert({
    user_id: payload.uid,
    name: tokenName,
    token_hash: tokenHash,
    token_prefix: tokenPrefix,
    scopes: ['mcp', 'ads'],
  });
  if (ins.error) {
    return jsonResp({ error: 'server_error', error_description: 'Could not issue access token.' }, 500);
  }

  return jsonResp({
    access_token: rawToken,
    token_type: 'Bearer',
    scope: payload.sc || 'mcp ads',
  });
}
