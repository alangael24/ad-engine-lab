import { EDICION_PACKS, EDICION_PLANS } from './edicion-plans.js';
import { newToken, rememberOrder, savedOrders, orderLink } from './edicion-pedidos.js';

// /edicion/: una tarjeta por paquete (1 o 3 videos), cada una con su botón. Se paga primero y el material se entrega después
// en la página privada del pedido.
// ?prueba=<código>: pedido de prueba de $10 MXN (el servidor valida el código; sin él se cobra el precio normal).
const TEST_CODE = new URLSearchParams(location.search).get('prueba');
const PLAN = TEST_CODE ? { ...EDICION_PLANS.pro, name: 'Pro (prueba)' } : EDICION_PLANS.pro;
const priceOf = pack => (TEST_CODE ? 10 : pack.price);
let config = { enabled: false, mercadoPago: false, stripe: true };
const $ = sel => document.querySelector(sel);
const money = n => `$${n.toLocaleString('es-MX')} MXN`;
const setStatus = (text, kind = '') => { const el = $('[data-status]'); el.textContent = text; el.dataset.kind = kind; };

const corto = n => `$${n.toLocaleString('es-MX')}`;
const mpOnly = () => Boolean(TEST_CODE) || (config.mercadoPago && !config.stripe);   // México: solo Mercado Pago

function renderPlan() {
  const { enabled } = config;
  for (const b of document.querySelectorAll('[data-start-videos]')) {
    const n = Number(b.dataset.startVideos), price = priceOf(EDICION_PACKS[n]);
    b.disabled = !enabled;
    b.textContent = !enabled ? 'Muy pronto' : `${n === 1 ? 'Editar mi video' : `Editar ${n} videos`} · ${corto(price)} →`;
    const precio = document.querySelector(`[data-precio="${n}"]`);
    if (precio) precio.firstChild.textContent = `${corto(price)} `;
  }
  if (TEST_CODE) document.querySelectorAll('[data-promo]').forEach(p => { p.hidden = true; });
  const desde = money(priceOf(EDICION_PACKS[1]));
  $('[data-desde]').textContent = desde; $('[data-desde-fin]').textContent = desde;
  if (!enabled) setStatus('Todavía no tomamos pedidos. Vuelve pronto.');
  else if (!mpOnly()) $('[data-pay-note]').firstChild.textContent = config.mercadoPago
    ? 'Pago seguro con tarjeta (Stripe) o con Mercado Pago: saldo, tarjetas guardadas u OXXO.' : 'Pago seguro con tarjeta (Stripe).';
}

// Solo pedidos pagados (los intentos de pago que no se completaron se quedan ocultos y se reutilizan al reintentar).
function renderOrders() {
  const orders = savedOrders().filter(o => !o.pending && (!o.packIndex || o.packIndex === 1));
  $('[data-orders]').hidden = orders.length === 0; $('[data-nav-orders]').hidden = orders.length === 0;
  $('[data-order-list]').innerHTML = orders.map(o => `<li><a class="ed-order-row" href="${orderLink(o.id, o.token)}">
    <span>${(o.videos ?? 1) > 1 ? `Paquete de ${o.videos} videos` : 'Pedido'}</span>
    <small>${new Date(o.createdAt).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small>
    <span aria-hidden="true">→</span></a></li>`).join('');
}

// Un intento que quedó "pendiente" pudo pagarse después (OXXO, o volvió por otro lado): se consulta y, si ya está pagado, aparece.
async function checkPending() {
  for (const o of savedOrders().filter(x => x.pending && !x.discarded).slice(0, 5)) {
    try {
      const r = await fetch(`/api/edicion?o=${o.id}`, { headers: { 'x-edicion-token': o.token, accept: 'application/json' } });
      if (!r.ok) continue;
      const { order } = await r.json();
      if (order && order.status !== 'awaiting_payment') { rememberOrder({ ...o, pending: false }); renderOrders(); }
    } catch { /* sin conexión: se revisa la próxima vez */ }
  }
}

// Meta: qué página de edición es (portada general, creadoras o negocios).
const PAGINA = /\/edicion\/crecer/.test(location.pathname) ? 'crecer' : /\/edicion\/negocio/.test(location.pathname) ? 'negocio' : 'general';
if (!TEST_CODE) window.fbq?.('track', 'ViewContent', { content_name: `Edición ${PAGINA}`, content_category: 'edicion',
  content_ids: Object.keys(EDICION_PACKS).map(n => `edicion_${n}`), content_type: 'product', currency: 'MXN', value: EDICION_PACKS[1].price });

