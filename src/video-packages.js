// Prices and entitlements are server-owned; checkout input selects a code only.
export const VIDEO_PACKAGES = Object.freeze({
  gift_60: Object.freeze({code:'gift_60', name:'CreativeRush Regalos — Película de 1 minuto', amount:200, currency:'MXN', videoSeconds:60, destination:'/regalos/',
    paymentLinkId:'plink_1UIDtvEudyi7fxH7tUG0mR4G', url:'https://buy.stripe.com/bJebJ1bZt5P55C8apybwk07'}),
  gift_120: Object.freeze({code:'gift_120', name:'CreativeRush Regalos — Película de 2 minutos', amount:300, currency:'MXN', videoSeconds:120, destination:'/regalos/',
    paymentLinkId:'plink_1UIDrMEudyi7fxH7Mh4ECV5Y', url:'https://buy.stripe.com/cNi14n1kP0uLe8E2X6bwk06'}),
  minute_1: Object.freeze({code:'minute_1', name:'CreativeRush — 1 anuncio completo', amount:500, currency:'MXN', videoSeconds:60,
    paymentLinkId:'plink_1UGV1iEudyi7fxH7ivDoeENH', url:'https://buy.stripe.com/00wfZhgfJ2CT7Kg69ibwk03'}),
  minute_3: Object.freeze({code:'minute_3', name:'CreativeRush — 3 anuncios completos', amount:1000, currency:'MXN', videoSeconds:180,
    paymentLinkId:'plink_1UGV6qEudyi7fxH7On9MgVuV', url:'https://buy.stripe.com/14A8wP2oT1yP9So41abwk04'}),
  minute_8: Object.freeze({code:'minute_8', name:'CreativeRush — 8 anuncios completos', amount:2000, currency:'MXN', videoSeconds:480,
    paymentLinkId:'plink_1UGVCAEudyi7fxH7bTMhxCss', url:'https://buy.stripe.com/eVqcN5fbF6T9c0w1T2bwk05'}),
  // New 4-tier MXN ladder (2026-12): Prueba $299 / Pack 3 $599 (+$49 voice clone) / Growth $990/mo / Agencia $2,490/mo
  prueba_299: Object.freeze({code:'prueba_299', name:'CreativeRush Prueba — 1 anuncio de 1 min', amount:299, currency:'MXN', videoSeconds:60, billing:'one_time', voiceClonesIncluded:0,
    paymentLinkId:'plink_1UjkFPEudyi7fxH712EMuMoP', priceId:'price_1UjkExEudyi7fxH7qBIEWXhY', envUrlKey:'STRIPE_LINK_PRUEBA_299', url:'https://buy.stripe.com/28EcN51kP3GX9Soapybwk08'}),
  pack3_599: Object.freeze({code:'pack3_599', name:'CreativeRush Pack 3 — 3 anuncios de 1 min', amount:599, currency:'MXN', videoSeconds:180, billing:'one_time', voiceClonesIncluded:0,
    paymentLinkId:'plink_1UjkIZEudyi7fxH7d6c9Z5yn', priceId:'price_1UjkI1Eudyi7fxH7l1ZQdLPr', envUrlKey:'STRIPE_LINK_PACK3_599', url:'https://buy.stripe.com/4gM6oHgfJ1yPe8E7dmbwk09'}),
  pack3_voice_648: Object.freeze({code:'pack3_voice_648', name:'CreativeRush Pack 3 + Clona tu voz', amount:648, currency:'MXN', videoSeconds:180, billing:'one_time', voiceClonesIncluded:1,
    paymentLinkId:'plink_1UjkJkEudyi7fxH7fSXMlmUL', priceId:'price_1UjkJLEudyi7fxH7xvXCO7Ty', envUrlKey:'STRIPE_LINK_PACK3_VOICE_648', url:'https://buy.stripe.com/6oU5kD9Rl7Xde8E1T2bwk0a'}),
  growth_990: Object.freeze({code:'growth_990', name:'CreativeRush Growth — 10 anuncios/mes + 1 voz clonada', amount:990, currency:'MXN', videoSeconds:600, billing:'monthly', voiceClonesIncluded:1,
    paymentLinkId:'plink_1UjkLUEudyi7fxH7y9VNxCKA', priceId:'price_1UjkKtEudyi7fxH7uogXgdG2', envUrlKey:'STRIPE_LINK_GROWTH_990', url:'https://buy.stripe.com/dRm00jaVpcdt1lS8hqbwk0b'}),
  agencia_2490: Object.freeze({code:'agencia_2490', name:'CreativeRush Agencia — 30 anuncios/mes + 10 voces clonadas', amount:2490, currency:'MXN', videoSeconds:1800, billing:'monthly', voiceClonesIncluded:10,
    paymentLinkId:'plink_1UjkMmEudyi7fxH7Qma15c63', priceId:'price_1UjkMIEudyi7fxH7E1u2CS2g', envUrlKey:'STRIPE_LINK_AGENCIA_2490', url:'https://buy.stripe.com/bJe5kD2oT1yPggMcxGbwk0c'}),
  // Active 3-tier Mercado Pago one-time MXN ladder (2026-12): 2x$200 / 6x$549 / 15x$1,000 (+3 free voice clones on all tiers)
  pack2_200: Object.freeze({code:'pack2_200', name:'CreativeRush Bienvenida 2×1 — 2 anuncios de 1 min', amount:200, currency:'MXN', videoSeconds:120, billing:'one_time', voiceClonesIncluded:3,
    envUrlKey:'STRIPE_LINK_PACK2_200', url:'https://buy.stripe.com/28EcN51kP3GX9Soapybwk08'}),
  pack6_549: Object.freeze({code:'pack6_549', name:'CreativeRush Pack 6 — 6 anuncios de 1 min', amount:549, currency:'MXN', videoSeconds:360, billing:'one_time', voiceClonesIncluded:3,
    envUrlKey:'STRIPE_LINK_PACK6_549', url:'https://buy.stripe.com/4gM6oHgfJ1yPe8E7dmbwk09'}),
  bundle15_1000: Object.freeze({code:'bundle15_1000', name:'CreativeRush Bundle Pro 15 — 15 anuncios de 1 min', amount:1000, currency:'MXN', videoSeconds:900, billing:'one_time', voiceClonesIncluded:3,
    envUrlKey:'STRIPE_LINK_BUNDLE15_1000', url:'https://buy.stripe.com/dRm00jaVpcdt1lS8hqbwk0b'}),
  // Legacy alias kept active so cached tabs / links credit the upgraded 900s (15 ads) cleanly
  bundle14_1000: Object.freeze({code:'bundle14_1000', name:'CreativeRush Bundle Pro 15 — 15 anuncios de 1 min', amount:1000, currency:'MXN', videoSeconds:900, billing:'one_time', voiceClonesIncluded:3,
    envUrlKey:'STRIPE_LINK_BUNDLE14_1000', url:'https://buy.stripe.com/dRm00jaVpcdt1lS8hqbwk0b'}),
});

