import Stripe from "stripe";
import {fulfillGuest} from '../../../src/gift-guest.js';
import {maybeAutoDispatchGiftPreview} from '../../../src/gift-pipeline.js';
import {
  PLAN_BY_PAYMENT_LINK,
  SUBSCRIPTION_PLAN_BY_PRICE_ID,
  getPaymentLinkId,
  getSupabaseAdmin,
  isExistingUserError,
  json,
  normalizeEmail,
} from "../../../src/backend.js";
import { applyEdicionPayment, isEdicionSession } from "../../../src/edicion-payment.js";

const HANDLED_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "invoice.paid",
]);

function extractInvoicePriceIds(invoice) {
  const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines.data : [];
  const ids = [];
  for (const line of lines) {
    const candidates = [
      line?.pricing?.price_details?.price,
      typeof line?.price === "string" ? line.price : line?.price?.id,
      typeof line?.plan === "string" ? line.plan : line?.plan?.id,
    ];
    for (const id of candidates) {
      if (typeof id === "string" && id.startsWith("price_")) ids.push(id);
    }
  }
  return ids;
}

async function grantSubscriptionRenewal(supabase, event, invoice, plan, env) {
  if (invoice.status !== "paid" || String(invoice.currency || "").toLowerCase() !== "mxn" || invoice.amount_paid !== plan.amount * 100) {
    throw new Error("Subscription renewal invoice does not match the fixed price and currency.");
  }
  const email = normalizeEmail(invoice.customer_email);
  if (!email) throw new Error("La factura de renovación no contiene un correo de cliente.");
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id || null;
  const appUrl = String(env.APP_URL || "https://creativerushai.com").replace(/\/$/, "");
  await ensureAccount(supabase, email, `${appUrl}${plan.destination || "/estudio/nuevo/"}`);

  const { data, error } = await supabase.rpc("apply_video_seconds_purchase", {
    p_event_id: event.id,
    p_checkout_session_id: invoice.id,
    p_payment_link_id: plan.paymentLinkId,
    p_email: email,
    p_stripe_customer_id: customerId,
    p_plan_code: plan.code,
    p_amount_total: invoice.amount_paid,
    p_currency: "mxn",
    p_payment_status: "paid",
  });
  if (error) throw error;
  return data;
}

function validateEnvironment(env) {
  const missing = [
    "STRIPE_WEBHOOK_SECRET",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
  ].filter((key) => !env[key]);

  if (missing.length) throw new Error(`Faltan variables del servidor: ${missing.join(", ")}`);
}

async function ensureAccount(supabase, email, redirectTo) {
  const { error } = await supabase.auth.admin.inviteUserByEmail(email, { redirectTo });
  if (!error || isExistingUserError(error)) return;

  // If email delivery failed after creating the row, or the invite endpoint is
  // temporarily rate-limited, keep the paid account recoverable by Magic Link.
  const { error: createError } = await supabase.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (createError && !isExistingUserError(createError)) throw error;
}

