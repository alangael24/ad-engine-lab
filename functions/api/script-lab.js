/**
 * CreativeRush AI — Script Lab v2 API (`/api/script-lab`).
 *
 * POST /api/script-lab
 *   Actions:
 *     - "score":     Deterministic direct-response quality score (0-100) for any edited scenes.
 *     - "blueprint": Instant zero-cost structured beat outline + 3 hook templates for a format.
 *     - "generate":  Full 2-Stage Copywriter + Quality Gate + Storyboard Director pipeline
 *                    (uses authenticated user when available; falls back transparently to the
 *                    editable format blueprint if external LLM providers are depleted).
 */
import { getAuthenticatedUser, getBearerToken, getSupabaseAdmin, json } from '../../src/backend.js';
import { readJson } from '../../src/generations.js';
import { generateScriptLab } from '../../src/modal-dispatch.js';
import {
  HOOK_ANGLE_META,
  applyHookVariant,
  buildBlueprintTemplateScript,
  scoreScriptQuality,
} from '../../src/script-engine-v2.js';

export async function onRequestPost(context) {
  try {
    const body = await readJson(context.request, 80000);
    const action = String(body?.action || 'generate').trim().toLowerCase();

    if (action === 'score') {
      const scenes = Array.isArray(body?.scenes) ? body.scenes : [];
      const quality = scoreScriptQuality(scenes, {
        targetSeconds: Number(body?.targetSeconds || 45),
        formatId: body?.adFormatId || null,
        styleModule: body?.styleModule || null,
      });
      return json({ ok: true, quality });
    }

    const brief = String(body?.brief || '').trim();
    const adFormatId = body?.adFormatId ? String(body.adFormatId).trim() : null;
    const styleModule = body?.styleModule ? String(body.styleModule).trim() : null;
    const hookAngle = body?.hookAngle ? String(body.hookAngle).trim() : null;
    const targetSeconds = Math.max(15, Math.min(180, Number(body?.targetSeconds || 45) || 45));

    if (action === 'blueprint') {
      let result = buildBlueprintTemplateScript({
        brief,
        formatId: adFormatId || 'ugc_pas_confession',
        styleModule,
        targetSeconds,
      });
      if (hookAngle) result = applyHookVariant(result, hookAngle);
      return json({ ok: true, hookAngles: HOOK_ANGLE_META, script: result });
    }

    if (!brief) {
      return json({ ok: false, code: 'BRIEF_REQUIRED', error: 'Describe primero tu producto o idea.' }, 400);
    }

    // Require valid session for live LLM generation to protect API credits; anonymous callers still get blueprint preview.
    let isAuthed = false;
    const token = getBearerToken(context.request);
    if (token && context.env?.SUPABASE_URL && context.env?.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const db = getSupabaseAdmin(context.env);
        const user = await getAuthenticatedUser(db, context.request);
        isAuthed = Boolean(user?.id);
      } catch {
        isAuthed = false;
      }
    }

    if (!isAuthed) {
      let preview = buildBlueprintTemplateScript({
        brief,
        formatId: adFormatId || 'ugc_pas_confession',
        styleModule,
        targetSeconds,
      });
      if (hookAngle) preview = applyHookVariant(preview, hookAngle);
      return json({
        ok: true,
        requiresAuthForLlm: true,
        hookAngles: HOOK_ANGLE_META,
        script: preview,
      });
    }

    const result = await generateScriptLab(context.env, {
      brief,
      styleModule,
      adFormatId,
      hookAngle,
      referenceBlueprint: body?.referenceBlueprint || null,
      targetSeconds,
    });

    return json({
      ok: true,
      hookAngles: HOOK_ANGLE_META,
      script: result,
    });
  } catch (err) {
    return json(
      {
        ok: false,
        code: err?.code || 'SCRIPT_LAB_ERROR',
        error: 'No pudimos generar el guion en este momento. Intenta de nuevo.',
      },
      400,
    );
  }
}
