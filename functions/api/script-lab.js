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
import { readJson, UUID } from '../../src/generations.js';
import { generateScriptLab } from '../../src/modal-dispatch.js';
import { buildReferenceBlueprint } from '../../src/reference-blueprint.js';
import {
  HOOK_ANGLE_META,
  SCRIPT_TONES,
  applyHookVariant,
  buildBlueprintTemplateScript,
  resolveScriptTone,
  scoreScriptQuality,
} from '../../src/script-engine-v2.js';

async function resolveScriptLabBlueprint(body, { db = null, userId = null } = {}) {
  if (body?.referenceBlueprint && typeof body.referenceBlueprint === 'object') {
    return buildReferenceBlueprint(body.referenceBlueprint, {
      transcript: body.referenceTranscript || null,
      cutTimestamps: body.cutTimestamps ?? null,
      durationSec: body.referenceDurationSec ?? null,
    });
  }
  if (body?.referenceAnalysis && typeof body.referenceAnalysis === 'object') {
    return buildReferenceBlueprint(body.referenceAnalysis, {
      transcript: body.referenceTranscript || body.referenceAnalysis?.transcript || null,
      cutTimestamps: body.cutTimestamps ?? null,
      durationSec: body.referenceDurationSec ?? null,
    });
  }
  if (!db || !userId) return null;

  const refAnalysisId = String(body?.referenceAnalysisId || '').trim();
  if (UUID.test(refAnalysisId)) {
    try {
      const res = await db
        .from('studio_reference_analyses')
        .select('result,transcript,source')
        .eq('id', refAnalysisId)
        .eq('user_id', userId)
        .maybeSingle();
      if (res?.data?.result) {
        return buildReferenceBlueprint(res.data.result, {
          transcript: res.data.transcript || null,
          source: res.data.source || null,
          durationSec: res.data.source?.duration ?? null,
        });
      }
    } catch {}
  }

  const projectId = String(body?.projectId || '').trim();
  if (UUID.test(projectId)) {
    try {
      const res = await db
        .from('studio_reference_analyses')
        .select('result,transcript,source')
        .eq('project_id', projectId)
        .eq('user_id', userId)
        .eq('status', 'completed')
        .order('created_at', { ascending: false })
        .limit(1);
      const latest = res?.data?.[0];
      if (latest?.result) {
        return buildReferenceBlueprint(latest.result, {
          transcript: latest.transcript || null,
          source: latest.source || null,
          durationSec: latest.source?.duration ?? null,
        });
      }
    } catch {}
  }
  return null;
}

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
        tone: body?.tone || null,
      });
      return json({ ok: true, quality });
    }

    const brief = String(body?.brief || '').trim();
    const hookAngle = body?.hookAngle ? String(body.hookAngle).trim() : null;
    const requestedTone = body?.tone ? String(body.tone).trim() : null;
    const targetSeconds = Math.max(15, Math.min(180, Number(body?.targetSeconds || 45) || 45));

    // Resolve inline referenceBlueprint / referenceAnalysis (available even without auth for blueprint preview)
    let referenceBlueprint = await resolveScriptLabBlueprint(body);
    let adFormatId = body?.adFormatId ? String(body.adFormatId).trim() : referenceBlueprint?.scriptDNA?.matchedFormatId || null;
    let styleModule = body?.styleModule ? String(body.styleModule).trim() : referenceBlueprint?.visualDNA?.recommendedStyleModule || null;

    if (action === 'blueprint') {
      const resolvedTone = resolveScriptTone(requestedTone, { hasReferenceBlueprint: Boolean(referenceBlueprint) });
      let result = buildBlueprintTemplateScript({
        brief,
        formatId: adFormatId || 'ugc_pas_confession',
        styleModule,
        targetSeconds,
        referenceBlueprint,
      });
      result = { ...result, tone: resolvedTone };
      if (hookAngle) result = applyHookVariant(result, hookAngle);
      return json({
        ok: true,
        tones: Object.values(SCRIPT_TONES),
        hookAngles: HOOK_ANGLE_META,
        ...(referenceBlueprint ? { referenceBlueprint } : {}),
        script: result,
      });
    }

    if (!brief) {
      return json({ ok: false, code: 'BRIEF_REQUIRED', error: 'Describe primero tu producto o idea.' }, 400);
    }

    // Require valid session for live LLM generation to protect API credits; anonymous callers still get blueprint preview.
    let isAuthed = false;
    let db = null;
    let user = null;
    const token = getBearerToken(context.request);
    if (token && context.env?.SUPABASE_URL && context.env?.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        db = getSupabaseAdmin(context.env);
        user = await getAuthenticatedUser(db, context.request);
        isAuthed = Boolean(user?.id);
      } catch {
        isAuthed = false;
      }
    }

    if (isAuthed && !referenceBlueprint) {
      referenceBlueprint = await resolveScriptLabBlueprint(body, { db, userId: user.id });
      if (!adFormatId && referenceBlueprint?.scriptDNA?.matchedFormatId) {
        adFormatId = referenceBlueprint.scriptDNA.matchedFormatId;
      }
      if (!styleModule && referenceBlueprint?.visualDNA?.recommendedStyleModule) {
        styleModule = referenceBlueprint.visualDNA.recommendedStyleModule;
      }
    }

    const resolvedTone = resolveScriptTone(requestedTone, { hasReferenceBlueprint: Boolean(referenceBlueprint) });
    if (!isAuthed) {
      let preview = buildBlueprintTemplateScript({
        brief,
        formatId: adFormatId || 'ugc_pas_confession',
        styleModule,
        targetSeconds,
        referenceBlueprint,
      });
      preview = { ...preview, tone: resolvedTone };
      if (hookAngle) preview = applyHookVariant(preview, hookAngle);
      return json({
        ok: true,
        requiresAuthForLlm: true,
        tones: Object.values(SCRIPT_TONES),
        hookAngles: HOOK_ANGLE_META,
        ...(referenceBlueprint ? { referenceBlueprint } : {}),
        script: preview,
      });
    }

    const result = await generateScriptLab(context.env, {
      brief,
      styleModule,
      adFormatId,
      hookAngle,
      tone: resolvedTone,
      referenceBlueprint,
      targetSeconds,
    });

    return json({
      ok: true,
      tones: Object.values(SCRIPT_TONES),
      hookAngles: HOOK_ANGLE_META,
      ...(referenceBlueprint ? { referenceBlueprint } : {}),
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
