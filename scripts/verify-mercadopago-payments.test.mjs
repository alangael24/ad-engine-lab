import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MP_ORDER_PREFIX,
  buildSaasPreferenceBody,
  generateClaimSecret,
  grantMercadoPagoPurchase,
  hashClaimSecret,
  isAllowedCheckoutOrigin,
  maskEmail,
  mercadoPagoEnabled,
  mintAutoLoginLink,
  verifyClaimSecret,
  verifyMercadoPagoSignature,
} from '../src/mercadopago.js';
import { extractMetaCookies, sendMetaPurchaseEvent, sha256Hex } from '../src/meta-capi.js';
import { VIDEO_PACKAGES } from '../src/video-packages.js';

async function signMpHeader(secret, { dataId, requestId, ts }) {
  const manifest = `id:${String(dataId).toLowerCase()};request-id:${requestId};ts:${ts};`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(manifest));
  const v1 = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `ts=${ts},v1=${v1}`;
}

test('mercadoPagoEnabled & isAllowedCheckoutOrigin enforce strict allowlist', () => {
  assert.equal(mercadoPagoEnabled({}), false);
  assert.equal(mercadoPagoEnabled({ MP_ACCESS_TOKEN: '   ' }), false);
  assert.equal(mercadoPagoEnabled({ MP_ACCESS_TOKEN: 'APP_USR-123' }), true);
  assert.equal(mercadoPagoEnabled({ MERCADO_PAGO_ACCESS_TOKEN: 'APP_USR-456' }), false);

  assert.equal(isAllowedCheckoutOrigin('https://www.mercadopago.com.mx'), true);
  assert.equal(isAllowedCheckoutOrigin('https://sandbox.mercadopago.com.mx'), true);
  assert.equal(isAllowedCheckoutOrigin('https://buy.stripe.com'), true);
  assert.equal(isAllowedCheckoutOrigin('https://buy.stripe.com', { allowStripe: false }), false);
  assert.equal(isAllowedCheckoutOrigin('https://evil-mercadopago.com.mx'), false);
});

test('buildSaasPreferenceBody sets MXN amount, metadata, back_urls, and webhook URL', () => {
  const plan = VIDEO_PACKAGES.pack3_599;
  const body = buildSaasPreferenceBody({
    orderId: 'ord-1234-abcd',
    plan,
    user: { id: 'usr-99', email: '  Alan@Example.MX ' },
    appUrl: 'https://creativerushai.com/',
    fbp: 'fb.1.1700000000.12345',
    fbc: 'fb.1.1700000000.AbCdEf',
    clientIp: '189.10.20.30',
    userAgent: 'Mozilla/5.0 Test',
    eventSourceUrl: 'https://creativerushai.com/planes/',
  });

  assert.equal(body.items[0].id, 'pack3_599');
  assert.equal(body.items[0].currency_id, 'MXN');
  assert.equal(body.items[0].unit_price, 599);
  assert.equal(body.payer, undefined);
  assert.equal(body.external_reference, 'ord-1234-abcd');
  assert.equal(body.metadata.kind, 'saas');
  assert.equal(body.metadata.plan, 'pack3_599');
  assert.equal(body.metadata.user_email, 'alan@example.mx');
  assert.equal(body.metadata.fbp, 'fb.1.1700000000.12345');
  assert.equal(body.metadata.fbc, 'fb.1.1700000000.AbCdEf');
  assert.equal(body.notification_url, 'https://creativerushai.com/api/mercadopago/webhook?source_news=webhooks');
  assert.equal(body.back_urls.success, 'https://creativerushai.com/gracias/?mp=1&order=ord-1234-abcd');
  assert.equal(body.back_urls.pending, 'https://creativerushai.com/gracias/?mp=1&order=ord-1234-abcd&status=pending');
  assert.equal(body.auto_return, 'approved');
});

