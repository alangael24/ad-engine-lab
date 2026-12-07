import { json } from '../../src/backend.js';
import { apiError, authContext, readBounded, readJson, MAX_REFERENCE_BYTES, REFERENCE_BUCKET, imageType, ApiError } from '../../src/generations.js';
import { resolveReferenceLinkRequest } from '../../src/reference-url-resolver.js';

export async function onRequestPost(context) {
  try {
    const { db, user } = await authContext(context);
    const contentType = String(context.request.headers.get('content-type') || '').toLowerCase();

    if (contentType.includes('application/json')) {
      const body = await readJson(context.request, 8192);
      const rawUrl = typeof body?.url === 'string' ? body.url : (typeof body?.referenceUrl === 'string' ? body.referenceUrl : '');
      const result = await resolveReferenceLinkRequest(rawUrl, context.env, fetch, {
        preferModal: Boolean(body?.preferModal),
      });
      const { status, ...payload } = result;
      const responseBody = payload.ok ? payload : { ...payload, error: payload.message };
      return json(responseBody, status || (payload.ok ? 200 : 422));
    }

    const { data: balance, error: balanceError } = await db.from('credit_balances').select('video_credits').eq('user_id', user.id).single();
    if (balanceError) throw balanceError;
    if (balance.video_credits < 1) throw new ApiError('INSUFFICIENT_CREDITS');
    const { count, error } = await db.from('generation_references').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).gt('created_at', new Date(Date.now() - 86400000).toISOString());
    if (error) throw error; if (count >= 30) throw new ApiError('UPLOAD_LIMIT');
    const bytes = await readBounded(context.request, MAX_REFERENCE_BYTES);
    const [mime, extension] = imageType(bytes);
    if (context.request.headers.get('content-type') !== mime) throw new ApiError('INVALID_REFERENCE');
    const id = crypto.randomUUID(), storagePath = `${user.id}/${id}.${extension}`;
    const upload = await db.storage.from(REFERENCE_BUCKET).upload(storagePath, bytes, { contentType: mime, upsert: false });
    if (upload.error) throw upload.error;
    const insert = await db.rpc('register_generation_reference', { p_id:id, p_user_id:user.id, p_storage_path:storagePath, p_mime_type:mime, p_size_bytes:bytes.length });
    if (insert.error) { await db.storage.from(REFERENCE_BUCKET).remove([storagePath]); throw insert.error; }
    return json({ referenceId: id }, 201);
  } catch (error) { return apiError(error); }
}
export function onRequest() { return json({ error: 'Método no permitido.' }, 405); }
