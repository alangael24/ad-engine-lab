/**
 * Server-side Storyboard & Animatic Approval Gate (`awaiting_still_approval`).
 *
 * Lets paying users preview all keyframes + real synced narration (Animatic) BEFORE
 * spending any H100 video seconds, with built-in anti-abuse caps:
 *  - Up to 2 free keyframe regenerations per scene before animation.
 *  - Up to 3 un-animated storyboard previews per remaining 60s video in balance.
 *  - Continuous-take (`continue`) scenes inherit the prior scene's end frame (0 extra stills generated).
 */

import {
  EDIT_POLICY_DEFAULTS,
  classifyEditOperation,
  evaluateRevisionBudget,
  createPendingEditQueue,
} from './edit-cost-policy.js';

export const STILL_APPROVAL_LIMITS = Object.freeze({
  maxFreeRegensPerScene: EDIT_POLICY_DEFAULTS.maxFreeStillRegensPerScene,
  maxPendingPreviewsPerVideo: 3,
  minBalanceSecondsToPreview: 15,
});

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

export function canStartStoryboardPreview({ availableSeconds = 0, activePendingPreviews = 0 } = {}) {
  if (!Number.isFinite(availableSeconds) || availableSeconds < STILL_APPROVAL_LIMITS.minBalanceSecondsToPreview) {
    fail('INSUFFICIENT_VIDEO_SECONDS');
  }
  const videosEquivalent = Math.max(1, Math.ceil(availableSeconds / 60));
  const maxAllowed = videosEquivalent * STILL_APPROVAL_LIMITS.maxPendingPreviewsPerVideo;
  if (activePendingPreviews >= maxAllowed) {
    fail('PREVIEW_QUOTA_EXCEEDED');
  }
  return { allowed: true, maxPendingAllowed: maxAllowed };
}

export function createStoryboardPreviewState({
  projectId,
  styleModule = 'reference_faithful',
  voiceId = 'latam_ugc_chica_mx',
  audioUrl,
  scenes = [],
}) {
  if (!projectId || !Array.isArray(scenes) || !scenes.length) {
    fail('PRODUCTION_INVALID');
  }
  const normalized = scenes.map((s, idx) => {
    const start = Number(s.start ?? 0);
    const end = Number(s.end ?? start + Number(s.duration ?? 4));
    const duration = Math.round((end - start) * 100) / 100;
    const transition = idx > 0 && s.transition === 'continue' ? 'continue' : 'cut';
    return {
      id: String(s.id || `s${idx + 1}`),
      index: idx + 1,
      start,
      end,
      duration,
      text: String(s.text || '').trim(),
      imageAssetId: transition === 'continue' ? null : s.imageAssetId || null,
      imageUrl: transition === 'continue' ? null : s.imageUrl || null,
      transition,
      chainFromPreviousFrame: transition === 'continue',
      resolution: s.isProduct ? '720p' : '480p_upscale',
      isProduct: Boolean(s.isProduct),
      regenCount: 0,
      approved: false,
    };
  });

  const totalDurationSeconds = Math.ceil(
    normalized.reduce((acc, s) => acc + Math.max(0.5, s.duration), 0)
  );

  return {
    projectId,
    status: 'awaiting_still_approval',
    styleModule,
    voiceId,
    audioUrl: audioUrl || null,
    totalDurationSeconds,
    videoSecondsCharged: 0,
    scenes: normalized,
  };
}

export function toggleSceneTransition(state, { sceneId, transition }) {
  if (!state || state.status !== 'awaiting_still_approval') fail('PRODUCTION_INVALID');
  if (transition !== 'cut' && transition !== 'continue') fail('PRODUCTION_INVALID');
  const idx = state.scenes.findIndex((s) => s.id === sceneId);
  if (idx < 0) fail('STUDIO_NOT_FOUND');
  if (idx === 0 && transition === 'continue') fail('FIRST_SCENE_MUST_BE_CUT');

  const scenes = state.scenes.map((s, i) =>
    i === idx
      ? {
          ...s,
          transition,
          chainFromPreviousFrame: transition === 'continue',
        }
      : s
  );
  return { ...state, scenes };
}

