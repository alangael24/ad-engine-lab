import { getSupabaseAdmin, json } from '../../../src/backend.js';
import { fulfillGuestMercadoPago } from '../../../src/gift-guest.js';
import {
  fetchPayment,
  grantMercadoPagoPurchase,
  mercadoPagoEnabled,
  verifyMercadoPagoSignature,
} from '../../../src/mercadopago.js';

function extractPaymentNotification(url, body) {
  const qs = url.searchParams;
  const topic = String(body?.type || body?.topic || qs.get('type') || qs.get('topic') || '').toLowerCase();
  const dataId = String(body?.data?.id || qs.get('data.id') || qs.get('id') || '').trim();
  return { topic, dataId };
}

export async function onRequestPost({ request, env, waitUntil }) {
  try {
    if (!mercadoPagoEnabled(env)) {
      return json({ received: false, error: 'MP_NOT_CONFIGURED' }, 503);
    }

    const url = new URL(request.url);
    const body = await request.json().catch(() => ({}));
    const { topic, dataId } = extractPaymentNotification(url, body);

    if (topic && topic !== 'payment') {
      return json({ received: true, ignored: true, topic });
    }
    if (!dataId || !/^\d{4,20}$/.test(dataId)) {
      return json({ received: true, ignored: true, reason: 'no_payment_id' });
    }

    const sig = await verifyMercadoPagoSignature(request, env, dataId);
    if (!sig.ok) {
      return json({ error: 'Firma de Mercado Pago inválida.' }, 401);
    }

    const payment = await fetchPayment(env, dataId);
    if (!payment || payment.status !== 'approved') {
      return json({ received: true, status: payment?.status || 'unknown', applied: false });
    }

    const supabase = getSupabaseAdmin(env);
    const isGiftPayment =
      payment?.metadata?.kind === 'gift' ||
      String(payment?.external_reference || '').startsWith('gift_');
    const result = isGiftPayment
      ? await fulfillGuestMercadoPago(supabase, env, payment, { waitUntil })
      : await grantMercadoPagoPurchase(supabase, env, payment, { waitUntil });
    return json({ received: true, ...result });
  } catch (error) {
    console.error('mp_webhook_failed', error?.message || error);
    return json({ error: 'Error procesando notificación de Mercado Pago.' }, 500);
  }
}

export function onRequestGet() {
  return json({ ok: true, gateway: 'mercadopago' });
}