test('verifyMercadoPagoSignature accepts valid HMAC-SHA256 and rejects tampered headers', async () => {
  const secret = 'mp_whsec_test_creativerush_2026';
  const reqId = 'req-abc-999';
  const ts = '1797000000';
  const dataId = '13123456789';
  const validHeader = await signMpHeader(secret, { dataId, requestId: reqId, ts });

  const goodReq = new Request('https://creativerushai.com/api/mercadopago/webhook', {
    method: 'POST',
    headers: { 'x-signature': validHeader, 'x-request-id': reqId },
  });
  const goodRes = await verifyMercadoPagoSignature(goodReq, { MP_WEBHOOK_SECRET: secret }, dataId);
  assert.equal(goodRes.ok, true);

  const badReq = new Request('https://creativerushai.com/api/mercadopago/webhook', {
    method: 'POST',
    headers: { 'x-signature': `ts=${ts},v1=${'0'.repeat(64)}`, 'x-request-id': reqId },
  });
  const badRes = await verifyMercadoPagoSignature(badReq, { MP_WEBHOOK_SECRET: secret }, dataId);
  assert.equal(badRes.ok, false);

  const missingReq = new Request('https://creativerushai.com/api/mercadopago/webhook', { method: 'POST' });
  const missingRes = await verifyMercadoPagoSignature(missingReq, { MP_WEBHOOK_SECRET: secret }, dataId);
  assert.equal(missingRes.ok, false);
});

test('grantMercadoPagoPurchase grants credits idempotently, validates amount, and sends deduplicated Meta CAPI Purchase', async () => {
  let rpcCalls = [];
  let capiCalls = [];
  let appliedState = true;

  const mockSupabase = {
    auth: {
      admin: {
        inviteUserByEmail: async () => ({ error: null }),
        createUser: async () => ({ error: null }),
      },
    },
    rpc: async (fn, params) => {
      rpcCalls.push({ fn, params });
      const wasApplied = appliedState;
      appliedState = false; // 2nd call simulates idempotent duplicate
      return { data: { applied: wasApplied }, error: null };
    },
  };

  const mockFetch = async (url, init) => {
    capiCalls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
  };

  const env = {
    APP_URL: 'https://creativerushai.com',
    META_PIXEL_ID: '2843277659378048',
    META_CAPI_ACCESS_TOKEN: 'EAAG_test_token',
  };

  const approvedPayment = {
    id: 987654321,
    status: 'approved',
    currency_id: 'MXN',
    transaction_amount: 599,
    external_reference: 'order-uuid-001',
    payer: { email: 'payer@correo.mx' },
    metadata: {
      kind: 'saas',
      order_id: 'order-uuid-001',
      plan: 'pack3_599',
      user_id: 'uid-42',
      user_email: 'cliente@correo.mx',
      fbp: 'fb.1.1700.999',
      fbc: 'fb.1.1700.xyz',
    },
  };

  const first = await grantMercadoPagoPurchase(mockSupabase, env, approvedPayment, { fetchImpl: mockFetch });
  assert.equal(first.applied, true);
  assert.equal(first.checkoutSessionId, `${MP_ORDER_PREFIX}order-uuid-001`);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'apply_video_seconds_purchase');
  assert.equal(rpcCalls[0].params.p_checkout_session_id, 'mp_ord_order-uuid-001');
  assert.equal(rpcCalls[0].params.p_amount_total, 59900);
  assert.equal(rpcCalls[0].params.p_email, 'cliente@correo.mx');

  assert.equal(capiCalls.length, 1);
  const capiEvent = capiCalls[0].body.data[0];
  assert.equal(capiEvent.event_name, 'Purchase');
  assert.equal(capiEvent.event_id, 'mp_ord_order-uuid-001');
  assert.equal(capiEvent.custom_data.value, 599);
  assert.equal(capiEvent.custom_data.currency, 'MXN');
  assert.equal(capiEvent.user_data.em[0], await sha256Hex('cliente@correo.mx'));
  assert.equal(capiEvent.user_data.fbp, 'fb.1.1700.999');

  // Second call (duplicate webhook/reconcile) must NOT fire Meta CAPI twice
  const second = await grantMercadoPagoPurchase(mockSupabase, env, approvedPayment, { fetchImpl: mockFetch });
  assert.equal(second.applied, false);
  assert.equal(capiCalls.length, 1);

  // Tampered amount must reject
  await assert.rejects(
    () =>
      grantMercadoPagoPurchase(
        mockSupabase,
        env,
        { ...approvedPayment, transaction_amount: 10 },
        { fetchImpl: mockFetch },
      ),
    /MP_AMOUNT_MISMATCH/,
  );

  // Pending payment must be ignored cleanly
  const pending = await grantMercadoPagoPurchase(
    mockSupabase,
    env,
    { ...approvedPayment, status: 'pending' },
    { fetchImpl: mockFetch },
  );
  assert.equal(pending.ignored, true);
  assert.equal(pending.reason, 'not_approved');
});

