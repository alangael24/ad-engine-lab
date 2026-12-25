/**
 * CreativeRush — Primary Mercado Pago Checkout Pro gateway for SaaS plans (`/` + `/planes/`).
 * Pure fetch + Web Crypto (100% Cloudflare Pages / Workers compatible).
 */
import { isExistingUserError, normalizeEmail } from './backend.js';
import { sendMetaPurchaseEvent } from './meta-capi.js';
import { VIDEO_PACKAGES } from './video-packages.js';

const MP_API = 'https://api.mercadopago.com';
export const MP_ORDER_PREFIX = 'mp_ord_';
export const MP_ALLOWED_ORIGINS = Object.freeze([
  'https://www.mercadopago.com.mx',
  'https://www.mercadopago.com',
  'https://sandbox.mercadopago.com.mx',
  'https://sandbox.mercadopago.com',
]);

export function resolveMercadoPagoAccessToken(env) {
  // Strictly unified with /edicion/ (`src/edicion-mercadopago.js`): use MP_ACCESS_TOKEN only
  // so legacy MERCADO_PAGO_ACCESS_TOKEN (old/different account) can never hijack /planes/ checkout.
  return String(env?.MP_ACCESS_TOKEN || '').trim();
}

export function resolveMercadoPagoWebhookSecret(env) {
  // Strictly unified with MP_ACCESS_TOKEN's account so legacy MERCADO_PAGO_WEBHOOK_SECRET never rejects valid webhooks.
  return String(env?.MP_WEBHOOK_SECRET || '').trim();
}

export function mercadoPagoEnabled(env) {
  return Boolean(resolveMercadoPagoAccessToken(env));
}

export function isAllowedCheckoutOrigin(origin, { allowStripe = true } = {}) {
  if (MP_ALLOWED_ORIGINS.includes(origin)) return true;
  if (allowStripe && origin === 'https://buy.stripe.com') return true;
  return false;
}

