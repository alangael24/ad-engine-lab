import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_VOICE_ID,
  LEGACY_VOICE_ALIASES,
  VOICE_LIBRARY,
  VOICE_LIBRARY_FILTERS,
  canonicalizeVoiceId,
  getVoiceById,
  listVoices,
  resolveVoiceForProject,
} from "../src/voice-library.js";
import {
  LATAM_VOICES,
  MAX_PREVIEW_TEXT_CHARS,
  MAX_TTS_TEXT_CHARS,
  capPreviewText,
  checkPreviewRateLimit,
  resetPreviewRateLimit,
  synthesizeWithFallback,
  validateTtsPreviewRequest,
  validateTtsRequest,
} from "../src/tts-gateway.js";
import * as voicesApi from "../functions/api/voices.js";
import * as ttsPreviewApi from "../functions/api/tts-preview.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PYTHON =
  process.env.PYTHON_BIN ||
  "/Users/alan/.local/share/uv/python/cpython-3.12-macos-aarch64-none/bin/python3";

function runPy(code) {
  return execFileSync(PYTHON, ["-c", code], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
}

test("qwen3_tts_worker.py and modal_app.py compile cleanly", () => {
  runPy(
    `import py_compile; py_compile.compile("workers/serverless/qwen3_tts_worker.py", doraise=True); py_compile.compile("workers/serverless/modal_app.py", doraise=True)`
  );
});

test("validate_tts_payload enforces voice consent and validates library voices", () => {
  const out = runPy(`
import json, sys
sys.path.insert(0, "workers/serverless")
import qwen3_tts_worker as q

ok_lib = q.validate_tts_payload({"text": "Prueba de voz", "mode": "library", "voice_id": "latam_ugc_chica_mx"})
assert ok_lib["voice_id"] == "latam_ugc_chica_mx"

try:
    q.validate_tts_payload({"text": "Hola", "mode": "clone", "ref_audio_url": "https://r2.test/a.wav"})
    raise AssertionError("should require consent")
except ValueError as e:
    assert "TTS_VOICE_CONSENT_REQUIRED" in str(e)

ok_clone = q.validate_tts_payload({
    "text": "Hola mundo",
    "mode": "clone",
    "ref_audio_url": "https://r2.test/a.wav",
    "voice_consent_confirmed": True,
})
assert ok_clone["mode"] == "clone"
ok_batch = q.validate_tts_payload({
    "texts": ["Escena 1", "Escena 2", "Escena 3"],
    "mode": "clone",
    "ref_audio_url": "https://r2.test/a.wav",
    "voice_consent_confirmed": True,
})
assert ok_batch["is_batch"] is True and len(ok_batch["texts"]) == 3
assert q.PLAN_CLONE_LIMITS["growth"] == 1
assert q.PLAN_CLONE_LIMITS["agencia"] == 10
print(json.dumps({"voices": len(q.LATAM_VOICE_LIBRARY), "limits": q.PLAN_CLONE_LIMITS}))
`);
  const parsed = JSON.parse(out);
  assert.ok(parsed.voices >= 6);
  assert.equal(parsed.limits.prueba, 0);
  assert.equal(parsed.limits.growth, 1);
  assert.equal(parsed.limits.agencia, 10);
});

test("modal_app.py registers Qwen3TTSWorker on L4/A10G with scale-to-zero and anti-burn guards", () => {
  const src = fs.readFileSync(
    path.join(ROOT, "workers/serverless/modal_app.py"),
    "utf8"
  );
  assert.match(src, /class Qwen3TTSWorker:/);
  assert.match(src, /gpu=\["L4", "A10G"\]/);
  assert.match(src, /min_containers=0/);
  assert.match(src, /retries=0/);
  assert.match(src, /scaledown_window=15/);
  assert.match(src, /scaledown_window=30/);
  // Every public Modal FastAPI endpoint MUST require Modal Proxy Auth so unauthorized callers get 401 at edge ($0 GPU)!
  const endpoints = src.match(/@modal\.fastapi_endpoint\([^)]*\)/g) || [];
  assert.equal(endpoints.length, 5);
  for (const ep of endpoints) {
    assert.match(ep, /requires_proxy_auth=True/);
  }
});