export const SUBSCRIPTION_PLAN_BY_PRICE_ID = Object.freeze(
  Object.fromEntries(
    Object.values(VIDEO_PACKAGES)
      .filter((p) => p.billing === 'monthly' && p.priceId)
      .map((p) => [p.priceId, p]),
  ),
);

export function resolvePackageCheckoutUrl(plan, env = {}) {
  if (!plan) return null;
  if (plan.envUrlKey && typeof env[plan.envUrlKey] === 'string' && env[plan.envUrlKey].startsWith('https://')) {
    return env[plan.envUrlKey];
  }
  return plan.url;
}

export async function deliverySettled(db,render) {
  if(!render.production_id)return true;
  const {data,error}=await db.from('video_seconds_reservations').select('status,render_id').eq('production_id',render.production_id).maybeSingle();
  if(error)throw error;
  return !data || data.status==='settled' && data.render_id===render.id;
}

export async function secondsBalance(db, userId) {
  const [balance, holds] = await Promise.all([
    db.from('credit_balances').select('video_seconds,seconds_plan').eq('user_id',userId).maybeSingle(),
    db.from('video_seconds_reservations').select('reserved_seconds').eq('user_id',userId).eq('status','held'),
  ]);
  if(balance.error)throw balance.error;if(holds.error)throw holds.error;
  return {available:balance.data?.video_seconds||0, reserved:(holds.data||[]).reduce((n,r)=>n+r.reserved_seconds,0), enabled:balance.data?.seconds_plan===true};
}
