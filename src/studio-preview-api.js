import { json } from './backend.js';
import { authContext, readJson, rpc, UUID } from './generations.js';
import {
  analyzeProductLabelWithOpenAI,
  dispatchModalOrchestrator,
  generateScriptWithOpenAI,
} from './modal-dispatch.js';
import { own, signed } from './studio.js';
import { ensureServerlessWorkerHeartbeat, productionAccess, productionError, publicProduction } from './studio-production.js';
import { secondsBalance } from './video-packages.js';
import { listPublicStyleModules, resolveStyleDirection } from './style-modules.js';
import { getAdFormatById } from './ad-formats.js';
import { buildReferenceBlueprint } from './reference-blueprint.js';
import {
  canStartStoryboardPreview,
  createStoryboardPreviewState,
  toggleSceneTransition,
  requestSceneStillRegen,
  approveStoryboardForAnimation,
} from './still-approval-gate.js';

async function hydratePreviewSignedUrls(db, preview) {
  if (!preview || typeof preview !== 'object') return preview;
  const hydrated = { ...preview };
  if (hydrated.audioPath) {
    try { hydrated.audioUrl = await signed(db, 'studio-media', hydrated.audioPath); } catch {}
  }
  if (Array.isArray(hydrated.scenes)) {
    hydrated.scenes = await Promise.all(
      hydrated.scenes.map(async (sc) => {
        if (!sc?.imagePath) return sc;
        try { return { ...sc, imageUrl: await signed(db, 'studio-media', sc.imagePath) }; } catch { return sc; }
      }),
    );
  }
  return hydrated;
}

export async function getStudioPreview(context) {
  try {
    const { db, user } = await authContext(context);
    const url = new URL(context.request.url);
    const projectId = url.searchParams.get('project');
    const seconds = await secondsBalance(db, user.id);

    if (!projectId) {
      return json({
        ok: true,
        seconds,
        modules: listPublicStyleModules(),
      });
    }

    const project = await own(db, 'studio_projects', user.id, projectId);
    const preview = await hydratePreviewSignedUrls(db, project.data?.storyboardPreview || null);
    const prodRes = await db
      .from('studio_productions')
      .select('*')
      .eq('project_id', projectId)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1);
    const latestProd = prodRes.data?.[0] ? publicProduction(prodRes.data[0]) : null;
    let downloadUrl = null;
    let hookVariantDownloads = [];
    if (latestProd?.status === 'succeeded' && latestProd.renderId) {
      const r = await db.from('studio_renders').select('result_path,manifest').eq('id', latestProd.renderId).eq('user_id', user.id).maybeSingle();
      if (r.data?.result_path) {
        try { downloadUrl = await signed(db, 'studio-media', r.data.result_path, true); } catch {}
      }
      const rawVariants = Array.isArray(r.data?.manifest?.hookVariants) ? r.data.manifest.hookVariants : [];
      if (rawVariants.length > 0) {
        hookVariantDownloads = await Promise.all(
          rawVariants.map(async (v) => {
            let url = null;
            if (v?.resultPath) {
              try { url = await signed(db, 'studio-media', v.resultPath, true); } catch {}
            }
            return {
              id: v.id || 'h1',
              index: Number(v.index || 1),
              label: v.label || 'Hook',
              angle: v.angle || 'PRINCIPAL',
              text: v.text || '',
              hookBanner: v.hookBanner || '',
              filename: v.filename || 'anuncio_9x16.mp4',
              duration: Number(v.duration || 0),
              downloadUrl: url,
            };
          }),
        );
      }
    }
    return json({
      ok: true,
      seconds,
      project: { id: project.id, title: project.data?.title || 'Tu anuncio', revision: project.revision },
      preview,
      production: latestProd,
      downloadUrl,
      hookVariantDownloads,
      modules: listPublicStyleModules(),
    });
  } catch (e) {
    return productionError(e);
  }
}