async function mpFetch(env, path, { method = 'GET', body, idempotency, fetchImpl = fetch } = {}) {
  const token = resolveMercadoPagoAccessToken(env);
  if (!token) throw new Error('MP_NOT_CONFIGURED');
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/json',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (idempotency) headers['x-idempotency-key'] = String(idempotency);

  const res = await fetchImpl(`${MP_API}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.message || data?.error || `HTTP_${res.status}`;
    throw new Error(`MP_${res.status}:${detail}`);
  }
  return data;
}

export function generateClaimSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashClaimSecret(secret) {
  const clean = String(secret || '').trim();
  if (!clean) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clean));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyClaimSecret(secret, expectedHash) {
  const cleanSecret = String(secret || '').trim();
  const cleanExpected = String(expectedHash || '').trim().toLowerCase();
  if (!cleanSecret || !/^[a-f0-9]{64}$/.test(cleanExpected)) return false;
  const computed = await hashClaimSecret(cleanSecret);
  return timingSafeEqualHex(computed, cleanExpected);
}

export function maskEmail(email) {
  const clean = normalizeEmail(email);
  const at = clean.indexOf('@');
  if (at <= 0) return '';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function buildSaasPreferenceBody({
  orderId,
  plan,
  user = null,
  claimHash = '',
  appUrl,
  fbp = '',
  fbc = '',
  clientIp = '',
  userAgent = '',
  eventSourceUrl = '',
}) {
  const base = String(appUrl || 'https://creativerushai.com').replace(/\/$/, '');
  const email = user?.email ? normalizeEmail(user.email) : '';
  return {
    items: [
      {
        id: plan.code,
        title: plan.name,
        quantity: 1,
        currency_id: 'MXN',
        unit_price: Number(plan.amount),
      },
    ],
    external_reference: String(orderId),
    metadata: {
      kind: 'saas',
      order_id: String(orderId),
      plan: plan.code,
      user_id: String(user?.id || ''),
      user_email: email,
      ...(claimHash ? { claim_hash: String(claimHash) } : {}),
      ...(fbp ? { fbp: String(fbp).slice(0, 120) } : {}),
      ...(fbc ? { fbc: String(fbc).slice(0, 180) } : {}),
      ...(clientIp ? { client_ip: String(clientIp).slice(0, 64) } : {}),
      ...(userAgent ? { user_agent: String(userAgent).slice(0, 240) } : {}),
      ...(eventSourceUrl ? { event_source_url: String(eventSourceUrl).slice(0, 240) } : {}),
    },
    notification_url: `${base}/api/mercadopago/webhook?source_news=webhooks`,
    back_urls: {
      success: `${base}/gracias/?mp=1&order=${encodeURIComponent(orderId)}`,
      pending: `${base}/gracias/?mp=1&order=${encodeURIComponent(orderId)}&status=pending`,
      failure: `${base}/planes/?pago=cancelado&plan=${encodeURIComponent(plan.code)}`,
    },
    auto_return: 'approved',
    statement_descriptor: 'CREATIVERUSH',
  };
}

export async function createSaasPreference(env, opts, { fetchImpl = fetch } = {}) {
  const body = buildSaasPreferenceBody(opts);
  const pref = await mpFetch(env, '/checkout/preferences', {
    method: 'POST',
    body,
    idempotency: `saas-mp-${opts.orderId}`,
    fetchImpl,
  });
  const url = String(pref?.init_point || pref?.sandbox_init_point || '');
  if (!url) throw new Error('MP_MISSING_INIT_POINT');
  return { id: pref.id, url };
}

function normalizeMxPhone10(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length === 13 && digits.startsWith('521')) return digits.slice(3);
  if (digits.length === 12 && digits.startsWith('52')) return digits.slice(2);
  if (digits.length === 10) return digits;
  return '';
}

function splitPayerName(raw) {
  const clean = String(raw || '')
    .replace(/[^\p{L}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return {};
  const parts = clean.split(' ').filter(Boolean);
  if (parts.length === 1) return { name: parts[0].slice(0, 50) };
  return {
    name: parts[0].slice(0, 50),
    surname: parts.slice(1).join(' ').slice(0, 60),
  };
}

export function buildGiftPreferenceBody({
  checkoutId,
  draftId,
  draftToken = '',
  accessToken,
  plan,
  email = '',
  payerName = '',
  payerPhone = '',
  recipientName = '',
  appUrl,
  fbp = '',
  fbc = '',
  clientIp = '',
  userAgent = '',
  eventSourceUrl = '',
}) {
  const base = String(appUrl || 'https://creativerushai.com').replace(/\/$/, '');
  const cleanEmail = email ? normalizeEmail(email) : '';
  const cleanPhone10 = normalizeMxPhone10(payerPhone);
  const nameParts = splitPayerName(payerName);
  const cleanRecipient = String(recipientName || '').trim().slice(0, 40);
  const payer = {
    ...(cleanEmail ? { email: cleanEmail } : {}),
    ...nameParts,
    ...(cleanPhone10 ? { phone: { area_code: '52', number: cleanPhone10 } } : {}),
  };
  const durationLabel = plan.code === 'gift_120' ? '2 minutos' : '1 minuto';
  const itemDescription = cleanRecipient
    ? `Película animada personalizada 3D estilo cine (${durationLabel}) para ${cleanRecipient}. Entrega digital.`
    : `Película animada personalizada 3D estilo cine (${durationLabel}). Entrega digital.`;
  const portalUrl = `${base}/regalos/pedido/?mp_checkout=${encodeURIComponent(checkoutId)}#gift=${encodeURIComponent(accessToken)}`;
  const pendingUrl = `${base}/regalos/pedido/?mp_checkout=${encodeURIComponent(checkoutId)}&status=pending#gift=${encodeURIComponent(accessToken)}`;
  const cleanDraftToken = /^[a-f0-9]{64}$/i.test(String(draftToken || '').trim()) ? String(draftToken).trim().toLowerCase() : '';
  const failureUrl = `${base}/regalos/crear/?draft=${encodeURIComponent(draftId)}&payment=failed${cleanDraftToken ? `#resume=${encodeURIComponent(cleanDraftToken)}` : ''}`;
  return {
    items: [
      {
        id: plan.code,
        title: plan.name,
        description: itemDescription,
        category_id: 'services',
        picture_url: `${base}/videos/regalos/pareja-ejemplo.webp`,
        quantity: 1,
        currency_id: 'MXN',
        unit_price: Number(plan.amount),
      },
    ],
    ...(Object.keys(payer).length ? { payer } : {}),
    external_reference: `gift_${checkoutId}`,
    metadata: {
      kind: 'gift',
      checkout_id: String(checkoutId),
      draft_id: String(draftId),
      plan: plan.code,
      user_email: cleanEmail,
      ...(cleanPhone10 ? { payer_phone: cleanPhone10 } : {}),
      ...(fbp ? { fbp: String(fbp).slice(0, 120) } : {}),
      ...(fbc ? { fbc: String(fbc).slice(0, 180) } : {}),
      ...(clientIp ? { client_ip: String(clientIp).slice(0, 64) } : {}),
      ...(userAgent ? { user_agent: String(userAgent).slice(0, 240) } : {}),
      ...(eventSourceUrl ? { event_source_url: String(eventSourceUrl).slice(0, 240) } : {}),
    },
    notification_url: `${base}/api/mercadopago/webhook?source_news=webhooks`,
    back_urls: {
      success: portalUrl,
      pending: pendingUrl,
      failure: failureUrl,
    },
    auto_return: 'approved',
    statement_descriptor: 'CREATIVERUSH',
  };
}

export async function createGiftPreference(env, opts, { fetchImpl = fetch } = {}) {
  const body = buildGiftPreferenceBody(opts);
  const pref = await mpFetch(env, '/checkout/preferences', {
    method: 'POST',
    body,
    idempotency: `gift-mp-${opts.checkoutId}`,
    fetchImpl,
  });
  const url = String(pref?.init_point || pref?.sandbox_init_point || '');
  if (!url) throw new Error('MP_MISSING_INIT_POINT');
  return { id: pref.id, url };
}

export async function fetchPayment(env, paymentId, { fetchImpl = fetch } = {}) {
  const cleanId = String(paymentId || '').trim();
  if (!/^\d{4,20}$/.test(cleanId)) return null;
  return mpFetch(env, `/v1/payments/${encodeURIComponent(cleanId)}`, { fetchImpl });
}

export async function searchApprovedByOrder(env, orderId, { fetchImpl = fetch } = {}) {
  const cleanOrder = String(orderId || '').trim();
  if (!cleanOrder) return null;
  const q = new URLSearchParams({
    external_reference: cleanOrder,
    status: 'approved',
    sort: 'date_approved',
    criteria: 'desc',
    limit: '3',
  });
  const res = await mpFetch(env, `/v1/payments/search?${q.toString()}`, { fetchImpl });
  return (res?.results || []).find((p) => p?.status === 'approved') || null;
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verify Mercado Pago webhook HMAC-SHA256 `x-signature` header (`ts=...,v1=...`).
 * Official manifest: `id:${dataId};request-id:${xRequestId};ts:${ts};`
 */
export async function verifyMercadoPagoSignature(request, env, dataId) {
  const secret = resolveMercadoPagoWebhookSecret(env);
  if (!secret) return { ok: true, skipped: true };

  const xSig = String(request?.headers?.get?.('x-signature') || '').trim();
  const xReqId = String(request?.headers?.get?.('x-request-id') || '').trim();
  if (!xSig || !dataId) return { ok: false, reason: 'missing_signature' };

  let ts = '';
  let v1 = '';
  for (const part of xSig.split(',')) {
    const [k, ...rest] = part.split('=');
    const key = (k || '').trim();
    const val = rest.join('=').trim();
    if (key === 'ts') ts = val;
    if (key === 'v1') v1 = val;
  }
  if (!ts || !v1) return { ok: false, reason: 'malformed_signature' };

  const manifest = `id:${String(dataId).toLowerCase()};request-id:${xReqId};ts:${ts};`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(manifest));
  const expected = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { ok: timingSafeEqualHex(expected, v1.toLowerCase()), reason: 'hmac_checked' };
}

export async function ensureAccount(supabase, email, redirectTo) {
  const { error: createError } = await supabase.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (!createError || isExistingUserError(createError)) return;
  const { error: inviteError } = await supabase.auth.admin.inviteUserByEmail(email, { redirectTo });
  if (inviteError && !isExistingUserError(inviteError)) throw createError;
}

export async function mintAutoLoginLink(supabase, email) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || typeof supabase?.auth?.admin?.generateLink !== 'function') return null;
  try {
    const { data, error } = await supabase.auth.admin.generateLink({
      type: 'magiclink',
      email: cleanEmail,
    });
    if (error) return null;
    const tokenHash = String(data?.properties?.hashed_token || '').trim();
    if (!tokenHash) return null;
    return { email: cleanEmail, tokenHash };
  } catch {
    return null;
  }
}

