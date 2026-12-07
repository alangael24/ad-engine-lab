import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STILL_APPROVAL_LIMITS,
  canStartStoryboardPreview,
  createStoryboardPreviewState,
  toggleSceneTransition,
  requestSceneStillRegen,
  requestBatchStillRegen,
  approveStoryboardForAnimation,
} from '../src/still-approval-gate.js';
import {
  EDIT_COST_MXN,
  EDIT_POLICY_DEFAULTS,
  classifyEditOperation,
  evaluateRevisionBudget,
  createPendingEditQueue,
  mergePendingEdits,
} from '../src/edit-cost-policy.js';
import {
  evaluatePartialEditPlan,
  queuePartialEdits,
} from '../src/partial-edit.js';

test('enforces preview anti-abuse quota and minimum active seconds balance', () => {
  assert.throws(() => canStartStoryboardPreview({ availableSeconds: 0 }), /INSUFFICIENT_VIDEO_SECONDS/);
  const ok = canStartStoryboardPreview({ availableSeconds: 60, activePendingPreviews: 2 });
  assert.equal(ok.allowed, true);
  assert.equal(ok.maxPendingAllowed, 3);
  assert.throws(
    () => canStartStoryboardPreview({ availableSeconds: 60, activePendingPreviews: 3 }),
    /PREVIEW_QUOTA_EXCEEDED/
  );
});

test('storyboard preview charges 0 video seconds, supports 2 free regens, and blocks scene 1 continue', () => {
  let st = createStoryboardPreviewState({
    projectId: 'proj-1',
    styleModule: 'ugc_realista',
    audioUrl: '/estudio/demo/ad4_combo.mp3',
    scenes: [
      { id: 's1', start: 0, end: 5, text: 'Hook', imageUrl: '/a.jpg' },
      { id: 's2', start: 5, end: 10, text: 'Desarrollo', imageUrl: '/b.jpg', transition: 'continue' },
      { id: 's3', start: 10, end: 15, text: 'Producto', imageUrl: '/c.jpg', isProduct: true },
    ],
  });

  assert.equal(st.status, 'awaiting_still_approval');
  assert.equal(st.videoSecondsCharged, 0);
  assert.equal(st.scenes[1].chainFromPreviousFrame, true);
  assert.equal(st.scenes[1].imageUrl, null); // continue scene needs no separate keyframe
  assert.equal(st.scenes[2].resolution, '720p');

  assert.throws(() => toggleSceneTransition(st, { sceneId: 's1', transition: 'continue' }), /FIRST_SCENE_MUST_BE_CUT/);
  assert.throws(() => requestSceneStillRegen(st, { sceneId: 's2', instruction: 'change' }), /CONTINUE_SCENE_NO_STILL/);

  // 2 free regens allowed on cut scene s1, 3rd blocked
  st = requestSceneStillRegen(st, { sceneId: 's1', instruction: 'more light', newImageUrl: '/a2.jpg' });
  st = requestSceneStillRegen(st, { sceneId: 's1', instruction: 'closer', newImageUrl: '/a3.jpg' });
  assert.equal(st.scenes[0].regenCount, STILL_APPROVAL_LIMITS.maxFreeRegensPerScene);
  assert.throws(() => requestSceneStillRegen(st, { sceneId: 's1', instruction: 'again' }), /STILL_REGEN_LIMIT/);

  // Approving reserves exact seconds only at the end
  const approved = approveStoryboardForAnimation(st, { availableSeconds: 600 });
  assert.equal(approved.status, 'approved_for_clips');
  assert.equal(approved.videoSecondsCharged, 15);
  assert.equal(approved.remainingSecondsAfterReserve, 585);
  assert.ok(approved.scenes.every((s) => s.approved === true));
});

test('CPU-only edits are always free, instant, and never use GPU or revision budget', () => {
  assert.equal(EDIT_COST_MXN.cpuReassemble, 0.05);
  assert.equal(EDIT_COST_MXN.h3ImageColdBoot, 1.76);
  assert.equal(EDIT_COST_MXN.h3VideoColdBoot, 2.80);

  const cls = classifyEditOperation({
    subtitles: true,
    editingStyle: 'ugc_fast',
    musicVolume: 0.35,
    trim: { s1: { in: 0, out: 3.5 } },
    voiceMix: { gainDb: 1.5 },
  });
  assert.equal(cls.editClass, 'cpu_only');
  assert.equal(cls.needsGpu, false);
  assert.equal(cls.isFree, true);
  assert.equal(cls.isInstant, true);
  assert.equal(cls.estimatedCostMxn, EDIT_COST_MXN.cpuReassemble);

  // Allowed with 0 balance and even if cold GPU rounds are exhausted
  const budget = evaluateRevisionBudget({
    planCode: 'prueba_299',
    projectState: { coldGpuRoundsUsed: 5, availableSeconds: 0 },
    editClass: 'cpu_only',
    clipCount: 0,
    isContainerWarm: false,
  });
  assert.equal(budget.allowed, true);
  assert.equal(budget.chargeSeconds, 0);
  assert.equal(budget.countsAgainstGpuRevisions, false);
});

