import { EDICION_PACKS, EDICION_PLANS } from './edicion-plans.js';
import { newToken, rememberOrder, savedOrders, orderLink } from './edicion-pedidos.js';

// /edicion/: un solo botón. Se paga primero y el material se entrega después en la página privada del pedido.
// ?prueba=<código>: pedido de prueba de $10 MXN (el servidor valida el código; sin él se cobra el precio normal).
const TEST_CODE = new URLSearchParams(location.search).get('prueba');
const PLAN = TEST_CODE ? { ...EDICION_PLANS.pro, name: 'Pro (prueba)' } : EDICION_PLANS.pro;
const priceOf = pack => (TEST_CODE ? 10 : pack.price);
let videos = 1, config = { enabled: false, mercadoPago: false };
const $ = sel => document.querySelector(sel);
const money = n => `$${n.toLocaleString('es-MX')} MXN`;
const setStatus = (text, kind = '') => { const el = $('[data-status]'); el.textContent = text; el.dataset.kind = kind; };
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderPlan(enabled = config.enabled, mercadoPago = config.mercadoPago) {
  const pack = EDICION_PACKS[videos], price = priceOf(pack);
  $('[data-plan-name]').textContent = `Edición ${PLAN.name}`;
  $('[data-plan-price]').textContent = money(price);
  $('[data-plan-features]').innerHTML = [...PLAN.features.slice(0, -1), `${PLAN.revisions} rondas de cambios por video`].map(f => `<li>${escapeHtml(f)}</li>`).join('');
  const single = EDICION_PACKS[1].price;
  $('[data-packs]').innerHTML = Object.values(EDICION_PACKS).map(p => {
    const save = p.videos * single - p.price;
    return `<button type="button" role="radio" aria-checked="${p.videos === videos}" data-videos="${p.videos}">
      <b>${p.videos === 1 ? '1 video' : `${p.videos} videos`}</b><span>${money(priceOf(p))}</span>
      <small>${p.videos === 1 ? 'Para probar' : `${money(Math.round(p.price / p.videos))} c/u${save > 0 ? ` · ahorras ${money(save)}` : ''}`}</small></button>`;
  }).join('');
  const button = $('[data-start]'), mp = $('[data-start-mp]');
  button.disabled = !enabled;
  button.textContent = enabled ? (mercadoPago ? `Pagar con tarjeta · ${money(price)}` : `Empezar · ${money(price)}`) : 'Muy pronto';
  mp.hidden = !(enabled && mercadoPago); mp.disabled = !(enabled && mercadoPago);
  mp.textContent = `Pagar con Mercado Pago · ${money(price)}`;
  if (TEST_CODE) { button.hidden = true; button.disabled = true; }                // la prueba es solo con Mercado Pago
  $('[data-start-note]').textContent = !enabled ? 'Todavía no tomamos pedidos. Vuelve pronto.'
    : `${mercadoPago ? 'Pago seguro con tarjeta (Stripe) o con Mercado Pago: saldo, tarjetas guardadas u OXXO.' : 'Pago seguro con Stripe.'} Después del pago subes ${videos > 1 ? 'cada video' : 'tu material'} desde tu celular${videos > 1 ? ', cuando quieras' : ''}.`;
}

function renderOrders() {
  const orders = savedOrders();
  $('[data-orders]').hidden = orders.length === 0;
  $('[data-order-list]').innerHTML = orders.filter(o => !o.packIndex || o.packIndex === 1).map(o => `<li><a href="${orderLink(o.id, o.token)}">${(o.videos ?? 1) > 1 ? `Paquete de ${o.videos} videos` : 'Pedido'} del ${
    new Date(o.createdAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}</a><span aria-hidden="true">→</span></li>`).join('');
}

async function start(provider = 'stripe') {
  const buttons = [$('[data-start]'), $('[data-start-mp]')];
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
renderPlan(false);
$('[data-packs]').addEventListener('click', e => { const b = e.target.closest('[data-videos]'); if (b) { videos = Number(b.dataset.videos); renderPlan(); } });
renderOrders();
$('[data-start]').addEventListener('click', () => start());
$('[data-start-mp]').addEventListener('click', () => start('mercadopago'));
try {
  const c = await (await fetch('/api/edicion?config=1', { headers: { accept: 'application/json' } })).json();
  config = { enabled: Boolean(c.enabled), mercadoPago: Boolean(c.mercadoPago) }; renderPlan();
} catch { setStatus('No pudimos conectar. Recarga la página.', 'error'); }