export async function sendSaasReceiptEmail(env, { email, plan, orderId, appUrl, fetchImpl = fetch }) {
  const apiKey = String(env?.RESEND_API_KEY || '').trim();
  const rawFrom = String(env?.GIFT_EMAIL_FROM || '').trim();
  if (!apiKey || !rawFrom || !email) return;
  const from = rawFrom.includes('<') ? rawFrom.replace(/^[^<]+</, 'CreativeRush AI <') : `CreativeRush AI <${rawFrom}>`;
  const studioUrl = `${appUrl}/estudio/nuevo/`;
  const loginUrl = `${appUrl}/cuenta/?mode=login`;
  const mins = Math.round(Number(plan.videoSeconds || 0) / 60);
  try {
    await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': `saas-receipt-${orderId}`,
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: `Tu paquete ${plan.name} ya está activo en CreativeRush`,
        text: [
          `¡Gracias por tu compra! Confirmamos tu pago de $${plan.amount} MXN por ${plan.name} (${plan.videoSeconds} s / ~${mins} min de anuncios).`,
          '',
          `Tus créditos ya están acreditados en la cuenta: ${email}`,
          '',
          `Entra directo a crear tus anuncios aquí: ${studioUrl}`,
          `Si abres desde otro navegador o dispositivo, inicia sesión con ${email} en: ${loginUrl}`,
          '',
          '— Equipo CreativeRush',
        ].join('\n'),
      }),
    });
  } catch {
    // Receipt email is best-effort and must never fail payment fulfillment.
  }
}

