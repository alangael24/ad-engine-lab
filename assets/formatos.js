const gridEl = document.getElementById('formatGrid');
const countEl = document.getElementById('countLabel');
const catPillsEl = document.getElementById('catPills');
const stagePillsEl = document.getElementById('stagePills');
const searchInput = document.getElementById('searchInput');

const state = {
  allFormats: [],
  categories: [],
  category: 'all',
  stage: 'ALL',
  search: '',
};

const STAGE_COPY = {
  TOF: 'TOF · Frío',
  MOF: 'MOF · Consideración',
  BOF: 'BOF · Cierre',
};

const EDITING_LABELS = {
  hormozi_bold: 'Hormozi Bold',
  tiktok_ugc_clean: 'TikTok UGC',
  split_comparison: 'Split Comparativa',
  direct_response_dr: 'Respuesta Directa',
  clinical_authority: 'Autoridad Clínica',
  editorial_minimal: 'Editorial Minimal',
  cinematic_story: 'Cine Story',
  dynamic_product_promo: 'Producto Dinámico',
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCategories() {
  const buttons = [
    `<button type="button" class="pill ${state.category === 'all' ? 'active' : ''}" data-cat="all">Todas (${state.allFormats.length})</button>`,
    ...state.categories.map(
      (c) =>
        `<button type="button" class="pill ${state.category === c.id ? 'active' : ''}" data-cat="${esc(c.id)}">${esc(c.label)} (${c.count})</button>`,
    ),
  ];
  catPillsEl.innerHTML = buttons.join('');
  catPillsEl.querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.category = btn.dataset.cat || 'all';
      renderCategories();
      renderGrid();
    });
  });
}

function filterFormats() {
  const q = state.search.trim().toLowerCase();
  return state.allFormats.filter((fmt) => {
    if (state.category !== 'all' && fmt.category !== state.category) return false;
    if (state.stage !== 'ALL' && fmt.funnelStage !== state.stage) return false;
    if (q) {
      const hay = [
        fmt.id,
        fmt.name,
        fmt.tagline,
        fmt.scriptFramework,
        fmt.targetCpaGoal,
        ...(fmt.bestFor || []),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderGrid() {
  const items = filterFormats();
  countEl.textContent = `Mostrando ${items.length} de ${state.allFormats.length} formatos ganadores`;

  if (!items.length) {
    gridEl.innerHTML = `<div class="empty">No encontramos formatos con ese filtro. Prueba limpiar la búsqueda o cambiar la etapa del embudo.</div>`;
    return;
  }

  gridEl.innerHTML = items
    .map((fmt) => {
      const stageKey = String(fmt.funnelStage || 'TOF').toUpperCase();
      const stageCls = stageKey.toLowerCase();
      const hookSample = (fmt.hookTemplates && fmt.hookTemplates[0]) || fmt.hookPattern;
      const beatsHtml = (fmt.beatBlueprint || [])
        .map(
          (b, idx) =>
            `<li><strong>${idx + 1}. ${esc(b.label)}</strong> (~${b.durationSec}s · ${b.showProduct ? 'Producto' : 'Historia'}): ${esc(b.goal)}</li>`,
        )
        .join('');
      const editLabel = EDITING_LABELS[fmt.recommendedEditingStyle] || fmt.recommendedEditingStyle;
      const useHref = `/estudio/nuevo.html?format=${encodeURIComponent(fmt.id)}`;

      return `
        <article class="card">
          <div>
            <div class="card-top">
              <div class="badges">
                <span class="badge ${esc(stageCls)}">${esc(STAGE_COPY[stageKey] || stageKey)}</span>
                <span class="badge">${esc(fmt.scriptFramework || 'Direct Response')}</span>
                <span class="badge">${Number(fmt.avgCutSeconds || 2.9).toFixed(1)}s/corte</span>
              </div>
            </div>
            <h2>${esc(fmt.name)}</h2>
            <p class="tagline">${esc(fmt.tagline)}</p>
            <div class="hook-box">
              <small>Ejemplo de Hook (0–3 s)</small>
              <p>“${esc(hookSample)}”</p>
            </div>
            <details class="blueprint">
              <summary>Ver estructura beat-por-beat (${(fmt.beatBlueprint || []).length} bloques)</summary>
              <ul class="beat-list">${beatsHtml}</ul>
            </details>
          </div>
          <div class="card-foot">
            <span class="specs">Edición: ${esc(editLabel)}</span>
            <a class="btn-primary" href="${useHref}">Usar formato →</a>
          </div>
        </article>
      `;
    })
    .join('');
}

stagePillsEl.querySelectorAll('.pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.stage = btn.dataset.stage || 'ALL';
    stagePillsEl.querySelectorAll('.pill').forEach((b) => b.classList.toggle('active', b === btn));
    renderGrid();
  });
});

searchInput.addEventListener('input', () => {
  state.search = searchInput.value || '';
  renderGrid();
});

async function init() {
  try {
    const res = await fetch('/api/formats');
    const data = await res.json();
    if (!data?.ok) throw new Error('FORMAT_LOAD_FAILED');
    state.allFormats = Array.isArray(data.formats) ? data.formats : [];
    state.categories = Array.isArray(data.categories) ? data.categories : [];
    renderCategories();
    renderGrid();
  } catch {
    countEl.textContent = 'No se pudo cargar la biblioteca.';
    gridEl.innerHTML = '<div class="empty">Error cargando los formatos. Recarga la página.</div>';
  }
}

init();