test('audio-only narration/voice edits use L4 TTS + FFmpeg CPU without H200 and reuse video clips', () => {
  const cls = classifyEditOperation({
    narration: 'Nuevo guion corregido',
    voiceId: 'latam_ugc_chica_mx',
    lineCount: 2,
    isContainerWarm: false,
  });
  assert.equal(cls.editClass, 'audio_and_cpu');
  assert.equal(cls.needsH200, false);
  assert.equal(cls.reusesVideoClips, true);
  assert.ok(cls.estimatedCostMxn >= 0.40 && cls.estimatedCostMxn <= 0.70);

  const budget = evaluateRevisionBudget({
    planCode: 'pack3_599',
    projectState: { coldGpuRoundsUsed: 1, availableSeconds: 0 },
    editClass: 'audio_and_cpu',
    isContainerWarm: false,
  });
  assert.equal(budget.allowed, true);
  assert.equal(budget.chargeSeconds, 0);
  assert.equal(budget.countsAgainstGpuRevisions, false);
});

test('still_regen routes 1-2 cold shots to Nano Banana 1K and warm or 3+ cold shots to Modal H3-Image batch', () => {
  // Cold 1 image without face I2I + Gemini key -> Nano Banana 1K ($0.78, 3s, 0 cold start)
  const cold1 = classifyEditOperation({
    stillRegens: ['s1'],
    isContainerWarm: false,
    hasFaceConsistencyI2I: false,
    hasGeminiKey: true,
  });
  assert.equal(cold1.editClass, 'still_regen');
  assert.equal(cold1.provider, 'nano_banana_1k');
  assert.equal(cold1.coldStartSeconds, 0);
  assert.equal(cold1.estimatedLatencySeconds, 3);
  assert.equal(cold1.estimatedCostMxn, 0.78);
  assert.ok(cold1.savingsVsColdH3Mxn > 1.0);

  // Cold 2 images -> still Nano Banana 1K ($1.56 vs H3 cold $1.96)
  const cold2 = classifyEditOperation({
    stillRegens: ['s1', 's3'],
    isContainerWarm: false,
    hasFaceConsistencyI2I: false,
    hasGeminiKey: true,
  });
  assert.equal(cold2.provider, 'nano_banana_1k');
  assert.equal(cold2.estimatedCostMxn, 1.56);

  // Cold 3+ images -> Modal H3-Image batch ($2.06 vs Nano Banana $2.34)
  const cold3 = classifyEditOperation({
    stillRegens: ['s1', 's3', 's4'],
    isContainerWarm: false,
    hasFaceConsistencyI2I: false,
    hasGeminiKey: true,
  });
  assert.equal(cold3.provider, 'modal_h3_image');
  assert.equal(cold3.route, 'h3_image_batch');
  assert.equal(cold3.estimatedCostMxn, 2.06);

  // Warm 1 image -> Modal H3-Image ($0.10)
  const warm1 = classifyEditOperation({
    stillRegens: ['s1'],
    isContainerWarm: true,
    hasFaceConsistencyI2I: false,
    hasGeminiKey: true,
  });
  assert.equal(warm1.provider, 'modal_h3_image');
  assert.equal(warm1.estimatedCostMxn, 0.10);

  // Cold 1 image with face consistency I2I -> Modal H3-Image (cannot use Nano Banana)
  const coldFace = classifyEditOperation({
    stillRegens: ['s1'],
    isContainerWarm: false,
    hasFaceConsistencyI2I: true,
    hasGeminiKey: true,
  });
  assert.equal(coldFace.provider, 'modal_h3_image');
  assert.equal(coldFace.estimatedCostMxn, 1.86);

  // Integration with requestBatchStillRegen in still-approval-gate.js
  const preview = createStoryboardPreviewState({
    projectId: 'proj-still-batch',
    scenes: [
      { id: 's1', start: 0, end: 4, text: 'Escena 1', imageUrl: '/1.jpg' },
      { id: 's2', start: 4, end: 8, text: 'Escena 2', imageUrl: '/2.jpg' },
      { id: 's3', start: 8, end: 12, text: 'Escena 3', imageUrl: '/3.jpg' },
    ],
  });

  const singleCold = requestSceneStillRegen(preview, {
    sceneId: 's1',
    instruction: 'más luz natural',
    isContainerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(singleCold.lastStillRegenRouting.provider, 'nano_banana_1k');
  assert.equal(singleCold.lastStillRegenBudget.chargeSeconds, 0);

  const batch3Cold = requestBatchStillRegen(preview, {
    edits: [
      { sceneId: 's1', instruction: 'encuadre abierto' },
      { sceneId: 's2', instruction: 'fondo cálido' },
      { sceneId: 's3', instruction: 'producto centrado' },
    ],
    isContainerWarm: false,
    hasGeminiKey: true,
  });
  assert.equal(batch3Cold.lastStillRegenRouting.provider, 'modal_h3_image');
  assert.equal(batch3Cold.lastStillRegenBudget.chargeSeconds, 0);
  assert.equal(batch3Cold.scenes[0].regenCount, 1);
  assert.equal(batch3Cold.scenes[1].regenCount, 1);
  assert.equal(batch3Cold.scenes[2].regenCount, 1);
});

test('warm vs cold video clip revision budgets enforce 1 free batched cold round then exact second deduction', () => {
  const now = Date.parse('2026-12-07T19:00:00Z');
  const scenes = [
    { id: 's1', start: 0, end: 4, duration: 4 },
    { id: 's2', start: 4, end: 9, duration: 5 },
    { id: 's3', start: 9, end: 13, duration: 4 },
    { id: 's4', start: 13, end: 18, duration: 5 },
  ];

  // Cost classification: cold single clip suggests batching; warm does not
  const coldSingleCls = classifyEditOperation({
    videoClips: ['s2'],
    isContainerWarm: false,
    pendingUnappliedCount: 0,
  });
  assert.equal(coldSingleCls.editClass, 'video_clip_regen');
  assert.equal(coldSingleCls.shouldSuggestBatching, true);
  assert.equal(coldSingleCls.coldCostMxn, 3.20); // 2.80 + 0.35 + 0.05
  assert.equal(coldSingleCls.warmCostMxn, 0.40); // 0.35 + 0.05

  // 1) Warm window (90s after render completion, within 180s): up to 3 clips included, 0 charge, doesn't burn cold round
  const warmBudget = evaluateRevisionBudget({
    planCode: 'prueba_299',
    projectState: {
      scenes,
      renderCompletedAt: new Date(now - 90_000).toISOString(),
      warmWindowSeconds: EDIT_POLICY_DEFAULTS.warmWindowSeconds,
      warmClipsUsed: 0,
      coldGpuRoundsUsed: 0,
      availableSeconds: 0,
    },
    editClass: 'video_clip_regen',
    clipCount: 3,
    sceneIds: ['s1', 's2', 's3'],
    now,
  });
  assert.equal(warmBudget.allowed, true);
  assert.equal(warmBudget.isWarm, true);
  assert.equal(warmBudget.chargeSeconds, 0);
  assert.equal(warmBudget.countsAgainstGpuRevisions, false);
  assert.equal(warmBudget.consumesColdRound, false);
  assert.equal(warmBudget.coldBootPenaltyAvoidedMxn, EDIT_COST_MXN.h3VideoColdBoot);

  // 2) Cold revision (2 hours later): 1st cold batched round (up to 3 scenes) is FREE
  const coldFirstRound = evaluateRevisionBudget({
    planCode: 'prueba_299',
    projectState: {
      scenes,
      renderCompletedAt: new Date(now - 2 * 3600_000).toISOString(),
      coldGpuRoundsUsed: 0,
      availableSeconds: 0,
    },
    editClass: 'video_clip_regen',
    clipCount: 3,
    sceneIds: ['s1', 's2', 's3'],
    now,
  });
  assert.equal(coldFirstRound.allowed, true);
  assert.equal(coldFirstRound.isWarm, false);
  assert.equal(coldFirstRound.chargeSeconds, 0);
  assert.equal(coldFirstRound.countsAgainstGpuRevisions, true);
  assert.equal(coldFirstRound.consumesColdRound, true);
  assert.equal(coldFirstRound.coldRoundsRemainingAfter, 0);
  assert.equal(coldFirstRound.billingMode, 'included_cold_batch_round');

  // 3) 2nd cold round with enough balance -> deducts exact regenerated scene seconds (s2=5s + s4=5s = 10s)
  const coldSecondWithBalance = evaluateRevisionBudget({
    planCode: 'growth_990',
    projectState: {
      scenes,
      coldGpuRoundsUsed: 1,
      availableSeconds: 45,
    },
    editClass: 'video_clip_regen',
    clipCount: 2,
    sceneIds: ['s2', 's4'],
    isContainerWarm: false,
  });
  assert.equal(coldSecondWithBalance.allowed, true);
  assert.equal(coldSecondWithBalance.chargeSeconds, 10);
  assert.equal(coldSecondWithBalance.remainingSecondsAfter, 35);
  assert.equal(coldSecondWithBalance.billingMode, 'deduct_video_seconds');

  // 4) 2nd cold round without enough balance -> blocked with INSUFFICIENT_VIDEO_SECONDS & upgrade prompt
  const coldSecondBlocked = evaluateRevisionBudget({
    planCode: 'prueba_299',
    projectState: {
      scenes,
      coldGpuRoundsUsed: 1,
      availableSeconds: 4,
    },
    editClass: 'video_clip_regen',
    clipCount: 2,
    sceneIds: ['s2', 's4'],
    isContainerWarm: false,
  });
  assert.equal(coldSecondBlocked.allowed, false);
  assert.equal(coldSecondBlocked.requiresUpgradeOrSeconds, true);
  assert.equal(coldSecondBlocked.code, 'INSUFFICIENT_VIDEO_SECONDS');
  assert.equal(coldSecondBlocked.chargeSeconds, 10);
  assert.equal(coldSecondBlocked.shortfallSeconds, 6);
});

test('pending edit queue batches multiple scene tweaks into ONE GPU wake-up and integrates with partial-edit', () => {
  const initial = createPendingEditQueue([
    { type: 'video_clip_regen', sceneId: 's2', instruction: 'más acercamiento', durationSeconds: 4 },
  ]);
  assert.equal(initial.count, 1);
  assert.equal(initial.ctaLabel, 'Aplicar 1 cambio');
  assert.equal(initial.classification.shouldSuggestBatching, true);

  // Updating s2 deduplicates instead of creating a duplicate GPU job; adding s5 and s9 batches all 3
  const updated = mergePendingEdits(initial, [
    { type: 'video_clip_regen', sceneId: 's2', instruction: 'acercamiento suave al producto', durationSeconds: 4 },
    { type: 'video_clip_regen', sceneId: 's5', instruction: 'mejor iluminación', durationSeconds: 5 },
    { type: 'video_clip_regen', sceneId: 's9', instruction: 'sonrisa más natural', durationSeconds: 3 },
  ]);

  // Pure/immutable: initial queue untouched
  assert.equal(initial.count, 1);
  assert.equal(updated.count, 3);
  assert.deepEqual(updated.gpuSceneIds, ['s2', 's5', 's9']);
  assert.equal(updated.gpuWakeups, 1);
  assert.equal(updated.gpuWakeupsSaved, 2);
  assert.equal(updated.coldBootMxnSaved, 5.60); // 2 * $2.80 MXN saved!
  assert.equal(updated.totalRegeneratedSeconds, 12);
  assert.equal(updated.ctaLabel, 'Aplicar 3 cambios juntos');
  assert.equal(updated.classification.shouldSuggestBatching, false);
  assert.equal(updated.items[0].instruction, 'acercamiento suave al producto');

  // Verify partial-edit.js integration (`queuePartialEdits` + `evaluatePartialEditPlan`)
  const mergedViaPartialEdit = queuePartialEdits(updated, {
    type: 'set_captions',
    payload: { captions: true, captionColor: 'yellow' },
  });
  assert.equal(mergedViaPartialEdit.count, 4);
  assert.equal(mergedViaPartialEdit.gpuChangeCount, 3);
  assert.equal(mergedViaPartialEdit.cpuOnlyCount, 1);

  const plan = evaluatePartialEditPlan({
    planCode: 'pack3_599',
    project: {
      data: {
        scenes: [
          { id: 's2', start: 0, end: 4, duration: 4 },
          { id: 's5', start: 4, end: 9, duration: 5 },
          { id: 's9', start: 9, end: 12, duration: 3 },
        ],
        revisionTracking: { warmClipsUsed: 0, coldGpuRoundsUsed: 0 },
      },
    },
    baseRender: { completed_at: '2026-12-07T10:00:00Z' },
    pendingQueue: mergedViaPartialEdit,
    availableSeconds: 0,
    now: Date.parse('2026-12-07T19:00:00Z'),
  });

  assert.equal(plan.isContainerWarm, false);
  assert.equal(plan.needsGpu, true);
  assert.equal(plan.budget.allowed, true);
  assert.equal(plan.budget.chargeSeconds, 0);
  assert.equal(plan.budget.billingMode, 'included_cold_batch_round');
  assert.equal(plan.queue.gpuWakeups, 1);

  // Pure CPU edit via partial-edit plan is always free & needs no GPU
  const cpuPlan = evaluatePartialEditPlan({
    planCode: 'prueba_299',
    project: { data: { revisionTracking: { coldGpuRoundsUsed: 3 } } },
    changes: { subtitles: true, musicVolume: 0.4 },
    availableSeconds: 0,
    isContainerWarm: false,
  });
  assert.equal(cpuPlan.isFreeCpuEdit, true);
  assert.equal(cpuPlan.needsGpu, false);
  assert.equal(cpuPlan.budget.allowed, true);
  assert.equal(cpuPlan.budget.chargeSeconds, 0);
});
