import { getSupabaseAdmin, json, normalizeEmail } from "../../src/backend.js";
import {
  MP_ORDER_PREFIX,
  fetchPayment,
  grantMercadoPagoPurchase,
  maskEmail,
  mercadoPagoEnabled,
  mintAutoLoginLink,
  searchApprovedByOrder,
  validateApprovedSaasPayment,
  verifyClaimSecret,
} from "../../src/mercadopago.js";

const SESSION_ID = /^cs_(?:test_|live_)?[A-Za-z0-9_]{12,}$/;
const ORDER_ID = /^[A-Za-z0-9_-]{8,80}$/;
const PAYMENT_ID = /^\d{4,20}$/;
const CLAIM_WINDOW_MS = 30 * 60 * 1000;

async function queryPurchaseByCheckoutId(supabase, checkoutSessionId) {
  const { data, error } = await supabase
    .from("purchases")
    .select("email,stripe_event_id,plan_code,payment_status,video_credits,image_credits,video_seconds,granted_at,amount_total,currency")
    .eq("checkout_session_id", checkoutSessionId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function formatPurchaseResponse(data, { provider, eventId, autoLogin = null, needsActivation = false, suggestedEmail = "" }) {
  return json({
    ready: Boolean(data.granted_at || needsActivation),
    needsActivation,
    provider,
    eventId,
    plan: data.plan_code,
    paymentStatus: data.payment_status,
    videoCredits: data.video_credits ?? 0,
    videoSeconds: data.video_seconds ?? 0,
    imageCredits: data.image_credits ?? 0,
    amountTotal: data.amount_total,
    currency: data.currency,
    ...(data.email ? { maskedEmail: maskEmail(data.email) } : {}),
    ...(needsActivation && suggestedEmail ? { suggestedEmail } : {}),
    ...(autoLogin ? { autoLogin } : {}),
  });
}

async function resolveApprovedPayment(env, orderId, paymentId, storedEventId = "") {
  let payment = null;
  const candidateId = PAYMENT_ID.test(paymentId)
    ? paymentId
    : String(storedEventId || "").replace(/^mp_pay_/, "");
  if (PAYMENT_ID.test(candidateId)) {
    const candidate = await fetchPayment(env, candidateId).catch(() => null);
    const candidateRef = String(candidate?.external_reference || candidate?.metadata?.order_id || "").trim();
    if (candidate && candidateRef === orderId) payment = candidate;
  }
  if (!payment || payment.status !== "approved") {
    const found = await searchApprovedByOrder(env, orderId).catch(() => null);
    if (found) payment = found;
  }
  return payment;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const params = new URL(request.url).searchParams;
  const orderId = (params.get("order") || "").trim();
  const paymentId = (params.get("payment_id") || params.get("collection_id") || "").trim();
  const sessionId = (params.get("session_id") || "").trim();
  const claimSecret = (request.headers.get("x-purchase-claim") || "").trim();

  if (orderId) {
    if (!ORDER_ID.test(orderId)) {
      return json({ ready: false, error: "Orden inválida." }, 400);
    }
    const checkoutSessionId = `${MP_ORDER_PREFIX}${orderId}`;
    try {
      const supabase = getSupabaseAdmin(env);
      let data = await queryPurchaseByCheckoutId(supabase, checkoutSessionId);
      let payment = null;

      if (!data && mercadoPagoEnabled(env)) {
        payment = await resolveApprovedPayment(env, orderId, paymentId);

        if (payment?.status === "approved") {
          const validated = validateApprovedSaasPayment(payment);
          const isGuestOrder = !String(payment?.metadata?.user_id || "").trim();
          const claimMatches = Boolean(
            claimSecret &&
            isGuestOrder &&
            validated.ok &&
            (await verifyClaimSecret(claimSecret, payment?.metadata?.claim_hash || "")),
          );

          if (claimMatches) {
            // Option 1: let the buyer confirm/edit their email (or sign in with Google) on /gracias/
            // before binding credits. The Mercado Pago webhook still backs up the order if they leave.
            return formatPurchaseResponse(
              {
                plan_code: validated.plan.code,
                payment_status: "paid",
                video_credits: 0,
                image_credits: 0,
                video_seconds: validated.plan.videoSeconds,
                amount_total: validated.amountCentavos,
                currency: validated.currency,
                email: normalizeEmail(payment.payer?.email),
              },
              {
                provider: "mercadopago",
                eventId: checkoutSessionId,
                needsActivation: true,
                suggestedEmail: normalizeEmail(payment.payer?.email),
              },
            );
          }

          await grantMercadoPagoPurchase(supabase, env, payment, {
            waitUntil: context.waitUntil?.bind(context),
          });
          data = await queryPurchaseByCheckoutId(supabase, checkoutSessionId);
        } else if (payment && ["pending", "in_process"].includes(payment.status)) {
          return json({
            ready: false,
            pending: true,
            provider: "mercadopago",
            paymentStatus: payment.status,
          });
        }
      }

      if (!data) return json({ ready: false, provider: "mercadopago" });

      let autoLogin = null;
      let needsActivation = false;
      let suggestedEmail = "";
      const grantedAtMs = data.granted_at ? Date.parse(data.granted_at) : 0;
      const withinClaimWindow = grantedAtMs > 0 && Date.now() - grantedAtMs <= CLAIM_WINDOW_MS;

      if (claimSecret && withinClaimWindow && data.email && mercadoPagoEnabled(env)) {
        if (!payment) {
          payment = await resolveApprovedPayment(env, orderId, paymentId, data.stripe_event_id);
        }
        const expectedHash = payment?.metadata?.claim_hash || "";
        if (await verifyClaimSecret(claimSecret, expectedHash)) {
          const isGuestOrder = !String(payment?.metadata?.user_id || "").trim();
          if (isGuestOrder) {
            // Webhook arrived first: still let buyer confirm or switch email on /gracias/
            // (POST /api/purchase-claim will keep or atomically reassign unused credits).
            needsActivation = true;
            suggestedEmail = normalizeEmail(data.email);
          } else {
            autoLogin = await mintAutoLoginLink(supabase, data.email);
          }
        }
      }

      return formatPurchaseResponse(data, {
        provider: "mercadopago",
        eventId: checkoutSessionId,
        autoLogin,
        needsActivation,
        suggestedEmail,
      });
    } catch (error) {
      console.error("mp_purchase_status_failed", error?.message || error);
      return json({ ready: false, error: "No pudimos comprobar el acceso todavía." }, 503);
    }
  }

  if (!SESSION_ID.test(sessionId)) {
    return json({ ready: false, error: "Sesión inválida." }, 400);
  }

  try {
    const supabase = getSupabaseAdmin(env);
    const data = await queryPurchaseByCheckoutId(supabase, sessionId);
    if (!data) return json({ ready: false, provider: "stripe" });
    return formatPurchaseResponse(data, { provider: "stripe", eventId: sessionId });
  } catch (error) {
    console.error("purchase_status_failed", error?.message || error);
    return json({ ready: false, error: "No pudimos comprobar el acceso todavía." }, 503);
  }
}

export function onRequest() {
  return json({ error: "Método no permitido." }, 405);
}