async function start(videos) {
  if (!TEST_CODE) window.fbq?.('track', 'InitiateCheckout', { content_name: `Edición ${videos} video${videos > 1 ? 's' : ''}`, content_category: 'edicion',
    content_ids: [`edicion_${videos}`], content_type: 'product', num_items: videos, currency: 'MXN', value: EDICION_PACKS[videos].price });
  const provider = mpOnly() || config.mercadoPago ? 'mercadopago' : 'stripe';
  const buttons = [...document.querySelectorAll('[data-start-videos]')];
  buttons.forEach(b => { b.disabled = true; }); setStatus('Abriendo el pago seguro…');
  // La llave del pedido se crea aquí y nunca sale del enlace privado; el mismo id evita cobros duplicados al reintentar.
  const pending = TEST_CODE ? null : savedOrders().find(o => o.pending && (o.videos ?? 1) === videos);   // la prueba siempre es un pedido nuevo
  const order = pending || { id: crypto.randomUUID(), token: newToken(), createdAt: new Date().toISOString(), pending: true, videos };
  rememberOrder(order);
  try {
    const response = await fetch('/api/edicion', { method: 'POST', headers: { 'content-type': 'application/json', 'x-edicion-token': order.token },
      body: JSON.stringify({ action: 'start', orderId: order.id, plan: PLAN.code, ...(provider === 'mercadopago' ? { provider } : {}), ...(TEST_CODE ? { testCode: TEST_CODE } : {}), videos }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(payload.error || 'No pudimos abrir el pago.'), { code: payload.code });
    if (payload.checkoutUrl) { location.href = payload.checkoutUrl; return; }
    location.href = orderLink(order.id, order.token); // ya estaba pagado
  } catch (error) {
    if (error.code === 'IDEMPOTENCY_CONFLICT') rememberOrder({ ...order, pending: false, discarded: true });
    setStatus(error.message, 'error'); buttons.forEach(b => { b.disabled = false; });
  }
}

const pago = new URLSearchParams(location.search).get('pago');
if (TEST_CODE) { const b = $('[data-banner]'); b.textContent = 'Modo prueba (solo Mercado Pago): se cobran $10 MXN reales y el pedido pasa por todo el proceso.'; b.dataset.kind = 'warn'; b.hidden = false; }
if (pago === 'cancelado') { const b = $('[data-banner]'); b.textContent = 'El pago se canceló. Puedes intentarlo de nuevo cuando quieras.'; b.dataset.kind = 'warn'; b.hidden = false; }
renderPlan();
renderOrders();
checkPending();
document.querySelectorAll('[data-start-videos]').forEach(b => b.addEventListener('click', () => start(Number(b.dataset.startVideos))));
try {
  const c = await (await fetch('/api/edicion?config=1', { headers: { accept: 'application/json' } })).json();
  config = { enabled: Boolean(c.enabled), mercadoPago: Boolean(c.mercadoPago), stripe: c.stripe !== false }; setStatus(''); renderPlan();
} catch { setStatus('No pudimos conectar. Recarga la página.', 'error'); }

// Galería: los estilos que todavía no tienen video se quedan ocultos.
for (const li of document.querySelectorAll('[data-estilo]')) {
  fetch(`/edicion/media/estilo-${li.dataset.estilo}.mp4`, { method: 'HEAD' }).then(r => { if (r.ok) li.hidden = false; }).catch(() => {});
}

// Oferta relámpago (igual que regalos): cuenta hasta la fecha de data-countdown-end y la franja se oculta al llegar a cero.
const tira = document.querySelector('.gift-timer-strip');
const countdownEnd = Date.parse(tira?.dataset.countdownEnd || '');
const reloj = tira?.querySelector('[role="timer"]');
if (reloj && Number.isFinite(countdownEnd)) {
  let intervalo;
  const actualizar = () => {
    const quedan = Math.max(0, Math.ceil((countdownEnd - Date.now()) / 1000));
    if (!quedan) { tira.hidden = true; clearInterval(intervalo); return false; }
    const h = Math.floor(quedan / 3600), m = Math.floor(quedan / 60) % 60, seg = quedan % 60;
    reloj.textContent = [h, m, seg].map(v => String(v).padStart(2, '0')).join(':');
    reloj.setAttribute('aria-label', `${h} horas, ${m} minutos y ${seg} segundos restantes`);
    tira.hidden = false; return true;
  };
  if (actualizar()) intervalo = setInterval(actualizar, 1000);
}
