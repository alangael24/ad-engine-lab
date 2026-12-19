import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  shouldAutoDispatchGiftPreview,
  maybeAutoDispatchGiftPreview,
  deterministicGiftAssetId,
  deliverGiftCandidate,
  hydrateGiftPipelineMedia,
} from '../src/gift-pipeline.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODAL_PYTHON = '/Users/alan/.local/share/uv/tools/modal/bin/python';
const PYTHON_BIN = existsSync(MODAL_PYTHON) ? MODAL_PYTHON : 'python3';

function createFakeDb({ order, projectData = {}, existingAsset = null }) {
  const state = {
    order: { ...order },
    projectData: structuredClone(projectData),
    copied: [],
    rpcs: [],
    signedPaths: [],
  };

  const db = {
    state,
    from(table) {
      return {
        select() {
          return {
            eq(col, val) {
              const chain = {
                eq() {
                  return chain;
                },
                async maybeSingle() {
                  if (table === 'studio_projects') {
                    return { data: { id: val, data: state.projectData }, error: null };
                  }
                  if (table === 'studio_assets') {
                    return { data: existingAsset, error: null };
                  }
                  return { data: null, error: null };
                },
              };
              return chain;
            },
          };
        },
        update(patch) {
          return {
            async eq() {
              if (table === 'studio_projects' && patch.data) {
                state.projectData = patch.data;
              }
              return { data: null, error: null };
            },
          };
        },
      };
    },
    storage: {
      from(bucket) {
        return {
          async copy(src, dst) {
            state.copied.push({ bucket, src, dst });
            return { data: { path: dst }, error: null };
          },
          async createSignedUrl(path) {
            state.signedPaths.push({ bucket, path });
            return { data: { signedUrl: `https://signed.example/${bucket}/${path}` }, error: null };
          },
        };
      },
    },
    async rpc(fn, args) {
      state.rpcs.push({ fn, args });
      if (fn === 'gift_order_operator' && args.p_action === 'start') {
        state.order = { ...state.order, status: 'producing' };
        return { data: state.order, error: null };
      }
      if (fn === 'gift_order_operator' && args.p_action === 'deliver') {
        state.order = {
          ...state.order,
          status: 'ready',
          asset_id: args.p_data.assetId,
          review_note: args.p_data.reviewNote,
          delivered_seconds: 58,
          delivered_at: '2026-12-18T20:00:00Z',
        };
        return { data: state.order, error: null };
      }
      if (fn === 'studio_write') {
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: null };
    },
  };
  return db;
}

test('shouldAutoDispatchGiftPreview enforces opt-in flag, HTTPS Modal URL, received status, and completed story', () => {
  const validOrder = {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    status: 'received',
    personalization: { state: 'complete' },
  };
  const env = {
    GIFT_AUTO_PIPELINE_ENABLED: 'true',
    MODAL_ORCHESTRATOR_URL: 'https://alan--creativerush-gpu-adpipelineworker-dispatch.modal.run',
  };

  assert.equal(shouldAutoDispatchGiftPreview(env, validOrder), true);
  assert.equal(shouldAutoDispatchGiftPreview({ ...env, GIFT_AUTO_PIPELINE_ENABLED: 'false' }, validOrder), false);
  assert.equal(shouldAutoDispatchGiftPreview({ ...env, MODAL_ORCHESTRATOR_URL: '' }, validOrder), false);
  assert.equal(
    shouldAutoDispatchGiftPreview(env, { ...validOrder, personalization: { state: 'pending' } }),
    false,
  );
  assert.equal(shouldAutoDispatchGiftPreview(env, { ...validOrder, status: 'script_ready' }), false);
});