test("voice-library.js matches exact 6 verified LATAM voice IDs and metadata in qwen3_tts_worker.py", () => {
  const pyLibrary = JSON.parse(
    runPy(`
import json, sys
sys.path.insert(0, "workers/serverless")
import qwen3_tts_worker as q
print(json.dumps(q.LATAM_VOICE_LIBRARY, ensure_ascii=False))
`)
  );

  // Exactly 6 verified canonical LATAM voices, deeply frozen
  assert.equal(VOICE_LIBRARY.length, 6);
  assert.equal(LATAM_VOICES, VOICE_LIBRARY);
  assert.ok(Object.isFrozen(VOICE_LIBRARY));

  const canonicalIds = VOICE_LIBRARY.map((v) => v.id);
  const uniqueRefFilesInPy = new Set(
    Object.values(pyLibrary).map((entry) => entry.ref_file)
  );
  assert.equal(uniqueRefFilesInPy.size, 6);

  // Every voice ID in VOICE_LIBRARY must exist in qwen3_tts_worker.LATAM_VOICE_LIBRARY with matching metadata
  let defaultCount = 0;
  for (const voice of VOICE_LIBRARY) {
    assert.ok(Object.isFrozen(voice));
    assert.ok(Object.isFrozen(voice.bestFor));
    assert.ok(
      Object.hasOwn(pyLibrary, voice.id),
      `Missing voice ID in qwen3_tts_worker.py: ${voice.id}`
    );

    const pyEntry = pyLibrary[voice.id];
    assert.equal(voice.label, pyEntry.label);
    assert.equal(voice.accent, pyEntry.accent);
    assert.equal(voice.tone, pyEntry.tone);
    assert.equal(voice.refFile, pyEntry.ref_file);

    assert.ok(voice.name.length > 0);
    assert.ok(["female", "male"].includes(voice.gender));
    assert.ok(Array.isArray(voice.bestFor) && voice.bestFor.length >= 3);
    assert.ok(
      typeof voice.sampleText === "string" &&
        voice.sampleText.length >= 30 &&
        voice.sampleText.length <= MAX_PREVIEW_TEXT_CHARS
    );
    assert.ok(voice.speedDefault >= 0.75 && voice.speedDefault <= 1.35);
    assert.equal(voice.previewUrl, `/assets/voices/${voice.id}.mp3`);
    assert.ok(
      fs.existsSync(path.join(ROOT, "assets", "voices", `${voice.id}.mp3`)),
      `Missing static preview MP3 for ${voice.id}`
    );

    if (voice.isDefault) defaultCount += 1;
  }

  assert.equal(defaultCount, 1);
  assert.equal(
    VOICE_LIBRARY.find((v) => v.isDefault).id,
    DEFAULT_VOICE_ID
  );

  // Every legacy alias maps to a verified voice ID whose ref_file matches Python worker's alias ref_file
  for (const [aliasId, targetId] of Object.entries(LEGACY_VOICE_ALIASES)) {
    assert.ok(Object.hasOwn(pyLibrary, aliasId), `Legacy alias missing in worker: ${aliasId}`);
    assert.ok(canonicalIds.includes(targetId), `Alias target not canonical: ${targetId}`);
    assert.equal(pyLibrary[aliasId].ref_file, pyLibrary[targetId].ref_file);
    assert.equal(canonicalizeVoiceId(aliasId), targetId);
  }
});

test("listVoices filters cleanly by gender, tag, and accent-insensitive search", () => {
  assert.equal(listVoices().length, 6);
  assert.equal(listVoices({ gender: "female" }).length, 6);
  assert.equal(listVoices({ gender: "femenina" }).length, 6);
  assert.equal(listVoices({ gender: "male" }).length, 0);

  const ugcVoices = listVoices({ tag: "ugc" });
  assert.deepEqual(
    ugcVoices.map((v) => v.id),
    ["latam_ugc_chica_mx", "latam_ugc_juvenil_mx"]
  );

  const storytellingVoices = listVoices({ tag: "STORYTELLING" });
  assert.deepEqual(
    storytellingVoices.map((v) => v.id),
    ["latam_narrador_pixar"]
  );

  // Accent-insensitive search ("sofia" matches "Sofía")
  const sofiaMatches = listVoices({ search: "sofia" });
  assert.deepEqual(
    sofiaMatches.map((v) => v.id),
    ["latam_ugc_chica_mx"]
  );

  // Combined filters
  const combined = listVoices({ gender: "female", tag: "salud", search: "Elena" });
  assert.deepEqual(
    combined.map((v) => v.id),
    ["latam_especialista_mx"]
  );

  assert.deepEqual(listVoices({ search: "sin_resultados_xyz" }), []);
  assert.ok(VOICE_LIBRARY_FILTERS.genders.includes("female"));
  assert.ok(VOICE_LIBRARY_FILTERS.tags.includes("ugc"));
  assert.ok(VOICE_LIBRARY_FILTERS.tags.includes("ecommerce"));
  assert.ok(VOICE_LIBRARY_FILTERS.tags.includes("storytelling"));
});