async function resolveIncomingReferenceBlueprint(db, userId, body) {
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
  const refAnalysisId = String(body?.referenceAnalysisId || '').trim();
  if (UUID.test(refAnalysisId)) {
    try {
      const rowRes = await db
        .from('studio_reference_analyses')
        .select('result,transcript,source,status')
        .eq('id', refAnalysisId)
        .eq('user_id', userId)
        .maybeSingle();
      if (rowRes?.data?.result) {
        return buildReferenceBlueprint(rowRes.data.result, {
          transcript: rowRes.data.transcript || null,
          source: rowRes.data.source || null,
          durationSec: rowRes.data.source?.duration ?? null,
        });
      }
    } catch {}
  }
  const refProjectId = String(body?.referenceProjectId || '').trim();
  if (UUID.test(refProjectId)) {
    try {
      const rowRes = await db
        .from('studio_reference_analyses')
        .select('result,transcript,source,status')
        .eq('project_id', refProjectId)
        .eq('user_id', userId)
        .eq('status', 'completed')
        .order('created_at', { ascending: false })
        .limit(1);
      const latest = rowRes?.data?.[0];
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

export async function postStudioPreview(context) {
  try {
    const { db, user } = await authContext(context);
    const body = await readJson(context.request, 120000);
    const action = String(body?.action || '').trim();
    const seconds = await secondsBalance(db, user.id);

    if (action === 'create_and_prepare') {
      canStartStoryboardPreview({ availableSeconds: seconds.available, activePendingPreviews: Number(body.activePendingPreviews || 0) });
      const brief = String(body.brief || '').trim();
      if (!brief) throw Object.assign(new Error('PRODUCTION_INVALID'), { code: 'PRODUCTION_INVALID' });
      const newProjectId = UUID.test(body.projectId || '') ? body.projectId : crypto.randomUUID();
      const referenceBlueprint = await resolveIncomingReferenceBlueprint(db, user.id, body);
      const effectiveFormatId = body.adFormatId || referenceBlueprint?.scriptDNA?.matchedFormatId || null;
      const adFormat = effectiveFormatId ? getAdFormatById(effectiveFormatId) : null;
      const requestedStyleModule =
        body.styleModule ||
        referenceBlueprint?.visualDNA?.recommendedStyleModule ||
        adFormat?.recommendedStyleModule ||
        null;
      const editingStyle =
        String(
          body.editingStyle ||
            referenceBlueprint?.editingProfile?.presetId ||
            adFormat?.recommendedEditingStyle ||
            '',
        ).trim() || null;
      const styleDir = resolveStyleDirection({
        moduleId: requestedStyleModule,
        editingStyleId: editingStyle,
        referenceAnalysis: referenceBlueprint
          ? {
              editingProfile: referenceBlueprint.editingProfile,
              beats: (referenceBlueprint.scriptDNA?.beatSequence || []).map((b) => ({
                id: b.id,
                transition: b.transition,
                observedFrom: b.observedFrom,
                observedTo: b.observedTo,
              })),
            }
          : null,
      });
      const title = brief.slice(0, 64);
      const initialPreview = {
        version: 1,
        status: 'preparing',
        projectId: newProjectId,
        styleModule: styleDir.module.id,
        adFormatId: adFormat?.id || null,
        editingStyle,
        ...(referenceBlueprint ? { referenceBlueprint } : {}),
        voiceId: String(body.voiceId || adFormat?.recommendedVoice || styleDir.module.defaultVoiceId),
        aspectRatio: String(body.aspectRatio || '9:16'),
        targetSeconds: Number(body.targetSeconds || 35),
        scenes: [],
        createdAt: new Date().toISOString(),
      };
      const ins = await db
        .from('studio_projects')
        .insert({
          id: newProjectId,
          user_id: user.id,
          brand_snapshot: {},
          revision: 1,
          data: {
            productProfile: 'creator-v1',
            title,
            brief,
            styleModule: styleDir.module.id,
            adFormatId: adFormat?.id || null,
            editingStyle,
            ...(referenceBlueprint ? { referenceBlueprint, editingProfile: referenceBlueprint.editingProfile } : {}),
            aspectRatio: initialPreview.aspectRatio,
            storyboardPreview: initialPreview,
          },
        })
        .select('id,revision')
        .single();
      if (ins.error) throw ins.error;

      // Generate real Spanish LLM script (2-stage Copywriter + Director of Photography) + product label OCR
      let presetScenes = Array.isArray(body.presetScenes) && body.presetScenes.length >= 2 ? body.presetScenes : null;
      let hookBanner = String(body.hookBanner || '').trim();
      let productLabelAnalysis = body.productLabelAnalysis || null;
      let productSignedUrl = null;
      if (body.productAssetPath && !productLabelAnalysis) {
        try {
          productSignedUrl = await signed(db, 'generation-references', body.productAssetPath);
        } catch {}
      }
      const [llmScript, ocrAnalysis] = await Promise.all([
        !presetScenes
          ? generateScriptWithOpenAI(context.env, {
              brief,
              styleModule: styleDir.module.id,
              adFormatId: adFormat?.id || null,
              hookAngle: body.hookAngle || null,
              tone: body.tone || null,
              referenceBlueprint,
              targetSeconds: initialPreview.targetSeconds,
            })
          : Promise.resolve(null),
        productSignedUrl && !productLabelAnalysis
          ? analyzeProductLabelWithOpenAI(context.env, {
              productSignedUrl,
              productHint: brief,
            })
          : Promise.resolve(null),
      ]);
      let hookVariants = Array.isArray(body.hookVariants) ? body.hookVariants.slice(0, 5) : [];
      let heroCharacterPrompt =
        typeof body.heroCharacterPrompt === 'string' && body.heroCharacterPrompt.trim()
          ? body.heroCharacterPrompt.trim()
          : null;
      if (llmScript?.scenes?.length >= 2) {
        presetScenes = llmScript.scenes;
        if (!hookBanner && llmScript.hookBanner) hookBanner = llmScript.hookBanner;
        if (!heroCharacterPrompt && typeof llmScript.heroCharacterPrompt === 'string' && llmScript.heroCharacterPrompt.trim()) {
          heroCharacterPrompt = llmScript.heroCharacterPrompt.trim();
        }
        if (!hookVariants.length && Array.isArray(llmScript.hookVariants)) {
          hookVariants = llmScript.hookVariants.slice(0, 5);
        }
      }
      if (ocrAnalysis) {
        productLabelAnalysis = ocrAnalysis;
      }

      const dispatch = await dispatchModalOrchestrator(context.env, {
        action: 'prepare_preview',
        projectId: newProjectId,
        userId: user.id,
        brief,
        styleModule: styleDir.module.id,
        ...(adFormat ? { adFormatId: adFormat.id } : {}),
        ...(editingStyle ? { editingStyle } : {}),
        ...(referenceBlueprint
          ? { referenceBlueprint, editingProfile: referenceBlueprint.editingProfile }
          : {}),
        voiceId: initialPreview.voiceId,
        aspectRatio: initialPreview.aspectRatio,
        targetSeconds: initialPreview.targetSeconds,
        ...(hookBanner ? { hookBanner } : {}),
        ...(heroCharacterPrompt ? { heroCharacterPrompt } : {}),
        ...(body.characterRefImagePath ? { characterRefImagePath: body.characterRefImagePath } : {}),
        ...(hookVariants.length ? { hookVariants } : {}),
        ...(presetScenes ? { presetScenes } : {}),
        ...(productLabelAnalysis ? { productLabelAnalysis } : {}),
        productAssetPath: body.productAssetPath || null,
        referenceVideoPath: body.referenceVideoPath || null,
        referenceUrl: body.referenceUrl || null,
        customVoicePath: body.customVoicePath || null,
        customVoiceRefText: body.customVoiceRefText || '',
      });
      if (!dispatch.dispatched) {
        return json(
          {
            ok: false,
            code: 'PRODUCTION_OFFLINE',
            error: 'No pudimos conectar con el motor de generación. Tu idea quedó guardada; intenta de nuevo en unos segundos.',
            reason: dispatch.reason || 'modal_dispatch_failed',
            projectId: newProjectId,
          },
          503,
        );
      }
      return json({ ok: true, projectId: newProjectId, revision: ins.data.revision, preview: initialPreview, dispatch, seconds }, 202);
    }

    const projectId = String(body?.projectId || '').trim();
    if (!UUID.test(projectId)) throw Object.assign(new Error('PRODUCTION_INVALID'), { code: 'PRODUCTION_INVALID' });

    const project = await own(db, 'studio_projects', user.id, projectId);

    if (action === 'create_preview') {
      const pending = Number(body.activePendingPreviews || 0);
      canStartStoryboardPreview({ availableSeconds: seconds.available, activePendingPreviews: pending });

      const styleDir = resolveStyleDirection({
        moduleId: body.styleModule || null,
        referenceAnalysis: project.data?.referenceAnalysis || null,
      });

      const preview = createStoryboardPreviewState({
        projectId: project.id,
        styleModule: styleDir.module.id,
        voiceId: body.voiceId || styleDir.module.defaultVoiceId,
        audioUrl: body.audioUrl || null,
        scenes: Array.isArray(body.scenes) && body.scenes.length ? body.scenes : project.data?.scenes || [],
      });

      const nextData = {
        ...project.data,
        styleModule: styleDir.module.id,
        storyboardPreview: preview,
      };
      const upd = await db
        .from('studio_projects')
        .update({ data: nextData, revision: project.revision + 1 })
        .eq('id', project.id)
        .eq('user_id', user.id)
        .eq('revision', project.revision)
        .select('id,revision')
        .single();
      if (upd.error) throw upd.error;

      return json({ ok: true, revision: upd.data.revision, preview, seconds }, 200);
    }

    const currentPreview = project.data?.storyboardPreview;
    if (!currentPreview) throw Object.assign(new Error('PRODUCTION_INVALID'), { code: 'PRODUCTION_INVALID' });

    if (action === 'toggle_transition') {
      const updated = toggleSceneTransition(currentPreview, {
        sceneId: body.sceneId,
        transition: body.transition,
      });
      const upd = await db
        .from('studio_projects')
        .update({ data: { ...project.data, storyboardPreview: updated }, revision: project.revision + 1 })
        .eq('id', project.id)
        .eq('user_id', user.id)
        .eq('revision', project.revision)
        .select('id,revision')
        .single();
      if (upd.error) throw upd.error;
      return json({ ok: true, revision: upd.data.revision, preview: updated });
    }

    if (action === 'regen_still' || action === 'edit_still') {
      const instruction = String(body.instruction || '').trim();
      const updated = requestSceneStillRegen(currentPreview, {
        sceneId: body.sceneId,
        instruction,
        newImageAssetId: body.newImageAssetId || null,
        newImageUrl: body.newImageUrl || null,
      });
      const willDispatchEdit = Boolean(!body.newImageUrl && instruction && context.env?.MODAL_ORCHESTRATOR_URL);
      if (willDispatchEdit && Array.isArray(updated.scenes)) {
        updated.scenes = updated.scenes.map((sc) =>
          sc.id === body.sceneId ? { ...sc, editing: true } : sc,
        );
      }
      const upd = await db
        .from('studio_projects')
        .update({ data: { ...project.data, storyboardPreview: updated }, revision: project.revision + 1 })
        .eq('id', project.id)
        .eq('user_id', user.id)
        .eq('revision', project.revision)
        .select('id,revision')
        .single();
      if (upd.error) throw upd.error;
      let dispatch = null;
      if (willDispatchEdit) {
        dispatch = await dispatchModalOrchestrator(context.env, {
          action: 'edit_still',
          projectId: project.id,
          userId: user.id,
          sceneId: body.sceneId,
          instruction,
          ...(body.snapback !== undefined ? { snapback: Boolean(body.snapback) } : {}),
        });
      }
      return json({ ok: true, revision: upd.data.revision, preview: updated, ...(dispatch ? { dispatch } : {}) });
    }

    if (action === 'approve') {
      const hookMultiplier = [1, 3, 5].includes(Number(body.hookMultiplier)) ? Number(body.hookMultiplier) : 1;
      const desiredExtraCount = Math.max(0, Math.min(4, hookMultiplier - 1));
      const mainHookText = String(currentPreview?.scenes?.[0]?.text || '').trim().toLowerCase();

      const rawCandidates = [
        ...(Array.isArray(body.extraHooks) ? body.extraHooks : []),
        ...(Array.isArray(currentPreview?.hookVariants) ? currentPreview.hookVariants : []),
      ];
      const extraHooks = [];
      const seenTexts = new Set([mainHookText]);
      for (const cand of rawCandidates) {
        if (extraHooks.length >= desiredExtraCount) break;
        const text = String(cand?.text || '').trim();
        const key = text.toLowerCase();
        if (!text || seenTexts.has(key)) continue;
        seenTexts.add(key);
        extraHooks.push({
          id: String(cand?.id || `h${extraHooks.length + 2}`),
          label: String(cand?.label || `Hook ${extraHooks.length + 2}`),
          angle: String(cand?.angle || cand?.id || `H${extraHooks.length + 2}`),
          text,
          hookBanner: String(cand?.hookBanner || currentPreview?.hookBanner || '').toUpperCase().slice(0, 42),
          ...(cand?.imagePrompt ? { imagePrompt: String(cand.imagePrompt).trim() } : {}),
          ...(cand?.motionPrompt ? { motionPrompt: String(cand.motionPrompt).trim() } : {}),
        });
      }

      // If user asked for 1x3 or 1x5 and preview had fewer alternate hooks saved, pad with proven direct-response angles
      if (extraHooks.length < desiredExtraCount) {
        const subjectHint = String(project.data?.title || 'esto').split(/\s+/).slice(0, 3).join(' ');
        const fallbackAngles = [
          { id: 'pain_callout', label: 'Call-Out Dolor', angle: 'DOLOR', text: `Si sigues batallando con esto, deja de culpar lo equivocado.` },
          { id: 'direct_proof', label: 'Prueba Directa', angle: 'PRUEBA', text: `Mira lo que cambió después de probar ${subjectHint} catorce días.` },
          { id: 'contrarian_fact', label: 'Dato Incómodo', angle: 'DATO', text: `Nadie te dice por qué sigues tirando dinero cada mes.` },
          { id: 'wallet_hit', label: 'Golpe al Bolsillo', angle: 'AHORRO', text: `Dejas de gastar doble en cuanto haces este único cambio.` },
        ];
        for (const fb of fallbackAngles) {
          if (extraHooks.length >= desiredExtraCount) break;
          if (seenTexts.has(fb.text.toLowerCase())) continue;
          seenTexts.add(fb.text.toLowerCase());
          extraHooks.push({
            ...fb,
            hookBanner: String(currentPreview?.hookBanner || 'MIRA ESTO ANTES DE COMPRAR').toUpperCase().slice(0, 42),
          });
        }
      }

      const extraSecondsNeeded = extraHooks.length * 3;
      const approved = approveStoryboardForAnimation(currentPreview, {
        availableSeconds: Math.max(0, Number(seconds.available || 0) - extraSecondsNeeded),
      });
      if (extraHooks.length) {
        approved.hookMultiplier = hookMultiplier;
        approved.selectedExtraHooks = extraHooks;
      }
      const requestId = UUID.test(body.requestId || '') ? body.requestId : crypto.randomUUID();

      const scriptDraft = String(
        project.data?.scriptDraft ||
          (Array.isArray(approved.scenes) ? approved.scenes.map((sc) => String(sc?.text || '').trim()).filter(Boolean).join(' ') : '') ||
          project.data?.brief ||
          'Anuncio CreativeRush',
      ).trim().slice(0, 2950);
      const nextBrandSnapshot = {
        ...(project.brand_snapshot || {}),
        productAssetId:
          project.brand_snapshot?.productAssetId ||
          approved.productAssetPath ||
          project.data?.productAssetPath ||
          'storyboard-approved',
      };

      const upd = await db
        .from('studio_projects')
        .update({
          brand_snapshot: nextBrandSnapshot,
          data: { ...project.data, scriptDraft, storyboardPreview: approved },
          revision: project.revision + 1,
        })
        .eq('id', project.id)
        .eq('user_id', user.id)
        .eq('revision', project.revision)
        .select('id,revision')
        .single();
      if (upd.error) throw upd.error;

      let production = null;
      if (await productionAccess(db, context.env, user.id)) {
        await ensureServerlessWorkerHeartbeat(db, context.env);
        const job = await rpc(db, 'studio_production_start', {
          p_user: user.id,
          p_id: requestId,
          p_project: project.id,
          p_expected: upd.data.revision,
          p_enabled: true,
        });
        production = publicProduction(job);
        const dispatch = await dispatchModalOrchestrator(context.env, {
          action: 'render_final',
          productionId: job.id,
          projectId: project.id,
          userId: user.id,
          ...(extraHooks.length ? { hookMultiplier, extraHooks } : {}),
        });
        if (!dispatch.dispatched) {
          return json(
            {
              ok: false,
              code: 'PRODUCTION_OFFLINE',
              error: 'No pudimos enviar el video al motor de render. Tu vista previa sigue guardada.',
              reason: dispatch.reason || 'modal_dispatch_failed',
              production,
            },
            503,
          );
        }
      }

      return json({ ok: true, revision: upd.data.revision, preview: approved, production }, 202);
    }

    throw Object.assign(new Error('PRODUCTION_INVALID'), { code: 'PRODUCTION_INVALID' });
  } catch (e) {
    return productionError(e);
  }
}
