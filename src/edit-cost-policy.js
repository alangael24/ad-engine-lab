/**
 * Warm vs Cold Edit Classification, Routing & Cost-Guard Policy for CreativeRush AI.
 *
 * Prevents margin-destroying isolated cold H200 wake-ups while keeping edits fast
 * and fair for customers:
 *  - CPU-only edits (subtitles, editing style, music, trim, voice-mix): FREE & instant (FFmpeg CPU).
 *  - Audio + CPU edits (narration/voice change reusing existing clips): L4 TTS + FFmpeg CPU, NO H200.
 *  - Still regens (pre-video): smart warm/cold routing (Nano Banana 1K for 1-2 cold shots without
 *    face I2I when Gemini key is available; Modal H3-Image batch when warm or >=3 shots).
 *  - Post-render video clip regens: generous warm-window edits (<=180s), 1 free batched cold GPU
 *    revision round (up to 3 scenes in 1 H200 wake-up), then exact regenerated scene seconds deducted
 *    from `video_seconds` balance (or upgrade/top-up required).
 */

export const EDIT_COST_MXN = Object.freeze({
  cpuReassemble: 0.05,
  h3ImageColdBoot: 1.76,
  h3ImageWarmPerShot: 0.10,
  nanoBanana1kPerShot: 0.78,
  nanoBanana2kPerShot: 2.02,
  h3VideoColdBoot: 2.80,
  h3Video480pPerClip: 0.35,
  h3Video720pPerClip: 1.05,
  ttsColdPerLine: 0.15,
});

export const EDIT_POLICY_DEFAULTS = Object.freeze({
  warmWindowSeconds: 180,
  maxClipsPerWarmRound: 3,
  freeColdVideoRevisionRounds: 1,
  maxClipsPerFreeColdRound: 3,
  maxFreeStillRegensPerScene: 2,
  stillBatchH3Threshold: 3,
  defaultClipSeconds: 4,
  ttsL4WarmupMxn: 0.20,
  nanoBananaLatencySeconds: 3,
  h3ColdBootLatencySeconds: 55,
});

const CPU_ONLY_KEYS = new Set([
  'subtitles',
  'captions',
  'captionText',
  'captionStyle',
  'captionColor',
  'captionSize',
  'hook',
  'overlayHook',
  'editingStyle',
  'editingPreset',
  'pacing',
  'music',
  'musicVolume',
  'musicTrack',
  'trim',
  'sceneRanges',
  'voiceMix',
  'audioMix',
  'volume',
]);

const CPU_ONLY_OPS = new Set([
  'cpu_only',
  'set_captions',
  'set_caption_color',
  'set_caption_size',
  'set_caption_style',
  'set_overlay_hook',
  'edit_subtitles',
  'set_editing_style',
  'set_editing_preset',
  'set_music',
  'set_music_volume',
  'trim_scene',
  'set_pacing',
  'set_voice_mix',
]);

const AUDIO_OPS = new Set([
  'audio_and_cpu',
  'narration',
  'edit_narration',
  'change_voice',
  'set_voice',
  'regen_tts',
  'tts',
  'voice_change',
]);

const STILL_OPS = new Set([
  'still_regen',
  'regen_still',
  'edit_still',
  'edit_image',
  'image_regen',
]);

const VIDEO_OPS = new Set([
  'video_clip_regen',
  'regen_clip',
  'regen_video',
  'edit_video_scene',
  'edit_scene_video',
  'regenerate_clip',
]);

