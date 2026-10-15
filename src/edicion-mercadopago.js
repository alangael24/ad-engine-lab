// Mercado Pago Checkout Pro para /edicion/ (México). Igual que con Stripe, no depende de webhooks:
// el pago se confirma buscando en Mercado Pago el pago aprobado cuyo external_reference es el id del pedido.
const API = 'https://api.mercadopago.com';
// Marca en checkout_session_id que el pedido se mandó a Mercado Pago (Stripe usa cs_…).
export const MP_PREFIX = 'mp_pref_';

export const mercadoPagoEnabled = env => Boolean(env.MP_ACCESS_TOKEN);

async function mp(env, path, init = {}) {
  const r = await fetch(`${API}${path}`, { ...init,
    headers: { authorization: `Bearer ${env.MP_ACCESS_TOKEN}`, 'content-type': 'application/json', ...init.headers } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`mercadopago ${r.status}: ${body.message || body.error || ''}`), { status: r.status });
  return body;
}

export function preferenceBody(order, plan, appUrl) {
  const back = `${appUrl}/edicion/p/?o=${order.id}&mp=1`;
  return {
    items: [{ id: `edicion-${plan.code}`, title: `Edición ${plan.name} · CreativeRush AI`, description: plan.summary,
      quantity: 1, currency_id: 'MXN', unit_price: plan.price }],
    external_reference: order.id,
    metadata: { kind: 'edicion', order_id: order.id, plan: plan.code },
    back_urls: { success: back, pending: back, failure: `${appUrl}/edicion/?pago=cancelado` },
    auto_return: 'approved',
    statement_descriptor: 'CREATIVERUSH',
  };
}

export async function createPreference(env, order, plan, appUrl) {
  const p = await mp(env, '/checkout/preferences', { method: 'POST', headers: { 'x-idempotency-key': `edicion-mp-${order.id}` },
    body: JSON.stringify(preferenceBody(order, plan, appUrl)) });
  return { id: p.id, url: p.init_point };
}

export async function approvedPayment(env, orderId) {
  const q = new URLSearchParams({ external_reference: orderId, status: 'approved', sort: 'date_created', criteria: 'desc', limit: '5' });
  const r = await mp(env, `/v1/payments/search?${q}`);
  return (r.results || []).find(p => p.status === 'approved' && p.external_reference === orderId) || null;
}

export const paymentById = (env, id) => mp(env, `/v1/payments/${encodeURIComponent(id)}`);

// El pago aprobado con la forma que espera edicion_payment (la misma que una sesión de Stripe).
export const asSession = (payment, orderId) => ({
  id: `mp_${payment.id}`,
  amount_total: Math.round(Number(payment.transaction_amount) * 100),
  currency: String(payment.currency_id || '').toLowerCase(),
  customer_details: { email: payment.payer?.email || null },
  metadata: { kind: 'edicion', order_id: orderId },
});