test("getVoiceById and resolveVoiceForProject handle presets, legacy aliases, fallbacks, and custom cloned voices", () => {
  // Exact lookup + legacy alias + safe fallback
  assert.equal(getVoiceById("latam_especialista_mx").name, "Dra. Elena");
  assert.equal(getVoiceById("latam_doctor_serio").id, "latam_especialista_mx");
  assert.equal(getVoiceById("latam_ugc_chico_co").id, "latam_ugc_chica_mx");
  assert.equal(getVoiceById("latam_fitness_grave").id, "latam_explicadora_pro");
  assert.equal(getVoiceById("does_not_exist").id, DEFAULT_VOICE_ID);
  assert.equal(getVoiceById("does_not_exist", { strict: true }), null);

  // Preset string & legacy alias string
  const preset = resolveVoiceForProject("latam_narrador_pixar");
  assert.equal(preset.mode, "library");
  assert.equal(preset.isCustomClone, false);
  assert.equal(preset.voiceId, "latam_narrador_pixar");
  assert.equal(preset.canonicalVoiceId, "latam_narrador_pixar");

  const aliasPreset = resolveVoiceForProject("latam_doctor_serio");
  assert.equal(aliasPreset.mode, "library");
  assert.equal(aliasPreset.voiceId, "latam_especialista_mx");
  assert.equal(aliasPreset.canonicalVoiceId, "latam_especialista_mx");

  // Unknown preset uses provided fallbackVoiceId
  const fallbackRes = resolveVoiceForProject("unknown_voice", "latam_explicadora_pro");
  assert.equal(fallbackRes.mode, "library");
  assert.equal(fallbackRes.voiceId, "latam_explicadora_pro");

  // Custom cloned voice URL string
  const urlClone = resolveVoiceForProject("https://r2.creativerush.ai/voices/u1/clone.wav");
  assert.equal(urlClone.mode, "clone");
  assert.equal(urlClone.isCustomClone, true);
  assert.equal(urlClone.refAudioUrl, "https://r2.creativerush.ai/voices/u1/clone.wav");
  assert.equal(urlClone.voiceConsentConfirmed, false);

  // Custom cloned voice object with customVoiceId + consent + refText
  const objClone = resolveVoiceForProject({
    mode: "clone",
    customVoiceId: "voice_asset_123",
    refAudioUrl: "https://r2.creativerush.ai/voices/u1/founder.wav",
    refText: "Hola, soy el fundador.",
    voiceConsentConfirmed: true,
    speed: 1.12,
  });
  assert.equal(objClone.mode, "clone");
  assert.equal(objClone.isCustomClone, true);
  assert.equal(objClone.voiceId, "voice_asset_123");
  assert.equal(objClone.customVoiceId, "voice_asset_123");
  assert.equal(objClone.refAudioUrl, "https://r2.creativerush.ai/voices/u1/founder.wav");
  assert.equal(objClone.refText, "Hola, soy el fundador.");
  assert.equal(objClone.voiceConsentConfirmed, true);
  assert.equal(objClone.speed, 1.12);

  // Project object with customVoicePath (studio-new.js shape)
  const pathClone = resolveVoiceForProject({
    voiceId: "latam_ugc_chica_mx",
    customVoicePath: "user-1/voice-uuid.wav",
    voice_consent_confirmed: true,
  });
  assert.equal(pathClone.mode, "clone");
  assert.equal(pathClone.isCustomClone, true);
  assert.equal(pathClone.refAudioUrl, "user-1/voice-uuid.wav");
  assert.equal(pathClone.fallbackVoice.id, "latam_ugc_chica_mx");
});