function roundMxn(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function toTimestampMs(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

export function isWithinWarmWindow({
  isContainerWarm,
  projectState = null,
  warmWindowSeconds = EDIT_POLICY_DEFAULTS.warmWindowSeconds,
  now = Date.now(),
} = {}) {
  if (typeof isContainerWarm === 'boolean') return isContainerWarm;
  const refTime =
    projectState?.renderCompletedAt ??
    projectState?.lastRenderCompletedAt ??
    projectState?.lastGpuActivityAt ??
    projectState?.revisionTracking?.lastGpuActivityAt ??
    null;
  const refMs = toTimestampMs(refTime);
  if (refMs == null) return false;
  const windowSec = Number.isFinite(projectState?.warmWindowSeconds)
    ? projectState.warmWindowSeconds
    : warmWindowSeconds;
  const elapsedSec = (Number(now) - refMs) / 1000;
  return elapsedSec >= 0 && elapsedSec <= windowSec;
}

function canonicalOpKind(raw) {
  const token = String(raw || '').trim().toLowerCase();
  if (!token) return null;
  if (VIDEO_OPS.has(token)) return 'video_clip_regen';
  if (STILL_OPS.has(token)) return 'still_regen';
  if (AUDIO_OPS.has(token)) return 'audio_and_cpu';
  if (CPU_ONLY_OPS.has(token)) return 'cpu_only';
  return null;
}

function extractSignals(changes = {}, context = {}) {
  const isList = Array.isArray(changes);
  const inputObj = !isList && changes && typeof changes === 'object' ? changes : {};
  const items = isList
    ? changes
    : Array.isArray(inputObj.items)
      ? inputObj.items
      : Array.isArray(inputObj.operations)
        ? inputObj.operations
        : Array.isArray(inputObj.edits)
          ? inputObj.edits
          : [];

  let hasCpuChange = false;
  let hasAudioChange = false;
  let hasStillChange = false;
  let hasVideoChange = false;

  const stillSceneIds = new Set();
  const videoSceneIds = new Set();
  let explicitImageCount = 0;
  let explicitClipCount = 0;
  let explicitLineCount = 0;
  let productClipCount = 0;

  if (!isList) {
    const explicitClass = canonicalOpKind(inputObj.editClass || inputObj.type || inputObj.operation);
    if (explicitClass === 'video_clip_regen') hasVideoChange = true;
    else if (explicitClass === 'still_regen') hasStillChange = true;
    else if (explicitClass === 'audio_and_cpu') hasAudioChange = true;
    else if (explicitClass === 'cpu_only') hasCpuChange = true;

    for (const key of CPU_ONLY_KEYS) {
      if (inputObj[key] !== undefined && inputObj[key] !== false && inputObj[key] !== null) {
        hasCpuChange = true;
      }
    }

    if (
      inputObj.narration ||
      inputObj.voice ||
      inputObj.voiceId ||
      inputObj.tts ||
      inputObj.newTts ||
      inputObj.narrationLines ||
      inputObj.scriptText ||
      Number(inputObj.lineCount) > 0
    ) {
      hasAudioChange = true;
      if (Array.isArray(inputObj.narrationLines)) {
        explicitLineCount = Math.max(explicitLineCount, inputObj.narrationLines.length);
      }
      if (Number.isFinite(Number(inputObj.lineCount))) {
        explicitLineCount = Math.max(explicitLineCount, Number(inputObj.lineCount));
      }
    }

    if (
      inputObj.stillRegen ||
      inputObj.stillRegens ||
      inputObj.sceneImageIds ||
      Number(inputObj.imageCount) > 0
    ) {
      hasStillChange = true;
      for (const id of inputObj.stillRegens || inputObj.sceneImageIds || []) {
        if (id) stillSceneIds.add(String(id));
      }
      if (Number.isFinite(Number(inputObj.imageCount))) {
        explicitImageCount = Math.max(explicitImageCount, Number(inputObj.imageCount));
      }
    }

    if (
      inputObj.videoClipRegen ||
      inputObj.videoClips ||
      inputObj.regeneratedSceneIds ||
      inputObj.clipSceneIds ||
      Number(inputObj.clipCount) > 0
    ) {
      hasVideoChange = true;
      for (const id of inputObj.videoClips || inputObj.regeneratedSceneIds || inputObj.clipSceneIds || []) {
        if (typeof id === 'string') videoSceneIds.add(id);
        else if (id && typeof id === 'object' && id.sceneId) {
          videoSceneIds.add(String(id.sceneId));
          if (id.isProduct || id.resolution === '720p') productClipCount += 1;
        }
      }
      if (Number.isFinite(Number(inputObj.clipCount))) {
        explicitClipCount = Math.max(explicitClipCount, Number(inputObj.clipCount));
      }
    }

    if (Number.isFinite(Number(inputObj.productClipCount))) {
      productClipCount = Math.max(productClipCount, Number(inputObj.productClipCount));
    }
  }

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const kind = canonicalOpKind(item.editClass || item.type || item.operation);
    if (kind === 'video_clip_regen') {
      hasVideoChange = true;
      if (item.sceneId) videoSceneIds.add(String(item.sceneId));
      else explicitClipCount += 1;
      if (item.isProduct || item.resolution === '720p') productClipCount += 1;
    } else if (kind === 'still_regen') {
      hasStillChange = true;
      if (item.sceneId) stillSceneIds.add(String(item.sceneId));
      else explicitImageCount += 1;
    } else if (kind === 'audio_and_cpu') {
      hasAudioChange = true;
      explicitLineCount += Math.max(1, Number(item.lineCount || 1));
    } else if (kind === 'cpu_only') {
      hasCpuChange = true;
    }
  }

  const mergedCtx = {
    isContainerWarm: Boolean(context.isContainerWarm ?? inputObj.isContainerWarm ?? false),
    hasFaceConsistencyI2I: Boolean(context.hasFaceConsistencyI2I ?? inputObj.hasFaceConsistencyI2I ?? false),
    hasGeminiKey: Boolean(context.hasGeminiKey ?? inputObj.hasGeminiKey ?? false),
    pendingUnappliedCount: Math.max(0, Number(context.pendingUnappliedCount ?? inputObj.pendingUnappliedCount ?? 0) || 0),
    resolution: String(context.resolution ?? inputObj.resolution ?? '480p'),
  };

  return {
    hasCpuChange,
    hasAudioChange,
    hasStillChange,
    hasVideoChange,
    imageCount: Math.max(stillSceneIds.size, explicitImageCount, hasStillChange ? 1 : 0),
    clipCount: Math.max(videoSceneIds.size, explicitClipCount, hasVideoChange ? 1 : 0),
    lineCount: Math.max(explicitLineCount, hasAudioChange ? 1 : 0),
    productClipCount,
    stillSceneIds: [...stillSceneIds],
    videoSceneIds: [...videoSceneIds],
    ...mergedCtx,
  };
}

/**
 * Classifies a requested edit operation and computes exact routing & estimated MXN cost.
 */
export function classifyEditOperation(changes = {}, context = {}) {
  const sig = extractSignals(changes, context);

  if (sig.hasVideoChange) {
    const clipCount = Math.max(1, sig.clipCount);
    const clips720p = Math.min(
      clipCount,
      Math.max(0, sig.productClipCount || (sig.resolution === '720p' ? clipCount : 0)),
    );
    const clips480p = clipCount - clips720p;
    const perClipCostMxn =
      clips480p * EDIT_COST_MXN.h3Video480pPerClip +
      clips720p * EDIT_COST_MXN.h3Video720pPerClip;
    const audioExtraMxn = sig.hasAudioChange
      ? EDIT_POLICY_DEFAULTS.ttsL4WarmupMxn + sig.lineCount * EDIT_COST_MXN.ttsColdPerLine
      : 0;
    const warmCostMxn = roundMxn(perClipCostMxn + EDIT_COST_MXN.cpuReassemble + audioExtraMxn);
    const coldCostMxn = roundMxn(
      EDIT_COST_MXN.h3VideoColdBoot + perClipCostMxn + EDIT_COST_MXN.cpuReassemble + audioExtraMxn,
    );
    const estimatedCostMxn = sig.isContainerWarm ? warmCostMxn : coldCostMxn;
    const shouldSuggestBatching = Boolean(
      !sig.isContainerWarm && clipCount === 1 && sig.pendingUnappliedCount === 0,
    );

    return {
      editClass: 'video_clip_regen',
      tier: sig.isContainerWarm ? 'h200_warm' : 'h200_cold',
      provider: 'modal_h3_video',
      route: sig.isContainerWarm ? 'h3_video_warm' : 'h3_video_cold',
      needsGpu: true,
      needsH200: true,
      isFree: false,
      isInstant: false,
      isContainerWarm: sig.isContainerWarm,
      clipCount,
      clips480p,
      clips720p,
      includesAudioRegen: sig.hasAudioChange,
      includesCpuLayers: sig.hasCpuChange,
      warmCostMxn,
      coldCostMxn,
      estimatedCostMxn,
      coldBootPenaltyMxn: sig.isContainerWarm ? 0 : EDIT_COST_MXN.h3VideoColdBoot,
      shouldSuggestBatching,
      batchingAdvice: shouldSuggestBatching
        ? 'Agrupa todos los cambios de escena en un solo clic para regenerarlos juntos en una sola sesión.'
        : null,
    };
  }

  if (sig.hasStillChange) {
    const imageCount = Math.max(1, sig.imageCount);
    const h3WarmCostMxn = roundMxn(imageCount * EDIT_COST_MXN.h3ImageWarmPerShot);
    const h3ColdCostMxn = roundMxn(
      EDIT_COST_MXN.h3ImageColdBoot + imageCount * EDIT_COST_MXN.h3ImageWarmPerShot,
    );
    const nanoBanana1kCostMxn = roundMxn(imageCount * EDIT_COST_MXN.nanoBanana1kPerShot);

    // Smart warm/cold routing:
    // - Warm container OR >= 3 shots -> Modal H3-Image batch (cheapest!).
    // - Cold AND <= 2 shots AND no face consistency I2I AND Gemini key present -> Nano Banana 1K.
    // - Otherwise fallback to Modal H3-Image cold batch.
    const useH3WarmOrBatch =
      sig.isContainerWarm || imageCount >= EDIT_POLICY_DEFAULTS.stillBatchH3Threshold;
    const useNanoBanana1k =
      !useH3WarmOrBatch &&
      imageCount <= 2 &&
      !sig.hasFaceConsistencyI2I &&
      sig.hasGeminiKey;

    if (useNanoBanana1k) {
      return {
        editClass: 'still_regen',
        tier: 'api_fast_1k',
        provider: 'nano_banana_1k',
        route: 'nano_banana_1k',
        needsGpu: false,
        needsH200: false,
        isFree: false,
        isInstant: true,
        isContainerWarm: false,
        imageCount,
        coldStartSeconds: 0,
        estimatedLatencySeconds: EDIT_POLICY_DEFAULTS.nanoBananaLatencySeconds,
        estimatedCostMxn: nanoBanana1kCostMxn,
        alternativeH3ColdCostMxn: h3ColdCostMxn,
        savingsVsColdH3Mxn: roundMxn(h3ColdCostMxn - nanoBanana1kCostMxn),
        shouldSuggestBatching: false,
      };
    }

    const estimatedCostMxn = sig.isContainerWarm ? h3WarmCostMxn : h3ColdCostMxn;
    const shouldSuggestBatching = Boolean(
      !sig.isContainerWarm && imageCount === 1 && sig.pendingUnappliedCount === 0,
    );

    return {
      editClass: 'still_regen',
      tier: sig.isContainerWarm ? 'h200_warm' : 'h200_cold_batch',
      provider: 'modal_h3_image',
      route: 'h3_image_batch',
      needsGpu: true,
      needsH200: true,
      isFree: false,
      isInstant: false,
      isContainerWarm: sig.isContainerWarm,
      imageCount,
      coldStartSeconds: sig.isContainerWarm ? 0 : EDIT_POLICY_DEFAULTS.h3ColdBootLatencySeconds,
      estimatedLatencySeconds: sig.isContainerWarm
        ? Math.max(2, imageCount * 2)
        : EDIT_POLICY_DEFAULTS.h3ColdBootLatencySeconds + imageCount * 2,
      estimatedCostMxn,
      warmCostMxn: h3WarmCostMxn,
      coldCostMxn: h3ColdCostMxn,
      shouldSuggestBatching,
    };
  }

  if (sig.hasAudioChange) {
    const lineCount = Math.max(1, sig.lineCount);
    const warmupMxn = sig.isContainerWarm ? 0 : EDIT_POLICY_DEFAULTS.ttsL4WarmupMxn;
    const estimatedCostMxn = roundMxn(
      warmupMxn + lineCount * EDIT_COST_MXN.ttsColdPerLine + EDIT_COST_MXN.cpuReassemble,
    );
    return {
      editClass: 'audio_and_cpu',
      tier: 'l4_tts_and_cpu',
      provider: 'qwen3_tts_l4+ffmpeg_cpu',
      route: 'tts_l4_cpu_reassemble',
      needsGpu: true,
      needsH200: false,
      reusesVideoClips: true,
      isFree: false,
      isInstant: false,
      isContainerWarm: sig.isContainerWarm,
      lineCount,
      estimatedCostMxn,
      shouldSuggestBatching: false,
    };
  }

  // Default / CPU-only (subtitles, editing style, music, trim, voice-mix without TTS)
  return {
    editClass: 'cpu_only',
    tier: 'cpu',
    provider: 'ffmpeg_cpu',
    route: 'ffmpeg_cpu_only',
    needsGpu: false,
    needsH200: false,
    reusesVideoClips: true,
    isFree: true,
    isInstant: true,
    isContainerWarm: sig.isContainerWarm,
    estimatedCostMxn: EDIT_COST_MXN.cpuReassemble,
    shouldSuggestBatching: false,
  };
}

function resolveRegeneratedSeconds({ regeneratedSeconds, sceneIds, projectState, clipCount }) {
  if (Number.isFinite(Number(regeneratedSeconds)) && Number(regeneratedSeconds) > 0) {
    return Math.ceil(Number(regeneratedSeconds));
  }
  const scenes = Array.isArray(projectState?.scenes) ? projectState.scenes : [];
  if (Array.isArray(sceneIds) && sceneIds.length && scenes.length) {
    const idSet = new Set(sceneIds.map(String));
    const matched = scenes.filter((s) => idSet.has(String(s.id)));
    if (matched.length) {
      const sum = matched.reduce((acc, s) => {
        const dur = Number.isFinite(Number(s.duration))
          ? Number(s.duration)
          : Number.isFinite(Number(s.end)) && Number.isFinite(Number(s.start))
            ? Number(s.end) - Number(s.start)
            : EDIT_POLICY_DEFAULTS.defaultClipSeconds;
        return acc + Math.max(0.5, dur);
      }, 0);
      return Math.ceil(sum);
    }
  }
  const count = Math.max(1, Number(clipCount || 1));
  return Math.ceil(count * EDIT_POLICY_DEFAULTS.defaultClipSeconds);
}

/**
 * Evaluates whether a requested revision is allowed under the warm/cold cost-guard budget,
 * whether it consumes a GPU revision round, and how many `video_seconds` (if any) to deduct.
 */
export function evaluateRevisionBudget({
  planCode = null,
  projectState = {},
  editClass = 'cpu_only',
  clipCount = 0,
  isContainerWarm,
  sceneId = null,
  sceneIds = null,
  regeneratedSeconds = null,
  availableSeconds = undefined,
  now = Date.now(),
} = {}) {
  const canonicalClass = canonicalOpKind(editClass) || 'cpu_only';

  // 1. CPU-only edits: ALWAYS free, instant, never count against GPU revisions.
  if (canonicalClass === 'cpu_only') {
    return {
      allowed: true,
      editClass: 'cpu_only',
      planCode,
      chargeSeconds: 0,
      countsAgainstGpuRevisions: false,
      consumesColdRound: false,
      isFree: true,
      isInstant: true,
      billingMode: 'free_cpu',
      requiresUpgradeOrSeconds: false,
      code: null,
      reason: 'cpu_only_always_free',
    };
  }

  // 2. Audio + CPU edits: L4 TTS + FFmpeg reassembly, reuses existing video clips (NO H200).
  if (canonicalClass === 'audio_and_cpu') {
    return {
      allowed: true,
      editClass: 'audio_and_cpu',
      planCode,
      chargeSeconds: 0,
      countsAgainstGpuRevisions: false,
      consumesColdRound: false,
      needsH200: false,
      reusesVideoClips: true,
      billingMode: 'included_audio_reassemble',
      requiresUpgradeOrSeconds: false,
      code: null,
      reason: 'audio_and_cpu_reuses_clips',
    };
  }

  // 3. Pre-video still preview regens: integrates with still-approval-gate caps (0 video seconds).
  if (canonicalClass === 'still_regen') {
    const maxFreePerScene = Number.isFinite(projectState?.maxFreeRegensPerScene)
      ? projectState.maxFreeRegensPerScene
      : EDIT_POLICY_DEFAULTS.maxFreeStillRegensPerScene;
    const targetIds = Array.isArray(sceneIds) && sceneIds.length
      ? sceneIds.map(String)
      : sceneId
        ? [String(sceneId)]
        : [];
    const scenes = Array.isArray(projectState?.scenes) ? projectState.scenes : [];

    if (targetIds.length && scenes.length) {
      let minRemaining = maxFreePerScene;
      for (const id of targetIds) {
        const sc = scenes.find((s) => String(s.id) === id);
        if (!sc) {
          return {
            allowed: false,
            editClass: 'still_regen',
            planCode,
            chargeSeconds: 0,
            countsAgainstGpuRevisions: false,
            billingMode: 'blocked_still_cap',
            requiresUpgradeOrSeconds: false,
            code: 'STUDIO_NOT_FOUND',
            reason: 'scene_not_found',
          };
        }
        if (sc.transition === 'continue') {
          return {
            allowed: false,
            editClass: 'still_regen',
            planCode,
            chargeSeconds: 0,
            countsAgainstGpuRevisions: false,
            billingMode: 'blocked_still_cap',
            requiresUpgradeOrSeconds: false,
            code: 'CONTINUE_SCENE_NO_STILL',
            reason: 'continue_scene_has_no_still',
          };
        }
        const used = Number(sc.regenCount || 0);
        if (used >= maxFreePerScene) {
          return {
            allowed: false,
            editClass: 'still_regen',
            planCode,
            chargeSeconds: 0,
            countsAgainstGpuRevisions: false,
            remainingFreeRegens: 0,
            billingMode: 'blocked_still_cap',
            requiresUpgradeOrSeconds: false,
            code: 'STILL_REGEN_LIMIT',
            reason: 'still_regen_limit_reached',
          };
        }
        minRemaining = Math.min(minRemaining, maxFreePerScene - used - 1);
      }

      return {
        allowed: true,
        editClass: 'still_regen',
        planCode,
        chargeSeconds: 0,
        countsAgainstGpuRevisions: false,
        remainingFreeRegens: Math.max(0, minRemaining),
        billingMode: 'included_still_preview',
        requiresUpgradeOrSeconds: false,
        code: null,
        reason: 'within_still_approval_cap',
      };
    }

    const usedCount = Number(projectState?.sceneRegenCount || 0);
    if (usedCount >= maxFreePerScene) {
      return {
        allowed: false,
        editClass: 'still_regen',
        planCode,
        chargeSeconds: 0,
        countsAgainstGpuRevisions: false,
        remainingFreeRegens: 0,
        billingMode: 'blocked_still_cap',
        requiresUpgradeOrSeconds: false,
        code: 'STILL_REGEN_LIMIT',
        reason: 'still_regen_limit_reached',
      };
    }

    return {
      allowed: true,
      editClass: 'still_regen',
      planCode,
      chargeSeconds: 0,
      countsAgainstGpuRevisions: false,
      remainingFreeRegens: Math.max(0, maxFreePerScene - usedCount - 1),
      billingMode: 'included_still_preview',
      requiresUpgradeOrSeconds: false,
      code: null,
      reason: 'within_still_approval_cap',
    };
  }

  // 4. Post-render GPU video clip revisions (Warm vs Cold guard)
  const count = Math.max(1, Number(clipCount || (Array.isArray(sceneIds) ? sceneIds.length : 1)));
  const warmWindowSeconds = Number.isFinite(projectState?.warmWindowSeconds)
    ? projectState.warmWindowSeconds
    : EDIT_POLICY_DEFAULTS.warmWindowSeconds;
  const isWarm = isWithinWarmWindow({ isContainerWarm, projectState, warmWindowSeconds, now });
  const totalRegenSeconds = resolveRegeneratedSeconds({
    regeneratedSeconds,
    sceneIds,
    projectState,
    clipCount: count,
  });

  const resolvedAvailable = availableSeconds !== undefined
    ? Number(availableSeconds)
    : Number(
        projectState?.availableSeconds ??
        projectState?.videoSecondsBalance ??
        0,
      );
  const balance = Number.isFinite(resolvedAvailable) ? Math.max(0, resolvedAvailable) : 0;

  if (isWarm) {
    const warmClipsUsed = Math.max(
      0,
      Number(projectState?.warmClipsUsed ?? projectState?.revisionTracking?.warmClipsUsed ?? 0),
    );
    const maxWarmClips = EDIT_POLICY_DEFAULTS.maxClipsPerWarmRound;
    const remainingFreeWarm = Math.max(0, maxWarmClips - warmClipsUsed);

    if (count <= remainingFreeWarm) {
      return {
        allowed: true,
        editClass: 'video_clip_regen',
        planCode,
        isWarm: true,
        warmWindowSeconds,
        clipCount: count,
        chargeSeconds: 0,
        countsAgainstGpuRevisions: false,
        consumesColdRound: false,
        warmClipsRemainingAfter: remainingFreeWarm - count,
        coldBootPenaltyAvoidedMxn: EDIT_COST_MXN.h3VideoColdBoot,
        billingMode: 'included_warm_window',
        requiresUpgradeOrSeconds: false,
        code: null,
        reason: 'within_warm_window_included_clips',
      };
    }

    const excessClips = count - remainingFreeWarm;
    const chargeSeconds = Math.ceil((totalRegenSeconds * excessClips) / count);
    if (balance >= chargeSeconds) {
      return {
        allowed: true,
        editClass: 'video_clip_regen',
        planCode,
        isWarm: true,
        warmWindowSeconds,
        clipCount: count,
        chargeSeconds,
        remainingSecondsAfter: Math.max(0, Math.floor(balance - chargeSeconds)),
        countsAgainstGpuRevisions: true,
        consumesColdRound: false,
        warmClipsRemainingAfter: 0,
        coldBootPenaltyAvoidedMxn: EDIT_COST_MXN.h3VideoColdBoot,
        billingMode: 'deduct_video_seconds_warm',
        requiresUpgradeOrSeconds: false,
        code: null,
        reason: 'warm_window_excess_deducts_seconds',
      };
    }

    return {
      allowed: false,
      editClass: 'video_clip_regen',
      planCode,
      isWarm: true,
      warmWindowSeconds,
      clipCount: count,
      chargeSeconds,
      shortfallSeconds: Math.max(1, chargeSeconds - balance),
      countsAgainstGpuRevisions: true,
      consumesColdRound: false,
      billingMode: 'insufficient_seconds',
      requiresUpgradeOrSeconds: true,
      code: 'INSUFFICIENT_VIDEO_SECONDS',
      reason: 'insufficient_seconds_for_warm_excess',
    };
  }

  // Cold GPU revision branch (!isWarm)
  const coldRoundsUsed = Math.max(
    0,
    Number(
      projectState?.coldGpuRoundsUsed ??
      projectState?.coldVideoRevisionRoundsUsed ??
      projectState?.revisionTracking?.coldGpuRoundsUsed ??
      0,
    ),
  );
  const freeColdRounds = EDIT_POLICY_DEFAULTS.freeColdVideoRevisionRounds;
  const maxClipsPerFreeCold = EDIT_POLICY_DEFAULTS.maxClipsPerFreeColdRound;

  if (coldRoundsUsed < freeColdRounds) {
    if (count <= maxClipsPerFreeCold) {
      return {
        allowed: true,
        editClass: 'video_clip_regen',
        planCode,
        isWarm: false,
        warmWindowSeconds,
        clipCount: count,
        chargeSeconds: 0,
        countsAgainstGpuRevisions: true,
        consumesColdRound: true,
        coldRoundsRemainingAfter: freeColdRounds - (coldRoundsUsed + 1),
        maxClipsInFreeColdRound: maxClipsPerFreeCold,
        shouldSuggestBatching: count === 1,
        billingMode: 'included_cold_batch_round',
        requiresUpgradeOrSeconds: false,
        code: null,
        reason: 'free_batched_cold_round',
      };
    }

    // More than 3 scenes in the free cold round: first 3 covered, excess deducts exact seconds
    const excessClips = count - maxClipsPerFreeCold;
    const chargeSeconds = Math.ceil((totalRegenSeconds * excessClips) / count);
    if (balance >= chargeSeconds) {
      return {
        allowed: true,
        editClass: 'video_clip_regen',
        planCode,
        isWarm: false,
        warmWindowSeconds,
        clipCount: count,
        chargeSeconds,
        remainingSecondsAfter: Math.max(0, Math.floor(balance - chargeSeconds)),
        countsAgainstGpuRevisions: true,
        consumesColdRound: true,
        coldRoundsRemainingAfter: freeColdRounds - (coldRoundsUsed + 1),
        billingMode: 'included_cold_batch_plus_seconds',
        requiresUpgradeOrSeconds: false,
        code: null,
        reason: 'free_cold_round_plus_excess_seconds',
      };
    }

    return {
      allowed: false,
      editClass: 'video_clip_regen',
      planCode,
      isWarm: false,
      warmWindowSeconds,
      clipCount: count,
      chargeSeconds,
      shortfallSeconds: Math.max(1, chargeSeconds - balance),
      countsAgainstGpuRevisions: true,
      consumesColdRound: false,
      billingMode: 'insufficient_seconds',
      requiresUpgradeOrSeconds: true,
      code: 'INSUFFICIENT_VIDEO_SECONDS',
      reason: 'insufficient_seconds_for_cold_excess',
    };
  }

  // Additional cold GPU rounds after the 1 included free round -> deduct exact regenerated seconds
  const chargeSeconds = totalRegenSeconds;
  if (balance >= chargeSeconds) {
    return {
      allowed: true,
      editClass: 'video_clip_regen',
      planCode,
      isWarm: false,
      warmWindowSeconds,
      clipCount: count,
      chargeSeconds,
      remainingSecondsAfter: Math.max(0, Math.floor(balance - chargeSeconds)),
      countsAgainstGpuRevisions: true,
      consumesColdRound: true,
      coldRoundsRemainingAfter: 0,
      billingMode: 'deduct_video_seconds',
      requiresUpgradeOrSeconds: false,
      code: null,
      reason: 'cold_round_deducts_exact_seconds',
    };
  }

  return {
    allowed: false,
    editClass: 'video_clip_regen',
    planCode,
    isWarm: false,
    warmWindowSeconds,
    clipCount: count,
    chargeSeconds,
    shortfallSeconds: Math.max(1, chargeSeconds - balance),
    countsAgainstGpuRevisions: true,
    consumesColdRound: false,
    coldRoundsRemainingAfter: 0,
    billingMode: 'insufficient_seconds',
    requiresUpgradeOrSeconds: true,
    code: 'INSUFFICIENT_VIDEO_SECONDS',
    reason: 'cold_round_requires_seconds_or_upgrade',
  };
}

function normalizeQueueItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const editClass =
    canonicalOpKind(raw.editClass || raw.type || raw.operation) ||
    (raw.sceneId ? 'video_clip_regen' : 'cpu_only');
  const sceneId = raw.sceneId != null && String(raw.sceneId).trim() ? String(raw.sceneId).trim() : null;
  const operation = String(raw.operation || raw.type || editClass).trim();
  const dedupeKey = sceneId
    ? `${editClass}:scene:${sceneId}`
    : `${editClass}:global:${operation}`;

  return {
    key: dedupeKey,
    editClass,
    type: editClass,
    operation,
    sceneId,
    instruction: raw.instruction != null ? String(raw.instruction).trim() : '',
    durationSeconds: Number.isFinite(Number(raw.durationSeconds)) ? Number(raw.durationSeconds) : null,
    isProduct: Boolean(raw.isProduct),
    resolution: raw.resolution || (raw.isProduct ? '720p' : '480p'),
    payload: raw.payload && typeof raw.payload === 'object' ? { ...raw.payload } : null,
  };
}

