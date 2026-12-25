import { giftBriefMissing } from './gift-brief.js';
import { loadGiftPhotos, saveGiftPhotos } from './gift-photo-draft.js';
import { guestAvailable, guestRequest, rememberPortal, saveGuest, storeGuestSession, storedGuest } from './gift-guest-client.js';
import { giftEventData, trackGiftCheckout } from './gift-tracking.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const DRAFT_KEY = 'creativerush-gift-quiz-v2';
const POSTER_QUOTA_KEY = 'creativerush-gift-posters-24h-v1';
const MAX_FREE_POSTERS_24H = 3; // Hasta 3 pósters gratis por persona cada 24 h (para poder ajustar fotos/mascotas)
const PHOTO_SCOPE = 'quiz';
const ALLOWED_HOSTS = new Set([
  'checkout.stripe.com',
  'buy.stripe.com',
  'www.mercadopago.com.mx',
  'mercadopago.com.mx',
  'www.mercadopago.com',
  'sandbox.mercadopago.com.mx',
]);

const PLAN_META = {
  gift_120: { amount: 500, label: 'Nuestra historia · 2 minutos', btn: 'Desbloquear mi película · $500 MXN →' },
  gift_60: { amount: 300, label: 'Un recuerdo especial · 1 minuto', btn: 'Desbloquear mi película · $300 MXN →' },
};

const MEMORY_PHOTO_TAGS = ['Hijos / Familia', 'Perro 🐶', 'Gato 🐱', 'Viaje', 'Cita', 'Celebración', 'Día juntos'];
const MAX_EXTRA_PHOTOS = 9;
const MAX_TOTAL_PHOTOS = 10;

const form = $('#quiz-form');
const panels = $$('[data-quiz-panel]');
const progressBar = $('#quiz-progress-bar');
const params = new URLSearchParams(location.search);

let currentStep = 0;
let facePhoto = null;      // { file, url, info }
let memoryPhotos = [];     // [{ file, url, info, tag, note }] (max 9, total 10)
let activeGuestDraft = null;
let previewData = null;
let lastReadyReveal = null;
let selectedPlan = params.get('plan') === 'gift_60' ? 'gift_60' : 'gift_120';
let busy = false;
let pollTimer = null;

function readPosterHistory24h() {
  try {
    const raw = JSON.parse(localStorage.getItem(POSTER_QUOTA_KEY) || '[]');
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return Array.isArray(raw) ? raw.filter((item) => item && typeof item.id === 'string' && Number(item.ts) > cutoff) : [];
  } catch {
    return [];
  }
}

function recordPosterGenerated(draftId) {
  if (!draftId) return readPosterHistory24h().length;
  const list = readPosterHistory24h();
  if (!list.some((item) => item.id === draftId)) {
    list.push({ id: draftId, ts: Date.now() });
    try {
      localStorage.setItem(POSTER_QUOTA_KEY, JSON.stringify(list));
    } catch {
      /* Storage full or private mode. */
    }
  }
  return list.length;
}

function remainingFreeRetries() {
  return Math.max(0, MAX_FREE_POSTERS_24H - readPosterHistory24h().length);
}

function trackCustom(name, payload = {}) {
  try {
    if (typeof window.fbq === 'function') window.fbq('trackCustom', name, payload);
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
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ fields: collectFields(), step: Math.min(currentStep, 6), plan: selectedPlan }),
    );
  } catch {
    /* Ignore storage quota issues in private browsing. */
  }
}

function normalizeWhatsappInput(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  let national = digits;
  if (digits.length === 12 && digits.startsWith('52')) national = digits.slice(2);
  else if (digits.length === 13 && digits.startsWith('521')) national = digits.slice(3);
  if (national.length !== 10) return '';
  if (/^(\d)\1{9}$/.test(national)) return '';
  if (national === '1234567890' || national === '0123456789' || national === '9876543210') return '';
  return `+52${national}`;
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
  if (!data.tone) data.tone = 'warm';
  if (!data.ratio) data.ratio = '16:9';
  if (!data.emotion) data.emotion = 'love';
  return data;
}

