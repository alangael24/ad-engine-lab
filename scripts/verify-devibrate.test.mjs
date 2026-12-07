import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOscillationMetrics } from '../workers/video-devibrate.mjs';

test('computeOscillationMetrics flags 12Hz A-B-A-B ping-pong vibration and passes monotonic motion', () => {
  const w = 4, h = 4, sz = w * h;
  // Synthetic smooth ramp (0, 10, 20, 30, 40, 50)
  const smooth = Buffer.alloc(6 * sz);
  for (let f = 0; f < 6; f++) smooth.fill(f * 10, f * sz, (f + 1) * sz);
  const sMetrics = computeOscillationMetrics(smooth, w, h);
  assert.equal(sMetrics.needsFix, false);
  assert.equal(sMetrics.vibFrames, 0);
  assert.ok(sMetrics.maxOsc < 0);

  // Synthetic 12Hz ping-pong (10, 40, 12, 42, 14, 44)
  const jitter = Buffer.alloc(6 * sz);
  const vals = [10, 40, 12, 42, 14, 44];
  for (let f = 0; f < 6; f++) jitter.fill(vals[f], f * sz, (f + 1) * sz);
  const jMetrics = computeOscillationMetrics(jitter, w, h);
  assert.equal(jMetrics.needsFix, true);
  assert.equal(jMetrics.vibFrames, 4);
  assert.ok(jMetrics.maxOsc > 25);
});
