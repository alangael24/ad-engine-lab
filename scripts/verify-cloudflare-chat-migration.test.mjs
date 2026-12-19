import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proxyStudioChat } from '../src/chat-edge-proxy.js';
import { chatDatabase } from '../src/chat-database.js';
import { studioAvailability } from '../src/studio.js';
import { generationAvailability } from '../src/generations.js';

test('chat-edge-proxy has zero Render URLs and rejects unsupported methods', async () => {
  const src = readFileSync(new URL('../src/chat-edge-proxy.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /onrender\.com/i);

  const badMethod = await proxyStudioChat({
    request: new Request('https://creativerushai.com/api/studio-chat', { method: 'DELETE' }),
    env: {},
  });
  assert.equal(badMethod.status, 405);
});

test('proxyStudioChat executes natively on Cloudflare even if legacy Render secrets exist', async () => {
  const res = await proxyStudioChat({
    request: new Request('https://creativerushai.com/api/studio-chat?project=00000000-0000-4000-8000-000000000001', {
      method: 'GET',
    }),
    env: {
      CHAT_RUNTIME_MODE: 'remote',
      CHAT_RUNTIME_URL: 'https://creativerush-production.onrender.com',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_key',
    },
  });
  // Unauthenticated request reaches local getStudioChat auth check (401), never Render 503 proxy
  assert.equal(res.status, 401);
});

test('chatDatabase supports both sb_secret_ keys and legacy JWT keys', async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, headers: init.headers });
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const dbSecret = chatDatabase(
    { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_abc123' },
    mockFetch,
  );
  await dbSecret.from('studio_projects').select('id').limit(1);
  assert.equal(seen[0].headers.apikey, 'sb_secret_abc123');
  assert.equal(seen[0].headers.authorization, undefined);

  await dbSecret.user('eyJ_user_jwt');
  assert.equal(seen[1].headers.authorization, 'Bearer eyJ_user_jwt');
});

test('studioAvailability and generationAvailability report ready via Modal without Render heartbeats', async () => {
  const emptyDb = {
    from: () => ({
      select: () => ({
        gt: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    }),
  };

  const genReady = await generationAvailability(emptyDb, {
    GENERATION_ENABLED: 'true',
    MODAL_ORCHESTRATOR_URL: 'https://modal.run/orch',
  });
  assert.equal(genReady, true);

  const avail = await studioAvailability(emptyDb, {
    GENERATION_ENABLED: 'true',
    MODAL_ORCHESTRATOR_URL: 'https://modal.run/orch',
  });
  assert.deepEqual(avail, { generation: true, assembly: true, voiceSynthesis: true });
});
