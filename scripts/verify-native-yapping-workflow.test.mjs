import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { AD_FORMATS, getAdFormatById } from '../src/ad-formats.js';
import { buildCopywriterSystemPrompt, buildStoryboardDirectorPrompt } from '../src/script-engine-v2.js';

test('3 validated native yapping formats + upgraded podcast_studio_clip have expected flags', () => {
  assert.equal(AD_FORMATS.length, 26);
  for (const id of ['car_confession_ugc', 'medical_uniform_authority', 'tiktok_comment_reply']) {
    const fmt = getAdFormatById(id);
    assert.ok(fmt, `missing format ${id}`);
    assert.equal(fmt.nativeYappingMode, true, `${id} should enable nativeYappingMode`);
    assert.equal(fmt.continuousRoomAnchor, true, `${id} should enable continuousRoomAnchor`);
  }
  const pod = getAdFormatById('podcast_studio_clip');
  assert.ok(pod, 'missing podcast_studio_clip');
  assert.equal(pod.podcastMirrorSetMode, true);
  assert.equal(pod.letterboxHookPill, true);
  assert.match(pod.visualDirection, /NEVER use a static graphic end-card/i);
});

test('Script Engine v2 injects exact Google AI Overview header and organic chest-height UGC laws', () => {
  const copySys = buildCopywriterSystemPrompt({
    styleModule: 'ugc_realista',
    formatId: 'car_confession_ugc',
    targetSeconds: 20,
  });
  assert.match(copySys, /"AI Overview"/);
  assert.match(copySys, /nativeOverlay/);

  const dirSys = buildStoryboardDirectorPrompt({
    styleModule: 'ugc_realista',
    formatId: 'medical_uniform_authority',
  });
  assert.match(dirSys, /anchorToScene1/);
  assert.match(dirSys, /chest\/collarbone/i);
  assert.match(dirSys, /nativeAudio: true/);
});

test('Python native_overlays.py renders AI Overview + TikTok stickers and ad_orchestrator room-anchor helpers pass', () => {
  const pyCode = `
import sys, tempfile
from pathlib import Path
sys.path.insert(0, "workers/serverless")
import native_overlays
import ad_orchestrator

# 1) Verify room anchor & organic product guard helpers
scenes = [{"id": "s1", "imagePrompt": "car selfie", "nativeAudio": True}, {"id": "s2", "imagePrompt": "car selfie", "isProduct": True, "nativeAudio": True}]
assert ad_orchestrator.should_use_scene1_room_anchor(scenes, style_module="ugc_realista", format_id="car_confession_ugc") is True
assert ad_orchestrator.should_use_scene1_room_anchor(scenes, style_module="pixar_3d", format_id="pixar_mascot_battle") is False
guarded = ad_orchestrator.apply_organic_ugc_product_guard("Man holding NUBE MAG bottle", is_product=True, native_yapping=True)
assert "chest/collarbone" in guarded.lower()

# 2) Render all native PIL overlays cleanly to temp dir
with tempfile.TemporaryDirectory() as td:
    td_p = Path(td)
    ov1 = native_overlays.render_scene_native_overlay(
        {"type": "google_ai_overview", "leadText": "El magnesio:", "highlightText": "regula el cortisol nocturno."},
        td_p, tag="t1"
    )
    assert ov1 and ov1["png_path"].exists() and ov1["png_path"].stat().st_size > 2000
    ov2 = native_overlays.render_scene_native_overlay(
        {"type": "comment_reply", "username": "fer.mx", "question": "¿Arde en piel sensible?"},
        td_p, tag="t2"
    )
    assert ov2 and ov2["png_path"].exists() and ov2["png_path"].stat().st_size > 2000
    ov3 = native_overlays.render_scene_native_overlay(
        {"type": "red_pill_hook", "lines": ["Lo que nadie te dice", "de tu inflamación"]},
        td_p, tag="t3"
    )
    assert ov3 and ov3["png_path"].exists()
    ov4 = native_overlays.render_scene_native_overlay({"type": "timestamp_label", "text": "25 minutos después..."}, td_p, tag="t4")
    assert ov4 and ov4["png_path"].exists()
    ov5 = native_overlays.render_scene_native_overlay({"type": "red_arrow"}, td_p, tag="t5")
    assert ov5 and ov5["png_path"].exists()
print("PY_NATIVE_OVERLAYS_OK")
`;
  const out = execFileSync('python3', ['-c', pyCode], { encoding: 'utf8' });
  assert.match(out, /PY_NATIVE_OVERLAYS_OK/);
});
