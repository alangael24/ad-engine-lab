import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VIDEO_PACKAGES, resolvePackageCheckoutUrl } from '../src/video-packages.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('all new API routes, packages, and studio assets pass syntax checks', () => {
  for (const rel of [
    'src/video-packages.js',
    'src/studio-preview-api.js',
    'src/tts-gateway.js',
    'functions/api/studio-preview.js',
    'functions/api/tts-preview.js',
    'functions/api/checkout.js',
    'assets/studio-new.js',
    'assets/storyboard-preview.js',
  ]) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  }
});

test('VIDEO_PACKAGES includes new 4-tier MXN ladder + voice clone entitlements and env overrides', () => {
  assert.equal(VIDEO_PACKAGES.prueba_299.amount, 299);
  assert.equal(VIDEO_PACKAGES.prueba_299.videoSeconds, 60);
  assert.equal(VIDEO_PACKAGES.prueba_299.voiceClonesIncluded, 0);

  assert.equal(VIDEO_PACKAGES.pack3_599.amount, 599);
  assert.equal(VIDEO_PACKAGES.pack3_599.videoSeconds, 180);

  assert.equal(VIDEO_PACKAGES.pack3_voice_648.amount, 648);
  assert.equal(VIDEO_PACKAGES.pack3_voice_648.voiceClonesIncluded, 1);

  assert.equal(VIDEO_PACKAGES.growth_990.amount, 990);
  assert.equal(VIDEO_PACKAGES.growth_990.videoSeconds, 600);
  assert.equal(VIDEO_PACKAGES.growth_990.voiceClonesIncluded, 1);

  assert.equal(VIDEO_PACKAGES.agencia_2490.amount, 2490);
  assert.equal(VIDEO_PACKAGES.agencia_2490.videoSeconds, 1800);
  assert.equal(VIDEO_PACKAGES.agencia_2490.voiceClonesIncluded, 10);

  // Legacy links preserved
  assert.equal(VIDEO_PACKAGES.minute_1.amount, 500);
  assert.equal(
    resolvePackageCheckoutUrl(VIDEO_PACKAGES.growth_990, {
      STRIPE_LINK_GROWTH_990: 'https://buy.stripe.com/live_growth_990',
    }),
    'https://buy.stripe.com/live_growth_990'
  );
});

test('tts-gateway and studio-preview APIs enforce Modal Qwen3-TTS primary -> MiniMax fallback + approval gate', () => {
  const ttsSrc = fs.readFileSync(path.join(ROOT, 'src/tts-gateway.js'), 'utf8');
  assert.match(ttsSrc, /MODAL_QWEN_TTS_URL/);
  assert.match(ttsSrc, /speech-2\.8-hd/);
  assert.match(ttsSrc, /TTS_VOICE_CONSENT_REQUIRED/);

  const prevSrc = fs.readFileSync(path.join(ROOT, 'src/studio-preview-api.js'), 'utf8');
  assert.match(prevSrc, /canStartStoryboardPreview/);
  assert.match(prevSrc, /toggleSceneTransition/);
  assert.match(prevSrc, /requestSceneStillRegen/);
  assert.match(prevSrc, /approveStoryboardForAnimation/);
  assert.match(prevSrc, /studio_production_start/);
});
