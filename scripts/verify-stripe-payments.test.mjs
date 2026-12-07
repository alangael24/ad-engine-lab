import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { VIDEO_PACKAGES, SUBSCRIPTION_PLAN_BY_PRICE_ID, resolvePackageCheckoutUrl } from '../src/video-packages.js';
import { PLAN_BY_PAYMENT_LINK } from '../src/backend.js';
import { onRequestPost as stripeWebhookPost } from '../functions/api/stripe/webhook.js';

const WEBHOOK_SECRET = 'whsec_test_creativerush_2026_mxn_ladder';

async function signedWebhookRequest(payloadObj) {
  const payload = JSON.stringify(payloadObj);
  const header = await Stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret: WEBHOOK_SECRET,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  return new Request('https://creativerushai.com/api/stripe/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
}

test('All 5 new MXN plans have live Payment Links, plink IDs, and subscription price mappings', () => {
  const expected = {
    prueba_299: { amount: 299, seconds: 60, plink: 'plink_1UjkFPEudyi7fxH712EMuMoP', url: 'https://buy.stripe.com/28EcN51kP3GX9Soapybwk08' },
    pack3_599: { amount: 599, seconds: 180, plink: 'plink_1UjkIZEudyi7fxH7d6c9Z5yn', url: 'https://buy.stripe.com/4gM6oHgfJ1yPe8E7dmbwk09' },
    pack3_voice_648: { amount: 648, seconds: 180, plink: 'plink_1UjkJkEudyi7fxH7fSXMlmUL', url: 'https://buy.stripe.com/6oU5kD9Rl7Xde8E1T2bwk0a' },
    growth_990: { amount: 990, seconds: 600, plink: 'plink_1UjkLUEudyi7fxH7y9VNxCKA', url: 'https://buy.stripe.com/dRm00jaVpcdt1lS8hqbwk0b', priceId: 'price_1UjkKtEudyi7fxH7uogXgdG2' },
    agencia_2490: { amount: 2490, seconds: 1800, plink: 'plink_1UjkMmEudyi7fxH7Qma15c63', url: 'https://buy.stripe.com/bJe5kD2oT1yPggMcxGbwk0c', priceId: 'price_1UjkMIEudyi7fxH7E1u2CS2g' },
  };

  for (const [code, exp] of Object.entries(expected)) {
    const plan = VIDEO_PACKAGES[code];
    assert.ok(plan, `missing ${code}`);
    assert.equal(plan.amount, exp.amount);
    assert.equal(plan.videoSeconds, exp.seconds);
    assert.equal(plan.paymentLinkId, exp.plink);
    assert.equal(resolvePackageCheckoutUrl(plan, {}), exp.url);
    assert.equal(PLAN_BY_PAYMENT_LINK[exp.plink]?.code, code);
    if (exp.priceId) {
      assert.equal(SUBSCRIPTION_PLAN_BY_PRICE_ID[exp.priceId]?.code, code);
    }
  }
});

test('Webhook ignores invoice.paid on subscription_create to prevent month-1 double credit', async () => {
  const req = await signedWebhookRequest({
    id: 'evt_test_create_1',
    type: 'invoice.paid',
    data: {
      object: {
        id: 'in_test_create_1',
        status: 'paid',
        billing_reason: 'subscription_create',
        currency: 'mxn',
        amount_paid: 99000,
        customer_email: 'buyer@example.com',
        lines: { data: [{ pricing: { price_details: { price: 'price_1UjkKtEudyi7fxH7uogXgdG2' } } }] },
      },
    },
  });
  const res = await stripeWebhookPost({
    request: req,
    env: {
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ignored, true);
  assert.equal(body.reason, 'non_cycle_invoice');
});

test('Webhook rejects invalid signature with 400', async () => {
  const req = new Request('https://creativerushai.com/api/stripe/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=deadbeef' },
    body: JSON.stringify({ id: 'evt_bad', type: 'checkout.session.completed', data: { object: {} } }),
  });
  const res = await stripeWebhookPost({
    request: req,
    env: {
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
    },
  });
  assert.equal(res.status, 400);
});