test("tts-gateway enforces preview <= 220 char cap, resolves canonical voices, and routes Modal/MiniMax cleanly", async () => {
  assert.equal(MAX_PREVIEW_TEXT_CHARS, 220);
  assert.equal(MAX_TTS_TEXT_CHARS, 2000);

  // Preview cap passes at 220 chars and rejects at 221 chars
  const exact220 = "a".repeat(220);
  const okPreview = validateTtsPreviewRequest({ voiceId: "latam_doctor_serio", text: exact220 });
  assert.equal(okPreview.voiceId, "latam_especialista_mx");
  assert.equal(okPreview.text.length, 220);

  assert.throws(
    () => validateTtsPreviewRequest({ voiceId: "latam_ugc_chica_mx", text: "a".repeat(221) }),
    (err) => err.code === "TTS_PREVIEW_TEXT_TOO_LONG" && err.status === 400
  );

  // Optional truncation caps cleanly at word boundary <= 220 chars
  const longCopy =
    "Este producto cambia por completo tu rutina diaria porque combina ingredientes clinicamente probados con una textura ligera que se absorbe en segundos y ofrece resultados reales visibles desde la primera semana de uso continuo en casa.";
  assert.ok(longCopy.length > 220);
  const capped = capPreviewText(longCopy);
  assert.ok(capped.length <= 220 && capped.length > 150);
  const truncatedReq = validateTtsPreviewRequest({
    voiceId: "latam_ugc_juvenil_mx",
    text: longCopy,
    truncate: true,
  });
  assert.equal(truncatedReq.text, capped);
  assert.ok(truncatedReq.text.length <= MAX_PREVIEW_TEXT_CHARS);

  // Missing text on library preview defaults to voice.sampleText
  const defaultSample = validateTtsPreviewRequest({ voiceId: "latam_explicadora_pro" });
  assert.equal(defaultSample.text, getVoiceById("latam_explicadora_pro").sampleText);
  assert.ok(defaultSample.text.length <= MAX_PREVIEW_TEXT_CHARS);

  // libraryOnly rejects clone mode; unknown voice rejected
  assert.throws(
    () =>
      validateTtsPreviewRequest(
        { mode: "clone", ref_audio_url: "https://r2.test/a.wav", voice_consent_confirmed: true, text: "Hola" },
        { libraryOnly: true }
      ),
    (err) => err.code === "TTS_CLONE_NOT_ALLOWED" && err.status === 400
  );
  assert.throws(
    () => validateTtsRequest({ voiceId: "voz_inventada", text: "Hola" }),
    (err) => err.code === "TTS_UNKNOWN_VOICE" && err.status === 400
  );

  // Full synthesis allows >220 chars (up to 2000)
  const fullReq = validateTtsRequest({ voiceId: "latam_ugc_chica_mx", text: "x".repeat(500) });
  assert.equal(fullReq.text.length, 500);

  // synthesizeWithFallback sends canonical voice_id to Modal Qwen3TTSWorker
  const modalCalls = [];
  const fakeModalFetch = async (url, init) => {
    modalCalls.push({ url, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({ ok: true, voice_id: JSON.parse(init.body).voice_id, audio_wav_b64: "UklGRg==" }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const libResult = await synthesizeWithFallback(
    { text: "Hola prueba", mode: "library", voiceId: "latam_doctor_serio", language: "Spanish" },
    { MODAL_QWEN_TTS_URL: "https://modal.test/tts", MODAL_WORKER_SECRET: "sec" },
    fakeModalFetch
  );
  assert.equal(libResult.engine, "qwen3_tts");
  assert.equal(libResult.voice_id, "latam_especialista_mx");
  assert.equal(modalCalls[0].body.voice_id, "latam_especialista_mx");
  assert.equal(modalCalls[0].body.mode, "library");

  // Cloned voice reference sent cleanly to Modal
  const cloneResult = await synthesizeWithFallback(
    {
      text: "Voz clonada",
      mode: "clone",
      customVoiceId: "clone_99",
      ref_audio_url: "https://r2.test/clone.wav",
      ref_text: "Referencia",
      voice_consent_confirmed: true,
    },
    { MODAL_QWEN_TTS_URL: "https://modal.test/tts" },
    fakeModalFetch
  );
  assert.equal(cloneResult.engine, "qwen3_tts");
  assert.equal(modalCalls[1].body.mode, "clone");
  assert.equal(modalCalls[1].body.ref_audio_url, "https://r2.test/clone.wav");
  assert.equal(modalCalls[1].body.voice_consent_confirmed, true);

  // MiniMax fallback when Modal URL is not configured
  const minimaxCalls = [];
  const fakeMiniMaxFetch = async (url, init) => {
    minimaxCalls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { audio: "494433" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const fallbackResult = await synthesizeWithFallback(
    { text: "Prueba fallback", mode: "library", voiceId: "latam_ugc_chico_co" },
    { MINIMAX_API_KEY: "mm_key" },
    fakeMiniMaxFetch
  );
  assert.equal(fallbackResult.engine, "minimax_speech_2_8_hd");
  assert.equal(fallbackResult.voice_id, "latam_ugc_chica_mx");
  assert.equal(minimaxCalls[0].body.model, "speech-2.8-hd");

  // Preview rate limiter triggers 429 after burst threshold
  resetPreviewRateLimit();
  const baseNow = 1_700_000_000_000;
  for (let i = 0; i < 20; i += 1) {
    checkPreviewRateLimit("user_burst_test", baseNow + i * 100);
  }
  assert.throws(
    () => checkPreviewRateLimit("user_burst_test", baseNow + 2500),
    (err) => err.code === "TTS_RATE_LIMITED" && err.status === 429
  );
  resetPreviewRateLimit();
});

test("/api/voices and /api/tts-preview endpoints serve public catalog, caching, canonical lookup, and auth guards", async () => {
  // Syntax check all voice library & API modules
  for (const rel of [
    "src/voice-library.js",
    "src/tts-gateway.js",
    "functions/api/voices.js",
    "functions/api/tts-preview.js",
  ]) {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { encoding: "utf8" });
  }

  // Anonymous GET /api/voices -> 200 + public Cache-Control + 6 voices + filters
  const anonRes = await voicesApi.onRequestGet({
    request: new Request("https://creativerush.ai/api/voices"),
    env: {},
  });
  assert.equal(anonRes.status, 200);
  assert.equal(anonRes.headers.get("cache-control"), "public, max-age=300");
  assert.equal(anonRes.headers.get("vary"), "Authorization");
  const anonBody = await anonRes.json();
  assert.equal(anonBody.ok, true);
  assert.equal(anonBody.voices.length, 6);
  assert.deepEqual(anonBody.filters.genders, ["female"]);
  assert.ok(anonBody.filters.tags.includes("ugc"));
  assert.equal(anonBody.voiceClonesQuota, undefined);

  // Filtered GET /api/voices?tag=storytelling
  const filteredRes = await voicesApi.onRequestGet({
    request: new Request("https://creativerush.ai/api/voices?tag=storytelling"),
    env: {},
  });
  const filteredBody = await filteredRes.json();
  assert.equal(filteredBody.voices.length, 1);
  assert.equal(filteredBody.voices[0].id, "latam_narrador_pixar");

  // GET /api/voices with Bearer header when Supabase is unconfigured gracefully still returns 200 catalog
  const gracefulRes = await voicesApi.onRequestGet({
    request: new Request("https://creativerush.ai/api/voices", {
      headers: { authorization: "Bearer fake-token" },
    }),
    env: {},
  });
  assert.equal(gracefulRes.status, 200);
  const gracefulBody = await gracefulRes.json();
  assert.equal(gracefulBody.ok, true);
  assert.equal(gracefulBody.voices.length, 6);

  // POST /api/voices without auth -> 401 (or 503 if Supabase unconfigured; pass stub env? No, check auth error cleanly)
  const unauthPostVoices = await voicesApi.onRequestPost({
    request: new Request("https://creativerush.ai/api/voices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voiceId: "latam_ugc_chica_mx", text: "Hola" }),
    }),
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role" },
  });
  assert.equal(unauthPostVoices.status, 401);

  // Backward-compatible GET /api/tts-preview with canonical lookup
  const previewGetRes = await ttsPreviewApi.onRequestGet({
    request: new Request("https://creativerush.ai/api/tts-preview?voiceId=latam_doctor_serio"),
    env: {},
  });
  assert.equal(previewGetRes.status, 200);
  const previewGetBody = await previewGetRes.json();
  assert.equal(previewGetBody.ok, true);
  assert.equal(previewGetBody.voices.length, 6);
  assert.equal(previewGetBody.voice.id, "latam_especialista_mx");

  // POST /api/tts-preview without auth -> 401
  const unauthPostPreview = await ttsPreviewApi.onRequestPost({
    request: new Request("https://creativerush.ai/api/tts-preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voiceId: "latam_ugc_chica_mx", text: "Hola" }),
    }),
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role" },
  });
  assert.equal(unauthPostPreview.status, 401);
});
