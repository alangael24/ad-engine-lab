import { giftQuestions } from './gift-model.js';
import { giftDedicationGuide, giftMemoryOptions, mountGiftMemoryGuide } from './gift-memory-guide.js';
import { giftBriefMissing } from './gift-brief.js';
import { guestRequest, rememberPortal, saveGuest, storedGuest } from './gift-guest-client.js';
import { loadGiftPhotos, saveGiftPhotos } from './gift-photo-draft.js';
import { giftEventData, trackGiftCheckout } from './gift-tracking.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const DRAFT_KEY = 'creativerush-gift-quiz-v1';
const PHOTO_SCOPE = 'quiz';
const ALLOWED_HOSTS = new Set([
  'buy.stripe.com',
  'checkout.stripe.com',
  'www.mercadopago.com.mx',
  'www.mercadopago.com',
  'sandbox.mercadopago.com.mx',
  'sandbox.mercadopago.com',
]);

const form = $('#quiz-form');
const panels = $$('[data-quiz-panel]');
const progressBar = $('#quiz-progress-bar');

const params = new URLSearchParams(location.search);
let currentStep = 0;
let photos = [];
let activeGuestDraft = storedGuest();
let previewData = null;
let selectedPlan = params.get('plan') === 'gift_60' ? 'gift_60' : 'gift_120';
let busy = false;
let pollTimer = null;

function trackCustom(name, payload = {}) {
  try {
    if (typeof window.fbq === 'function') {
      window.fbq('trackCustom', name, { content_category: 'regalos', currency: 'MXN', ...payload });
    }
  } catch {
    /* Analytics must never interrupt the quiz. */
  }
}

function readSaved() {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY));
  } catch {
    return null;
  }
}

function persistState() {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ fields: collectFields(), step: Math.min(currentStep, 3), plan: selectedPlan }));
  } catch {
    /* Ignore storage quota issues in private browsing. */
  }
}

function collectFields() {
  const data = {};
  for (const el of form.elements) {
    if (!el.name || el.type === 'file') continue;
    if ((el.type === 'radio' || el.type === 'checkbox') && !el.checked) continue;
    data[el.name] = el.value;
  }
  data.look = '3d';
  data.briefVersion = '1';
  data.package = selectedPlan;
  return data;
}