async function grantPurchase(supabase, event, session, plan, paymentLinkId, env, context = null) {
  if (plan.videoSeconds && (session.payment_status !== 'paid' || session.currency !== 'mxn' || session.amount_total !== plan.amount * 100)) {
    throw new Error('Package payment does not match the fixed price and currency.');
  }
  if(String(session.client_reference_id||'').startsWith('gift_')) {
    const fulfilled = await fulfillGuest(supabase,event,session,plan,paymentLinkId);
    const giftOrderId = fulfilled?.orderId || fulfilled?.order_id || fulfilled?.id;
    if (giftOrderId && env?.GIFT_AUTO_PIPELINE_ENABLED === 'true') {
      const q = await supabase.from('gift_orders').select('id,user_id,status,personalization').eq('id', giftOrderId).maybeSingle();
      if (!q.error && q.data) maybeAutoDispatchGiftPreview({ env, waitUntil: context?.waitUntil?.bind(context) }, q.data);
    }
    return fulfilled;
  }
  const email = normalizeEmail(session.customer_details?.email || session.customer_email);
  if (!email) throw new Error("La sesión pagada no contiene un correo de cliente.");

  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id || null;
  const appUrl = String(env.APP_URL || "https://creativerushai.com").replace(/\/$/, "");
  await ensureAccount(supabase, email, `${appUrl}${plan.destination||(plan.videoSeconds?'/estudio/nuevo/':'/herramienta/')}`);

  if(plan.videoSeconds){
    const {data,error}=await supabase.rpc('apply_video_seconds_purchase',{
      p_event_id:event.id,p_checkout_session_id:session.id,p_payment_link_id:paymentLinkId,p_email:email,
      p_stripe_customer_id:customerId,p_plan_code:plan.code,p_amount_total:session.amount_total,
      p_currency:session.currency,p_payment_status:session.payment_status,
    });
    if(error)throw error;return data;
  }

  const { data, error } = await supabase.rpc("apply_saas_purchase", {
    p_event_id: event.id,
    p_checkout_session_id: session.id,
    p_payment_link_id: paymentLinkId,
    p_email: email,
    p_stripe_customer_id: customerId,
    p_plan_code: plan.code,
    p_amount_total: session.amount_total || 0,
    p_currency: String(session.currency || "mxn").toLowerCase(),
    p_payment_status: String(session.payment_status || "paid"),
    p_video_credits: plan.videoCredits,
    p_image_credits: plan.imageCredits,
    p_course_access: plan.courseAccess === true,
  });

  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

export async function onRequestPost({ request, env }) {
  try {
    validateEnvironment(env);
    const signature = request.headers.get("stripe-signature");
    if (!signature) return json({ error: "Firma de Stripe ausente." }, 400);

    // Signature verification is completely local; no Stripe API key is needed.
    const stripe = new Stripe("not_used_for_webhook_verification", {
      apiVersion: "2026-07-29.dahlia",
      httpClient: Stripe.createFetchHttpClient(),
    });
    const event = await stripe.webhooks.constructEventAsync(
      await request.text(),
      signature,
      env.STRIPE_WEBHOOK_SECRET,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );

    if (!HANDLED_EVENTS.has(event.type)) return json({ received: true, ignored: true });

    if (event.type === "invoice.paid") {
      const invoice = event.data.object;
      // Month 1 is credited by checkout.session.completed; invoice.paid only credits recurring cycles.
      if (invoice?.billing_reason !== "subscription_cycle") {
        return json({ received: true, ignored: true, reason: "non_cycle_invoice" });
      }
      const priceIds = extractInvoicePriceIds(invoice);
      const plan = priceIds.map((id) => SUBSCRIPTION_PLAN_BY_PRICE_ID[id]).find(Boolean);
      if (!plan) return json({ received: true, ignored: true, reason: "unknown_subscription_price" });
      const result = await grantSubscriptionRenewal(getSupabaseAdmin(env), event, invoice, plan, env);
      return json({ received: true, applied: Boolean(result?.applied) });
    }

    const session = event.data.object;
    if (event.type === "checkout.session.async_payment_failed") {
      return json({ received: true, payment: "failed" });
    }
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
      return json({ received: true, payment: "pending" });
    }

    if (isEdicionSession(session)) {
      const result = await applyEdicionPayment(getSupabaseAdmin(env), event, session);
      return json({ received: true, applied: Boolean(result?.applied) });
    }

    const paymentLinkId = getPaymentLinkId(session.payment_link);
    const plan = PLAN_BY_PAYMENT_LINK[paymentLinkId];
    if (!plan) return json({ received: true, ignored: true, reason: "unknown_payment_link" });

    const result = await grantPurchase(getSupabaseAdmin(env), event, session, plan, paymentLinkId, env, context);
    return json({ received: true, applied: Boolean(result?.applied) });
  } catch (error) {
    const signatureError = /signature|payload/i.test(error?.message || "");
    console.error("stripe_webhook_failed", error?.message || error);
    return json(
      { error: signatureError ? "Firma de Stripe inválida." : "No pudimos procesar el evento." },
      signatureError ? 400 : 500,
    );
  }
}

export function onRequest() {
  return json({ error: "Método no permitido." }, 405);
}