test('extractMetaCookies parses _fbp and _fbc cleanly and sendMetaPurchaseEvent skips without token', async () => {
  const req = new Request('https://creativerushai.com/api/checkout', {
    headers: { cookie: 'other=1; _fbp=fb.1.111.222; _fbc=fb.1.111.abc%3D1' },
  });
  assert.deepEqual(extractMetaCookies(req), {
    fbp: 'fb.1.111.222',
    fbc: 'fb.1.111.abc=1',
  });

  const skipped = await sendMetaPurchaseEvent({}, { eventId: 'e1', valueMxn: 299 });
  assert.equal(skipped.sent, false);
  assert.equal(skipped.skipped, true);
});

test('Active 3-tier Mercado Pago ladder (2x$200, 6x$549, 15x$1,000) maps exact seconds, amounts, and 3 free voice clones', () => {
  const expected = {
    pack2_200: { amount: 200, seconds: 120, voices: 3 },
    pack6_549: { amount: 549, seconds: 360, voices: 3 },
    bundle15_1000: { amount: 1000, seconds: 900, voices: 3 },
    bundle14_1000: { amount: 1000, seconds: 900, voices: 3 },
  };
  for (const [code, exp] of Object.entries(expected)) {
    const plan = VIDEO_PACKAGES[code];
    assert.ok(plan, `missing ${code}`);
    assert.equal(plan.amount, exp.amount);
    assert.equal(plan.videoSeconds, exp.seconds);
    assert.equal(plan.voiceClonesIncluded, exp.voices);
    assert.equal(plan.billing, 'one_time');
    const pref = buildSaasPreferenceBody({
      orderId: `ord-${code}`,
      plan,
      user: { id: 'u1', email: 'test@mx.com' },
      appUrl: 'https://creativerushai.com',
    });
    assert.equal(pref.items[0].unit_price, exp.amount);
    assert.equal(pref.items[0].currency_id, 'MXN');
    assert.equal(pref.metadata.plan, code);
  }
});

