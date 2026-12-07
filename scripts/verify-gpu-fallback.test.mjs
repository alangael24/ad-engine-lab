import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEFAULT_H3_FALLBACK_PROFILES, eligibleProfiles} from '../src/h3-pod-policy.js';
import {H3ServerlessAdapter} from '../workers/h3-serverless-adapter.mjs';
import {tickQwenPod, QWEN_GPU_PROFILES} from '../workers/qwen-pod-controller.mjs';

test('H3 fallback profiles include ordered 5090 Community -> 5090 Secure -> PRO 6000 -> H100 -> A100', () => {
  const list = eligibleProfiles();
  assert.equal(list.length, 5);
  assert.deepEqual(list.map(p => p.id), ['h3-5090', 'h3-5090-secure', 'h3-pro6000', 'h3-h100-sxm', 'h3-a100-80']);
  // If primary is suspended, next GPU takes over cleanly
  const withSuspended = DEFAULT_H3_FALLBACK_PROFILES.map((p, i) => i === 0 ? {...p, suspended_at: '2026-12-05T00:00:00Z'} : p);
  assert.equal(eligibleProfiles(withSuspended)[0].id, 'h3-5090-secure');
});

test('H3ServerlessAdapter allows parallel maxWorkers=3 with min=0 across approved GPU pools and shuts down to 0', async () => {
  let state = {id: 'ep12345678', gpu: {count: 1, pools: ['HOPPER_80']}, workers: {min: 0, max: 0}};
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/workers')) return new Response(JSON.stringify({summary: {total: 0}, workers: []}), {status: 200});
    if (url.endsWith('/health')) return new Response(JSON.stringify({jobs: {inQueue: 0, inProgress: 0}}), {status: 200});
    if (init.method === 'PATCH') {
      const patch = JSON.parse(init.body);
      state = {...state, workers: patch.workers};
    }
    return new Response(JSON.stringify(state), {status: 200});
  };
  const adapter = new H3ServerlessAdapter({
    endpointId: 'ep12345678', apiKey: 'k', controlApiKey: 'ck', autoWake: true, maxWorkers: 3, fetchImpl,
  });
  await adapter.ensureActive();
  assert.deepEqual(state.workers, {min: 0, max: 3});
  const off = await adapter.shutdownAndVerify();
  assert.equal(off, true);
  assert.deepEqual(state.workers, {min: 0, max: 0});
});

test('tickQwenPod falls back from 5090 Community -> 5090 Secure -> L40S when earlier GPUs are unavailable', async () => {
  const createdPods = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.includes('/api/qwen-image-worker')) {
      const b = JSON.parse(init.body);
      if (b.action === 'acquire') return new Response(JSON.stringify({busy: false, token: 't1', enabled: true, pending: 1, run: null}), {status: 200});
      if (b.action === 'begin') return new Response(JSON.stringify({run: {id: 'run1', name: 'qwen-run1', image_digest: b.data.image, deadline_at: '2026-12-05T23:00:00Z'}}), {status: 200});
      return new Response(JSON.stringify({ok: true}), {status: 200});
    }
    if (url.includes('/catalog/gpus/')) {
      // Simulate 5090 Community and 5090 Secure out of stock, L40S Secure available at $1.75
      if (url.includes('L40S')) return new Response(JSON.stringify({availability: 'HIGH', price: {secure: 1.75}}), {status: 200});
      return new Response(JSON.stringify({availability: 'NONE', price: {community: 0.69, secure: 0.89}}), {status: 200});
    }
    if (url.endsWith('/pods') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      createdPods.push(body);
      return new Response(JSON.stringify({id: 'pod-l40s-1'}), {status: 200});
    }
    return new Response('{}', {status: 200});
  };
  const res = await tickQwenPod({
    QWEN_POD_CONTROLLER: 'true',
    CREATIVE_RUSH_URL: 'https://creativerush.ai',
    RUNPOD_CONTROL_API_KEY: 'rk',
    PRODUCTION_WORKER_TOKEN: 'p'.repeat(36),
    GENERATION_WORKER_TOKEN: 'g'.repeat(36),
    QWEN_POD_IMAGE: 'ghcr.io/alangael24/creativerush-qwen-pod@sha256:' + 'a'.repeat(64),
  }, {fetchImpl});
  assert.equal(res.status, 'preparing');
  assert.equal(res.profileId, 'qwen-l40s-sec');
  assert.equal(createdPods.length, 1);
  assert.equal(createdPods[0].gpu.id, 'NVIDIA L40S');
  assert.equal(createdPods[0].env.QWEN_EXPECTED_GPU, 'NVIDIA L40S');
  assert.equal(createdPods[0].env.QWEN_TORCH_COMPILE, 'true');
  assert.ok(QWEN_GPU_PROFILES.length >= 6);
});

test('Zero-loss ComfyUI boot scripts keep weights warm (no --cache-none)', () => {
  const handler = readFileSync(new URL('../workers/serverless/handler.py', import.meta.url), 'utf8');
  const entry = readFileSync(new URL('../workers/pod/entry.py', import.meta.url), 'utf8');
  assert.ok(!handler.includes("'--cache-none'") && !handler.includes('"--cache-none"'), 'handler.py must not reload 44GB per clip');
  assert.ok(!entry.includes("'--cache-none'") && !entry.includes('"--cache-none"'), 'entry.py must not reload 44GB per clip');
  assert.ok(handler.includes('--use-flash-attention'), 'handler.py must enable lossless FlashAttention when available');
});
