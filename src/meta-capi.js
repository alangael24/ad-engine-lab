/**
 * CreativeRush — Meta Conversions API (CAPI) server-side helper.
 * Pure Web Crypto + fetch (100% Cloudflare Pages / Workers compatible).
 */

const GRAPH_VERSION = 'v21.0';

export async function sha256Hex(value) {
  const clean = String(value ?? '').trim().toLowerCase();
  if (!clean) return null;
  const bytes = new TextEncoder().encode(clean);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function extractMetaCookies(request) {
  const raw = request?.headers?.get?.('cookie') || '';
  const map = Object.create(null);
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === '_fbp' || key === '_fbc') map[key] = decodeURIComponent(val);
  }
  return {
    fbp: map._fbp || '',
    fbc: map._fbc || '',
  };
}

export async function sendMetaPurchaseEvent(
  env,
  {
    eventId,
    email,
    phone = '',
    firstName = '',
    lastName = '',
    userId = null,
    valueMxn,
    planCode,
    planName = 'CreativeRush AI',
    fbp = '',
    fbc = '',
    clientIp = '',
    userAgent = '',
    eventSourceUrl = '',
    actionSource = 'website',
    eventTime = Math.floor(Date.now() / 1000),
    fetchImpl = fetch,
  } = {},
) {
  const pixelId = String(env?.META_PIXEL_ID || '2843277659378048').trim();
  const accessToken = String(env?.META_CAPI_ACCESS_TOKEN || env?.META_CAPI_TOKEN || '').trim();
  if (!pixelId || !accessToken || !eventId || !Number.isFinite(Number(valueMxn))) {
    return { sent: false, skipped: true };
  }

  const cleanPhone = String(phone || '').replace(/\D+/g, '');
  const normalizedPhone = cleanPhone.length === 10 ? `52${cleanPhone}` : cleanPhone;

  const [emHash, phHash, fnHash, lnHash, extHash, countryHash] = await Promise.all([
    sha256Hex(email),
    normalizedPhone.length >= 10 ? sha256Hex(normalizedPhone) : Promise.resolve(null),
    sha256Hex(firstName),
    sha256Hex(lastName),
    userId ? sha256Hex(userId) : Promise.resolve(null),
    sha256Hex('mx'),
  ]);

  const userData = {
    ...(emHash ? { em: [emHash] } : {}),
    ...(phHash ? { ph: [phHash] } : {}),
    ...(fnHash ? { fn: [fnHash] } : {}),
    ...(lnHash ? { ln: [lnHash] } : {}),
    ...(extHash ? { external_id: [extHash] } : {}),
    ...(countryHash ? { country: [countryHash] } : {}),
    ...(fbp ? { fbp } : {}),
    ...(fbc ? { fbc } : {}),
    ...(clientIp ? { client_ip_address: clientIp } : {}),
    ...(userAgent ? { client_user_agent: userAgent } : {}),
  };

  const payload = {
    data: [
      {
        event_name: 'Purchase',
        event_time: Number(eventTime) || Math.floor(Date.now() / 1000),
        event_id: String(eventId),
        action_source: actionSource || 'website',
        ...(eventSourceUrl ? { event_source_url: eventSourceUrl } : {}),
        user_data: userData,
        custom_data: {
          currency: 'MXN',
          value: Number(Number(valueMxn).toFixed(2)),
          content_type: 'product',
          content_ids: [String(planCode || 'creativerush')],
          content_name: String(planName || 'CreativeRush AI'),
          num_items: 1,
        },
      },
    ],
    ...(env?.META_TEST_EVENT_CODE ? { test_event_code: String(env.META_TEST_EVENT_CODE).trim() } : {}),
  };

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('meta_capi_purchase_error', res.status, body?.error?.message || '');
      return { sent: false, status: res.status };
    }
    return { sent: true, eventsReceived: body?.events_received || 1 };
  } catch (err) {
    console.error('meta_capi_purchase_failed', err?.message || err);
    return { sent: false, error: err?.message || 'network_error' };
  }
}
