/**
 * CreativeRush Multi-Tier H3 Video Router:
 *   1. Modal H3LightX2VWorker (H100 -> H200 -> A100-80GB, LightX2V + 8-step v1.2, ~$4.45-$5.15 MXN/ad)
 *   2. Modal H3VideoWorker (H100 -> H200 -> A100-80GB, ComfyUI fallback, ~$9 MXN/ad)
 *   3. fal.ai H3 Max Turbo API (Emergency burst fallback, $0.025/s 480p / $0.04/s 768p, <5s latency)
 *
 * Enforces Smart Resolution Routing automatically:
 *   - Product hero / close-up label scenes -> 720p/768p native
 *   - Story / UGC / Pixar / LEGO / Skeleton -> 480p + 2D AI Upscaler (verified visually equivalent, 2x faster)
 */

export const DEFAULT_FAL_H3_ENDPOINT = 'https://fal.run/fal-ai/minimax-h3/image-to-video';

export function chooseVideoResolution({ sceneRole = 'story', isProduct = false, forceHd = false } = {}) {
  const role = String(sceneRole || '').toLowerCase();
  if (forceHd || isProduct || role.includes('product') || role.includes('label') || role.includes('pack')) {
    return { resolution: '720p', falResolution: '768p', upscale2d: false };
  }
  return { resolution: '480p', falResolution: '480p', upscale2d: true };
}

export async function generateH3ClipWithFallback(job, env = {}, fetchImpl = fetch) {
  const resPlan = chooseVideoResolution({
    sceneRole: job.sceneRole,
    isProduct: job.isProduct,
    forceHd: job.forceHd,
  });

  const modalPayload = {
    id: job.id,
    prompt: job.prompt,
    referenceUrl: job.referenceUrl || null,
    lastFrameUrl: job.lastFrameUrl || null,
    durationSeconds: Number(job.durationSeconds || 3.2),
    resolution: job.resolution || resPlan.resolution,
    aspectRatio: job.aspectRatio || '9:16',
    upscale2d: resPlan.upscale2d,
    uploadUrl: job.uploadUrl || null,
  };

  const errors = [];

  // Tier 1: Modal LightX2V Primary (H100 -> H200 -> A100-80GB)
  if (env.MODAL_H3_LIGHTX2V_URL) {
    try {
      const res = await fetchImpl(env.MODAL_H3_LIGHTX2V_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.MODAL_WORKER_SECRET ? { authorization: `Bearer ${env.MODAL_WORKER_SECRET}` } : {}),
        },
        body: JSON.stringify(modalPayload),
        signal: AbortSignal.timeout(180000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && !data.error) {
          return { ok: true, provider: 'modal_lightx2v', resolution: modalPayload.resolution, ...data };
        }
        errors.push(`modal_lightx2v:${data?.error || 'empty'}`);
      } else {
        errors.push(`modal_lightx2v:http_${res.status}`);
      }
    } catch (err) {
      errors.push(`modal_lightx2v:${err.name || 'error'}`);
    }
  }

  // Tier 2: Modal ComfyUI Fallback (H100 -> H200 -> A100-80GB)
  if (env.MODAL_H3_COMFY_URL) {
    try {
      const res = await fetchImpl(env.MODAL_H3_COMFY_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(env.MODAL_WORKER_SECRET ? { authorization: `Bearer ${env.MODAL_WORKER_SECRET}` } : {}),
        },
        body: JSON.stringify(modalPayload),
        signal: AbortSignal.timeout(240000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && !data.error) {
          return { ok: true, provider: 'modal_comfy', resolution: modalPayload.resolution, ...data };
        }
        errors.push(`modal_comfy:${data?.error || 'empty'}`);
      } else {
        errors.push(`modal_comfy:http_${res.status}`);
      }
    } catch (err) {
      errors.push(`modal_comfy:${err.name || 'error'}`);
    }
  }

  // Tier 3: fal.ai H3 Max Turbo API Emergency Fallback (fast, zero queue)
  if (env.FAL_KEY) {
    try {
      const falEndpoint = env.FAL_H3_ENDPOINT || DEFAULT_FAL_H3_ENDPOINT;
      const res = await fetchImpl(falEndpoint, {
        method: 'POST',
        headers: {
          authorization: `Key ${env.FAL_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          prompt: job.prompt,
          image_url: job.referenceUrl || undefined,
          end_image_url: job.lastFrameUrl || undefined,
          duration: modalPayload.durationSeconds <= 4 ? '4' : '6',
          resolution: resPlan.falResolution,
          aspect_ratio: modalPayload.aspectRatio,
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (res.ok) {
        const data = await res.json();
        const videoUrl = data?.video?.url || data?.url || null;
        if (videoUrl) {
          return { ok: true, provider: 'fal_h3_turbo', resolution: resPlan.falResolution, videoUrl, raw: data };
        }
        errors.push('fal_h3_turbo:missing_video_url');
      } else {
        errors.push(`fal_h3_turbo:http_${res.status}`);
      }
    } catch (err) {
      errors.push(`fal_h3_turbo:${err.name || 'error'}`);
    }
  }

  throw Object.assign(new Error('H3_ALL_PROVIDERS_FAILED'), {
    code: 'H3_ALL_PROVIDERS_FAILED',
    attempts: errors,
  });
}