test('maybeAutoDispatchGiftPreview uses waitUntil and never throws on dispatch errors', async () => {
  const waited = [];
  const res = maybeAutoDispatchGiftPreview(
    {
      env: {
        GIFT_AUTO_PIPELINE_ENABLED: 'true',
        MODAL_ORCHESTRATOR_URL: 'https://modal.example/dispatch',
      },
      waitUntil: (p) => waited.push(p),
    },
    {
      id: '11111111-1111-4111-8111-111111111111',
      user_id: '22222222-2222-4222-8222-222222222222',
      status: 'received',
    },
    {
      dispatchImpl: async () => {
        throw Error('network_down');
      },
    },
  );
  assert.equal(res.scheduled, true);
  assert.equal(waited.length, 1);
  const out = await waited[0];
  assert.equal(out.dispatched, false);
});

test('deliverGiftCandidate validates guards, auto-starts approved orders, copies asset, and delivers idempotently', async () => {
  const order = {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    status: 'approved',
    revision: 3,
    target_seconds: 60,
  };
  const pipeline = {
    stage: 'awaiting_delivery_approval',
    candidate: {
      storagePath: 'gift-pipeline/11111111/r1/candidate_x.mp4',
      durationSeconds: 57.4,
      sizeBytes: 12_000_000,
      sha256: 'a'.repeat(64),
    },
  };

  const db = createFakeDb({ order, projectData: { giftPipeline: pipeline } });

  await assert.rejects(
    () => deliverGiftCandidate(db, order, pipeline, { reviewNote: '' }),
    /GIFT_REVIEW_NOTE_REQUIRED/,
  );
  await assert.rejects(
    () =>
      deliverGiftCandidate(
        db,
        order,
        { candidate: { ...pipeline.candidate, durationSeconds: 61.2 } },
        { reviewNote: 'ok' },
      ),
    /GIFT_CANDIDATE_DURATION_INVALID/,
  );

  const delivered = await deliverGiftCandidate(db, order, pipeline, {
    reviewNote: 'Historia, cast, narración y MP4 verificados.',
  });
  const expectedAssetId = await deterministicGiftAssetId(order.id, pipeline.candidate.sha256);

  assert.equal(delivered.assetId, expectedAssetId);
  assert.equal(delivered.alreadyDelivered, false);
  assert.equal(delivered.order.status, 'ready');
  assert.equal(db.state.copied.length, 1);
  assert.equal(db.state.copied[0].dst, `${order.user_id}/${expectedAssetId}.mp4`);
  assert.deepEqual(
    db.state.rpcs.map((r) => `${r.fn}:${r.args.p_action}`),
    ['gift_order_operator:start', 'studio_write:register_asset', 'gift_order_operator:deliver'],
  );
  assert.equal(db.state.projectData.giftPipeline.stage, 'delivered');
});

test('hydrateGiftPipelineMedia signs cast, scenes, and candidate URLs cleanly', async () => {
  const db = createFakeDb({ order: { id: 'o1' } });
  const hydrated = await hydrateGiftPipelineMedia(db, {
    stage: 'awaiting_delivery_approval',
    castImagePath: 'gift-pipeline/o1/cast.jpg',
    candidate: { storagePath: 'gift-pipeline/o1/final.mp4', durationSeconds: 58 },
    scenes: [{ index: 1, imagePath: 'gift-pipeline/o1/s1.jpg', voicePath: 'gift-pipeline/o1/v1.wav', clipPath: 'gift-pipeline/o1/c1.mp4' }],
  });
  assert.ok(hydrated.castImageUrl.includes('cast.jpg'));
  assert.ok(hydrated.candidate.url.includes('final.mp4'));
  assert.ok(hydrated.scenes[0].imageUrl.includes('s1.jpg'));
  assert.ok(hydrated.scenes[0].voiceUrl.includes('v1.wav'));
  assert.ok(hydrated.scenes[0].clipUrl.includes('c1.mp4'));
});

