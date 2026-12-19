import test from 'node:test';
import assert from 'node:assert/strict';

import {
  generateOrGetDraftPreview,
  generatePosterImage,
  readDraftPreview,
  usesGeminiWebPoster,
} from '../src/gift-preview.js';
import { dispatchGiftModalAction } from '../src/gift-pipeline.js';

function makeDraftDb(initialDraft) {
  const row = structuredClone(initialDraft);
  const queryOf = (table) => {
    const state = { filters: [], patch: null };
    const api = {
      select() { return api; },
      eq(col, val) { state.filters.push([col, 'eq', val]); return api; },
      is(col, val) { state.filters.push([col, 'is', val]); return api; },
      gte() { return api; },
      limit() {
        return Promise.resolve({ data: [structuredClone(row)], error: null });
      },
      update(patch) { state.patch = patch; return api; },
      maybeSingle() {
        if (table !== 'gift_guest_drafts') return Promise.resolve({ data: null, error: null });
        const matches = state.filters.every(([col, op, val]) => {
          if (col === 'id') return op === 'eq' ? row.id === val : false;
          if (col === 'fields->_preview->>posterPath') {
            const v = row.fields?._preview?.posterPath ?? null;
            return op === 'is' ? v === val : v === val;
          }
          if (col === 'fields->_preview->>attemptId') {
            const v = row.fields?._preview?.attemptId ?? null;
            return op === 'is' ? v === val : v === val;
          }
          return true;
        });
        if (!matches) return Promise.resolve({ data: null, error: null });
        if (state.patch) Object.assign(row, structuredClone(state.patch));
        return Promise.resolve({ data: { id: row.id }, error: null });
      },
      then(resolve, reject) {
        if (state.patch) Object.assign(row, structuredClone(state.patch));
        return Promise.resolve({ data: [structuredClone(row)], error: null }).then(resolve, reject);
      },
    };
    return api;
  };
  return {
    row,
    from: queryOf,
    storage: {
      from() {
        return {
          createSignedUrl: async (path) => ({ data: { signedUrl: `https://signed.test/${path}` }, error: null }),
        };
      },
    },
  };
}

test('GIFT_POSTER_PROVIDER=gemini_web routes ONLY poster preview to Modal web queue and never calls Nano Banana API', async () => {
  assert.equal(usesGeminiWebPoster({}), false);
  assert.equal(usesGeminiWebPoster({ GIFT_POSTER_PROVIDER: 'api' }), false);
  assert.equal(usesGeminiWebPoster({ GIFT_POSTER_PROVIDER: 'gemini_web' }), true);
  await assert.rejects(
    () => generatePosterImage({ GIFT_POSTER_PROVIDER: 'gemini_web', GEMINI_API_KEY: 'key' }, 'prompt'),
    /GIFT_PREVIEW_WEB_REQUIRES_QUEUE/,
  );

  const modalCalls = [];
  const geminiCalls = [];
  const fakeFetch = async (url, init) => {
    const s = String(url);
    if (s.includes('generativelanguage.googleapis.com')) {
      geminiCalls.push(s);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      movieTitle: 'Nuestra historia, Gaby',
                      tagline: 'Un recuerdo que se vuelve película',
                      synopsis: 'Dos corazones caminando bajo las luces cálidas de la ciudad.',
                      openingBeat: '«Desde aquel beso bajo las luces, todo cambió.»',
                      posterPrompt: 'Full-bleed 3:4 Pixar Turning Red 3D scene of a warm couple smiling under golden evening lights, no text.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    modalCalls.push({ url: s, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, queued: true, callId: 'fc-web-1' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const draft = {
    id: '11111111-1111-4111-8111-111111111111',
    ip_hash: 'ip-abc',
    fields: { recipient: 'Gaby', memory1: 'Nuestro primer viaje juntos' },
    photos: [],
  };
  const db = makeDraftDb(draft);
  const env = {
    GIFT_POSTER_PROVIDER: 'gemini_web',
    GEMINI_API_KEY: 'test-key',
    MODAL_ORCHESTRATOR_URL: 'https://modal.test/dispatch',
    MODAL_PROXY_KEY: 'pk',
    MODAL_PROXY_SECRET: 'ps',
  };

  const first = await generateOrGetDraftPreview(db, env, draft, { fetchImpl: fakeFetch });
  assert.equal(first.ready, false);
  assert.equal(first.pending, true);
  assert.equal(first.timeoutMs, 150000);
  assert.equal(first.movieTitle, 'Nuestra historia, Gaby');
  assert.equal(geminiCalls.length, 1); // Text teaser only, zero image API calls!
  assert.equal(modalCalls.length, 1);
  assert.equal(modalCalls[0].body.action, 'gift_draft_preview');
  assert.equal(modalCalls[0].body.posterProvider, 'gemini_web');
  assert.ok(modalCalls[0].body.attemptId);
  assert.match(modalCalls[0].body.posterPrompt, /Pixar Turning Red/);

  // Second concurrent tab gets pending without dispatching a duplicate job
  const second = await generateOrGetDraftPreview(db, env, db.row, { fetchImpl: fakeFetch });
  assert.equal(second.pending, true);
  assert.equal(modalCalls.length, 1);

  // Once worker saves posterPath, readDraftPreview serves signed cache
  db.row.fields._preview.posterPath = 'gift-guests/1111/preview-poster-abc.jpg';
  db.row.fields._preview.status = 'ready';
  db.row.fields._preview.model = 'gemini_web';
  const ready = await readDraftPreview(db, db.row);
  assert.equal(ready.ready, true);
  assert.equal(ready.model, 'gemini_web');
  assert.match(ready.posterUrl, /preview-poster-abc\.jpg/);
});

test('Paid movie actions (gift_autopilot, gift_prepare_preview, gift_regen_still, gift_render_movie) stay completely untouched', async () => {
  const seen = [];
  const fakeFetch = async (_url, init) => {
    seen.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, callId: 'fc-1' }), { status: 200 });
  };
  const env = {
    GIFT_POSTER_PROVIDER: 'gemini_web',
    MODAL_ORCHESTRATOR_URL: 'https://modal.test/dispatch',
    MODAL_PROXY_KEY: 'pk',
    MODAL_PROXY_SECRET: 'ps',
  };
  for (const action of ['gift_autopilot', 'gift_prepare_preview', 'gift_regen_still', 'gift_render_movie']) {
    await dispatchGiftModalAction(env, action, { orderId: 'ord-1' }, { fetchImpl: fakeFetch });
  }
  assert.deepEqual(
    seen.map((b) => b.action),
    ['gift_autopilot', 'gift_prepare_preview', 'gift_regen_still', 'gift_render_movie'],
  );
  assert.ok(seen.every((b) => !b.posterProvider && !b.imageProvider));
});
