import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_BYTES,
  MAX_DURATION_S,
  TIMEOUT_S,
  isPublicIpAddress,
  classifyReferenceUrl,
  resolveReferenceLinkRequest,
} from '../src/reference-url-resolver.js';
import * as referencesApi from '../functions/api/references.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PYTHON = process.env.PYTHON_BIN || '/Users/alan/.local/share/uv/tools/modal/bin/python';

function runPy(code) {
  return execFileSync(PYTHON, ['-c', code], { cwd: ROOT, encoding: 'utf8' }).trim();
}

test('JS resolver and functions/api/references.js pass syntax checks and preserve legacy upload path', () => {
  for (const rel of ['src/reference-url-resolver.js', 'functions/api/references.js']) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  }
  const refRouteSrc = fs.readFileSync(path.join(ROOT, 'functions/api/references.js'), 'utf8');
  // Legacy image upload path preserved
  assert.match(refRouteSrc, /credit_balances/);
  assert.match(refRouteSrc, /register_generation_reference/);
  assert.match(refRouteSrc, /imageType\(bytes\)/);
  // New JSON URL resolver wired cleanly
  assert.match(refRouteSrc, /resolveReferenceLinkRequest/);
  assert.match(refRouteSrc, /application\/json/);
  assert.match(refRouteSrc, /referenceUrl/);
});

test('resource caps match security specification (60 MB, 180s, 35s)', () => {
  assert.equal(MAX_BYTES, 60 * 1024 * 1024);
  assert.equal(MAX_DURATION_S, 180);
  assert.equal(TIMEOUT_S, 35);
});

test('classifyReferenceUrl recognizes all 5 supported public platforms', () => {
  // 1. Meta Ad Library with single ad id
  const metaOk = classifyReferenceUrl('https://www.facebook.com/ads/library/?id=123456789012345&country=MX');
  assert.equal(metaOk.ok, true);
  assert.equal(metaOk.platform, 'meta_ad_library');
  assert.equal(metaOk.adId, '123456789012345');
  assert.equal(metaOk.canonicalUrl, 'https://www.facebook.com/ads/library/?id=123456789012345');

  // Meta Ad Library search page without ?id= rejected cleanly
  const metaSearch = classifyReferenceUrl(
    'https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=MX&q=serum'
  );
  assert.equal(metaSearch.ok, false);
  assert.equal(metaSearch.platform, 'meta_ad_library');
  assert.equal(metaSearch.code, 'AD_LIBRARY_NEEDS_SINGLE_AD_ID');
  assert.equal(metaSearch.fallbackAction, 'manual_upload');
  assert.match(metaSearch.message, /\?id=/);

  // 2. TikTok (standard + short domains)
  for (const url of [
    'https://www.tiktok.com/@brandmx/video/7345678901234567890',
    'https://vm.tiktok.com/ZM8abc123/',
    'https://vt.tiktok.com/ZS8xyz987/',
  ]) {
    const res = classifyReferenceUrl(url);
    assert.equal(res.ok, true, `Expected TikTok ok for ${url}`);
    assert.equal(res.platform, 'tiktok');
  }

  // 3. Instagram (reel, p, tv)
  for (const url of [
    'https://www.instagram.com/reel/CxYz12345Ab/',
    'https://instagram.com/p/AbCd67890Ef/',
    'https://www.instagram.com/tv/GhIj11223Kl/',
  ]) {
    const res = classifyReferenceUrl(url);
    assert.equal(res.ok, true, `Expected Instagram ok for ${url}`);
    assert.equal(res.platform, 'instagram');
  }

  // 4. YouTube (shorts, watch, youtu.be)
  for (const url of [
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s',
    'https://youtu.be/dQw4w9WgXcQ',
  ]) {
    const res = classifyReferenceUrl(url);
    assert.equal(res.ok, true, `Expected YouTube ok for ${url}`);
    assert.equal(res.platform, 'youtube');
    assert.equal(res.videoId, 'dQw4w9WgXcQ');
  }

  // 5. Direct video (.mp4, .mov, .webm, .m4v)
  for (const [url, ext] of [
    ['https://cdn.example.com/ads/hook.mp4?token=abc', 'mp4'],
    ['https://www.dropbox.com/s/abcdef123/creative.MOV?dl=1', 'mov'],
    ['https://storage.googleapis.com/public-bucket/clip.webm', 'webm'],
    ['https://assets.example.org/promo.m4v', 'm4v'],
  ]) {
    const res = classifyReferenceUrl(url);
    assert.equal(res.ok, true, `Expected direct_video ok for ${url}`);
    assert.equal(res.platform, 'direct_video');
    assert.equal(res.extension, ext);
  }

  // Unsupported domains & malformed URLs
  for (const bad of ['https://example.com/landing-page', 'not-a-valid-url', '', null]) {
    const res = classifyReferenceUrl(bad);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'UNSUPPORTED_REFERENCE_URL');
  }
});

