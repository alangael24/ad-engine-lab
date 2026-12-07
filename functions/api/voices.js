/**
 * CreativeRush AI — Biblioteca de Voces API (`/api/voices`).
 *
 * GET  /api/voices  — Publicly cacheable catalog of verified LATAM voices + filter facets.
 *                     Supports optional `?gender=`, `?tag=`, `?search=` query params.
 *                     When called with a valid Bearer token, enriches the response with
 *                     `voiceClonesQuota` and `customVoices` without ever failing anonymous callers.
 * POST /api/voices  — Authenticated short preview synthesis (`<= 220` chars) for any library voice.
 */
import { getAuthenticatedUser, getBearerToken, getSupabaseAdmin, json } from '../../src/backend.js';
import { postTtsPreview } from '../../src/tts-gateway.js';
import {
  DEFAULT_VOICE_ID,
  VOICE_LIBRARY,
  getVoiceLibraryFilters,
  listVoices,
} from '../../src/voice-library.js';

function catalogResponse(payload, isPrivate) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': isPrivate ? 'private, no-store, max-age=0' : 'public, max-age=300',
      vary: 'Authorization',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function readOptionalUserVoiceEntitlements(context) {
  const token = getBearerToken(context.request);
  if (!token || !context.env?.SUPABASE_URL || !context.env?.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }

  try {
    const db = getSupabaseAdmin(context.env);
    const user = await getAuthenticatedUser(db, context.request);
    if (!user) return null;

    const [balanceRes, assetsRes] = await Promise.all([
      db
        .from('credit_balances')
        .select('voice_clones_quota')
        .eq('user_id', user.id)
        .maybeSingle(),
      db
        .from('studio_assets')
        .select('id, name, storage_path, mime_type, duration_seconds, created_at')
        .eq('user_id', user.id)
        .eq('kind', 'voice')
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    const voiceClonesQuota =
      !balanceRes.error && Number.isFinite(Number(balanceRes.data?.voice_clones_quota))
        ? Math.max(0, Number(balanceRes.data.voice_clones_quota))
        : 0;

    const customVoices =
      !assetsRes.error && Array.isArray(assetsRes.data)
        ? assetsRes.data.map((row) => ({
            id: row.id,
            name: row.name || 'Voz clonada',
            storagePath: row.storage_path || '',
            mimeType: row.mime_type || 'audio/wav',
            durationSeconds: row.duration_seconds ?? null,
            createdAt: row.created_at || null,
            isCustomClone: true,
          }))
        : [];

    return {
      voiceClonesQuota,
      voiceClonesUsed: customVoices.length,
      voiceClonesRemaining: Math.max(0, voiceClonesQuota - customVoices.length),
      customVoices,
    };
  } catch {
    return null;
  }
}

export async function onRequestGet(context) {
  const url = context?.request?.url ? new URL(context.request.url) : null;
  const gender = url?.searchParams.get('gender') || '';
  const tag = url?.searchParams.get('tag') || '';
  const search = url?.searchParams.get('search') || '';

  const hasFilters = Boolean(gender || tag || search);
  const voices = hasFilters ? listVoices({ gender, tag, search }) : VOICE_LIBRARY;

  const payload = {
    ok: true,
    voices,
    defaultVoiceId: DEFAULT_VOICE_ID,
    filters: getVoiceLibraryFilters(),
  };

  const entitlements = await readOptionalUserVoiceEntitlements(context);
  if (entitlements) {
    Object.assign(payload, entitlements);
    return catalogResponse(payload, true);
  }

  return catalogResponse(payload, false);
}

export async function onRequestPost(context) {
  return postTtsPreview(context, { libraryOnly: true });
}

export function onRequest() {
  return json({ ok: false, error: 'Método no permitido.' }, 405);
}