function showError(selector, message) {
  const el = $(selector);
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

function goStep(step) {
  currentStep = step;
  document.body.dataset.quizStep = String(step);
  panels.forEach((p) => {
    p.hidden = Number(p.dataset.quizPanel) !== step;
  });
  const pct = [20, 40, 62, 82, 92, 100][step] || 20;
  if (progressBar) progressBar.style.width = `${pct}%`;
  const pill = $('#quiz-pill');
  if (pill) {
    pill.textContent = step >= 5 ? 'Vista previa lista ✓' : 'Póster gratis · Sin tarjeta';
  }
  if (step === 2) paintStoryQuestions();
  if (step <= 3) persistState();
  trackCustom('GiftQuizStep', { step });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function syncChoiceCards() {
  const fields = collectFields();
  for (const btn of $$('.quiz-choice-card')) {
    const selected = fields[btn.dataset.field] === btn.dataset.value;
    btn.setAttribute('aria-checked', String(selected));
  }
}

function paintStoryQuestions() {
  const ctx = collectFields();
  const q = giftQuestions(ctx);
  const opening = giftMemoryOptions(ctx)[0];
  const dedication = giftDedicationGuide(ctx);

  $('#quiz-memory1-question').textContent = opening?.question || q.memory;
  form.elements.memory1.placeholder = 'Ejemplo: ' + (opening?.example || q.example);
  $('#quiz-memory1-hint').textContent = opening?.hint || q.hint;

  $('#quiz-message-question').textContent = dedication.question;
  form.elements.message.placeholder = 'Ejemplo: ' + dedication.example;

  mountGiftMemoryGuide($('#quiz-memory1-guide'), {
    context: ctx,
    input: form.elements.memory1,
    question: $('#quiz-memory1-question'),
    hint: $('#quiz-memory1-hint'),
  });
  mountGiftMemoryGuide($('#quiz-memory2-guide'), {
    context: ctx,
    input: form.elements.memory2,
    question: $('#quiz-memory2-question'),
    hint: $('#quiz-memory2-hint'),
    second: true,
  });
}

function syncMemory3Visibility() {
  const hasM2 = Boolean(String(form.elements.memory2?.value || '').trim());
  const hasM3 = Boolean(String(form.elements.memory3?.value || '').trim());
  if (hasM2 || hasM3) {
    $('#quiz-memory2-chapter').hidden = false;
    $('#quiz-add-memory2').hidden = true;
    $('#quiz-add-memory3').hidden = hasM3;
  }
  if (hasM3) {
    $('#quiz-memory3-chapter').hidden = false;
    $('#quiz-add-memory3').hidden = true;
  }
}

function countFilledMemories(fields = {}) {
  return [fields.memory1, fields.memory2, fields.memory3].filter((m) => String(m || '').trim()).length;
}

function paintPhotos() {
  const list = $('#quiz-photo-list');
  list.replaceChildren();
  const recipientName = (form.elements.recipient.value || 'Ana').trim();
  for (const p of photos) {
    const row = document.createElement('div');
    row.className = 'photo-row';

    const img = document.createElement('img');
    img.src = p.url;
    img.alt = 'Foto seleccionada';

    const label = document.createElement('label');
    label.append('¿Quién aparece en esta foto?');
    const input = document.createElement('input');
    input.required = true;
    input.maxLength = 100;
    input.placeholder = `Ej. ${recipientName} a la izquierda`;
    input.value = p.label;
    input.oninput = () => {
      p.label = input.value;
    };
    label.append(input);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Quitar foto');
    remove.onclick = () => {
      URL.revokeObjectURL(p.url);
      photos = photos.filter((x) => x !== p);
      paintPhotos();
      void saveGiftPhotos(photos, PHOTO_SCOPE).catch(() => {});
    };

    row.append(img, label, remove);
    list.append(row);
  }
  const btn = $('#quiz-generate-btn');
  if (btn) {
    btn.textContent = photos.length
      ? `Crear mi póster gratis con ${photos.length} foto${photos.length > 1 ? 's' : ''} →`
      : 'Crear mi póster gratis →';
  }
}

async function addIncomingFiles(fileList) {
  showError('#step3-error', '');
  const incoming = [...(fileList || [])];
  if (!incoming.length) return;
  if (photos.length + incoming.length > 3) {
    showError('#step3-error', 'Puedes subir hasta 3 fotos de referencia.');
    return;
  }
  if (incoming.some((f) => !['image/jpeg', 'image/png', 'image/webp'].includes(f.type) || f.size > 6291456)) {
    showError('#step3-error', 'Usa fotos JPG, PNG o WebP de hasta 6 MB cada una.');
    return;
  }
  const defaultLabel = (form.elements.recipient.value || '').trim();
  for (const file of incoming) {
    photos.push({
      file,
      label: photos.length === 0 ? defaultLabel : '',
      id: null,
      url: URL.createObjectURL(file),
    });
  }
  paintPhotos();
  await saveGiftPhotos(photos, PHOTO_SCOPE).catch(() => {});
}

function setMilestones(activeIndex) {
  const items = $$('#gen-milestones li');
  items.forEach((li, idx) => {
    li.dataset.state = idx < activeIndex ? 'done' : idx === activeIndex ? 'active' : 'pending';
  });
}

function paintRevealCheckout() {
  const isPremium = selectedPlan === 'gift_120';
  for (const radio of $$('input[name="reveal-plan"]')) {
    radio.checked = radio.value === selectedPlan;
  }
  const fields = { ...(activeGuestDraft?.fields || collectFields()), package: selectedPlan };
  const missing = giftBriefMissing(fields, selectedPlan);
  const needsMemory2 = isPremium && missing.includes('memory2');
  $('#reveal-memory2-box').hidden = !needsMemory2;
  $('#reveal-pay-btn').textContent = isPremium
    ? 'Desbloquear mi película · $300 MXN →'
    : 'Desbloquear mi película · $200 MXN →';
}

function showReveal(preview, fields) {
  previewData = preview;
  const recipient = (fields?.recipient || form.elements.recipient.value || '').trim();
  const title = preview.movieTitle || `La película de ${recipient || 'su historia'}`;
  const tagline = preview.tagline || `Una película animada dedicada a ${recipient || 'alguien especial'}`;

  $('#poster-title').textContent = title;
  $('#poster-tagline').textContent = tagline;
  $('#mini-movie-title').textContent = title;
  const memCount = countFilledMemories(fields || activeGuestDraft?.fields || collectFields());
  const memText = memCount > 1 ? `${memCount} recuerdos guardados` : '1 recuerdo guardado';
  $('#mini-recipient-line').textContent = recipient
    ? `Para ${recipient} · ${memText} · Entrega automática en minutos`
    : `${memText} · Entrega automática en minutos`;
  $('#reveal-opening').textContent = preview.openingBeat || '«Hay momentos que merecen quedarse para siempre.»';
  $('#reveal-synopsis').textContent = preview.synopsis || '';

  const posterImg = $('#poster-img');
  const miniThumb = $('#mini-poster-thumb');
  const fallback = $('#poster-fallback');
  if (preview.posterUrl) {
    posterImg.src = preview.posterUrl;
    posterImg.hidden = false;
    miniThumb.src = preview.posterUrl;
    miniThumb.hidden = false;
    fallback.hidden = true;
  } else {
    posterImg.hidden = true;
    miniThumb.hidden = true;
    fallback.hidden = false;
  }

  if (params.get('payment') === 'failed') {
    showError('#checkout-error', 'El pago no se completó. Tu póster y tu historia siguen guardados; puedes intentarlo de nuevo.');
  } else {
    showError('#checkout-error', '');
  }

  paintRevealCheckout();
  goStep(5);
}

async function pollPreviewUntilReady(draft, startedAt = Date.now()) {
  clearTimeout(pollTimer);
  const res = await guestRequest(`/api/gift-guest?draft=${draft.id}&preview=1`, { token: draft.token });
  if (res.ready) {
    setMilestones(4);
    trackCustom('GiftPreviewGenerated', { photo_count: draft.photos?.length || 0 });
    showReveal(res, draft.fields);
    return;
  }
  if (res.error) throw Error('No pudimos terminar de ilustrar tu póster. Inténtalo de nuevo.');
  if (Date.now() - startedAt > (res.timeoutMs || 95000)) throw Error('La ilustración tardó más de lo normal. Inténtalo de nuevo.');
  setMilestones(Date.now() - startedAt > 22000 ? 3 : 2);
  pollTimer = setTimeout(() => {
    pollPreviewUntilReady(draft, startedAt).catch((err) => handleGenerateError(err));
  }, 2500);
}

function handleGenerateError(err) {
  showError('#gen-error', err?.message || 'No pudimos generar tu póster en este momento. Inténtalo de nuevo.');
  $('#gen-retry-wrap').hidden = false;
  busy = false;
}

async function runPreviewGeneration({ skipPhotos = false } = {}) {
  if (busy) return;
  showError('#step3-error', '');
  showError('#gen-error', '');
  $('#gen-retry-wrap').hidden = true;

  const chosenPhotos = skipPhotos ? [] : photos;
  for (const p of chosenPhotos) {
    if (!String(p.label || '').trim()) {
      p.label = (form.elements.recipient.value || 'Protagonista').trim();
    }
  }

  const fields = collectFields();
  // Validate step 2 required story fields before creating draft
  if (!fields.relationship) fields.relationship = 'other';
  if (!fields.occasion) fields.occasion = 'other';
  if (!String(fields.recipient || '').trim() || !String(fields.memory1 || '').trim() || !String(fields.message || '').trim()) {
    goStep(2);
    showError('#step2-error', 'Completa el nombre, el recuerdo principal y tu dedicatoria para crear el póster.');
    return;
  }

  // Always save initial draft as gift_60-compatible if memory2 is empty; user can still pick gift_120 in checkout!
  const draftFields = { ...fields, package: String(fields.memory2 || '').trim() ? 'gift_120' : 'gift_60' };

  busy = true;
  goStep(4);
  setMilestones(0);

  let stepTimer1 = null;
  let stepTimer2 = null;
  try {
    await saveGiftPhotos(chosenPhotos, PHOTO_SCOPE).catch(() => {});
    const draft = await saveGuest(draftFields, chosenPhotos, () => {});
    activeGuestDraft = draft;
    history.replaceState(null, '', `?draft=${draft.id}`);

    setMilestones(1);
    stepTimer1 = setTimeout(() => setMilestones(2), 3200);
    stepTimer2 = setTimeout(() => setMilestones(3), 10500);

    const preview = await guestRequest(`/api/gift-guest?draft=${draft.id}&preview=1`, {
      token: draft.token,
      method: 'POST',
    });

    clearTimeout(stepTimer1);
    clearTimeout(stepTimer2);

    if (preview.pending) {
      await pollPreviewUntilReady(draft);
      return;
    }

    setMilestones(4);
    trackCustom('GiftPreviewGenerated', { photo_count: chosenPhotos.length, cached: Boolean(preview.cached) });
    showReveal(preview, draft.fields);
  } catch (err) {
    clearTimeout(stepTimer1);
    clearTimeout(stepTimer2);
    handleGenerateError(err);
  } finally {
    busy = false;
  }
}

// Event wiring — Step 0 & 1 quick-tap cards
for (const btn of $$('.quiz-choice-card')) {
  btn.addEventListener('click', () => {
    const fieldName = btn.dataset.field;
    form.elements.namedItem(fieldName).value = btn.dataset.value;
    syncChoiceCards();
    persistState();
    if (fieldName === 'relationship') goStep(1);
    if (fieldName === 'occasion') goStep(2);
  });
}

// Back buttons
for (const backBtn of $$('[data-quiz-back]')) {
  backBtn.addEventListener('click', () => {
    if (currentStep > 0) goStep(currentStep - 1);
  });
}

// Add / remove optional 2nd & 3rd memory chapters
$('#quiz-add-memory2').addEventListener('click', () => {
  $('#quiz-memory2-chapter').hidden = false;
  $('#quiz-add-memory2').hidden = true;
  if ($('#quiz-memory3-chapter').hidden) $('#quiz-add-memory3').hidden = false;
  form.elements.memory2.focus();
});
$('#quiz-remove-memory2').addEventListener('click', () => {
  form.elements.memory2.value = '';
  $('#quiz-memory2-chapter').hidden = true;
  $('#quiz-add-memory2').hidden = false;
  if ($('#quiz-memory3-chapter').hidden) $('#quiz-add-memory3').hidden = true;
  persistState();
});
$('#quiz-add-memory3').addEventListener('click', () => {
  $('#quiz-memory3-chapter').hidden = false;
  $('#quiz-add-memory3').hidden = true;
  form.elements.memory3.focus();
});
$('#quiz-remove-memory3').addEventListener('click', () => {
  form.elements.memory3.value = '';
  $('#quiz-memory3-chapter').hidden = true;
  $('#quiz-add-memory3').hidden = $('#quiz-memory2-chapter').hidden;
  persistState();
});

// Step 2 -> Step 3 validation
$('#step2-next').addEventListener('click', () => {
  showError('#step2-error', '');
  const fields = collectFields();
  if (!String(fields.recipient || '').trim()) {
    showError('#step2-error', 'Escribe el nombre de la persona para quien es la película.');
    form.elements.recipient.focus();
    return;
  }
  if (!String(fields.memory1 || '').trim()) {
    showError('#step2-error', 'Cuéntanos al menos el primer recuerdo para ilustrar su póster.');
    form.elements.memory1.focus();
    return;
  }
  const m1 = String(fields.memory1 || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const m2 = String(fields.memory2 || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (m2 && m2 === m1) {
    showError('#step2-error', 'El segundo recuerdo debe ser un momento distinto al primero (o déjalo vacío si prefieres la película de 1 minuto).');
    form.elements.memory2.focus();
    return;
  }
  if (!String(fields.message || '').trim()) {
    showError('#step2-error', 'Escribe la dedicatoria con la que te gustaría cerrar la película.');
    form.elements.message.focus();
    return;
  }
  persistState();
  goStep(3);
});

// Photo input + drag/drop
$('#quiz-photos').addEventListener('change', (e) => {
  void addIncomingFiles(e.target.files);
  e.target.value = '';
});
const dropZone = $('#quiz-upload-zone');
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('is-dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('is-dragover');
  void addIncomingFiles(e.dataTransfer?.files);
});

// Form submit (Step 3 -> Generate preview)
form.addEventListener('submit', (e) => {
  e.preventDefault();
  void runPreviewGeneration({ skipPhotos: false });
});
$('#quiz-skip-photos').addEventListener('click', () => {
  void runPreviewGeneration({ skipPhotos: true });
});

// Retry / Back from generating error
$('#gen-back-btn').addEventListener('click', () => goStep(3));
$('#gen-retry-btn').addEventListener('click', () => void runPreviewGeneration({ skipPhotos: photos.length === 0 }));

// Edit story from Reveal
$('#reveal-edit-btn').addEventListener('click', () => goStep(2));

// Plan switching on Reveal Checkout
for (const radio of $$('input[name="reveal-plan"]')) {
  radio.addEventListener('change', () => {
    if (!busy) {
      selectedPlan = radio.value;
      showError('#checkout-error', '');
      paintRevealCheckout();
      persistState();
      const evt = giftEventData(selectedPlan);
      if (evt) trackCustom('GiftPlanSelected', evt);
    }
  });
}

// Checkout submit (Mercado Pago Checkout Pro!)
$('#reveal-checkout-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy || !activeGuestDraft) return;
  showError('#checkout-error', '');

  const payBtn = $('#reveal-pay-btn');
  const statusEl = $('#checkout-status');
  const email = String($('#reveal-email').value || '').trim();
  const extraMemory2 = String($('#reveal-memory2').value || '').trim();

  let workingDraft = activeGuestDraft;
  const nextFields = {
    ...(workingDraft.fields || collectFields()),
    package: selectedPlan,
    ...(extraMemory2 ? { memory2: extraMemory2 } : {}),
    ...(email ? { buyerEmail: email } : {}),
  };

  const missing = giftBriefMissing(nextFields, selectedPlan);
  if (missing.includes('memory2')) {
    $('#reveal-memory2-box').hidden = false;
    showError('#checkout-error', 'Agrega un segundo recuerdo distinto para la película de 2 minutos, o elige la opción de 1 minuto ($200 MXN).');
    $('#reveal-memory2').focus();
    return;
  }

  busy = true;
  payBtn.disabled = true;
  $('#reveal-plan-options').disabled = true;
  statusEl.textContent = 'Preparando tu pago seguro…';

  try {
    statusEl.textContent = 'Abriendo Mercado Pago…';
    const res = await guestRequest(`/api/gift-guest?draft=${workingDraft.id}&checkout=1`, {
      token: workingDraft.token,
      method: 'POST',
      body: {
        plan: selectedPlan,
        email,
        ...(extraMemory2 ? { memory2: extraMemory2 } : {}),
      },
    });
    if (extraMemory2) {
      workingDraft.fields = { ...(workingDraft.fields || {}), memory2: extraMemory2 };
    }

    if (res.portal) rememberPortal(res.portal);
    if (res.paid && res.portal) {
      location.assign(res.portal);
      return;
    }

    const target = new URL(res.url);
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) {
      throw Error('No pudimos abrir el pago seguro. Inténtalo de nuevo.');
    }

    trackGiftCheckout(selectedPlan, target.href);
    location.assign(target.href);
  } catch (err) {
    showError('#checkout-error', err?.message || 'No pudimos abrir el pago seguro. Inténtalo de nuevo.');
    statusEl.textContent = '';
    busy = false;
    payBtn.disabled = false;
    $('#reveal-plan-options').disabled = false;
  }
});

form.addEventListener('input', persistState);

// Initial load & draft restore
async function init() {
  trackCustom('GiftQuizStart', { plan: selectedPlan });

  const saved = readSaved();
  if (saved?.fields) {
    for (const [k, v] of Object.entries(saved.fields)) {
      const el = form.elements.namedItem(k);
      if (el && typeof v === 'string') el.value = v;
    }
    if (saved.plan && !params.get('plan')) selectedPlan = saved.plan;
    syncMemory3Visibility();
  }

  const savedPhotos = await loadGiftPhotos(PHOTO_SCOPE).catch(() => []);
  if (savedPhotos.length) {
    photos = savedPhotos.map((p) => ({ ...p, id: null, url: URL.createObjectURL(p.file) }));
    paintPhotos();
  }

  // Allow URL deep-links like /regalos/crear/?para=partner
  const preRelation = params.get('para');
  if (preRelation && ['partner', 'mother', 'father', 'family', 'friend', 'other'].includes(preRelation)) {
    form.elements.namedItem('relationship').value = preRelation;
  }

  syncChoiceCards();

  // If returning to an existing ?draft=<id> (e.g., page refresh or Mercado Pago cancel), restore their poster immediately!
  const urlDraftId = params.get('draft');
  if (urlDraftId && activeGuestDraft?.id === urlDraftId) {
    try {
      const prev = await guestRequest(`/api/gift-guest?draft=${activeGuestDraft.id}&preview=1`, {
        token: activeGuestDraft.token,
      });
      if (prev.ready) {
        if (prev.fields) {
          for (const [k, v] of Object.entries(prev.fields)) {
            const el = form.elements.namedItem(k);
            if (el && typeof v === 'string') el.value = v;
          }
          syncChoiceCards();
          syncMemory3Visibility();
        }
        showReveal(prev, prev.fields || activeGuestDraft.fields);
        return;
      }
      if (prev.pending) {
        goStep(4);
        setMilestones(2);
        await pollPreviewUntilReady(activeGuestDraft);
        return;
      }
    } catch {
      // Expired or unavailable draft falls back cleanly to quiz step 0.
    }
  }

  if (preRelation) {
    goStep(1);
  } else {
    goStep(0);
  }
}

window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    busy = false;
    $('#reveal-pay-btn').disabled = false;
    $('#reveal-plan-options').disabled = false;
    $('#checkout-status').textContent = '';
  }
});

void init();