test('SSRF guard blocks local, internal, private IPs, IPv6 private, and dangerous schemes', () => {
  const blockedUrls = [
    'http://127.0.0.1/x.mp4',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost:8080/a.mp4',
    'http://sub.localhost/a.mp4',
    'http://10.0.0.1/a.mp4',
    'http://172.16.5.4/a.mp4',
    'http://192.168.1.50/a.mp4',
    'http://[::1]/a.mp4',
    'http://[fc00::1]/a.mp4',
    'http://[fe80::1]/a.mp4',
    'http://[::ffff:127.0.0.1]/a.mp4',
    'http://service.local/a.mp4',
    'http://metadata.google.internal/a.mp4',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:video/mp4;base64,AAAA',
    'https://user:secret@cdn.example.com/a.mp4',
  ];

  for (const u of blockedUrls) {
    const res = classifyReferenceUrl(u);
    assert.equal(res.ok, false, `Expected SSRF block for ${u}`);
    assert.equal(res.code, 'SSRF_BLOCKED', `Expected SSRF_BLOCKED for ${u}, got ${res.code}`);
    assert.equal(res.fallbackAction, 'manual_upload');
  }

  // IP helper sanity checks
  assert.equal(isPublicIpAddress('93.184.216.34'), true);
  assert.equal(isPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946'), true);
  assert.equal(isPublicIpAddress('127.0.0.1'), false);
  assert.equal(isPublicIpAddress('10.1.2.3'), false);
  assert.equal(isPublicIpAddress('169.254.169.254'), false);
  assert.equal(isPublicIpAddress('::1'), false);
  assert.equal(isPublicIpAddress('fe80::1'), false);
  assert.equal(isPublicIpAddress('fc00::1'), false);
});

test('direct_video resolution enforces video/* content-type, 60 MB cap, and safe redirects', async () => {
  // 1. Valid direct video
  const okFetch = async (url, init) => {
    assert.equal(init.method, 'HEAD');
    assert.equal(init.redirect, 'manual');
    return new Response(null, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(12 * 1024 * 1024) },
    });
  };
  const okRes = await resolveReferenceLinkRequest('https://cdn.example.com/ad.mp4', {}, okFetch);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.platform, 'direct_video');
  assert.equal(okRes.contentType, 'video/mp4');
  assert.equal(okRes.sizeBytes, 12 * 1024 * 1024);

  // 2. Rejects oversized video (> 60 MB)
  const hugeFetch = async () =>
    new Response(null, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(MAX_BYTES + 1) },
    });
  const hugeRes = await resolveReferenceLinkRequest('https://cdn.example.com/huge.mp4', {}, hugeFetch);
  assert.equal(hugeRes.ok, false);
  assert.equal(hugeRes.code, 'REFERENCE_TOO_LARGE');
  assert.equal(hugeRes.status, 413);
  assert.equal(hugeRes.fallbackAction, 'manual_upload');

  // 3. Rejects non-video content-type (e.g. HTML login/error page disguised as .mp4)
  const htmlFetch = async () =>
    new Response(null, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '2048' },
    });
  const htmlRes = await resolveReferenceLinkRequest('https://cdn.example.com/fake.mp4', {}, htmlFetch);
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.code, 'REFERENCE_NOT_VIDEO');
  assert.equal(htmlRes.status, 422);

  // 4. Blocks SSRF redirect from public domain -> cloud metadata IP
  const ssrfRedirectFetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/iam' },
    });
  const redirRes = await resolveReferenceLinkRequest('https://cdn.example.com/hop.mp4', {}, ssrfRedirectFetch);
  assert.equal(redirRes.ok, false);
  assert.equal(redirRes.code, 'SSRF_BLOCKED');

  // 5. Private/login direct URL returns structured fallback
  const authFetch = async () => new Response(null, { status: 403 });
  const authRes = await resolveReferenceLinkRequest('https://cdn.example.com/private.mp4', {}, authFetch);
  assert.equal(authRes.ok, false);
  assert.equal(authRes.code, 'LOGIN_OR_PRIVATE_REQUIRED');
  assert.equal(authRes.fallbackAction, 'manual_upload');
});