test('Python gift_orchestrator Phase 1 -> Checkpoint 1 regen -> Phase 2 real FFmpeg assembly & clip reuse', () => {
  const pyScript = `
import base64, json, subprocess, sys, tempfile
from pathlib import Path

sys.path.insert(0, ${JSON.stringify(resolve(ROOT, 'workers/serverless'))})
import gift_orchestrator as go

# 1. Pure helpers
assert go.resolve_gift_scene_count(60) == 12
assert go.resolve_gift_scene_count(120) == 24
assert go.resolve_gift_dimensions("16:9") == (1312, 736)
assert go.resolve_gift_dimensions("9:16") == (736, 1312)
assert go.choose_gift_h100_buckets(12) == 2
assert go.choose_gift_h100_buckets(24) == 4

slots60 = go.compute_scene_timeline_slots([3.8] * 12, 60)
assert len(slots60) == 12 and sum(s["slotSeconds"] for s in slots60) <= 60.0
slots120 = go.compute_scene_timeline_slots([4.1] * 24, 120)
assert len(slots120) == 24 and sum(s["slotSeconds"] for s in slots120) <= 120.0

# 2. End-to-end Phase 1 -> Checkpoint 1 regen -> Phase 2 with real FFmpeg
with tempfile.TemporaryDirectory() as td:
    td_path = Path(td)
    # Create tiny valid synthetic WAV (2.0s) and synthetic 16:9 MP4 (2.0s) via ffmpeg
    wav_path = td_path / "beat.wav"
    mp4_path = td_path / "clip.mp4"
    img_path = td_path / "frame.jpg"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0", "-ac", "1", "-ar", "24000", str(wav_path)], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x2a4d69:s=320x180:d=2.0:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(mp4_path)], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0xe8a87c:s=320x180:d=0.1", "-frames:v", "1", str(img_path)], check=True)

    wav_b64 = base64.b64encode(wav_path.read_bytes()).decode("ascii")
    mp4_b64 = base64.b64encode(mp4_path.read_bytes()).decode("ascii")
    img_bytes = img_path.read_bytes()
    img_b64 = base64.b64encode(img_bytes).decode("ascii")

    order_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    user_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    photo_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

    class FakeDB:
        def __init__(self):
            self.storage = {f"studio-media/gift-orders/{order_id}/{photo_id}": img_bytes}
            self.order = {
                "id": order_id,
                "user_id": user_id,
                "target_seconds": 60,
                "status": "received",
                "script": "",
                "customer_note": "",
                "brief": {
                    "title": "Regalo para Sofía · Aniversario",
                    "aspectRatio": "16:9",
                    "idea": "PELÍCULA PERSONALIZADA PARA REGALAR. Para: Sofía. Recuerdo: Nos conocimos tomando café en Coyoacán bajo la lluvia.",
                    "referenceNotes": f"{photo_id}: Alan y Sofía en Coyoacán",
                    "creativeMemory": {"characterAssetIds": [photo_id]},
                },
            }
            self.project = {"id": order_id, "user_id": user_id, "data": dict(self.order["brief"])}
            self.asset = {"id": photo_id, "user_id": user_id, "bucket": "studio-media", "storage_path": f"gift-orders/{order_id}/{photo_id}", "mime_type": "image/jpeg", "name": "Alan y Sofía"}

        def select(self, table, eq_filters, limit=1):
            if table == "gift_orders":
                return [self.order]
            if table == "studio_projects":
                return [self.project]
            if table == "studio_assets":
                return [self.asset]
            return []

        def update(self, table, eq_filters, payload):
            if table == "studio_projects" and "data" in payload:
                self.project["data"] = payload["data"]

        def upload_storage(self, bucket, path, content, content_type):
            self.storage[f"{bucket}/{path}"] = content
            return path

        def download_storage(self, bucket, path):
            return self.storage[f"{bucket}/{path}"]

    db = FakeDB()
    img_calls = []
    def fake_img(prompt, **kwargs):
        img_calls.append(kwargs.get("aspect_ratio"))
        return {"ok": True, "model": "fake-nb", "mime_type": "image/jpeg", "image_b64": img_b64, "image_bytes": img_bytes}

    def fake_tts(req):
        return {"ok": True, "clips": [{"audio_wav_b64": wav_b64, "duration_s": 2.0} for _ in req["texts"]]}

    # Phase 1: Stops at Checkpoint 1 (default H3-Image batch anchored to bundled Pixar style anchor)
    assert go.load_pixar_style_anchor_b64() is not None
    h3_img_batches = []
    def fake_h3_single(req):
        img_calls.append(req.get("aspectRatio"))
        assert len(req.get("referenceImagesB64") or []) >= 2  # customer photo + style anchor
        return {"ok": True, "image_jpeg_b64": img_b64}
    def fake_h3_batch(reqs):
        h3_img_batches.append(len(reqs))
        for r in reqs:
            img_calls.append(r.get("aspectRatio"))
        return [{"ok": True, "image_jpeg_b64": img_b64} for _ in reqs]

    p1 = go.run_gift_prepare_preview(
        {"orderId": order_id},
        db=db,
        tts_fn=fake_tts,
        h3_image_fn=fake_h3_single,
        h3_image_batch_fn=fake_h3_batch,
    )
    assert p1["ok"] is True
    assert p1["stage"] == "awaiting_storyboard_approval"
    assert p1["sceneCount"] == 12
    assert h3_img_batches == [12]
    assert len(img_calls) == 13  # 1 cast sheet + 12 scenes
    pipe = db.project["data"]["giftPipeline"]
    assert pipe["imageProvider"] == "h3_image"
    assert pipe["telemetry"]["styleAnchorUsed"] is True
    assert pipe["castImagePath"].endswith("cast_reference.jpg")
    assert db.order["status"] == "received"  # Never mutates order status in Phase 1

    # Checkpoint 1 helper: Regen scene 3 still via H3-Image
    rg = go.run_gift_regen_still({"orderId": order_id, "target": "scene", "sceneIndex": 3, "instruction": "más cálido"}, db=db, h3_image_fn=fake_h3_single)
    assert rg["ok"] is True and rg["regenCount"] == 1

    # Phase 2: Render all 12 clips in parallel H100 buckets + real FFmpeg assembly
    h3_rendered = []
    class FakeCall:
        def __init__(self, batch):
            self.batch = batch
        def get(self):
            out = []
            for item in self.batch:
                h3_rendered.append(item["sceneIndex"])
                out.append({"ok": True, "sceneIndex": item["sceneIndex"], "resolution": "720p", "result": {"base64": mp4_b64, "renderSeconds": 9.5}})
            return out

    p2 = go.run_gift_render_movie(
        {"orderId": order_id, "bgmFile": "emotional_piano.mp3", "subtitlesEnabled": False},
        db=db,
        h3_batch_spawn_fn=lambda b: FakeCall(b),
        tts_fn=fake_tts,
    )
    assert p2["ok"] is True
    assert p2["stage"] == "awaiting_delivery_approval"
    assert len(h3_rendered) == 12
    cand = p2["candidate"]
    assert 10.0 <= cand["durationSeconds"] <= 60.0
    assert cand["sizeBytes"] > 50000
    assert cand["width"] == 1312 and cand["height"] == 736
    assert len(cand["sha256"]) == 64

    # Checkpoint 2 partial re-render: only scene 2 re-rendered, 11 clips reused!
    h3_rendered.clear()
    p2_fix = go.run_gift_render_movie(
        {"orderId": order_id, "regenSceneIndices": [2]},
        db=db,
        h3_batch_spawn_fn=lambda b: FakeCall(b),
        tts_fn=fake_tts,
    )
    assert p2_fix["ok"] is True
    assert h3_rendered == [2]
    assert db.project["data"]["giftPipeline"]["telemetry"]["clipsReusedThisRun"] == 11

print(json.dumps({"ok": True, "duration": cand["durationSeconds"], "sizeBytes": cand["sizeBytes"]}))
`;

  const out = execFileSync(PYTHON_BIN, ['-c', pyScript], {
    cwd: ROOT,
    env: { ...process.env, PATH: `/Users/alan/bin:${process.env.PATH || ''}` },
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out.trim().split('\n').pop());
  assert.equal(parsed.ok, true);
  assert.ok(parsed.duration > 10 && parsed.duration <= 60);
});
