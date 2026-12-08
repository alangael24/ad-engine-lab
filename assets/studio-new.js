import { getAuthClient, apiRequest } from './auth-client.js';

(function () {
  const $ = (id) => document.getElementById(id);
  const toastEl = $('toast');
  const voicePreviewAudio = new Audio();
  let authClient = null;
  let currentSession = null;
  let selectedVoiceId = 'latam_ugc_chica_mx';
  let productFileObj = null;
  let refFileObj = null;
  let selectedTargetSeconds = 60;

  const PLACEHOLDERS = [
    'Ej: Comercial cinematográfico de mi producto bajo la lluvia de noche…',
    'Ej: Entrevista callejera con micrófono probando mis gomitas para dormir…',
    'Ej: Pega el link de tu tienda Shopify o tu guion completo de hasta 3 min…',
    'Ej: Mini documental corto explicando por qué las pastillas no se absorben…',
    'Ej: Anuncio estilo anime 2D o retro VHS 90s presentando mi nueva colección…',
  ];

  let phIdx = 0;
  let pickedStyle = null; // null = 100% free style by default!
  let pickedFormat = null; // optional E-com Ad Format Blueprint from /formatos/
  let scriptLabState = null; // optional pre-approved Script Lab v2 scenes + hookVariants
  let selectedScriptTone = null; // null = auto ('reference' when ref attached, otherwise 'aggressive')
  let selectedVoiceShort = 'Sofía';
  let selectedDurLabel = '1 min';
  let productAttachment = null;
  let refAttachment = null;
  let refUrlAttachment = null; // optional pasted Meta Ad Library / TikTok / Reels / YouTube / direct video link
  let refBlueprintState = null; // extracted or prepared Reference Blueprint v2 metadata
  let cloneFile = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove('show'), 2400);
  }

  // Rotate placeholder every 3.8s
  setInterval(() => {
    const ta = $('promptInput');
    if (document.activeElement === ta || ta.value.trim()) return;
    phIdx = (phIdx + 1) % PLACEHOLDERS.length;
    ta.placeholder = PLACEHOLDERS[phIdx];
  }, 3800);

  function refreshSettingsLabel() {
    const v = cloneFile ? 'Mi voz' : selectedVoiceShort;
    $('settingsBtnLabel').textContent = `🎙 ${v} · ${selectedDurLabel}`;
  }

  function renderChips() {
    const strip = $('chipStrip');
    strip.innerHTML = '';

    if (productAttachment) {
      const el = document.createElement('span');
      el.className = 'cr-chip';
      el.innerHTML = `<img src="${productAttachment.img}" alt="" /><span>Producto: <strong>${productAttachment.name}</strong></span><button type="button" aria-label="Quitar producto">×</button>`;
      el.querySelector('button').addEventListener('click', () => {
        productAttachment = null;
        productFileObj = null;
        if ($('productFile')) $('productFile').value = '';
        renderChips();
      });
      strip.appendChild(el);
    }

    if (refAttachment) {
      const el = document.createElement('span');
      el.className = 'cr-chip style-chip';
      el.innerHTML = `<span>📹 Copiando video: <strong>${refAttachment.name}</strong></span><button type="button" aria-label="Quitar video">×</button>`;
      el.querySelector('button').addEventListener('click', () => {
        clearReferenceState();
      });
      strip.appendChild(el);
    }

    if (refUrlAttachment) {
      const el = document.createElement('span');
      el.className = 'cr-chip style-chip';
      el.innerHTML = `<span>🔗 Referencia (${refUrlAttachment.platformLabel}): <strong>${refUrlAttachment.shortLabel}</strong></span><button type="button" aria-label="Quitar enlace de referencia">×</button>`;
      el.querySelector('button').addEventListener('click', () => {
        clearReferenceState();
      });
      strip.appendChild(el);
    }

    if (pickedFormat) {
      const el = document.createElement('span');
      el.className = 'cr-chip style-chip';
      el.innerHTML = `<span>📐 Formato: <strong>${pickedFormat.name}</strong></span><button type="button" aria-label="Quitar formato">×</button>`;
      el.querySelector('button').addEventListener('click', () => {
        pickedFormat = null;
        renderChips();
      });
      strip.appendChild(el);
    }

    if (pickedStyle) {
      const el = document.createElement('span');
      el.className = 'cr-chip style-chip';
      el.innerHTML = `<span>Estilo: <strong>${pickedStyle.label}</strong></span><button type="button" aria-label="Quitar estilo">×</button>`;
      el.querySelector('button').addEventListener('click', () => {
        pickedStyle = null;
        document.querySelectorAll('#exampleRail .cr-ex-card').forEach((c) => c.classList.remove('picked'));
        renderChips();
      });
      strip.appendChild(el);
    }
  }

  // Optional showcase cards (toggleable, never mandatory!)
  document.querySelectorAll('#exampleRail button.cr-ex-card').forEach((card) => {
    card.addEventListener('click', () => {
      const wasPicked = card.classList.contains('picked');
      document.querySelectorAll('#exampleRail .cr-ex-card').forEach((c) => c.classList.remove('picked'));
      if (wasPicked) {
        pickedStyle = null;
      } else {
        card.classList.add('picked');
        pickedStyle = { mod: card.dataset.mod, label: card.dataset.label };
        const ta = $('promptInput');
        if (ta && !ta.value.trim() && card.dataset.prompt) {
          ta.placeholder = card.dataset.prompt;
          ta.focus();
        }
      }
      renderChips();
    });
  });

  // Rail scroll arrows
  $('btnScrollLeft').addEventListener('click', () => {
    $('exampleRail').scrollBy({ left: -380, behavior: 'smooth' });
  });
  $('btnScrollRight').addEventListener('click', () => {
    $('exampleRail').scrollBy({ left: 380, behavior: 'smooth' });
  });

  // Product upload
  $('productFile').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    productFileObj = f;
    productAttachment = { name: f.name, img: URL.createObjectURL(f) };
    renderChips();
    showToast('Foto de producto adjuntada.');
  });

  function clearReferenceState() {
    refAttachment = null;
    refFileObj = null;
    refUrlAttachment = null;
    refBlueprintState = null;
    if ($('refVideoFile')) $('refVideoFile').value = '';
    if ($('railRefFile')) $('railRefFile').value = '';
    renderChips();
    renderRefBlueprintCard();
  }

  function detectReferenceVideoUrl(rawText) {
    const match = String(rawText || '').match(/https?:\/\/[^\s"'<>]+/i);
    if (!match) return null;
    try {
      const u = new URL(match[0]);
      const host = u.hostname.toLowerCase();
      const path = u.pathname || '/';
      if ((host.endsWith('facebook.com') || host.endsWith('fb.com')) && /^\/ads\/library/i.test(path)) {
        const adId = (u.searchParams.get('id') || '').trim();
        if (/^\d{4,32}$/.test(adId)) {
          return { url: u.href, platform: 'meta_ad_library', platformLabel: 'Meta Ad Library', shortLabel: `Ad #${adId.slice(0, 14)}` };
        }
      }
      if (host.endsWith('tiktok.com')) {
        return { url: u.href, platform: 'tiktok', platformLabel: 'TikTok', shortLabel: host };
      }
      if ((host.endsWith('instagram.com') || host.endsWith('instagr.am')) && /^\/(?:[^/]+\/)?(reel|reels|p|tv)\//i.test(path)) {
        return { url: u.href, platform: 'instagram', platformLabel: 'Instagram Reel', shortLabel: path.slice(0, 22) };
      }
      if ((host.endsWith('youtube.com') && (/^\/shorts\//i.test(path) || u.searchParams.get('v'))) || host === 'youtu.be') {
        return { url: u.href, platform: 'youtube', platformLabel: 'YouTube', shortLabel: u.searchParams.get('v') || path.slice(1, 18) };
      }
      if (/\.(mp4|mov|webm|m4v)$/i.test(path)) {
        return { url: u.href, platform: 'direct_video', platformLabel: 'Video directo', shortLabel: path.split('/').pop()?.slice(0, 24) || 'video.mp4' };
      }
    } catch {}
    return null;
  }

  function renderRefBlueprintCard() {
    const card = $('refBlueprintCard');
    if (!card) return;
    if (!refAttachment && !refUrlAttachment && !refBlueprintState) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const bp = refBlueprintState;
    const titleEl = $('refBpTitle');
    const badgeEl = $('refBpSourceBadge');
    const pacingEl = $('refBpPacing');
    const editingEl = $('refBpEditing');
    const scriptEl = $('refBpScript');
    const visualEl = $('refBpVisual');
    const noteEl = $('refBpStatusNote');

    if (bp?.summary) {
      if (titleEl) titleEl.textContent = `🧬 ${bp.summary.headline || 'ADN de referencia listo para clonar'}`;
      if (badgeEl) {
        badgeEl.textContent = refAttachment
          ? `${refAttachment.name}${refAttachment.durationSec ? ` · ${Math.round(refAttachment.durationSec)}s` : ''}`
          : refUrlAttachment
            ? `${refUrlAttachment.platformLabel} · ${refUrlAttachment.shortLabel}`
            : 'Blueprint v2';
      }
      if (pacingEl) pacingEl.textContent = bp.summary.pacingBadge;
      if (editingEl) editingEl.textContent = bp.summary.editingBadge;
      if (scriptEl) scriptEl.textContent = bp.summary.formatBadge;
      if (visualEl) visualEl.textContent = bp.summary.visualBadge;
      if (noteEl) noteEl.textContent = `Estructura: ${bp.summary.roleFlow} — adaptado 100% a tu producto.`;
      return;
    }

    if (titleEl) titleEl.textContent = '🧬 ADN de referencia listo para clonar';
    if (refAttachment) {
      const durTxt = refAttachment.durationSec ? `${Math.round(refAttachment.durationSec)}s` : 'duración auto';
      const dimTxt = refAttachment.width && refAttachment.height ? `${refAttachment.width}×${refAttachment.height}` : 'video local';
      if (badgeEl) badgeEl.textContent = `${durTxt} · ${dimTxt}`;
      if (pacingEl) {
        const estCuts = refAttachment.durationSec ? Math.max(3, Math.round(refAttachment.durationSec / 2.6)) : null;
        pacingEl.textContent = estCuts
          ? `${durTxt} detectados (~${estCuts} cortes). FFmpeg extraerá timestamps y WPM exactos.`
          : 'Extracción exacta de cortes, duración del hook y WPM.';
      }
      if (editingEl) editingEl.textContent = 'Subtítulos, transiciones, color y energía musical replicados.';
      if (scriptEl) scriptEl.textContent = 'Fórmula de hook, beats y formato E-com adaptados a tu producto.';
      if (visualEl) visualEl.textContent = 'Medio visual, luz, encuadre y entrada del producto clonados.';
      if (noteEl) noteEl.textContent = 'Listo para clonar velocidad, edición y guion al generar tu preview.';
    } else if (refUrlAttachment) {
      if (badgeEl) badgeEl.textContent = `${refUrlAttachment.platformLabel} · ${refUrlAttachment.shortLabel}`;
      if (pacingEl) {
        pacingEl.textContent = refUrlAttachment.durationSec
          ? `${Math.round(refUrlAttachment.durationSec)}s validados · Cortes y hook clonados.`
          : 'Enlace detectado · Extracción automática de cortes y ritmo.';
      }
      if (editingEl) editingEl.textContent = 'Clona subtítulos, ritmo de edición, transiciones y color.';
      if (scriptEl) scriptEl.textContent = 'Detecta fórmula de hook y framework persuasivo equivalente.';
      if (visualEl) visualEl.textContent = 'Mantiene estilo visual y encuadres para tu producto.';
      if (noteEl) {
        noteEl.textContent =
          refUrlAttachment.statusNote ||
          'Enlace de referencia listo. Si la plataforma es privada, puedes subir el MP4/MOV directamente.';
      }
    }
  }

  function inspectLocalVideoMetadata(file) {
    return new Promise((resolve) => {
      try {
        const url = URL.createObjectURL(file);
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        const done = (meta) => {
          URL.revokeObjectURL(url);
          resolve(meta);
        };
        video.onloadedmetadata = () => {
          const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 10) / 10 : null;
          done({ durationSec, width: video.videoWidth || null, height: video.videoHeight || null });
        };
        video.onerror = () => done(null);
        video.src = url;
      } catch {
        resolve(null);
      }
    });
  }

  // Reference video upload (toolbar or final rail card)
  async function handleRef(file) {
    if (!file) return;
    refFileObj = file;
    refUrlAttachment = null;
    refBlueprintState = null;
    refAttachment = { name: file.name, durationSec: null, width: null, height: null };
    pickedStyle = null;
    document.querySelectorAll('#exampleRail .cr-ex-card').forEach((c) => c.classList.remove('picked'));
    renderChips();
    renderRefBlueprintCard();
    showToast('Video listo: clonaremos su velocidad, edición y estructura.');

    const meta = await inspectLocalVideoMetadata(file);
    if (meta && refFileObj === file && refAttachment) {
      refAttachment.durationSec = meta.durationSec;
      refAttachment.width = meta.width;
      refAttachment.height = meta.height;
      if (meta.durationSec && meta.durationSec >= 15 && meta.durationSec <= 180) {
        selectedTargetSeconds = Math.round(meta.durationSec);
        selectedDurLabel = selectedTargetSeconds >= 90 ? `${(selectedTargetSeconds / 60).toFixed(1)} min` : `${selectedTargetSeconds} seg`;
        refreshSettingsLabel();
      }
      renderRefBlueprintCard();
    }
  }
  $('refVideoFile').addEventListener('change', (e) => handleRef(e.target.files?.[0]));
  $('railRefFile').addEventListener('change', (e) => handleRef(e.target.files?.[0]));
  $('btnClearRefBp')?.addEventListener('click', clearReferenceState);
  $('btnRefCloneScript')?.addEventListener('click', () => runScriptLab());

  // Auto-detect duration when user pastes a long script + detect pasted reference ad URLs
  $('promptInput').addEventListener('input', () => {
    const val = $('promptInput').value.trim();
    const words = val ? val.split(/\s+/).length : 0;
    if (words >= 45) {
      const estSec = Math.min(180, Math.max(15, Math.round(words / 2.5)));
      selectedTargetSeconds = estSec;
      selectedDurLabel = estSec >= 90 ? `${(estSec / 60).toFixed(1)} min` : `${estSec} seg`;
      refreshSettingsLabel();
    }
    if (!refFileObj) {
      const detectedUrl = detectReferenceVideoUrl(val);
      if (detectedUrl && refUrlAttachment?.url !== detectedUrl.url) {
        refUrlAttachment = detectedUrl;
        renderChips();
        renderRefBlueprintCard();
        showToast(`Link de ${detectedUrl.platformLabel} detectado: listo para clonar su ADN.`);
      }
    }
  });

  // Voice + Clone + Duration popover
  $('btnSettingsPop').addEventListener('click', (e) => {
    e.stopPropagation();
    $('settingsPopover').hidden = !$('settingsPopover').hidden;
  });
  document.addEventListener('click', (e) => {
    if (!$('settingsPopover').hidden && !e.target.closest('.cr-pop-wrap')) {
      $('settingsPopover').hidden = true;
    }
  });

  document.querySelectorAll('#voiceList .cr-pop-item').forEach((item) => {
    item.addEventListener('click', () => {
      cloneFile = null;
      selectedVoiceId = item.dataset.voice || 'latam_ugc_chica_mx';
      selectedVoiceShort = item.dataset.short || 'Sofía';
      $('cloneConsentRow').hidden = true;
      $('cloneAudioLabel').textContent = '🎙 Clonar mi propia voz (10 seg)';
      document.querySelectorAll('#voiceList .cr-pop-item').forEach((b) => b.classList.toggle('active', b === item));
      refreshSettingsLabel();
      // Instant 5s LATAM voice preview
      voicePreviewAudio.pause();
      voicePreviewAudio.src = `/assets/voices/${encodeURIComponent(selectedVoiceId)}.mp3`;
      voicePreviewAudio.play().catch(() => {});
    });
  });

  $('cloneAudioFile').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    cloneFile = f;
    $('cloneAudioLabel').textContent = `✓ ${f.name}`;
    $('cloneConsentRow').hidden = false;
    document.querySelectorAll('#voiceList .cr-pop-item').forEach((b) => b.classList.remove('active'));
    refreshSettingsLabel();
  });

  document.querySelectorAll('#durPills .cr-dur').forEach((pill) => {
    pill.addEventListener('click', () => {
      const parsedDur = Number(pill.dataset.dur);
      if (Number.isFinite(parsedDur) && parsedDur > 0) selectedTargetSeconds = parsedDur;
      selectedDurLabel = pill.dataset.label;
      document.querySelectorAll('#durPills .cr-dur').forEach((p) => p.classList.toggle('active', p === pill));
      refreshSettingsLabel();
    });
  });

  // "Cómo funciona" modal
  $('btnHow').addEventListener('click', () => $('howModal').classList.add('open'));
  $('btnCloseHow').addEventListener('click', () => $('howModal').classList.remove('open'));
  $('howModal').addEventListener('click', (e) => {
    if (e.target === $('howModal')) $('howModal').classList.remove('open');
  });

  // Hydrate optional ?format=<id> selected from /formatos/ E-com Library
  async function loadFormatFromQuery() {
    const params = new URLSearchParams(window.location.search);
    const fmtId = (params.get('format') || '').trim();
    if (!fmtId) return;
    try {
      const res = await fetch(`/api/formats?id=${encodeURIComponent(fmtId)}`);
      const data = await res.json();
      if (!data?.ok || !data.format) return;
      pickedFormat = data.format;
      if (pickedFormat.recommendedStyleModule) {
        const matchCard = document.querySelector(`#exampleRail .cr-ex-card[data-mod="${CSS.escape(pickedFormat.recommendedStyleModule)}"]`);
        if (matchCard) {
          document.querySelectorAll('#exampleRail .cr-ex-card').forEach((c) => c.classList.remove('picked'));
          matchCard.classList.add('picked');
          pickedStyle = { mod: matchCard.dataset.mod, label: matchCard.dataset.label };
        }
      }
      if (pickedFormat.recommendedVoice) {
        const vBtn = document.querySelector(`#voiceList .cr-pop-item[data-voice="${CSS.escape(pickedFormat.recommendedVoice)}"]`);
        if (vBtn) {
          selectedVoiceId = vBtn.dataset.voice;
          selectedVoiceShort = vBtn.dataset.short || selectedVoiceShort;
          document.querySelectorAll('#voiceList .cr-pop-item').forEach((b) => b.classList.toggle('active', b === vBtn));
          refreshSettingsLabel();
        }
      }
      const ta = $('promptInput');
      if (ta && !ta.value.trim()) {
        const sampleHook = pickedFormat.hookTemplates?.[0] || pickedFormat.hookPattern || '';
        ta.placeholder = `Describe tu producto para "${pickedFormat.name}". Ej: ${sampleHook}`;
      }
      renderChips();
      showToast(`Formato cargado: ${pickedFormat.name}`);
    } catch {}
  }
  loadFormatFromQuery();

  // Inline Script Lab + 3 Hook Lab switcher (0 GPU cost before preview)
  function renderScriptLabPanel() {
    const panel = $('scriptLabPanel');
    if (!panel) return;
    if (!scriptLabState || !Array.isArray(scriptLabState.scenes) || !scriptLabState.scenes.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    const q = scriptLabState.quality || {};
    const qBadge = $('scriptQualityBadge');
    if (qBadge) {
      const score = Number.isFinite(q.score) ? q.score : 85;
      qBadge.textContent = `Score ${score}/100 · ${q.grade || 'A'} · ~${Math.round(q.estimatedSeconds || 0)}s`;
      const good = score >= 78;
      qBadge.style.color = good ? '#34d399' : '#fbbf24';
      qBadge.style.borderColor = good ? 'rgba(52,211,153,0.35)' : 'rgba(251,191,36,0.35)';
      qBadge.style.background = good ? 'rgba(52,211,153,0.12)' : 'rgba(251,191,36,0.12)';
    }
    const srcBadge = $('scriptSourceBadge');
    if (srcBadge) {
      srcBadge.textContent =
        scriptLabState.source === 'llm_v2'
          ? `Motor v2 (${scriptLabState.adFormatName || 'Direct Response'})`
          : `Plantilla editable (${scriptLabState.adFormatName || 'Blueprint'})`;
    }

    const effectiveTone = selectedScriptTone || scriptLabState.tone || (refBlueprintState ? 'reference' : 'aggressive');
    const refToneBtn = $('btnToneRef');
    if (refToneBtn) refToneBtn.hidden = !refBlueprintState;
    document.querySelectorAll('#scriptToneRow button[data-tone]').forEach((btn) => {
      const isOn = btn.dataset.tone === effectiveTone;
      btn.style.background = isOn ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.03)';
      btn.style.borderColor = isOn ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.12)';
      btn.style.color = isOn ? '#fff' : '#9b9da8';
    });

    const hookRow = $('hookVariantRow');
    if (hookRow) {
      hookRow.innerHTML = '';
      (scriptLabState.hookVariants || []).forEach((hv, idx) => {
        const active = scriptLabState.selectedHookAngle
          ? scriptLabState.selectedHookAngle === hv.id
          : idx === 0;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.style.cssText = `
          text-align:left;padding:9px 10px;border-radius:10px;cursor:pointer;font-family:inherit;
          background:${active ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.03)'};
          border:1px solid ${active ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.1)'};
          color:#f5f5f7;
        `;
        btn.innerHTML = `<div style="font-family:'Geist Mono',monospace;font-size:10px;text-transform:uppercase;color:${active ? '#fff' : '#9b9da8'};margin-bottom:4px;">${active ? '● ' : ''}${hv.label || hv.id}</div><div style="font-size:12px;line-height:1.35;">“${hv.text}”</div>`;
        btn.addEventListener('click', () => {
          scriptLabState.selectedHookAngle = hv.id;
          if (hv.hookBanner) scriptLabState.hookBanner = hv.hookBanner;
          if (scriptLabState.scenes[0]) scriptLabState.scenes[0].text = hv.text;
          renderScriptLabPanel();
          rescoreScriptLab();
        });
        hookRow.appendChild(btn);
      });
    }

    const listEl = $('scriptBeatsList');
    if (listEl) {
      listEl.innerHTML = '';
      scriptLabState.scenes.forEach((sc, idx) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;align-items:flex-start;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:8px 10px;';
        const badge = document.createElement('span');
        badge.style.cssText = "font-family:'Geist Mono',monospace;font-size:11px;color:#9b9da8;min-width:44px;padding-top:4px;";
        badge.textContent = `${idx + 1}. ${sc.isProduct ? '📦' : '🎬'}`;
        const input = document.createElement('textarea');
        input.rows = 2;
        input.value = sc.text || '';
        input.style.cssText = 'flex:1;background:transparent;border:0;color:#f5f5f7;font-family:inherit;font-size:13px;line-height:1.4;resize:vertical;outline:none;';
        input.addEventListener('input', () => {
          sc.text = input.value;
          clearTimeout(rescoreScriptLab._t);
          rescoreScriptLab._t = setTimeout(rescoreScriptLab, 350);
        });
        row.appendChild(badge);
        row.appendChild(input);
        listEl.appendChild(row);
      });
    }

    const issuesEl = $('scriptIssuesBox');
    if (issuesEl) {
      const issues = Array.isArray(q.issues) ? q.issues : [];
      if (issues.length) {
        issuesEl.hidden = false;
        issuesEl.textContent = `Sugerencias: ${issues.slice(0, 2).map((i) => i.message).join(' · ')}`;
      } else {
        issuesEl.hidden = true;
      }
    }
  }

  async function rescoreScriptLab() {
    if (!scriptLabState?.scenes?.length) return;
    try {
      const res = await fetch('/api/script-lab', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'score',
          scenes: scriptLabState.scenes,
          targetSeconds: selectedTargetSeconds,
          adFormatId: pickedFormat?.id || scriptLabState.adFormatId || null,
          styleModule: pickedStyle?.mod || scriptLabState.styleModule || null,
          tone: selectedScriptTone || scriptLabState.tone || (refBlueprintState ? 'reference' : 'aggressive'),
        }),
      });
      const data = await res.json();
      if (data?.ok && data.quality) {
        scriptLabState.quality = data.quality;
        renderScriptLabPanel();
      }
    } catch {}
  }

  async function runScriptLab() {
    const brief = ($('promptInput')?.value || '').trim();
    if (!brief) {
      $('promptInput')?.focus();
      showToast('Escribe primero tu producto o idea para crear el guion + 3 hooks.');
      return;
    }
    const btn = $('btnScriptLab');
    if (btn) btn.disabled = true;
    showToast('Escribiendo guion viral + 3 hooks…');
    try {
      const headers = { 'content-type': 'application/json' };
      if (currentSession?.access_token) {
        headers.authorization = `Bearer ${currentSession.access_token}`;
      }
      const res = await fetch('/api/script-lab', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'generate',
          brief,
          adFormatId: pickedFormat?.id || null,
          styleModule: pickedStyle?.mod && pickedStyle.mod !== 'free' ? pickedStyle.mod : null,
          ...(selectedScriptTone ? { tone: selectedScriptTone } : {}),
          ...(refBlueprintState ? { referenceBlueprint: refBlueprintState } : {}),
          targetSeconds: selectedTargetSeconds,
        }),
      });
      const data = await res.json();
      if (!data?.ok || !data.script) throw new Error(data?.error || 'Error generando guion');
      scriptLabState = data.script;
      if (data.referenceBlueprint) {
        refBlueprintState = data.referenceBlueprint;
        renderRefBlueprintCard();
      }
      renderScriptLabPanel();
      showToast(
        data.script.source === 'llm_v2'
          ? 'Guion + 3 hooks listos. Elige tu favorito y edita si quieres.'
          : 'Plantilla estructurada lista. Edítala y dale Ver preview.',
      );
    } catch (err) {
      showToast(err?.message || 'No pudimos generar el guion ahorita.');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  document.querySelectorAll('#scriptToneRow button[data-tone]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedScriptTone = btn.dataset.tone || 'aggressive';
      if (scriptLabState) {
        scriptLabState.tone = selectedScriptTone;
        renderScriptLabPanel();
      }
      runScriptLab();
    });
  });

  $('btnScriptLab')?.addEventListener('click', runScriptLab);
  $('btnRegenScriptLab')?.addEventListener('click', runScriptLab);
  $('btnCloseScriptLab')?.addEventListener('click', () => {
    scriptLabState = null;
    renderScriptLabPanel();
  });

  // Restore any draft saved before login redirect
  try {
    const saved = JSON.parse(sessionStorage.getItem('cr_studio_draft') || 'null');
    if (saved?.brief && $('promptInput')) {
      $('promptInput').value = saved.brief;
      sessionStorage.removeItem('cr_studio_draft');
    }
  } catch {}

  async function refreshAccountQuota() {
    const quotaEl = $('quotaDisplay');
    if (!quotaEl || !currentSession) return;
    try {
      const info = await apiRequest('/api/studio-preview');
      const avail = Number(info?.seconds?.available || 0);
      if (avail > 0) {
        const ads = Math.max(1, Math.floor(avail / 60));
        quotaEl.innerHTML = `Saldo: <strong>${avail} s</strong> (~${ads} ${ads === 1 ? 'anuncio' : 'anuncios'})`;
      } else {
        quotaEl.innerHTML = `<strong>0 s</strong> · <a href="/planes/" style="color:inherit;text-decoration:underline;">Activar plan</a>`;
      }
    } catch {}
  }

  // Quietly initialize Supabase auth session without blocking browsing
  getAuthClient()
    .then(async (client) => {
      authClient = client;
      const { data } = await client.auth.getSession();
      currentSession = data?.session || null;
      if (currentSession) refreshAccountQuota();
      client.auth.onAuthStateChange((_ev, sess) => {
        currentSession = sess || null;
        if (currentSession) refreshAccountQuota();
      });
    })
    .catch(() => {});

  async function uploadFileToStudio(file, kind) {
    if (!file || !currentSession?.access_token) return null;
    const headers = {
      authorization: `Bearer ${currentSession.access_token}`,
      'content-type': file.type || 'application/octet-stream',
      'x-file-name': encodeURIComponent(file.name || 'archivo'),
    };
    if (kind === 'voice') headers['x-duration'] = '12';
    const res = await fetch(`/api/studio?upload=1&kind=${encodeURIComponent(kind)}`, {
      method: 'POST',
      headers,
      body: await file.arrayBuffer(),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.asset?.storage_path || null;
  }

  // Go to Step 2 Preview (real auth + real Modal orchestrator)
  $('btnGoPreview').addEventListener('click', async () => {
    const brief = ($('promptInput')?.value || '').trim();
    if (!brief) {
      $('promptInput')?.focus();
      showToast('Describe primero tu producto o idea de anuncio.');
      return;
    }
    if (cloneFile && !$('cloneConsent').checked) {
      $('settingsPopover').hidden = false;
      showToast('Marca la casilla confirmando que es tu voz.');
      return;
    }

    const mod = refAttachment || refUrlAttachment
      ? 'reference_faithful'
      : pickedStyle &&
          ['ugc_realista', 'pixar_3d', 'claymation', 'skeleton_3d', 'zack_d_3d', 'crochet_3d', 'lego_3d', 'producto_pro'].includes(
            pickedStyle.mod,
          )
        ? pickedStyle.mod
        : 'ugc_realista';

    const targetSeconds = Number.isFinite(selectedTargetSeconds) && selectedTargetSeconds > 0 ? selectedTargetSeconds : 60;

    // Require signed-in account before spending preview compute
    if (!currentSession) {
      try {
        sessionStorage.setItem('cr_studio_draft', JSON.stringify({ brief, mod, selectedVoiceId, targetSeconds }));
      } catch {}
      showToast('Inicia sesión para guardar y generar tu vista previa…');
      setTimeout(() => { window.location.href = '/cuenta/?next=estudio'; }, 600);
      return;
    }

    $('prepModal').classList.add('open');
    $('prep1s').textContent = 'Subiendo…';
    try {
      const [productAssetPath, customVoicePath, referenceVideoPath] = await Promise.all([
        productFileObj ? uploadFileToStudio(productFileObj, 'image') : Promise.resolve(null),
        cloneFile ? uploadFileToStudio(cloneFile, 'voice') : Promise.resolve(null),
        refFileObj ? uploadFileToStudio(refFileObj, 'video') : Promise.resolve(null),
      ]);
      $('prep1').classList.add('done');
      $('prep1s').textContent = '✓ Listo';
      $('prep2s').textContent = 'Enviando a GPU…';

      const approvedPresetScenes =
        scriptLabState && Array.isArray(scriptLabState.scenes) && scriptLabState.scenes.length >= 2
          ? scriptLabState.scenes.map((sc, idx) => ({
              id: sc.id || `s${idx + 1}`,
              index: idx + 1,
              text: String(sc.text || '').trim(),
              imagePrompt: sc.imagePrompt,
              motionPrompt: sc.motionPrompt,
              transition: idx === 0 ? 'cut' : sc.transition === 'continue' ? 'continue' : 'cut',
              isProduct: Boolean(sc.isProduct),
            }))
          : null;

      const created = await apiRequest('/api/studio-preview', {
        method: 'POST',
        body: {
          action: 'create_and_prepare',
          brief,
          styleModule: mod,
          ...(pickedFormat ? { adFormatId: pickedFormat.id, editingStyle: pickedFormat.recommendedEditingStyle } : {}),
          ...(refBlueprintState ? { referenceBlueprint: refBlueprintState } : {}),
          ...(refUrlAttachment?.url ? { referenceUrl: refUrlAttachment.url } : {}),
          ...(approvedPresetScenes ? { presetScenes: approvedPresetScenes } : {}),
          ...(scriptLabState?.hookBanner ? { hookBanner: scriptLabState.hookBanner } : {}),
          ...(Array.isArray(scriptLabState?.hookVariants) && scriptLabState.hookVariants.length
            ? { hookVariants: scriptLabState.hookVariants }
            : {}),
          ...(selectedScriptTone ? { tone: selectedScriptTone } : {}),
          voiceId: selectedVoiceId,
          aspectRatio: '9:16',
          targetSeconds,
          productAssetPath,
          customVoicePath,
          referenceVideoPath,
        },
      });
      $('prep2').classList.add('done');
      $('prep2s').textContent = '✓ En cola';
      $('prep3').classList.add('done');
      $('prep3s').textContent = '✓ Abriendo…';
      window.location.href = `/estudio/preview/?project=${encodeURIComponent(created.projectId)}`;
    } catch (err) {
      $('prepModal').classList.remove('open');
      if (err?.code === 'UNAUTHORIZED') {
        window.location.href = '/cuenta/?next=estudio';
        return;
      }
      if (['INSUFFICIENT_VIDEO_SECONDS', 'PREVIEW_REQUIRES_ACTIVE_PLAN'].includes(err?.code)) {
        showToast('Necesitas un paquete activo para crear previews. Abriendo Planes…');
        setTimeout(() => { window.location.href = '/planes/'; }, 1100);
        return;
      }
      showToast(err?.message || 'No pudimos iniciar tu vista previa. Intenta de nuevo.');
    }
  });

  refreshSettingsLabel();
})();
