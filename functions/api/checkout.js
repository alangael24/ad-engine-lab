import { json, normalizeEmail } from '../../src/backend.js';
import { apiError, authContext, readJson } from '../../src/generations.js';
import {
  createSaasPreference,
  generateClaimSecret,
  hashClaimSecret,
  mercadoPagoEnabled,
} from '../../src/mercadopago.js';
import { extractMetaCookies } from '../../src/meta-capi.js';
import { VIDEO_PACKAGES, resolvePackageCheckoutUrl } from '../../src/video-packages.js';

const GIFT_PLANS = new Set(['gift_60', 'gift_120']);

async function optionalAuthUser(context) {
  const authHeader = context.request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/i.test(authHeader)) return null;
  try {
    const { user } = await authContext(context);
    if (user?.email_confirmed_at && user?.email) return user;
  } catch {
    // Stale/expired session tokens must never block 0-field guest checkout.
  }
  return null;
}

export async function onRequestPost(context) {
  try {
    const body = await readJson(context.request, 1000);
    const planCode = String(body?.plan || '').trim();
    const plan = Object.hasOwn(VIDEO_PACKAGES, planCode) && !GIFT_PLANS.has(planCode) ? VIDEO_PACKAGES[planCode] : null;
    if (!plan) return json({ error: 'Este plan no está disponible.', code: 'INVALID_PLAN' }, 400);

    const user = await optionalAuthUser(context);
    const forceStripeFallback = body?.provider === 'stripe' && context.env?.STRIPE_FALLBACK_ENABLED === 'true';

    if (mercadoPagoEnabled(context.env) && !forceStripeFallback) {
      const orderId = crypto.randomUUID();
      const claimToken = generateClaimSecret();
      const claimHash = await hashClaimSecret(claimToken);
      const { fbp, fbc } = extractMetaCookies(context.request);
      const clientIp = context.request.headers.get('cf-connecting-ip') || context.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '';
      const userAgent = context.request.headers.get('user-agent') || '';
      const reqOrigin = new URL(context.request.url).origin;
      const appUrl = String(context.env?.APP_URL || reqOrigin || 'https://creativerushai.com').replace(/\/$/, '');
      const eventSourceUrl = context.request.headers.get('referer') || `${appUrl}/planes/`;

      const pref = await createSaasPreference(context.env, {
        orderId,
        plan,
        user,
        claimHash,
        appUrl,
        fbp,
        fbc,
        clientIp,
        userAgent,
        eventSourceUrl,
      });

      return json({
        provider: 'mercadopago',
        orderId,
        claimToken,
        url: pref.url,
        amount: plan.amount,
        currency: plan.currency,
        name: plan.name,
        videoSeconds: plan.videoSeconds,
      });
    }

    const url = new URL(resolvePackageCheckoutUrl(plan, context.env));
    if (user?.email) {
      url.searchParams.set('locked_prefilled_email', normalizeEmail(user.email));
      url.searchParams.set('client_reference_id', user.id);
    }
    url.searchParams.set('locale', 'es');
    // Reference ID is reconciliation only. The signed webhook still grants to
    // the paid email, never to a client-supplied user ID or credit amount.
    return json({ provider: 'stripe', url: url.href, amount: plan.amount, currency: plan.currency, name: plan.name, videoSeconds: plan.videoSeconds });
  } catch (error) { return apiError(error); }
}
export function onRequest() { return json({ error: 'Método no permitido.' }, 405); }
