import { dispatchModalOrchestrator } from './modal-dispatch.js';
import { rpc, UUID } from './generations.js';
import { signed } from './studio.js';

const MAX_DELIVERY_BYTES = 50 * 1024 * 1024;

export function shouldAutoDispatchGiftPreview(env = {}, order = null) {
  if (!order || !UUID.test(order.id || '')) return false;
  if (String(env?.GIFT_AUTO_PIPELINE_ENABLED || '').trim().toLowerCase() !== 'true') return false;
  if (!String(env?.MODAL_ORCHESTRATOR_URL || '').trim().startsWith('https://')) return false;
  if (order.status !== 'received') return false;
  if (order.personalization?.state === 'pending') return false;
  return true;
}

export async function dispatchGiftModalAction(env, action, payload, options = {}) {
  const allowed = ['gift_autopilot', 'gift_draft_preview', 'gift_prepare_preview', 'gift_regen_still', 'gift_render_movie'];
  if (!allowed.includes(action)) {
    throw Error('GIFT_PIPELINE_INVALID_ACTION');
  }
  const geminiApiKey = String(payload?.geminiApiKey || env?.GEMINI_API_KEY || env?.REFERENCE_FLASH_KEY || '').trim();
  const forwarded = { action, ...payload };
  if (geminiApiKey) forwarded.geminiApiKey = geminiApiKey;
  return dispatchModalOrchestrator(env, forwarded, options);
}

export function maybeAutoDispatchGiftPreview(context, order, { dispatchImpl = dispatchGiftModalAction, db = null } = {}) {
  if (!shouldAutoDispatchGiftPreview(context?.env, order)) {
    return { scheduled: false };
  }
  const autopilotOff = String(context?.env?.GIFT_AUTOPILOT_DISABLED || '').trim().toLowerCase() === 'true';
  const action = autopilotOff ? 'gift_prepare_preview' : 'gift_autopilot';
  const agyFirst = String(context?.env?.GIFT_AGY_FIRST_ENABLED || '').trim().toLowerCase() === 'true';
  const leadMs = Math.max(0, Math.min(25000, Number(context?.env?.GIFT_AGY_LEAD_MS || 15000) || 15000));

  const runDispatch = async () => {
    if (agyFirst && leadMs > 0 && db) {
      await new Promise((resolve) => setTimeout(resolve, leadMs));
      try {
        const pipe = await readGiftPipeline(db, order.id);
        const st = String(pipe?.stage || '').trim();
        if (['agy_generating', 'agy_ready', 'preparing_storyboard', 'generating_stills', 'rendering_clips', 'assembling_movie', 'delivered'].includes(st)) {
          return { dispatched: false, handledBy: 'agy_watcher', stage: st };
        }
      } catch (err) {
        console.error('[gift-pipeline] agy check failed, falling back to Modal:', err?.message || err);
      }
    }
    return dispatchImpl(context.env, action, {
      orderId: order.id,
      userId: order.user_id,
      trigger: agyFirst ? 'auto_intake_fallback' : 'auto_intake',
      imageProvider: 'nano_banana',
      voiceId: 'latam_cine_mx',
      voiceSpeed: 1.0,
      subtitlesEnabled: true,
    });
  };

  const job = runDispatch().catch((err) => {
    console.error('[gift-pipeline] auto dispatch failed:', err?.message || err);
    return { dispatched: false, error: err?.message || String(err) };
  });
  if (typeof context?.waitUntil === 'function') {
    context.waitUntil(job);
  }
  return { scheduled: true, action, agyFirst, promise: job };
}

export async function readGiftPipeline(db, orderId) {
  const q = await db.from('studio_projects').select('id,data').eq('id', orderId).maybeSingle();
  if (q.error) throw q.error;
  return q.data?.data?.giftPipeline || null;
}

export async function readHydratedPrecheckoutPreview(db, orderId) {
  const q = await db.from('studio_projects').select('id,data').eq('id', orderId).maybeSingle();
  if (q.error) throw q.error;
  const pre = q.data?.data?.giftPrecheckoutPreview;
  if (!pre || typeof pre !== 'object') return null;
  const posterUrl = await safeSign(db, 'studio-media', pre.posterPath, false);
  return { ...pre, posterUrl };
}

