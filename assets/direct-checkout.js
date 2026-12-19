const CLAIM_PREFIX = 'cr_mp_claim_';
const CLAIM_TTL_MS = 30 * 60 * 1000;
const ALLOWED_ORIGINS = new Set([
  'https://www.mercadopago.com.mx',
  'https://www.mercadopago.com',
  'https://sandbox.mercadopago.com.mx',
  'https://sandbox.mercadopago.com',
  'https://buy.stripe.com',
]);

export function saveClaimToken(orderId, token) {
  if (!orderId || !token) return;
  const payload = JSON.stringify({ token, exp: Date.now() + CLAIM_TTL_MS });
  try { sessionStorage.setItem(CLAIM_PREFIX + orderId, payload); } catch {}
  try { localStorage.setItem(CLAIM_PREFIX + orderId, payload); } catch {}
}

export function readClaimToken(orderId) {
  if (!orderId) return '';
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = store.getItem(CLAIM_PREFIX + orderId);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.token && Number(parsed.exp) > Date.now()) return String(parsed.token);
      store.removeItem(CLAIM_PREFIX + orderId);
    } catch {}
  }
  return '';
}

export function clearClaimToken(orderId) {
  if (!orderId) return;
  try { sessionStorage.removeItem(CLAIM_PREFIX + orderId); } catch {}
  try { localStorage.removeItem(CLAIM_PREFIX + orderId); } catch {}
}

export async function startDirectCheckout(planCode, { accessToken = '' } = {}) {
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
  };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;

  const response = await fetch('/api/checkout', {
    method: 'POST',
    headers,
    body: JSON.stringify({ plan: planCode }),
  });
  const payment = await response.json().catch(() => ({}));
  if (!response.ok || !payment?.url) {
    throw new Error(payment?.error || 'No pudimos abrir el pago seguro. Inténtalo de nuevo.');
  }

  const url = new URL(payment.url);
  if (!ALLOWED_ORIGINS.has(url.origin)) {
    throw new Error('No pudimos verificar la pasarela de pago seguro.');
  }

  if (payment.orderId && payment.claimToken) {
    saveClaimToken(payment.orderId, payment.claimToken);
  }

  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    try {
      window.fbq?.('track', 'InitiateCheckout', {
        content_name: payment.name,
        content_ids: [planCode],
        content_type: 'product',
        currency: payment.currency,
        value: payment.amount,
      });
    } catch {
      // Analytics must never block checkout.
    }
  }

  location.assign(url.href);
  return payment;
}