function buildQueueSummary(items, options = {}) {
  const cloned = items.map((item) => ({
    ...item,
    payload: item.payload ? { ...item.payload } : null,
  }));

  const sceneIds = [];
  const sceneSet = new Set();
  const gpuSceneIds = [];
  const gpuSceneSet = new Set();
  let gpuChangeCount = 0;
  let cpuOnlyCount = 0;
  let totalRegeneratedSeconds = 0;

  for (const item of cloned) {
    if (item.sceneId && !sceneSet.has(item.sceneId)) {
      sceneSet.add(item.sceneId);
      sceneIds.push(item.sceneId);
    }
    if (item.editClass === 'video_clip_regen' || item.editClass === 'still_regen') {
      gpuChangeCount += 1;
      if (item.sceneId && !gpuSceneSet.has(item.sceneId)) {
        gpuSceneSet.add(item.sceneId);
        gpuSceneIds.push(item.sceneId);
      }
      if (item.editClass === 'video_clip_regen') {
        totalRegeneratedSeconds += Math.max(
          0.5,
          Number.isFinite(item.durationSeconds) ? item.durationSeconds : EDIT_POLICY_DEFAULTS.defaultClipSeconds,
        );
      }
    } else if (item.editClass === 'cpu_only') {
      cpuOnlyCount += 1;
    }
  }

  const classification = cloned.length
    ? classifyEditOperation(cloned, {
        ...options,
        pendingUnappliedCount: Math.max(0, cloned.length - 1),
      })
    : classifyEditOperation({}, options);

  const count = cloned.length;
  const gpuWakeups = gpuChangeCount > 0 ? 1 : 0;
  const gpuWakeupsSaved = Math.max(0, gpuChangeCount - 1);
  const coldBootMxnSaved =
    classification.editClass === 'video_clip_regen'
      ? roundMxn(gpuWakeupsSaved * EDIT_COST_MXN.h3VideoColdBoot)
      : classification.editClass === 'still_regen' && classification.provider === 'modal_h3_image'
        ? roundMxn(gpuWakeupsSaved * EDIT_COST_MXN.h3ImageColdBoot)
        : 0;

  const ctaLabel =
    count === 0
      ? ''
      : count === 1
        ? 'Aplicar 1 cambio'
        : `Aplicar ${count} cambios juntos`;

  return {
    items: cloned,
    count,
    sceneIds,
    gpuSceneIds,
    gpuChangeCount,
    cpuOnlyCount,
    hasGpuChanges: gpuChangeCount > 0,
    gpuWakeups,
    gpuWakeupsSaved,
    coldBootMxnSaved,
    totalRegeneratedSeconds: Math.ceil(totalRegeneratedSeconds),
    classification,
    ctaLabel,
  };
}