export function requestSceneStillRegen(
  state,
  {
    sceneId,
    instruction = '',
    newImageAssetId = null,
    newImageUrl = null,
    isContainerWarm = false,
    hasFaceConsistencyI2I = false,
    hasGeminiKey = false,
    planCode = null,
  },
) {
  if (!state || state.status !== 'awaiting_still_approval') fail('PRODUCTION_INVALID');
  const idx = state.scenes.findIndex((s) => s.id === sceneId);
  if (idx < 0) fail('STUDIO_NOT_FOUND');

  const budget = evaluateRevisionBudget({
    planCode,
    projectState: {
      ...state,
      maxFreeRegensPerScene: STILL_APPROVAL_LIMITS.maxFreeRegensPerScene,
    },
    editClass: 'still_regen',
    sceneId,
    isContainerWarm,
  });
  if (!budget.allowed) {
    fail(budget.code || 'STILL_REGEN_LIMIT');
  }

  const routing = classifyEditOperation({
    editClass: 'still_regen',
    stillRegens: [sceneId],
    imageCount: 1,
    isContainerWarm,
    hasFaceConsistencyI2I,
    hasGeminiKey,
  });

  const scenes = state.scenes.map((s, i) =>
    i === idx
      ? {
          ...s,
          regenCount: s.regenCount + 1,
          lastInstruction: String(instruction || '').trim().slice(0, 300),
          imageAssetId: newImageAssetId || s.imageAssetId,
          imageUrl: newImageUrl || s.imageUrl,
          lastStillProvider: routing.provider,
        }
      : s,
  );
  return {
    ...state,
    scenes,
    lastStillRegenRouting: routing,
    lastStillRegenBudget: budget,
  };
}

export function requestBatchStillRegen(
  state,
  {
    edits = [],
    sceneIds = [],
    isContainerWarm = false,
    hasFaceConsistencyI2I = false,
    hasGeminiKey = false,
    planCode = null,
  } = {},
) {
  if (!state || state.status !== 'awaiting_still_approval') fail('PRODUCTION_INVALID');

  const normalizedInputs =
    Array.isArray(edits) && edits.length
      ? edits.map((e) => ({
          editClass: 'still_regen',
          sceneId: e.sceneId,
          instruction: e.instruction || '',
          payload: {
            newImageAssetId: e.newImageAssetId || null,
            newImageUrl: e.newImageUrl || null,
          },
        }))
      : (Array.isArray(sceneIds) ? sceneIds : []).map((id) => ({
          editClass: 'still_regen',
          sceneId: id,
          instruction: '',
        }));

  const queue = createPendingEditQueue(normalizedInputs, {
    isContainerWarm,
    hasFaceConsistencyI2I,
    hasGeminiKey,
  });

  if (!queue.gpuSceneIds.length) fail('PRODUCTION_INVALID');

  const budget = evaluateRevisionBudget({
    planCode,
    projectState: {
      ...state,
      maxFreeRegensPerScene: STILL_APPROVAL_LIMITS.maxFreeRegensPerScene,
    },
    editClass: 'still_regen',
    sceneIds: queue.gpuSceneIds,
    isContainerWarm,
  });
  if (!budget.allowed) {
    fail(budget.code || 'STILL_REGEN_LIMIT');
  }

  const routing = classifyEditOperation({
    editClass: 'still_regen',
    stillRegens: queue.gpuSceneIds,
    imageCount: queue.gpuSceneIds.length,
    isContainerWarm,
    hasFaceConsistencyI2I,
    hasGeminiKey,
  });

  const editByScene = new Map(queue.items.filter((i) => i.sceneId).map((i) => [i.sceneId, i]));
  const scenes = state.scenes.map((s) => {
    const item = editByScene.get(s.id);
    if (!item) return s;
    return {
      ...s,
      regenCount: s.regenCount + 1,
      lastInstruction: String(item.instruction || '').trim().slice(0, 300),
      imageAssetId: item.payload?.newImageAssetId || s.imageAssetId,
      imageUrl: item.payload?.newImageUrl || s.imageUrl,
      lastStillProvider: routing.provider,
    };
  });

  return {
    ...state,
    scenes,
    lastStillRegenRouting: routing,
    lastStillRegenBudget: budget,
    lastStillBatchQueue: queue,
  };
}

export function approveStoryboardForAnimation(state, { availableSeconds = 0 } = {}) {
  if (!state || state.status !== 'awaiting_still_approval') fail('PRODUCTION_INVALID');
  const required = Math.ceil(state.totalDurationSeconds || 0);
  if (!Number.isFinite(availableSeconds) || availableSeconds < required) {
    fail('INSUFFICIENT_VIDEO_SECONDS');
  }
  const scenes = state.scenes.map((s) => ({ ...s, approved: true }));
  return {
    ...state,
    status: 'approved_for_clips',
    videoSecondsCharged: required,
    remainingSecondsAfterReserve: Math.max(0, Math.floor(availableSeconds - required)),
    revisionTracking: {
      warmClipsUsed: 0,
      coldGpuRoundsUsed: 0,
      warmWindowSeconds: EDIT_POLICY_DEFAULTS.warmWindowSeconds,
    },
    scenes,
  };
}