function showError(selector, message) {
  const el = $(selector);
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

// =========================================================================
// DYNAMIC 1-TAP CONTENT BY RELATIONSHIP & OCCASION
// =========================================================================

function getMoment1Config(rel, occ) {
  if (occ === 'pregnancy') {
    return {
      title: '¿Cómo quieres revelar la gran noticia?',
      lead: 'Toca una opción para construir la escena principal (o escribe la tuya).',
      options: [
        ['🍼', 'Una sorpresa tierna al final de la película', 'Anunciar que viene un bebé en camino como gran sorpresa al final de nuestra historia'],
        ['🏡', 'Nuestra familia está creciendo', 'Contar con emoción que nuestra familia está creciendo y pronto habrá un nuevo integrante'],
        ['💌', 'Un detalle especial que revela el secreto', 'Preparar una escena emotiva donde aparece un pequeño detalle de bebé revelando la noticia'],
      ],
    };
  }
  if (occ === 'memorial') {
    return {
      title: '¿Qué recuerdo suyo quieres volver a ver?',
      lead: 'Elige el momento que mejor representa su esencia y cariño.',
      options: [
        ['☕', 'Su costumbre favorita de todos los días', 'Recordar su costumbre favorita de cada día con café, sonrisa cálida y su lugar especial en casa'],
        ['🏡', 'Las reuniones en familia alrededor de la mesa', 'Revivir las tardes y reuniones en familia llenas de pláticas, risas y su abrazo cálido'],
        ['🌟', 'Sus consejos y momentos a solas conmigo', 'Recordar sus consejos llenos de cariño y los momentos tranquilos que compartimos juntos'],
      ],
    };
  }
  if (rel === 'mother' || rel === 'father') {
    const who = rel === 'mother' ? 'tu mamá' : 'tu papá';
    return {
      title: `¿Qué recuerdo con ${who} llevas en el corazón?`,
      lead: 'Toca la escena que más se parezca a su historia (o escribe la tuya).',
      options: [
        ['🚲', 'Un recuerdo hermoso de mi infancia', `Cuando era pequeño/a y ${who} me cuidaba, jugaba conmigo y me enseñaba con paciencia`],
        ['🍲', 'Su costumbre o comida que toda la familia ama', `Las mañanas y comidas en casa con el cariño y las costumbres únicas de ${who}`],
        ['🤝', 'Cuando estuvo ahí apoyándome sin dudarlo', `Cuando más necesitaba apoyo y ${who} estuvo a mi lado dándome fuerza y consejos`],
        ['🎉', 'Un logro o día feliz que celebramos juntos', `Un día especial celebrando juntos un gran logro con un abrazo inolvidable`],
      ],
    };
  }
  if (rel === 'family') {
    return {
      title: '¿Qué momento en familia quieres revivir?',
      lead: 'Toca la opción que más los represente (o escribe tu recuerdo).',
      options: [
        ['🏡', 'Nuestras reuniones y risas en casa', 'Nuestras reuniones familiares en casa cocinando, platicando y riendo juntos'],
        ['✈️', 'Un viaje inolvidable en familia', 'Un viaje en familia lleno de aventuras, fotos y momentos felices juntos'],
        ['🎂', 'Celebrando juntos una fecha especial', 'Celebrando juntos en familia entre abrazos, música y alegría'],
        ['💛', 'Los pequeños momentos cotidianos juntos', 'Esos días cotidianos en familia que al recordarlos se vuelven los más especiales'],
      ],
    };
  }
  if (rel === 'friend') {
    return {
      title: '¿Cómo empezó su amistad o aventura?',
      lead: 'Elige una opción de 1 toque (o escribe su historia).',
      options: [
        ['🎓', 'En la escuela, universidad o trabajo', 'Nos conocimos entre clases o trabajo y desde las primeras risas nos hicimos inseparables'],
        ['✈️', 'Un viaje o aventura inolvidable', 'Una aventura juntos llena de imprevistos divertidos y risas que nunca olvidaremos'],
        ['☕', 'Horas platicando y riendo de todo', 'Esas pláticas eternas con café o comida riéndonos de bromas que solo nosotros entendemos'],
        ['🤝', 'Cuando estuvo ahí en un momento clave', 'Cuando más lo necesitaba estuvo ahí apoyándome como la mejor amistad del mundo'],
      ],
    };
  }
  // Default: partner / other
  return {
    title: '¿Dónde o cómo comenzó su historia?',
    lead: 'Toca la opción que más se parezca a ustedes (o escribe el lugar exacto).',
    options: [
      ['☕', 'En un café o restaurante', 'Nos conocimos en un café acogedor donde una plática sencilla se convirtió en el inicio de nuestra historia'],
      ['🎉', 'En una fiesta o por amigos en común', 'Nos conocimos gracias a amigos en una reunión llena de luces, música y risas'],
      ['🎓', 'En la escuela o la universidad', 'Nos conocimos en la escuela o universidad entre miradas, pláticas y momentos que nos unieron'],
      ['💼', 'En el trabajo', 'Nos conocimos en el trabajo y poco a poco la rutina se convirtió en nuestra mejor historia'],
      ['📱', 'En línea o por mensaje', 'Todo empezó con un mensaje que nos hizo conectar al instante hasta vernos en persona'],
      ['✈️', 'En un viaje inolvidable', 'Nos conocimos durante un viaje lleno de magia y atardeceres inolvidables'],
    ],
  };
}

function getMoment2Config(rel) {
  if (rel === 'mother' || rel === 'father' || rel === 'family') {
    return {
      title: '¿Qué otro detalle los hace únicos?',
      lead: 'Con este segundo recuerdo tu película de 2 minutos fluye como cine.',
      options: [
        ['😂', 'Las risas y bromas que siempre repetimos', 'Esas risas, bromas y frases en familia que siempre nos sacan una sonrisa'],
        ['✈️', 'Un paseo o viaje que recordamos siempre', 'Un paseo o viaje juntos disfrutando el paisaje y creando recuerdos inolvidables'],
        ['☕', 'Las tardes tranquilas platicando juntos', 'Las tardes tranquilas compartiendo café, comida rica y pláticas que atesoramos'],
        ['💛', 'Su forma única de cuidarnos y abrazarnos', 'Esos gestos diarios de cariño, apoyo y abrazos que hacen que casa se sienta hogar'],
      ],
    };
  }
  return {
    title: '¿Qué momento los hace sonreír hoy?',
    lead: 'Esto suma una segunda escena para que la película de 2 minutos sea inolvidable.',
    options: [
      ['🌧️', 'Una cita donde algo inesperado salió chistoso', 'En una cita inolvidable algo inesperado nos hizo reír bajo la lluvia y acercarnos aún más'],
      ['✈️', 'Un viaje caminando y riendo al atardecer', 'Un viaje juntos caminando por calles iluminadas al atardecer riendo sin parar'],
      ['🍕', 'Nuestras noches de comida y pelis en casa', 'Nuestras noches favoritas preparando algo rico y viendo películas juntos en casa'],
      ['🤝', 'Cuando estuvo ahí en un momento importante', 'Cuando estuvo a mi lado apoyándome en un momento importante y demostrándome su amor'],
      ['😂', 'Una broma o costumbre que solo nosotros entendemos', 'Esa pequeña costumbre y broma interna que nos hace reír cada vez que estamos juntos'],
    ],
  };
}

function getFeelingOptions(rel) {
  if (rel === 'mother' || rel === 'father') {
    return [
      ['🤍', 'Gratitud infinita', 'gratitude', 'Gracias por todo tu amor, tu ejemplo y por estar siempre para mí.'],
      ['❤️', 'Cuánto te amo', 'love', 'No alcanzan las palabras para decirte cuánto te quiero y te admiro.'],
      ['🥹', 'Nostalgia bonita', 'nostalgia', 'Cada recuerdo contigo es el regalo más valioso de mi vida.'],
      ['✨', 'Alegría y orgullo', 'joy', 'Qué suerte tan grande tengo de compartir esta vida contigo.'],
    ];
  }
  if (rel === 'friend') {
    return [
      ['🤍', 'Gracias por tu amistad', 'gratitude', 'Gracias por las risas, la lealtad y por estar siempre en las buenas y difíciles.'],
      ['✨', 'Que vengan más aventuras', 'joy', 'Por mil aventuras, viajes y risas más juntos.'],
      ['🥹', 'Recuerdos que se quedan', 'nostalgia', 'Nunca voy a olvidar todo lo que hemos vivido y reído juntos.'],
      ['❤️', 'Te quiero muchísimo', 'love', 'Eres de las mejores personas que la vida me ha regalado.'],
    ];
  }
  return [
    ['❤️', 'Cuánto la/lo amo', 'love', 'Volvería a elegirte mil veces más. Gracias por hacer cada día mi película favorita.'],
    ['🤍', 'Lo agradecido que estoy', 'gratitude', 'Gracias por llegar a mi vida y hacer que cualquier lugar se sienta como casa.'],
    ['🥹', 'Nostalgia y ternura', 'nostalgia', 'Cada recuerdo a tu lado es mi historia favorita para volver a vivir.'],
    ['✨', 'Que lo mejor apenas viene', 'joy', 'Lo mejor de mi vida es caminar contigo; nuestra historia apenas comienza.'],
  ];
}

// =========================================================================
// STEP NAVIGATION & RENDERING
// =========================================================================

function goStep(step) {
  currentStep = step;
  document.body.dataset.quizStep = String(step);
  panels.forEach((p) => {
    p.hidden = Number(p.dataset.quizPanel) !== step;
  });
  const pct = [14, 28, 42, 56, 70, 84, 94, 98, 100][step] || 14;
  if (progressBar) progressBar.style.width = `${pct}%`;
  const pill = $('#quiz-pill');
  if (pill) {
    pill.textContent = step >= 8 ? 'Vista previa lista ✓' : step === 7 ? 'Ilustrando póster…' : 'Póster gratis · Sin tarjeta';
  }
  if (step === 2) paintMoment1Step();
  if (step === 3) paintMoment2Step();
  if (step === 4) paintFeelingStep();
  if (step === 5) syncFamilyExtraChips();
  if (step === 6) paintPhotosUI();
  if (step <= 6) persistState();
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

function paintMoment1Step() {
  const ctx = collectFields();
  const cfg = getMoment1Config(ctx.relationship, ctx.occasion);
  $('#step2-title').textContent = cfg.title;
  $('#step2-lead').textContent = cfg.lead;
  const list = $('#moment1-options');
  list.replaceChildren();
  const current = String(form.elements.memory1.value || '').trim();
  for (const [ico, title, value] of cfg.options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-tap-option';
    btn.setAttribute('aria-checked', String(current === value));
    btn.innerHTML = `<span class="quiz-choice-icon" aria-hidden="true">${ico}</span><div><strong>${title}</strong></div>`;
    btn.onclick = () => {
      form.elements.memory1.value = value;
      $('#moment1-custom-box').hidden = true;
      goStep(3);
    };
    list.append(btn);
  }
}

function paintMoment2Step() {
  const ctx = collectFields();
  const cfg = getMoment2Config(ctx.relationship);
  $('#step3-title').textContent = cfg.title;
  $('#step3-lead').textContent = cfg.lead;
  const list = $('#moment2-options');
  list.replaceChildren();
  const current = String(form.elements.memory2.value || '').trim();
  for (const [ico, title, value] of cfg.options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-tap-option';
    btn.setAttribute('aria-checked', String(current === value));
    btn.innerHTML = `<span class="quiz-choice-icon" aria-hidden="true">${ico}</span><div><strong>${title}</strong></div>`;
    btn.onclick = () => {
      form.elements.memory2.value = value;
      $('#moment2-custom-box').hidden = true;
      goStep(4);
    };
    list.append(btn);
  }
}

function paintFeelingStep() {
  const ctx = collectFields();
  const opts = getFeelingOptions(ctx.relationship);
  const list = $('#feeling-options');
  list.replaceChildren();
  const curMsg = String(form.elements.message.value || '').trim();
  for (const [ico, title, emotion, quote] of opts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-tap-option';
    btn.setAttribute('aria-checked', String(curMsg === quote));
    btn.innerHTML = `<span class="quiz-choice-icon" aria-hidden="true">${ico}</span><div><strong>${title}</strong><small>«${quote}»</small></div>`;
    btn.onclick = () => {
      form.elements.emotion.value = emotion;
      form.elements.message.value = quote;
      $('#dedication-custom-box').hidden = true;
      goStep(5);
    };
    list.append(btn);
  }
}

// =========================================================================
// PHOTO AUTO-COMPRESSION + FACE & MEMORY PHOTO SLOTS
// =========================================================================

async function compressImageFile(file) {
  const origKb = Math.round((file.size || 0) / 1024);
  const supported = ['image/jpeg', 'image/png', 'image/webp'];
  // If already a clean small JPEG/PNG/WebP under 1.2 MB, keep original bytes directly.
  if (supported.includes(file.type) && file.size > 0 && file.size <= 1_250_000) {
    return { file, info: `Foto lista (${origKb} KB) ✓` };
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('No pudimos leer esa imagen. Prueba con otra foto.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(Error('Formato de foto no compatible. Prueba con una foto JPG o PNG.'));
      img.onload = () => {
        const maxSide = 1600;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (Math.max(w, h) > maxSide) {
          const scale = maxSide / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(
          (blob) => {
            if (!blob || blob.size > 6_291_456) {
              reject(Error('La foto sigue siendo demasiado pesada. Elige otra imagen.'));
              return;
            }
            const safeName = (file.name || 'foto.jpg').replace(/\.[^.]+$/, '') + '.jpg';
            const outFile = new File([blob], safeName, { type: 'image/jpeg' });
            const outKb = Math.round(outFile.size / 1024);
            const info =
              origKb > 900
                ? `Optimizada automáticamente (${(origKb / 1024).toFixed(1)} MB → ${outKb} KB) ✓`
                : `Foto lista (${outKb} KB) ✓`;
            resolve({ file: outFile, info });
          },
          'image/jpeg',
          0.88,
        );
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function buildBackendPhotosList() {
  const recipient = (form.elements.recipient.value || 'Protagonista').trim();
  const extra = (form.elements.additionalNames?.value || '').trim();
  const peopleLabel = extra ? `${recipient} y ${extra}` : recipient;
  const out = [];
  if (facePhoto) {
    out.push({
      file: facePhoto.file,
      label: `Protagonistas: ${peopleLabel} (rostros principales)`.slice(0, 100),
      url: facePhoto.url,
    });
  }
  memoryPhotos.slice(0, MAX_EXTRA_PHOTOS).forEach((mp, idx) => {
    const desc = [mp.tag, mp.note].filter((s) => String(s || '').trim()).join(' — ').trim();
    const isPersonOrPet = mp.tag === 'Hijos / Familia' || mp.tag === 'Perro 🐶' || mp.tag === 'Gato 🐱';
    const prefix = isPersonOrPet ? mp.tag : `Recuerdo real ${idx + 1}`;
    out.push({
      file: mp.file,
      label: `${prefix}: ${desc || 'foto de referencia'}`.slice(0, 100),
      url: mp.url,
    });
  });
  return out.slice(0, MAX_TOTAL_PHOTOS);
}

async function persistAllPhotos() {
  const list = buildBackendPhotosList();
  await saveGiftPhotos(list, PHOTO_SCOPE).catch(() => {});
}

function paintPhotosUI() {
  const recipient = (form.elements.recipient.value || 'Protagonista').trim();
  const extra = (form.elements.additionalNames?.value || '').trim();
  const peopleLabel = extra ? `${recipient} y ${extra}` : recipient;

  // Slot 1: Face photo
  const faceSlot = $('#face-photo-slot');
  const faceZone = $('#face-upload-zone');
  faceSlot.replaceChildren();
  if (facePhoto) {
    faceZone.hidden = true;
    const card = document.createElement('div');
    card.className = 'photo-card';
    card.innerHTML = `
      <img src="${facePhoto.url}" alt="Foto principal de rostros">
      <div class="photo-card-body">
        <span class="photo-card-title">Rostros principales: ${escapeHtml(peopleLabel)}</span>
        <span class="photo-card-status">${escapeHtml(facePhoto.info || 'Foto lista ✓')}</span>
        <label class="photo-change-link" for="quiz-face-input">Cambiar foto</label>
      </div>
      <div class="photo-card-actions">
        <button type="button" class="photo-rm-btn" aria-label="Quitar foto principal">×</button>
      </div>
    `;
    card.querySelector('.photo-rm-btn').onclick = () => {
      URL.revokeObjectURL(facePhoto.url);
      facePhoto = null;
      paintPhotosUI();
      void persistAllPhotos();
    };
    faceSlot.append(card);
  } else {
    faceZone.hidden = false;
  }

  // Slot 2: Memory photos (up to 2)
  const memList = $('#memory-photos-list');
  const memWrap = $('#memory-upload-wrap');
  const memBtnText = $('#memory-upload-btn-text');
  memList.replaceChildren();
  memoryPhotos.forEach((mp, idx) => {
    const card = document.createElement('div');
    card.className = 'photo-card';
    const img = document.createElement('img');
    img.src = mp.url;
    img.alt = `Foto de recuerdo ${idx + 1}`;

    const body = document.createElement('div');
    body.className = 'photo-card-body';

    const title = document.createElement('span');
    title.className = 'photo-card-title';
    title.textContent = `Foto adicional ${idx + 1}`;

    const status = document.createElement('span');
    status.className = 'photo-card-status';
    status.textContent = mp.info || 'Foto lista ✓';

    const chips = document.createElement('div');
    chips.className = 'photo-card-chips';
    for (const tag of MEMORY_PHOTO_TAGS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'photo-tag-chip';
      chip.textContent = tag;
      chip.setAttribute('aria-pressed', String(mp.tag === tag));
      chip.onclick = () => {
        mp.tag = mp.tag === tag ? '' : tag;
        paintPhotosUI();
        void persistAllPhotos();
      };
      chips.append(chip);
    }

    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 60;
    input.placeholder = 'Ej. Mis hijos Mateo y Sofía / Mi perro Max / Mi gata Luna / Viaje a Oaxaca';
    input.value = mp.note || '';
    input.oninput = () => {
      mp.note = input.value;
    };

    body.append(title, status, chips, input);

    const actions = document.createElement('div');
    actions.className = 'photo-card-actions';
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'photo-rm-btn';
    rm.textContent = '×';
    rm.setAttribute('aria-label', 'Quitar foto de recuerdo');
    rm.onclick = () => {
      URL.revokeObjectURL(mp.url);
      memoryPhotos = memoryPhotos.filter((x) => x !== mp);
      paintPhotosUI();
      void persistAllPhotos();
    };
    actions.append(rm);

    card.append(img, body, actions);
    memList.append(card);
  });

  const remainingSlots = Math.max(0, MAX_EXTRA_PHOTOS - memoryPhotos.length);
  memWrap.hidden = remainingSlots === 0;
  if (memBtnText) {
    memBtnText.textContent = memoryPhotos.length
      ? `+ Agregar más fotos (${memoryPhotos.length}/${MAX_EXTRA_PHOTOS})`
      : '+ Agregar fotos (hijos, mascotas o recuerdos)';
  }
  const memSub = $('#memory-section-sub');
  if (memSub) {
    const hasKids = form.elements.includeKids?.value === 'yes';
    const hasDogs = form.elements.includePets?.value === 'yes';
    const hasCats = form.elements.includeCats?.value === 'yes';
    const picked = [hasKids && 'tus hijos / familia', hasDogs && 'tu(s) perro(s)', hasCats && 'tu(s) gato(s)'].filter(Boolean);
    if (picked.length) {
      memSub.textContent = `Sube aquí las fotos de ${picked.join(', ')} y cualquier recuerdo especial (puedes seleccionar varias a la vez, hasta 9 fotos).`;
    } else {
      memSub.textContent = 'Sube fotos de tus hijos, perros, gatos, familia o momentos especiales (puedes elegir varias a la vez). Entre más fotos tengamos, mejor queda cada rostro y escena en 3D.';
    }
  }

  const totalCount = (facePhoto ? 1 : 0) + memoryPhotos.length;
  const genBtn = $('#quiz-generate-btn');
  if (genBtn) {
    genBtn.textContent = totalCount
      ? `✨ Crear mi póster gratis con ${totalCount} foto${totalCount > 1 ? 's' : ''} →`
      : '✨ Crear mi póster 3D gratis →';
  }
  const skipBtn = $('#quiz-skip-photos');
  if (skipBtn) skipBtn.hidden = totalCount > 0;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// =========================================================================
// GENERATION, POLLING & REVEAL
// =========================================================================

function setMilestones(activeIndex) {
  const items = $$('#gen-milestones li');
  items.forEach((li, idx) => {
    li.dataset.state = idx < activeIndex ? 'done' : idx === activeIndex ? 'active' : 'pending';
  });
}

function countFilledMemories(fields = {}) {
  return [fields.memory1, fields.memory2, fields.memory3].filter((m) => String(m || '').trim()).length;
}

function paintRevealCheckout() {
  const isPremium = selectedPlan === 'gift_120';
  for (const radio of $$('input[name="revealPlan"]')) {
    radio.checked = radio.value === selectedPlan;
  }
  const isFailedReturn = params.get('payment') === 'failed';
  const meta = PLAN_META[selectedPlan] || PLAN_META.gift_120;
  const priceNum = isPremium ? '500' : '300';
  $('#reveal-pay-btn').textContent = isFailedReturn
    ? `Reintentar con otra tarjeta · $${priceNum} MXN →`
    : meta.btn;

  const fields = activeGuestDraft?.fields || collectFields();
  const transferAmountEl = $('#reveal-transfer-amount');
  const transferWaBtn = $('#reveal-wa-pay-btn');
  const priceTxt = isPremium ? '$500 MXN (2 minutos)' : '$300 MXN (1 minuto)';
  if (transferAmountEl) transferAmountEl.textContent = priceTxt;
  if (transferWaBtn) {
    const recipient = String(fields?.recipient || '').trim();
    const draftId = activeGuestDraft?.id || '';
    const msg = [
      `Hola Alan! Quiero pagar por transferencia SPEI/OXXO mi película de ${priceTxt}`,
      recipient ? `para ${recipient}` : '',
      draftId ? `(borrador ${draftId.slice(0, 8)})` : '',
      '— aquí te mando mi comprobante 👇',
    ].filter(Boolean).join(' ');
    transferWaBtn.href = `https://wa.me/524571033015?text=${encodeURIComponent(msg)}`;
  }

  const needsM2 = isPremium && giftBriefMissing(fields, 'gift_120').includes('memory2');
  $('#reveal-memory2-box').hidden = !needsM2;
  if (needsM2 && !$('#reveal-memory2').value && fields.memory2) {
    $('#reveal-memory2').value = fields.memory2;
  }
}

function showReveal(preview, fields) {
  previewData = preview;
  if (preview?.posterUrl && activeGuestDraft?.id) {
    recordPosterGenerated(activeGuestDraft.id);
    lastReadyReveal = { preview, draft: activeGuestDraft };
  }
  const recipient = (fields?.recipient || form.elements.recipient.value || '').trim();
  const title = preview.movieTitle || `La película de ${recipient || 'su historia'}`;
  const tagline = preview.tagline || `Una película animada dedicada a ${recipient || 'alguien especial'}`;
  const opening = preview.openingBeat || `«Hay recuerdos que merecen su propia película${recipient ? `, ${recipient}` : ''}.»`;
  const synopsis = preview.synopsis || 'Un cortometraje animado 3D inspirado en sus recuerdos reales, con narración emotiva y música original.';

  $('#poster-title').textContent = title;
  $('#poster-tagline').textContent = tagline;
  $('#reveal-opening-beat').textContent = opening;
  $('#reveal-synopsis').textContent = synopsis;
  $('#reveal-mini-title').textContent = title;
  const editBtn = $('#reveal-edit-story');
  if (editBtn) {
    editBtn.hidden = remainingFreeRetries() <= 0;
  }
  const memCount = countFilledMemories(fields || collectFields());
  const memSummary = memCount >= 2 ? `${memCount} recuerdos guardados` : '1 recuerdo guardado';
  $('#reveal-mini-sub').textContent = recipient
    ? `Para ${recipient} · ${memSummary} · Entrega automática en minutos`
    : `${memSummary} · Entrega automática en minutos`;

  const posterCard = $('#poster-card');
  const posterImg = $('#poster-img');
  const miniThumb = $('#reveal-mini-thumb');
  const fallback = $('#poster-fallback');
  if (preview.posterUrl) {
    posterImg.src = preview.posterUrl;
    posterImg.hidden = false;
    miniThumb.src = preview.posterUrl;
    miniThumb.hidden = false;
    fallback.hidden = true;
    posterCard?.classList.add('movie-poster-card--clean');
  } else {
    posterImg.hidden = true;
    miniThumb.hidden = true;
    fallback.hidden = false;
    posterCard?.classList.remove('movie-poster-card--clean');
  }

  const isFailedReturn = params.get('payment') === 'failed';
  const rescueBanner = $('#reveal-failed-rescue');
  const checkoutCard = $('#reveal-checkout-card');
  const tWrap = $('#reveal-transfer-wrap');
  const tPanel = $('#reveal-transfer-panel');
  const tToggle = $('#reveal-transfer-toggle');
  if (isFailedReturn) {
    showError('#checkout-error', '');
    if (rescueBanner) rescueBanner.hidden = false;
    checkoutCard?.classList.add('is-failed-rescue');
    if (tPanel) tPanel.hidden = false;
    tWrap?.classList.add('is-open');
    tToggle?.setAttribute('aria-expanded', 'true');
  } else {
    showError('#checkout-error', '');
    if (rescueBanner) rescueBanner.hidden = true;
    checkoutCard?.classList.remove('is-failed-rescue');
  }

  paintRevealCheckout();
  goStep(8);
  if (isFailedReturn) {
    setTimeout(() => {
      $('#reveal-checkout-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  }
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
  if (Date.now() - startedAt > (res.timeoutMs || 95000)) {
    throw Error('La ilustración tardó más de lo normal. Inténtalo de nuevo.');
  }
  setMilestones(Date.now() - startedAt > 22000 ? 3 : 2);
  pollTimer = setTimeout(() => {
    pollPreviewUntilReady(draft, startedAt).catch((err) => handleGenerateError(err));
  }, 2500);
}

function handleGenerateError(err) {
  const isLimit = err?.code === 'GIFT_PREVIEW_LIMIT' || /límite diario/i.test(String(err?.message || ''));
  if (isLimit && lastReadyReveal?.preview) {
    activeGuestDraft = lastReadyReveal.draft;
    history.replaceState(null, '', `?draft=${lastReadyReveal.draft.id}`);
    showReveal(lastReadyReveal.preview, lastReadyReveal.draft.fields);
    busy = false;
    return;
  }
  showError('#gen-error', err?.message || 'No pudimos generar tu póster en este momento. Inténtalo de nuevo.');
  const retryBtn = $('#gen-retry-btn');
  if (retryBtn) retryBtn.hidden = isLimit;
  $('#gen-retry-wrap').hidden = false;
  busy = false;
}

async function runPreviewGeneration({ skipPhotos = false } = {}) {
  if (busy) return;
  showError('#step6-error', '');
  showError('#gen-error', '');
  $('#gen-retry-wrap').hidden = true;

  const chosenPhotos = skipPhotos ? [] : buildBackendPhotosList();
  const fields = collectFields();
  if (!fields.relationship) fields.relationship = 'other';
  if (!fields.occasion) fields.occasion = 'other';
  if (!String(fields.recipient || '').trim()) {
    goStep(5);
    showError('#step5-error', 'Escribe el nombre de la persona para quien es la película.');
    return;
  }
  if (!String(fields.memory1 || '').trim()) {
    fields.memory1 = 'Un recuerdo especial juntos lleno de sonrisas y cariño.';
  }
  if (!String(fields.message || '').trim()) {
    fields.message = 'Gracias por hacer cada día mi película favorita.';
  }

  const normalizedWa = normalizeWhatsappInput(fields.whatsapp);
  if (!normalizedWa) {
    goStep(6);
    showError('#step6-error', 'Escribe tu WhatsApp de 10 dígitos (ej. 55 1234 5678) para ver tu póster gratis.');
    $('#quiz-whatsapp-input')?.focus();
    return;
  }

  const draftFields = {
    ...fields,
    whatsapp: normalizedWa,
    package: String(fields.memory2 || '').trim() ? 'gift_120' : 'gift_60',
  };

  busy = true;
  goStep(7);
  setMilestones(0);

  let stepTimer1 = null;
  let stepTimer2 = null;
  try {
    await saveGiftPhotos(chosenPhotos, PHOTO_SCOPE).catch(() => {});
    const draft = await saveGuest(draftFields, chosenPhotos, () => {});
    activeGuestDraft = draft;
    history.replaceState(null, '', `?draft=${draft.id}`);

    setMilestones(1);
    stepTimer1 = setTimeout(() => setMilestones(2), 2200);
    stepTimer2 = setTimeout(() => setMilestones(3), 7500);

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

// =========================================================================
// EVENT WIRING
// =========================================================================

// Step 0 & Step 1 auto-advancing choice cards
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

// Step 2 custom memory 1
$('#moment1-custom-toggle').addEventListener('click', () => {
  const box = $('#moment1-custom-box');
  box.hidden = !box.hidden;
  if (!box.hidden) {
    $('#moment1-custom-input').value = form.elements.memory1.value || '';
    $('#moment1-custom-input').focus();
  }
});
$('#moment1-custom-continue').addEventListener('click', () => {
  showError('#step2-error', '');
  const val = String($('#moment1-custom-input').value || '').trim();
  if (!val) {
    showError('#step2-error', 'Escribe al menos 1 frase sobre ese recuerdo.');
    $('#moment1-custom-input').focus();
    return;
  }
  form.elements.memory1.value = val;
  goStep(3);
});

// Step 3 custom memory 2 + skip
$('#moment2-custom-toggle').addEventListener('click', () => {
  const box = $('#moment2-custom-box');
  box.hidden = !box.hidden;
  if (!box.hidden) {
    $('#moment2-custom-input').value = form.elements.memory2.value || '';
    $('#moment2-custom-input').focus();
  }
});
$('#moment2-custom-continue').addEventListener('click', () => {
  showError('#step3-error', '');
  const val = String($('#moment2-custom-input').value || '').trim();
  const m1 = String(form.elements.memory1.value || '').trim().toLowerCase();
  if (!val) {
    showError('#step3-error', 'Escribe otro momento o toca "Saltar este paso".');
    return;
  }
  if (val.toLowerCase() === m1) {
    showError('#step3-error', 'El segundo recuerdo debe ser distinto al primero.');
    return;
  }
  form.elements.memory2.value = val;
  goStep(4);
});
$('#moment2-skip').addEventListener('click', () => {
  form.elements.memory2.value = '';
  goStep(4);
});

// Step 4 custom dedication
$('#dedication-custom-toggle').addEventListener('click', () => {
  const box = $('#dedication-custom-box');
  box.hidden = !box.hidden;
  if (!box.hidden) {
    $('#dedication-custom-input').value = form.elements.message.value || '';
    $('#dedication-custom-input').focus();
  }
});
$('#dedication-custom-continue').addEventListener('click', () => {
  showError('#step4-error', '');
  const val = String($('#dedication-custom-input').value || '').trim();
  if (!val) {
    showError('#step4-error', 'Escribe tu dedicatoria final o elige una de las opciones arriba.');
    return;
  }
  form.elements.message.value = val;
  goStep(5);
});

// Step 5: Kids, Dogs & Cats toggle chips
function syncFamilyExtraChips() {
  const kidsOn = form.elements.includeKids?.value === 'yes';
  const dogsOn = form.elements.includePets?.value === 'yes';
  const catsOn = form.elements.includeCats?.value === 'yes';
  const anyExtra = kidsOn || dogsOn || catsOn;
  $('#chip-include-kids')?.setAttribute('aria-pressed', String(kidsOn));
  $('#chip-include-dogs')?.setAttribute('aria-pressed', String(dogsOn));
  $('#chip-include-cats')?.setAttribute('aria-pressed', String(catsOn));
  $('#chip-only-us')?.setAttribute('aria-pressed', String(!anyExtra));
  const wrap = $('#family-extras-wrap');
  if (wrap) wrap.hidden = !anyExtra;
  if (anyExtra) {
    selectedPlan = 'gift_120';
  }
}

$('#chip-include-kids')?.addEventListener('click', () => {
  form.elements.includeKids.value = form.elements.includeKids.value === 'yes' ? 'no' : 'yes';
  syncFamilyExtraChips();
  persistState();
});
$('#chip-include-dogs')?.addEventListener('click', () => {
  form.elements.includePets.value = form.elements.includePets.value === 'yes' ? 'no' : 'yes';
  syncFamilyExtraChips();
  persistState();
});
$('#chip-include-cats')?.addEventListener('click', () => {
  form.elements.includeCats.value = form.elements.includeCats.value === 'yes' ? 'no' : 'yes';
  syncFamilyExtraChips();
  persistState();
});
$('#chip-only-us')?.addEventListener('click', () => {
  form.elements.includeKids.value = 'no';
  form.elements.includePets.value = 'no';
  form.elements.includeCats.value = 'no';
  if (form.elements.familyExtras) form.elements.familyExtras.value = '';
  syncFamilyExtraChips();
  persistState();
});

// Step 5 names -> Step 6 photos
$('#step5-next').addEventListener('click', () => {
  showError('#step5-error', '');
  if (!String(form.elements.recipient.value || '').trim()) {
    showError('#step5-error', 'Escribe el nombre de la persona para quien es la película.');
    form.elements.recipient.focus();
    return;
  }
  persistState();
  goStep(6);
});

// Step 6: Face photo upload + drag/drop + compression
async function handleFaceFile(file) {
  if (!file) return;
  showError('#step6-error', '');
  try {
    const { file: outFile, info } = await compressImageFile(file);
    if (facePhoto?.url) URL.revokeObjectURL(facePhoto.url);
    facePhoto = { file: outFile, url: URL.createObjectURL(outFile), info };
    paintPhotosUI();
    await persistAllPhotos();
  } catch (err) {
    showError('#step6-error', err?.message || 'No pudimos cargar esa foto. Intenta con otra.');
  }
}

$('#quiz-face-input').addEventListener('change', (e) => {
  void handleFaceFile(e.target.files?.[0]);
  e.target.value = '';
});

const faceZone = $('#face-upload-zone');
faceZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  faceZone.classList.add('is-dragover');
});
faceZone.addEventListener('dragleave', () => faceZone.classList.remove('is-dragover'));
faceZone.addEventListener('drop', (e) => {
  e.preventDefault();
  faceZone.classList.remove('is-dragover');
  void handleFaceFile(e.dataTransfer?.files?.[0]);
});

// Step 6: Extra photos (kids, pets, family, memories — up to 9, total 10) + auto-compression
$('#quiz-memory-input').addEventListener('change', async (e) => {
  showError('#step6-error', '');
  const incoming = [...(e.target.files || [])];
  e.target.value = '';
  if (!incoming.length) return;
  const slotsLeft = MAX_EXTRA_PHOTOS - memoryPhotos.length;
  if (slotsLeft <= 0) {
    showError('#step6-error', `Puedes agregar hasta ${MAX_EXTRA_PHOTOS} fotos adicionales (${MAX_TOTAL_PHOTOS} en total).`);
    return;
  }
  for (const rawFile of incoming.slice(0, slotsLeft)) {
    try {
      const { file: outFile, info } = await compressImageFile(rawFile);
      memoryPhotos.push({
        file: outFile,
        url: URL.createObjectURL(outFile),
        info,
        tag: '',
        note: '',
      });
    } catch (err) {
      showError('#step6-error', err?.message || 'No pudimos leer una de las fotos.');
    }
  }
  paintPhotosUI();
  await persistAllPhotos();
});

// Submit quiz -> Generate free poster
form.addEventListener('submit', (e) => {
  e.preventDefault();
  void runPreviewGeneration({ skipPhotos: false });
});
$('#quiz-skip-photos').addEventListener('click', () => {
  void runPreviewGeneration({ skipPhotos: true });
});
$('#gen-retry-btn').addEventListener('click', () => {
  void runPreviewGeneration({ skipPhotos: !facePhoto && !memoryPhotos.length });
});
$('#gen-back-btn').addEventListener('click', () => {
  clearTimeout(pollTimer);
  busy = false;
  goStep(6);
});
$('#reveal-edit-story').addEventListener('click', () => {
  goStep(5);
});
$('#reveal-jump-cta')?.addEventListener('click', () => {
  const target = $('#reveal-checkout-section');
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// Transfer / OXXO WhatsApp drawer on Reveal screen
function trackTransferIntent(action) {
  const workingDraft = activeGuestDraft || storedGuest();
  if (!workingDraft?.id || !workingDraft?.token || workingDraft.token === 'local-preview') return;
  void guestRequest(`/api/gift-guest?draft=${workingDraft.id}&intent=1`, {
    token: workingDraft.token,
    method: 'POST',
    body: { action, plan: selectedPlan },
  }).catch(() => {});
}
const transferWrap = $('#reveal-transfer-wrap');
const transferToggle = $('#reveal-transfer-toggle');
const transferPanel = $('#reveal-transfer-panel');
transferToggle?.addEventListener('click', () => {
  const open = transferPanel.hidden;
  transferPanel.hidden = !open;
  transferWrap?.classList.toggle('is-open', open);
  transferToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) trackTransferIntent('open');
});
const copyClabeBtn = $('#reveal-copy-clabe');
copyClabeBtn?.addEventListener('click', async () => {
  const clabe = copyClabeBtn.dataset.copy || '012958015779191870';
  trackTransferIntent('copy_clabe');
  try {
    await navigator.clipboard.writeText(clabe);
  } catch {
    const tmp = document.createElement('textarea');
    tmp.value = clabe;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
  }
  copyClabeBtn.textContent = '¡Copiada! ✓';
  copyClabeBtn.classList.add('is-copied');
  setTimeout(() => {
    copyClabeBtn.textContent = 'Copiar CLABE';
    copyClabeBtn.classList.remove('is-copied');
  }, 2200);
});
$('#reveal-wa-pay-btn')?.addEventListener('click', () => {
  trackTransferIntent('wa_click');
});

// Plan switcher on Reveal screen
for (const radio of $$('input[name="revealPlan"]')) {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    selectedPlan = radio.value === 'gift_60' ? 'gift_60' : 'gift_120';
    showError('#checkout-error', '');
    persistState();
    paintRevealCheckout();
  });
}

// Integrated Checkout submit (Mercado Pago)
$('#reveal-checkout-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  showError('#checkout-error', '');
  const statusEl = $('#checkout-status');
  const payBtn = $('#reveal-pay-btn');

  const workingDraft = activeGuestDraft || storedGuest();
  if (!workingDraft?.id || !workingDraft?.token) {
    showError('#checkout-error', 'Vuelve a generar tu vista previa para continuar al pago.');
    return;
  }

  const email = String($('#reveal-email')?.value || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showError('#checkout-error', 'Revisa tu correo electrónico para que podamos enviarte la película.');
    $('#reveal-email')?.focus();
    return;
  }

  const extraMemory2 = String($('#reveal-memory2').value || '').trim();
  const nextFields = {
    ...(workingDraft.fields || collectFields()),
    ...(extraMemory2 ? { memory2: extraMemory2 } : {}),
    ...(email ? { buyerEmail: email } : {}),
  };

  const missing = giftBriefMissing(nextFields, selectedPlan);
  if (missing.includes('memory2')) {
    $('#reveal-memory2-box').hidden = false;
    showError('#checkout-error', 'Agrega un segundo recuerdo distinto para la película de 2 minutos, o elige la opción de 1 minuto ($300 MXN).');
    $('#reveal-memory2').focus();
    return;
  }

  busy = true;
  payBtn.disabled = true;
  $('#reveal-plan-options').disabled = true;
  statusEl.textContent = 'Abriendo Mercado Pago…';

  try {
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

// =========================================================================
// HYDRATE ON LOAD (preselected ?para=..., ?draft=... restore, or saved state)
// =========================================================================

async function hydrate() {
  try {
    const ev = giftEventData(selectedPlan);
    if (ev && typeof window.fbq === 'function') window.fbq('track', 'ViewContent', ev);
  } catch { /* ignore */ }

  const saved = readSaved();
  if (saved?.fields) {
    for (const [key, val] of Object.entries(saved.fields)) {
      const el = form.elements.namedItem(key);
      if (!el || el.type === 'file') continue;
      if (el instanceof RadioNodeList) {
        for (const r of el) r.checked = r.value === val;
      } else {
        el.value = val;
      }
    }
    if (saved.plan && ['gift_60', 'gift_120'].includes(saved.plan)) {
      selectedPlan = saved.plan;
    }
  }

  // URL preselect (?para=partner|mother|father|family|friend)
  const para = params.get('para');
  if (para && ['partner', 'mother', 'father', 'family', 'friend', 'other'].includes(para)) {
    form.elements.relationship.value = para;
  }
  syncChoiceCards();
  syncFamilyExtraChips();

  // Restore saved local photos into face + extra slots
  const storedPhotos = await loadGiftPhotos(PHOTO_SCOPE).catch(() => []);
  if (storedPhotos.length) {
    for (const sp of storedPhotos) {
      if (!sp?.file) continue;
      const objUrl = sp.url || URL.createObjectURL(sp.file);
      const lbl = String(sp.label || '');
      if (lbl.startsWith('Recuerdo real') || lbl.startsWith('Hijos / Familia') || lbl.startsWith('Perro') || lbl.startsWith('Gato') || lbl.startsWith('Mascota')) {
        if (memoryPhotos.length < MAX_EXTRA_PHOTOS) {
          const inferredTag = lbl.startsWith('Hijos / Familia') ? 'Hijos / Familia' : lbl.startsWith('Gato') ? 'Gato 🐱' : (lbl.startsWith('Perro') || lbl.startsWith('Mascota')) ? 'Perro 🐶' : '';
          memoryPhotos.push({ file: sp.file, url: objUrl, info: 'Foto guardada ✓', tag: inferredTag, note: '' });
        }
      } else if (!facePhoto) {
        facePhoto = { file: sp.file, url: objUrl, info: 'Foto guardada ✓' };
      } else if (memoryPhotos.length < MAX_EXTRA_PHOTOS) {
        memoryPhotos.push({ file: sp.file, url: objUrl, info: 'Foto guardada ✓', tag: '', note: '' });
      }
    }
    paintPhotosUI();
  }

  // If returning to ?draft=<id> (e.g. cancelled Mercado Pago or WhatsApp #resume=<token>), restore ready preview directly!
  const urlDraftId = params.get('draft');
  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
  const resumeToken = hashParams.get('resume') || '';
  let guest = storedGuest();
  if (urlDraftId && /^[a-f0-9]{64}$/i.test(resumeToken)) {
    guest = { id: urlDraftId, token: resumeToken.toLowerCase(), fields: {} };
    storeGuestSession(guest);
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
  if (urlDraftId && guest?.id === urlDraftId && guest?.token) {
    try {
      const preview = await guestRequest(`/api/gift-guest?draft=${guest.id}&preview=1`, { token: guest.token });
      activeGuestDraft = { ...guest, fields: preview.fields || guest.fields };
      if (preview.ready) {
        showReveal(preview, preview.fields || guest.fields);
        return;
      }
      if (preview.pending) {
        goStep(7);
        await pollPreviewUntilReady(activeGuestDraft);
        return;
      }
    } catch {
      /* Fall through to normal quiz start */
    }
  }

  // Localhost-only visual preview shortcut (?preview_reveal=1) so Alan can inspect Reveal + Checkout without filling the quiz
  if (params.get('preview_reveal') === '1' && ['127.0.0.1', 'localhost'].includes(location.hostname)) {
    activeGuestDraft = {
      id: 'demo1234-preview-local',
      token: 'local-preview',
      fields: {
        recipient: 'Alberto',
        additionalNames: 'Marisol',
        memory1: 'Nos conocimos hace seis años y cada momento juntos se volvió nuestra historia favorita.',
        memory2: 'Cuando viajé a verte por primera vez y nos abrazamos en el aeropuerto.',
      },
    };
    showReveal({
      ready: true,
      movieTitle: 'Alberto y Marisol: Mil Veces Tú',
      tagline: 'Una historia de amor que superó la distancia',
      openingBeat: '«Hace seis años, un mensaje cambió nuestras vidas para siempre.»',
      synopsis: 'Una película animada 3D estilo Pixar con sus recuerdos más especiales, narración emotiva y música original.',
      posterUrl: '/videos/regalos/pareja-ejemplo.webp',
    }, activeGuestDraft.fields);
    return;
  }

  if (para && !saved?.fields?.occasion) {
    goStep(1);
  } else {
    goStep(0);
  }

  void guestAvailable();
}

void hydrate();