/**
 * Pure helper to build a deduplicated pending edit queue from an array of edits.
 * Multiple edits to the same scene/scope collapse into the latest edit so flushing
 * triggers at most ONE GPU batch wake-up.
 */
export function createPendingEditQueue(edits = [], options = {}) {
  const list = Array.isArray(edits)
    ? edits
    : edits && Array.isArray(edits.items)
      ? edits.items
      : edits && typeof edits === 'object'
        ? [edits]
        : [];

  const byKey = new Map();
  for (const raw of list) {
    const normalized = normalizeQueueItem(raw);
    if (!normalized) continue;
    const prev = byKey.get(normalized.key);
    if (prev) {
      byKey.set(normalized.key, {
        ...prev,
        ...normalized,
        instruction: normalized.instruction || prev.instruction,
        durationSeconds: normalized.durationSeconds ?? prev.durationSeconds,
        payload:
          prev.payload || normalized.payload
            ? { ...(prev.payload || {}), ...(normalized.payload || {}) }
            : null,
      });
    } else {
      byKey.set(normalized.key, normalized);
    }
  }

  return buildQueueSummary([...byKey.values()], options);
}

/**
 * Pure helper to merge incoming edit(s) into an existing pending edit queue (or edit array)
 * without mutating either input.
 */
export function mergePendingEdits(existing = [], incoming = [], options = {}) {
  const baseItems = Array.isArray(existing)
    ? existing
    : existing && Array.isArray(existing.items)
      ? existing.items
      : [];
  const nextItems = Array.isArray(incoming)
    ? incoming
    : incoming && Array.isArray(incoming.items)
      ? incoming.items
      : incoming && typeof incoming === 'object'
        ? [incoming]
        : [];

  return createPendingEditQueue([...baseItems, ...nextItems], options);
}