export function validateApprovedSaasPayment(payment) {
  if (!payment || payment.status !== 'approved') {
    return { ok: false, reason: 'not_approved' };
  }
  const meta = payment.metadata || {};
  if (meta.kind && meta.kind !== 'saas') {
    return { ok: false, reason: 'non_saas_kind' };
  }
  const planCode = String(meta.plan || '').trim();
  const plan = Object.hasOwn(VIDEO_PACKAGES, planCode) ? VIDEO_PACKAGES[planCode] : null;
  if (!plan || !plan.videoSeconds) {
    return { ok: false, reason: 'unknown_plan' };
  }
  const currency = String(payment.currency_id || '').toLowerCase();
  const amountCentavos = Math.round(Number(payment.transaction_amount || 0) * 100);
  if (currency !== 'mxn' || amountCentavos !== plan.amount * 100) {
    throw new Error(`MP_AMOUNT_MISMATCH:${currency}:${amountCentavos}!=${plan.amount * 100}`);
  }
  const orderId = String(payment.external_reference || meta.order_id || payment.id || '').trim();
  if (!orderId) throw new Error('MP_MISSING_ORDER_ID');
  return { ok: true, meta, plan, currency, amountCentavos, orderId };
}

/**
 * Idempotently validate & grant a Mercado Pago approved SaaS payment in Supabase,
 * and fire Meta CAPI `Purchase` with matching `event_id = mp_ord_${orderId}` on first grant.
 */
export async function grantMercadoPagoPurchase(
  supabase,
  env,
  payment,
  { overrideEmail = '', waitUntil = null, fetchImpl = fetch } = {},
) {
  const validated = validateApprovedSaasPayment(payment);
  if (!validated.ok) {
    return { applied: false, ignored: true, reason: validated.reason };
  }

  const { meta, plan, amountCentavos, orderId } = validated;
  const email = normalizeEmail(overrideEmail || meta.user_email || payment.payer?.email);
  if (!email) throw new Error('MP_MISSING_EMAIL');

  const checkoutSessionId = `${MP_ORDER_PREFIX}${orderId}`;

  // If the customer already claimed this order to a different email on /gracias/,
  // a late Mercado Pago webhook with payer.email must treat it as already fulfilled.
  if (typeof supabase?.from === 'function') {
    const existing = await supabase
      .from('purchases')
      .select('plan_code,amount_total,email')
      .eq('checkout_session_id', checkoutSessionId)
      .maybeSingle();
    if (!existing?.error && existing?.data) {
      if (existing.data.plan_code !== plan.code || Number(existing.data.amount_total) !== amountCentavos) {
        throw new Error('IDEMPOTENCY_CONFLICT');
      }
      return {
        applied: false,
        alreadyGranted: true,
        orderId,
        checkoutSessionId,
        plan: plan.code,
        amountTotal: amountCentavos,
        videoSeconds: plan.videoSeconds,
      };
    }
  }

  const appUrl = String(env?.APP_URL || 'https://creativerushai.com').replace(/\/$/, '');
  await ensureAccount(supabase, email, `${appUrl}${plan.destination || '/estudio/nuevo/'}`);

  const { data, error } = await supabase.rpc('apply_video_seconds_purchase', {
    p_event_id: `mp_pay_${payment.id}`,
    p_checkout_session_id: checkoutSessionId,
    p_payment_link_id: `mp_${plan.code}`,
    p_email: email,
    p_stripe_customer_id: null,
    p_plan_code: plan.code,
    p_amount_total: amountCentavos,
    p_currency: 'mxn',
    p_payment_status: 'paid',
  });
  if (error) throw error;

  const applied = Boolean(data?.applied);
  if (applied) {
    const postGrantWork = Promise.allSettled([
      sendMetaPurchaseEvent(env, {
        eventId: checkoutSessionId,
        email,
        userId: meta.user_id || null,
        valueMxn: plan.amount,
        planCode: plan.code,
        planName: plan.name,
        fbp: meta.fbp || '',
        fbc: meta.fbc || '',
        clientIp: meta.client_ip || '',
        userAgent: meta.user_agent || '',
        eventSourceUrl: meta.event_source_url || `${appUrl}/planes/`,
        fetchImpl,
      }),
      sendSaasReceiptEmail(env, { email, plan, orderId, appUrl, fetchImpl }),
    ]);
    if (typeof waitUntil === 'function') waitUntil(postGrantWork);
    else await postGrantWork;
  }

  return {
    applied,
    orderId,
    checkoutSessionId,
    plan: plan.code,
    amountTotal: amountCentavos,
    videoSeconds: plan.videoSeconds,
  };
}