export async function patchGiftPipeline(db, orderId, patch) {
  const q = await db.from('studio_projects').select('id,data').eq('id', orderId).maybeSingle();
  if (q.error) throw q.error;
  const data = { ...(q.data?.data || {}) };
  const prev = { ...(data.giftPipeline || {}) };
  const next = {
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  data.giftPipeline = next;
  const up = await db.from('studio_projects').update({ data }).eq('id', orderId);
  if (up.error) throw up.error;
  return next;
}

async function safeSign(db, bucket, storagePath, download = false) {
  if (!storagePath) return null;
  try {
    return await signed(db, bucket || 'studio-media', storagePath, download);
  } catch {
    return null;
  }
}

export async function hydrateGiftPipelineMedia(db, pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return null;
  const bucket = 'studio-media';
  const [castImageUrl, candidateUrl, scenes] = await Promise.all([
    safeSign(db, bucket, pipeline.castImagePath, false),
    safeSign(db, pipeline.candidate?.bucket || bucket, pipeline.candidate?.storagePath, false),
    Promise.all(
      (pipeline.scenes || []).map(async (sc) => {
        const [imageUrl, voiceUrl, clipUrl] = await Promise.all([
          safeSign(db, bucket, sc.imagePath, false),
          safeSign(db, bucket, sc.voicePath, false),
          safeSign(db, bucket, sc.clipPath, false),
        ]);
        return {
          ...sc,
          imageUrl,
          voiceUrl,
          clipUrl,
        };
      }),
    ),
  ]);

  return {
    ...pipeline,
    castImageUrl,
    candidate: pipeline.candidate
      ? {
          ...pipeline.candidate,
          url: candidateUrl,
        }
      : null,
    scenes,
  };
}

export async function deterministicGiftAssetId(orderId, sha256Hex) {
  const bytes = new TextEncoder().encode(`${orderId}:${sha256Hex}`);
  const buf = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function deliverGiftCandidate(db, order, pipeline, { reviewNote }) {
  const cleanNote = String(reviewNote || '').trim();
  if (!cleanNote || cleanNote.length > 2000) {
    throw Error('GIFT_REVIEW_NOTE_REQUIRED');
  }
  const cand = pipeline?.candidate;
  if (!cand?.storagePath || !cand?.sha256) {
    throw Error('GIFT_CANDIDATE_MISSING');
  }
  const duration = Number(cand.durationSeconds);
  const sizeBytes = Number(cand.sizeBytes);
  if (!Number.isFinite(duration) || duration <= 0 || Math.ceil(duration) > Number(order.target_seconds)) {
    throw Error('GIFT_CANDIDATE_DURATION_INVALID');
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_DELIVERY_BYTES) {
    throw Error('GIFT_CANDIDATE_TOO_LARGE');
  }

  let currentOrder = order;
  if (currentOrder.status === 'approved') {
    currentOrder = await rpc(db, 'gift_order_operator', {
      p_id: currentOrder.id,
      p_action: 'start',
      p_expected: currentOrder.revision,
      p_data: {},
    });
  }
  if (currentOrder.status !== 'producing' && currentOrder.status !== 'ready') {
    throw Error('GIFT_ORDER_NOT_READY_TO_DELIVER');
  }

  const assetId = await deterministicGiftAssetId(currentOrder.id, cand.sha256);
  if (currentOrder.status === 'ready') {
    if (currentOrder.asset_id !== assetId) throw Error('GIFT_ALREADY_DELIVERED_DIFFERENT');
    return { order: currentOrder, assetId, alreadyDelivered: true };
  }

  const bucket = 'studio-media';
  const targetPath = `${currentOrder.user_id}/${assetId}.mp4`;
  const existingAsset = await db
    .from('studio_assets')
    .select('id')
    .eq('id', assetId)
    .eq('user_id', currentOrder.user_id)
    .maybeSingle();
  if (existingAsset.error) throw existingAsset.error;

  if (!existingAsset.data) {
    const copied = await db.storage.from(bucket).copy(cand.storagePath, targetPath);
    if (copied.error && !String(copied.error.message || '').toLowerCase().includes('already exists')) {
      throw copied.error;
    }
    await rpc(db, 'studio_write', {
      p_user_id: currentOrder.user_id,
      p_action: 'register_asset',
      p_id: assetId,
      p_data: {
        kind: 'clip',
        name: 'Mi película.mp4',
        bucket,
        storage_path: targetPath,
        mime_type: 'video/mp4',
        size_bytes: sizeBytes,
        duration_seconds: duration,
      },
      p_expected: null,
    });
  }

  const delivered = await rpc(db, 'gift_order_operator', {
    p_id: currentOrder.id,
    p_action: 'deliver',
    p_expected: currentOrder.revision,
    p_data: { assetId, reviewNote: cleanNote },
  });

  await patchGiftPipeline(db, currentOrder.id, {
    stage: 'delivered',
    deliveredAssetId: assetId,
    deliveredAt: delivered.delivered_at || new Date().toISOString(),
  });

  return { order: delivered, assetId, alreadyDelivered: false };
}