test('social platforms delegate to Modal fetcher and return graceful Spanish fallbacks', async () => {
  // 1. Unconfigured fetcher returns FETCHER_NOT_CONFIGURED cleanly
  const unconfigured = await resolveReferenceLinkRequest(
    'https://www.tiktok.com/@brand/video/7345678901234567890',
    {},
    async () => {
      throw new Error('fetch should not be called when fetcher is not configured');
    }
  );
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.code, 'FETCHER_NOT_CONFIGURED');
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.fallbackAction, 'manual_upload');
  assert.match(unconfigured.message, /MP4|MOV/i);

  // 2. Configured Modal fetcher returns video metadata on success
  const modalSuccessFetch = async (endpoint, init) => {
    assert.equal(endpoint, 'https://creativerush--reference-fetcher.modal.run');
    const body = JSON.parse(init.body);
    assert.equal(body.action, 'fetch_reference_url');
    assert.equal(body.platform, 'meta_ad_library');
    assert.equal(body.adId, '998877665544');
    return new Response(
      JSON.stringify({
        ok: true,
        platform: 'meta_ad_library',
        video_path: '/tmp/ref_abc.mp4',
        duration_s: 28.5,
        width: 1080,
        height: 1920,
        size_bytes: 5400000,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };
  const modalOk = await resolveReferenceLinkRequest(
    'https://www.facebook.com/ads/library/?id=998877665544',
    { MODAL_REFERENCE_FETCHER_URL: 'https://creativerush--reference-fetcher.modal.run' },
    modalSuccessFetch
  );
  assert.equal(modalOk.ok, true);
  assert.equal(modalOk.mode, 'modal_fetcher');
  assert.equal(modalOk.durationSeconds, 28.5);
  assert.equal(modalOk.width, 1080);
  assert.equal(modalOk.height, 1920);

  // 3. Blocked / private social video returns graceful Spanish fallback
  const modalBlockedFetch = async () =>
    new Response(
      JSON.stringify({
        ok: false,
        code: 'PLATFORM_BLOCKED_USE_UPLOAD',
        fallback_action: 'manual_upload',
        user_message_es: 'Instagram bloqueó la descarga automática. Sube el MP4/MOV manualmente.',
      }),
      { status: 422, headers: { 'content-type': 'application/json' } }
    );
  const blockedRes = await resolveReferenceLinkRequest(
    'https://www.instagram.com/reel/CxYz12345Ab/',
    { MODAL_REFERENCE_FETCHER_URL: 'https://creativerush--reference-fetcher.modal.run' },
    modalBlockedFetch
  );
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.code, 'PLATFORM_BLOCKED_USE_UPLOAD');
  assert.equal(blockedRes.fallbackAction, 'manual_upload');
  assert.match(blockedRes.message, /MP4\/MOV/);

  // 4. Orchestrator without fetch_reference_url action degrades to FETCHER_NOT_CONFIGURED
  const oldOrchFetch = async () =>
    new Response(JSON.stringify({ ok: false, error: 'ORCHESTRATOR_INVALID_ACTION' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const oldOrchRes = await resolveReferenceLinkRequest(
    'https://youtube.com/shorts/dQw4w9WgXcQ',
    { MODAL_ORCHESTRATOR_URL: 'https://creativerush--orchestrator.modal.run' },
    oldOrchFetch
  );
  assert.equal(oldOrchRes.ok, false);
  assert.equal(oldOrchRes.code, 'FETCHER_NOT_CONFIGURED');
});

test('functions/api/references.js enforces auth on JSON link POST and rejects non-POST with 405', async () => {
  const unauthRes = await referencesApi.onRequestPost({
    request: new Request('https://creativerush.ai/api/references', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.tiktok.com/@brand/video/7345678901234567890' }),
    }),
    env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role' },
  });
  assert.equal(unauthRes.status, 401);

  const methodRes = referencesApi.onRequest();
  assert.equal(methodRes.status, 405);
});

test('Python reference_url_fetcher.py compiles cleanly and enforces platform classification + DNS SSRF guards', () => {
  runPy(`import py_compile; py_compile.compile("workers/serverless/reference_url_fetcher.py", doraise=True)`);
  const summary = JSON.parse(
    runPy(`
import json, socket, sys
sys.path.insert(0, "workers/serverless")
import reference_url_fetcher as ruf

pub_dns = lambda host, port, type=socket.SOCK_STREAM: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]
priv_dns = lambda host, port, type=socket.SOCK_STREAM: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", port))]

assert ruf.MAX_BYTES == 60 * 1024 * 1024
assert ruf.MAX_DURATION_S == 180
assert ruf.TIMEOUT_S == 35

meta = ruf.validate_and_classify_url("https://www.facebook.com/ads/library/?id=1234567890", dns_resolver=pub_dns)
assert meta["ok"] and meta["platform"] == "meta_ad_library" and meta["ad_id"] == "1234567890"

meta_search = ruf.validate_and_classify_url("https://www.facebook.com/ads/library/?q=skincare&country=MX", dns_resolver=pub_dns)
assert not meta_search["ok"] and meta_search["code"] == "AD_LIBRARY_NEEDS_SINGLE_AD_ID"

for u, expected in [
    ("https://www.tiktok.com/@brand/video/7345678901234567890", "tiktok"),
    ("https://vm.tiktok.com/ZM8abc123/", "tiktok"),
    ("https://www.instagram.com/reel/CxYz12345Ab/", "instagram"),
    ("https://www.youtube.com/shorts/dQw4w9WgXcQ", "youtube"),
    ("https://cdn.example.com/ad.mp4", "direct_video"),
]:
    r = ruf.validate_and_classify_url(u, dns_resolver=pub_dns)
    assert r["ok"] and r["platform"] == expected, (u, r)

for bad in [
    "http://127.0.0.1/x.mp4",
    "http://169.254.169.254/latest/meta-data",
    "http://localhost:8080/a.mp4",
    "http://10.0.0.1/a.mp4",
    "http://[::1]/a.mp4",
    "http://[fe80::1]/a.mp4",
    "file:///etc/passwd",
]:
    r = ruf.validate_and_classify_url(bad, dns_resolver=pub_dns)
    assert not r["ok"] and r["code"] == "SSRF_BLOCKED", (bad, r)

rebind = ruf.validate_and_classify_url("https://evil.example.com/ad.mp4", verify_dns=True, dns_resolver=priv_dns)
assert not rebind["ok"] and rebind["code"] == "SSRF_BLOCKED"

print(json.dumps({"ok": True}))
`)
  );
  assert.equal(summary.ok, true);
});