test('0-field guest checkout builds preference without user, verifies claim secrets, grants via payer.email, and mints auto-login token', async () => {
  const claimSecret = generateClaimSecret();
  assert.match(claimSecret, /^[a-f0-9]{64}$/);
  const claimHash = await hashClaimSecret(claimSecret);
  assert.match(claimHash, /^[a-f0-9]{64}$/);
  assert.equal(await verifyClaimSecret(claimSecret, claimHash), true);
  assert.equal(await verifyClaimSecret('wrong-secret', claimHash), false);
  assert.equal(await verifyClaimSecret(claimSecret, 'not-a-hash'), false);
  assert.equal(maskEmail('comprador@tienda.mx'), 'co***@tienda.mx');

  const body = buildSaasPreferenceBody({
    orderId: 'guest-ord-001',
    plan: VIDEO_PACKAGES.pack2_200,
    user: null,
    claimHash,
    appUrl: 'https://creativerushai.com',
  });
  assert.equal(body.metadata.user_id, '');
  assert.equal(body.metadata.user_email, '');
  assert.equal(body.metadata.claim_hash, claimHash);
  assert.equal(body.payer, undefined);

  let createdUsers = [];
  let rpcEmails = [];
  let resendCalls = [];
  const mockSupabase = {
    auth: {
      admin: {
        createUser: async (opts) => {
          createdUsers.push(opts);
          return { error: null };
        },
        inviteUserByEmail: async () => ({ error: null }),
        generateLink: async ({ type, email }) => ({
          data: { properties: { hashed_token: `tok_${type}_${email}` } },
          error: null,
        }),
      },
    },
    rpc: async (_fn, params) => {
      rpcEmails.push(params.p_email);
      return { data: { applied: rpcEmails.length === 1 }, error: null };
    },
  };
  const mockFetch = async (url, init) => {
    if (String(url).includes('api.resend.com')) {
      resendCalls.push(JSON.parse(init.body));
    }
    return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
  };

  const guestPayment = {
    id: 555666777,
    status: 'approved',
    currency_id: 'MXN',
    transaction_amount: 200,
    external_reference: 'guest-ord-001',
    payer: { email: 'NuevoComprador@Gmail.COM' },
    metadata: {
      kind: 'saas',
      order_id: 'guest-ord-001',
      plan: 'pack2_200',
      user_id: '',
      user_email: '',
      claim_hash: claimHash,
    },
  };

  const grant = await grantMercadoPagoPurchase(
    mockSupabase,
    {
      APP_URL: 'https://creativerushai.com',
      RESEND_API_KEY: 're_test_key',
      GIFT_EMAIL_FROM: 'CreativeRush Regalos <pedidos@correo.creativerushai.com>',
    },
    guestPayment,
    { fetchImpl: mockFetch },
  );
  assert.equal(grant.applied, true);
  assert.equal(createdUsers.length, 1);
  assert.equal(createdUsers[0].email, 'nuevocomprador@gmail.com');
  assert.equal(createdUsers[0].email_confirm, true);
  assert.equal(rpcEmails[0], 'nuevocomprador@gmail.com');
  assert.equal(resendCalls.length, 1);
  assert.equal(resendCalls[0].to[0], 'nuevocomprador@gmail.com');
  assert.match(resendCalls[0].from, /^CreativeRush AI </);

  const link = await mintAutoLoginLink(mockSupabase, 'NuevoComprador@Gmail.COM');
  assert.deepEqual(link, {
    email: 'nuevocomprador@gmail.com',
    tokenHash: 'tok_magiclink_nuevocomprador@gmail.com',
  });
});

test('Post-payment overrideEmail grants to chosen account and late webhook with payer.email is idempotent', async () => {
  const stored = new Map();
  let rpcCount = 0;
  const mockSupabase = {
    auth: {
      admin: {
        createUser: async () => ({ error: null }),
        inviteUserByEmail: async () => ({ error: null }),
      },
    },
    from: (table) => ({
      select: () => ({
        eq: (_col, val) => ({
          maybeSingle: async () => {
            if (table === 'purchases' && stored.has(val)) return { data: stored.get(val), error: null };
            return { data: null, error: null };
          },
        }),
      }),
    }),
    rpc: async (_fn, params) => {
      rpcCount += 1;
      stored.set(params.p_checkout_session_id, {
        plan_code: params.p_plan_code,
        amount_total: params.p_amount_total,
        email: params.p_email,
      });
      return { data: { applied: true }, error: null };
    },
  };

  const payment = {
    id: 888999000,
    status: 'approved',
    currency_id: 'MXN',
    transaction_amount: 549,
    external_reference: 'claim-override-001',
    payer: { email: 'viejo@hotmail.com' },
    metadata: {
      kind: 'saas',
      order_id: 'claim-override-001',
      plan: 'pack6_549',
      user_id: '',
      user_email: '',
    },
  };

  // Buyer activates on /gracias/ with their preferred work email
  const claimed = await grantMercadoPagoPurchase(
    mockSupabase,
    { APP_URL: 'https://creativerushai.com' },
    payment,
    { overrideEmail: 'miempresa@gmail.com', fetchImpl: async () => new Response('{}', { status: 200 }) },
  );
  assert.equal(claimed.applied, true);
  assert.equal(rpcCount, 1);
  assert.equal(stored.get('mp_ord_claim-override-001').email, 'miempresa@gmail.com');

  // Late Mercado Pago webhook arrives with payer.email — must NOT conflict or double-credit
  const lateWebhook = await grantMercadoPagoPurchase(
    mockSupabase,
    { APP_URL: 'https://creativerushai.com' },
    payment,
    { fetchImpl: async () => new Response('{}', { status: 200 }) },
  );
  assert.equal(lateWebhook.applied, false);
  assert.equal(lateWebhook.alreadyGranted, true);
  assert.equal(rpcCount, 1);
});
