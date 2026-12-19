import { apiRequest } from './auth-client.js';
import { renderQrSvg } from './qr-svg.js';

(function () {
  const MAX_FREE_REGENS = 2;
  const MAX_LONG_DURATION = 16;
  let allProjects = {};
  let currentModule = 'ugc_realista';
  let state = null;
  let balanceSeconds = 600;
  let selectedGroupIdx = 0;
  let selectedHookMultiplier = 1;
  let rafId = null;

  const $ = (id) => document.getElementById(id);
  const audio = $('animaticAudio');
  const phone = $('phoneFrame');
  const playerImg = $('playerImg');
  const playerSceneBadge = $('playerSceneBadge');
  const playerLongBadge = $('playerLongBadge');
  const playerCaption = $('playerCaption');
  const btnPlay = $('btnPlay');
  const playIcon = $('playIcon');
  const playLabel = $('playLabel');
  const scrubber = $('scrubber');
  const curTime = $('curTime');
  const totTime = $('totTime');
  const timelineStrip = $('timelineStrip');
  const toastEl = $('toast');

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove('show'), 2500);
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = String(s % 60).padStart(2, '0');
    return `${m}:${rem}`;
  }

  /**
   * Groups raw scenes into visual "Takes" (Tomas):
   * Any scene with transition === 'continue' merges seamlessly into the previous take,
   * so the user NEVER sees duplicate photos — just a wider take that can be split with 1 click!
   */
  function buildTakes() {
    const takes = [];
    state.scenes.forEach((sc, rawIdx) => {
      if (sc.transition === 'continue' && takes.length > 0) {
        const prev = takes[takes.length - 1];
        prev.sceneIndices.push(rawIdx);
        prev.end = sc.end;
        prev.duration = Math.round((prev.end - prev.start) * 100) / 100;
      } else {
        takes.push({
          sceneIndices: [rawIdx],
          start: sc.start,
          end: sc.end,
          duration: sc.duration,
        });
      }
    });
    return takes;
  }

  function takeImage(take) {
    const first = state.scenes[take.sceneIndices[0]];
    if (first.useAlt) return first.altImage || first.altImg || first.image || first.img || '';
    return first.image || first.img || '';
  }

  function takeText(take) {
    return take.sceneIndices.map((i) => state.scenes[i].text).join(' ');
  }

  function findTakeIndexAt(t, takes) {
    for (let i = 0; i < takes.length; i++) {
      if (t >= takes[i].start && t < takes[i].end) return i;
    }
    return Math.max(0, takes.length - 1);
  }

  function findRawSceneAt(t) {
    for (let i = 0; i < state.scenes.length; i++) {
      if (t >= state.scenes[i].start && t < state.scenes[i].end) return i;
    }
    return Math.max(0, state.scenes.length - 1);
  }

  function renderInspector(takes) {
    if (selectedGroupIdx >= takes.length) selectedGroupIdx = Math.max(0, takes.length - 1);
    const take = takes[selectedGroupIdx];
    const lead = state.scenes[take.sceneIndices[0]];
    const isLong = take.sceneIndices.length > 1;
    const regensLeft = MAX_FREE_REGENS - lead.regenCount;

    $('inspKicker').textContent = `Toma ${selectedGroupIdx + 1} de ${takes.length} · ${take.duration.toFixed(1)} seg`;
    $('inspLongPill').hidden = !isLong;
    $('inspTitle').textContent = isLong ? `Toma ${selectedGroupIdx + 1} (toma larga sin corte)` : `Toma ${selectedGroupIdx + 1}`;
    $('inspSub').textContent = isLong
      ? 'Esta toma dura más sin cambiar de plano. Si la prefieres más corta, divídela en 1 clic.'
      : 'Cambia la foto gratis, edita el texto narrado o únela con la toma anterior si quieres que siga sin corte.';

    $('inspText').value = takeText(take);

    // Change photo button
    $('btnOpenRegen').textContent = `Cambiar foto (${regensLeft} gratis)`;
    $('btnOpenRegen').disabled = regensLeft <= 0;
    $('regenBox').hidden = true;

    // Split button (shown whenever a take is merged / long!)
    $('btnSplit').hidden = !isLong;

    // Merge button (shown on takes > 0 if combining keeps total <= 16s)
    const prevTake = selectedGroupIdx > 0 ? takes[selectedGroupIdx - 1] : null;
    const canMerge = Boolean(prevTake && prevTake.duration + take.duration <= MAX_LONG_DURATION);
    $('btnMerge').hidden = !canMerge;

    // Update phone frame
    playerImg.src = takeImage(take);
    playerSceneBadge.textContent = `Toma ${selectedGroupIdx + 1} de ${takes.length}`;
    playerLongBadge.hidden = !isLong;
    playerCaption.textContent = state.scenes[take.sceneIndices[0]].text || '…';
  }

  function renderTimeline() {
    const takes = buildTakes();
    const extraHookSec = Math.max(0, (selectedHookMultiplier - 1) * 3);
    const totalSec = Math.ceil(state.duration) + extraHookSec;
    const adsLeft = Math.max(0, Math.round((balanceSeconds / 60) * 10) / 10);

    $('balanceDisplay').textContent = `${adsLeft} anuncios`;
    $('costApprove').textContent =
      selectedHookMultiplier > 1
        ? `${totalSec} seg (${selectedHookMultiplier} anuncios listos)`
        : `${totalSec} seg de tu plan`;
    $('stripSummary').textContent = `${takes.length} tomas · ${Math.ceil(state.duration)} seg · Toca cualquier bloque para editarlo`;
    $('btnApprove').textContent = state.approved
      ? 'Video en creación ✓'
      : selectedHookMultiplier > 1
        ? `Crear ${selectedHookMultiplier} anuncios →`
        : 'Crear video final →';
    $('btnApprove').disabled = Boolean(state.approved);
    document.querySelectorAll('#hookMultPills button[data-mult]').forEach((b) => {
      const on = Number(b.dataset.mult) === selectedHookMultiplier;
      b.style.background = on ? 'rgba(200, 243, 69, 0.16)' : 'rgba(255, 255, 255, 0.04)';
      b.style.borderColor = on ? 'rgba(200, 243, 69, 0.55)' : 'rgba(255, 255, 255, 0.12)';
      b.style.color = on ? '#d9f99d' : '#d4d6e0';
    });
    $('statusDot').className = state.approved ? 'st-dot approved' : 'st-dot';
    $('statusText').textContent = state.approved ? 'Creando video final' : 'Vista previa gratis';

    timelineStrip.innerHTML = '';
    takes.forEach((take, idx) => {
      const isLong = take.sceneIndices.length > 1;
      const widthPx = Math.max(122, Math.round(take.duration * 23));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tl-clip${isLong ? ' long' : ''}${idx === selectedGroupIdx ? ' active' : ''}`;
      btn.style.width = `${widthPx}px`;
      btn.innerHTML = `
        <img src="${takeImage(take)}" alt="Toma ${idx + 1}" />
        <div class="tl-clip-grad">
          <div class="tl-clip-top">
            ${isLong ? '<span class="tl-clip-badge">Sin corte</span>' : ''}
          </div>
          <div class="tl-clip-bot">
            <span>Toma ${idx + 1}</span>
            <small class="mono">${take.duration.toFixed(1)}s</small>
          </div>
        </div>
      `;
      btn.addEventListener('click', () => {
        selectedGroupIdx = idx;
        audio.currentTime = take.start + 0.02;
        scrubber.value = audio.currentTime;
        curTime.textContent = fmtTime(audio.currentTime);
        renderTimeline();
      });
      timelineStrip.appendChild(btn);
    });

    renderInspector(takes);
  }

  function tickPlayback() {
    const t = audio.currentTime || 0;
    scrubber.value = t;
    curTime.textContent = fmtTime(t);

    const takes = buildTakes();
    const tIdx = findTakeIndexAt(t, takes);
    const rawIdx = findRawSceneAt(t);

    if (tIdx !== selectedGroupIdx) {
      selectedGroupIdx = tIdx;
      renderTimeline();
    }
    playerCaption.textContent = state.scenes[rawIdx]?.text || '…';

    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(tickPlayback);
    }
  }

  function setPlayingUI(isPlaying) {
    phone.classList.toggle('playing', isPlaying);
    playIcon.textContent = isPlaying ? '❚❚' : '▶';
    playLabel.textContent = isPlaying ? 'Pausar' : 'Escuchar anuncio';
  }

  function loadModule(modId) {
    const resolvedKey = modId === 'reference_faithful' ? 'ugc_realista' : modId;
    const src = allProjects[resolvedKey];
    if (!src) return;
    currentModule = resolvedKey;
    state = JSON.parse(JSON.stringify(src));
    state.approved = false;
    selectedGroupIdx = 0;

    document.querySelectorAll('#moduleChips .st-chip').forEach((c) => {
      c.classList.toggle('active', c.getAttribute('data-module') === resolvedKey);
    });

    audio.pause();
    cancelAnimationFrame(rafId);
    setPlayingUI(false);
    audio.src = state.audioUrl;
    scrubber.max = state.duration;
    scrubber.value = 0;
    curTime.textContent = '0:00';
    totTime.textContent = fmtTime(state.duration);

    renderTimeline();
  }

  const urlParams = new URLSearchParams(window.location.search);
  const liveProjectId = urlParams.get('project') || '';

  async function apiPostPreview(payload) {
    if (!liveProjectId) return null;
    try {
      return await apiRequest('/api/studio-preview', {
        method: 'POST',
        body: { projectId: liveProjectId, ...payload },
      });
    } catch (err) {
      if (err?.code === 'UNAUTHORIZED') {
        window.location.href = '/cuenta/?next=estudio';
      } else {
        showToast(err?.message || 'No pudimos guardar el cambio.');
      }
      return null;
    }
  }

  // Split long take into 2 distinct takes!
  $('btnSplit').addEventListener('click', () => {
    const takes = buildTakes();
    const take = takes[selectedGroupIdx];
    if (!take || take.sceneIndices.length < 2) return;
    const splitRawIdx = take.sceneIndices[1];
    state.scenes[splitRawIdx].transition = 'cut';
    apiPostPreview({ action: 'toggle_transition', sceneId: state.scenes[splitRawIdx].id, transition: 'cut' });
    renderTimeline();
    showToast('Toma dividida en 2 tomas independientes con foto propia.');
  });

  // Merge current take into previous take (making a longer unbroken take!)
  $('btnMerge').addEventListener('click', () => {
    const takes = buildTakes();
    const take = takes[selectedGroupIdx];
    if (!take || selectedGroupIdx === 0) return;
    const firstRawIdx = take.sceneIndices[0];
    state.scenes[firstRawIdx].transition = 'continue';
    apiPostPreview({ action: 'toggle_transition', sceneId: state.scenes[firstRawIdx].id, transition: 'continue' });
    selectedGroupIdx = Math.max(0, selectedGroupIdx - 1);
    renderTimeline();
    showToast('Tomas unidas en una sola toma continua (sin corte).');
  });

  // Edit text in inspector
  $('inspText').addEventListener('input', (e) => {
    const takes = buildTakes();
    const take = takes[selectedGroupIdx];
    if (!take) return;
    const firstIdx = take.sceneIndices[0];
    state.scenes[firstIdx].text = e.target.value;
    if (take.sceneIndices.length > 1) {
      for (let k = 1; k < take.sceneIndices.length; k++) {
        state.scenes[take.sceneIndices[k]].text = '';
      }
    }
    playerCaption.textContent = e.target.value || '…';
  });

  // Change photo (2 free per take)
  $('btnOpenRegen').addEventListener('click', () => {
    $('regenBox').hidden = !$('regenBox').hidden;
    if (!$('regenBox').hidden) $('regenInput').focus();
  });

  $('btnDoRegen').addEventListener('click', async () => {
    const takes = buildTakes();
    const take = takes[selectedGroupIdx];
    if (!take) return;
    const lead = state.scenes[take.sceneIndices[0]];
    if (lead.regenCount >= MAX_FREE_REGENS) return;
    const instruction = $('regenInput').value.trim();
    $('btnDoRegen').disabled = true;
    $('btnDoRegen').textContent = liveProjectId ? 'Editando foto (~6s)…' : 'Cambiando…';

    if (liveProjectId && instruction) {
      const prevUrl = lead.image || lead.img || '';
      const prevVer = Number(lead.editVersion || 0);
      try {
        await apiPostPreview({ action: 'regen_still', sceneId: lead.id, instruction });
        let updatedScene = null;
        for (let attempt = 0; attempt < 30; attempt++) {
          await new Promise((r) => setTimeout(r, 1500));
          const fresh = await apiRequest(`/api/studio-preview?project=${encodeURIComponent(liveProjectId)}`);
          const sc = (fresh?.preview?.scenes || []).find((x) => x.id === lead.id);
          if (sc && !sc.editing && (Number(sc.editVersion || 0) > prevVer || (sc.imageUrl && sc.imageUrl !== prevUrl))) {
            updatedScene = sc;
            break;
          }
        }
        if (updatedScene?.imageUrl) {
          lead.image = updatedScene.imageUrl;
          lead.img = updatedScene.imageUrl;
          lead.altImage = updatedScene.imageUrl;
          lead.altImg = updatedScene.imageUrl;
          lead.editVersion = Number(updatedScene.editVersion || prevVer + 1);
          lead.regenCount = Number(updatedScene.regenCount || lead.regenCount + 1);
          showToast(`Foto de Toma ${selectedGroupIdx + 1} actualizada (${Math.max(0, MAX_FREE_REGENS - lead.regenCount)} cambios gratis restantes).`);
        } else {
          lead.regenCount += 1;
          showToast('Edición enviada — actualiza en unos segundos si aún está procesando.');
        }
      } catch (err) {
        showToast(err?.message || 'No pudimos editar la foto; intenta de nuevo.');
      } finally {
        $('btnDoRegen').disabled = false;
        $('btnDoRegen').textContent = 'Aplicar cambio gratis';
        $('regenInput').value = '';
        renderTimeline();
      }
      return;
    }

    apiPostPreview({ action: 'regen_still', sceneId: lead.id, instruction });
    setTimeout(() => {
      lead.regenCount += 1;
      lead.useAlt = !lead.useAlt;
      $('btnDoRegen').disabled = false;
      $('btnDoRegen').textContent = 'Aplicar cambio gratis';
      $('regenInput').value = '';
      renderTimeline();
      showToast(`Foto de Toma ${selectedGroupIdx + 1} actualizada (${MAX_FREE_REGENS - lead.regenCount} cambios gratis restantes).`);
    }, 550);
  });

  // Playback controls
  btnPlay.addEventListener('click', () => {
    if (audio.paused) {
      if (audio.ended) audio.currentTime = 0;
      audio.play().then(() => {
        setPlayingUI(true);
        tickPlayback();
      }).catch(() => showToast('Toca de nuevo para escuchar.'));
    } else {
      audio.pause();
      cancelAnimationFrame(rafId);
      setPlayingUI(false);
    }
  });

  audio.addEventListener('ended', () => {
    cancelAnimationFrame(rafId);
    setPlayingUI(false);
  });

  scrubber.addEventListener('input', () => {
    const t = Number(scrubber.value);
    audio.currentTime = t;
    curTime.textContent = fmtTime(t);
    const takes = buildTakes();
    selectedGroupIdx = findTakeIndexAt(t, takes);
    renderTimeline();
    playerCaption.textContent = state.scenes[findRawSceneAt(t)]?.text || '…';
  });

  document.querySelectorAll('#moduleChips .st-chip').forEach((chip) => {
    chip.addEventListener('click', () => loadModule(chip.getAttribute('data-module')));
  });

  $('voiceSelect').addEventListener('change', (e) => {
    const label = e.target.options[e.target.selectedIndex].text.replace('🎙 ', '');
    showToast(`Voz cambiada a ${label} (gratis).`);
  });

  $('btnReset').addEventListener('click', () => {
    balanceSeconds = 600;
    loadModule(currentModule);
    showToast('Cambios restaurados.');
  });

  $('btnApprove').addEventListener('click', async () => {
    const required = Math.ceil(state.duration);
    if (balanceSeconds < required) {
      showToast('No tienes suficientes segundos en tu plan.');
      if (liveProjectId) setTimeout(() => { window.location.href = '/planes/'; }, 900);
      return;
    }
    audio.pause();
    setPlayingUI(false);

    const takes = buildTakes();
    const renderList = $('renderList');
    renderList.innerHTML = takes
      .map(
        (tk, i) => `
      <div class="st-render-row" id="renderRow-${i}">
        <span><strong>Toma ${i + 1}</strong> · ${tk.duration.toFixed(1)} s ${tk.sceneIndices.length > 1 ? '(sin corte)' : ''}</span>
        <span id="renderStat-${i}">Preparando escena…</span>
      </div>`
      )
      .join('');
    $('renderModal').classList.add('open');

    if (liveProjectId) {
      const extraCost = Math.max(0, (selectedHookMultiplier - 1) * 3);
      const res = await apiPostPreview({
        action: 'approve',
        hookMultiplier: selectedHookMultiplier,
      });
      if (!res?.ok) {
        $('renderModal').classList.remove('open');
        return;
      }
      balanceSeconds = Math.max(0, balanceSeconds - (required + extraCost));
      state.approved = true;
      renderTimeline();
      pollLiveRenderStatus();
      return;
    }

    balanceSeconds -= required;
    state.approved = true;
    renderTimeline();
    takes.forEach((tk, i) => {
      const delay = tk.sceneIndices.length > 1 ? 1400 : 500 + (i % 4) * 320;
      setTimeout(() => {
        const row = $(`renderRow-${i}`);
        const stat = $(`renderStat-${i}`);
        if (row && stat) {
          row.classList.add('done');
          stat.textContent = '✓ Lista';
        }
      }, delay);
    });
  });

  function pollLiveRenderStatus() {
    const renderList = $('renderList');
    const timer = setInterval(async () => {
      try {
        const data = await apiRequest(`/api/studio-preview?project=${encodeURIComponent(liveProjectId)}`);
        const prod = data?.production;
        if (!prod) return;
        const stageLabel = prod.stage === 'clips' ? 'Animando escenas…' : prod.stage === 'render' ? 'Preparando tu video final…' : 'Procesando…';
        document.querySelectorAll('[id^="renderStat-"]').forEach((el) => { el.textContent = prod.status === 'succeeded' ? '✓ Lista' : stageLabel; });
        if (prod.status === 'succeeded' && data.downloadUrl) {
          clearInterval(timer);
          document.querySelectorAll('[id^="renderRow-"]').forEach((el) => el.classList.add('done'));
          const mobileUrl = `${window.location.origin}/ver/?src=${encodeURIComponent(data.downloadUrl)}&title=${encodeURIComponent((state?.title || 'Tu anuncio').slice(0, 56))}`;
          let qrMarkup = '';
          try {
            qrMarkup = renderQrSvg(mobileUrl, { size: 196, margin: 4 });
          } catch {}
          const variants = Array.isArray(data.hookVariantDownloads) && data.hookVariantDownloads.length > 1
            ? data.hookVariantDownloads
            : null;
          const variantCardsMarkup = variants
            ? `<div style="margin-top:14px;padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.12);text-align:left">
                <div style="font-size:12.5px;font-weight:700;margin-bottom:8px;color:#d9f99d">⚡ Pack de ${variants.length} Hooks listos para Meta Ads</div>
                <div style="display:flex;flex-direction:column;gap:8px">
                  ${variants
                    .filter((v) => v.downloadUrl)
                    .map(
                      (v) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08)">
                        <div style="min-width:180px;flex:1">
                          <div style="font-size:12px;font-weight:600;color:#fff">${v.label || `Hook ${v.index}`}</div>
                          <div style="font-size:11.5px;color:#9b9da8;line-height:1.35">“${(v.text || '').slice(0, 88)}”</div>
                        </div>
                        <a class="st-btn" href="${v.downloadUrl}" download="${v.filename || ''}" style="text-decoration:none;font-size:11.5px;padding:6px 10px">Descargar ${v.filename ? v.filename.split('_').slice(-2, -1)[0] || `H${v.index}` : `H${v.index}`} ↓</a>
                      </div>`,
                    )
                    .join('')}
                </div>
              </div>`
            : '';

          renderList.insertAdjacentHTML(
            'beforeend',
            `<div style="margin-top:16px;display:flex;flex-wrap:wrap;justify-content:center;gap:10px">
              <a class="st-btn st-btn-primary" href="${data.downloadUrl}" download style="display:inline-flex;text-decoration:none">Descargar video principal ↓</a>
              <button type="button" class="st-btn" id="btnShowPhoneQr" style="display:inline-flex;cursor:pointer">📱 Ver en mi teléfono</button>
            </div>
            ${variantCardsMarkup}
            <div id="phoneQrBox" hidden style="margin-top:14px;padding:16px;border-radius:14px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.12);text-align:center">
              <div style="font-size:13px;font-weight:600;margin-bottom:8px">Escanea con tu cámara para verlo en 9:16 con guía Reels/TikTok</div>
              <div style="display:inline-block;padding:10px;background:#fff;border-radius:12px">${qrMarkup}</div>
              <div style="margin-top:10px;display:flex;justify-content:center;gap:8px;flex-wrap:wrap">
                <a class="st-btn" href="${mobileUrl}" target="_blank" rel="noopener" style="text-decoration:none;font-size:12px">Abrir vista móvil ↗</a>
                <button type="button" class="st-btn" id="btnCopyMobileLink" style="font-size:12px;cursor:pointer">Copiar link para WhatsApp</button>
              </div>
            </div>`,
          );
          const btnQr = document.getElementById('btnShowPhoneQr');
          const qrBox = document.getElementById('phoneQrBox');
          const btnCopyMob = document.getElementById('btnCopyMobileLink');
          if (btnQr && qrBox) {
            btnQr.addEventListener('click', () => { qrBox.hidden = !qrBox.hidden; });
          }
          if (btnCopyMob) {
            btnCopyMob.addEventListener('click', async () => {
              try {
                await navigator.clipboard.writeText(mobileUrl);
                showToast('Enlace móvil copiado — listo para mandar por WhatsApp.');
              } catch {
                showToast('Copia el enlace desde "Abrir vista móvil".');
              }
            });
          }
          showToast('¡Tu anuncio está listo! Descárgalo o escanéalo en tu teléfono.');
        } else if (prod.status === 'failed') {
          clearInterval(timer);
          showToast(prod.error || 'No se pudo completar el video; tus segundos fueron devueltos.');
        }
      } catch {}
    }, 4000);
  }

  document.querySelectorAll('#hookMultPills button[data-mult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state?.approved) return;
      selectedHookMultiplier = Number(btn.dataset.mult) || 1;
      renderTimeline();
    });
  });

  $('btnCloseModal').addEventListener('click', () => {
    $('renderModal').classList.remove('open');
  });

  async function loadLiveProject() {
    playerCaption.textContent = 'Cargando tu vista previa…';
    try {
      const data = await apiRequest(`/api/studio-preview?project=${encodeURIComponent(liveProjectId)}`);
      if (data?.seconds?.available != null) balanceSeconds = data.seconds.available;
      const pv = data?.preview;
      if (!pv || pv.status === 'preparing' || !Array.isArray(pv.scenes) || !pv.scenes.length) {
        playerCaption.textContent = 'Generando tu guion, voz y escenas (~30 s)…';
        setTimeout(loadLiveProject, 3500);
        return;
      }
      currentModule = pv.styleModule || 'ugc_realista';
      const mappedScenes = pv.scenes.map((sc, i) => ({
        id: sc.id || `s${i + 1}`,
        start: Number(sc.start || 0),
        end: Number(sc.end || (Number(sc.start || 0) + Number(sc.duration || 5))),
        duration: Number(sc.duration || Math.max(2, Number(sc.end || 5) - Number(sc.start || 0))),
        text: sc.text || '',
        transition: i === 0 ? 'cut' : sc.transition === 'continue' ? 'continue' : 'cut',
        image: sc.imageUrl || '',
        altImage: sc.imageUrl || '',
        img: sc.imageUrl || '',
        altImg: sc.imageUrl || '',
        editVersion: Number(sc.editVersion || 0),
        regenCount: Number(sc.regenCount || 0),
        useAlt: false,
      }));
      const totalDur = Number(pv.totalDuration || mappedScenes.at(-1)?.end || 30);
      state = {
        module: currentModule,
        title: data?.project?.title || 'Tu anuncio',
        audioUrl: pv.audioUrl || '',
        duration: totalDur,
        approved: pv.status === 'approved',
        scenes: mappedScenes,
      };
      selectedGroupIdx = 0;
      audio.src = state.audioUrl;
      scrubber.max = state.duration;
      scrubber.value = 0;
      curTime.textContent = '0:00';
      totTime.textContent = fmtTime(state.duration);
      renderTimeline();
      if (data?.production && ['queued', 'running'].includes(data.production.status)) {
        $('renderModal').classList.add('open');
        pollLiveRenderStatus();
      }
    } catch (err) {
      if (err?.code === 'UNAUTHORIZED') {
        window.location.href = '/cuenta/?next=estudio';
        return;
      }
      playerCaption.textContent = err?.message || 'No pudimos cargar tu proyecto.';
    }
  }

  if (liveProjectId) {
    loadLiveProject();
  } else {
    fetch('/estudio/demo/demo-projects.json')
      .then((r) => r.json())
      .then((data) => {
        allProjects = data;
        const paramMod = new URLSearchParams(window.location.search).get('module');
        const initialMod = ['ugc_realista', 'pixar_3d', 'lego_3d', 'reference_faithful'].includes(paramMod)
          ? paramMod
          : 'ugc_realista';
        loadModule(initialMod);
      })
      .catch(() => {
        playerCaption.textContent = 'No se pudo cargar la vista previa.';
      });
  }
})();
