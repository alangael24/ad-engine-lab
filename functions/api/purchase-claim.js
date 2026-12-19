import { getSupabaseAdmin, json, normalizeEmail } from "../../src/backend.js";
import { authContext, readJson } from "../../src/generations.js";
import {
  MP_ORDER_PREFIX,
  ensureAccount,
  fetchPayment,
  grantMercadoPagoPurchase,
  mercadoPagoEnabled,
  mintAutoLoginLink,
  searchApprovedByOrder,
  sendSaasReceiptEmail,
  validateApprovedSaasPayment,
  verifyClaimSecret,
} from "../../src/mercadopago.js";

const ORDER_ID = /^[A-Za-z0-9_-]{8,80}$/;
const PAYMENT_ID = /^\d{4,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function optionalAuthEmail(context) {
  const authHeader = context.request.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/i.test(authHeader)) return "";
  try {
    const { user } = await authContext(context);
    if (user?.email) return normalizeEmail(user.email);
  } catch {
    // Ignore stale tokens on guest claim.
  }
  return "";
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

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    if (!mercadoPagoEnabled(env)) {
      return json({ error: "Mercado Pago no está configurado." }, 503);
    }

    const claimSecret = (request.headers.get("x-purchase-claim") || "").trim();
    if (!/^[a-f0-9]{64}$/.test(claimSecret)) {
      return json({ error: "Sesión de compra inválida o expirada. Inicia sesión con tu correo de compra.", code: "INVALID_CLAIM" }, 403);
    }

    const body = await readJson(request, 2000);
    const orderId = String(body?.orderId || "").trim();
    const paymentId = String(body?.paymentId || "").trim();
    if (!ORDER_ID.test(orderId)) {
      return json({ error: "Orden inválida.", code: "INVALID_ORDER" }, 400);
    }

    const signedInEmail = await optionalAuthEmail(context);
    const requestedEmail = normalizeEmail(body?.email || "");
    const targetEmail = signedInEmail || requestedEmail;
    if (!EMAIL_RE.test(targetEmail)) {
      return json({ error: "Escribe un correo válido para activar tu cuenta.", code: "INVALID_EMAIL" }, 400);
    }

    const supabase = getSupabaseAdmin(env);
    const checkoutSessionId = `${MP_ORDER_PREFIX}${orderId}`;
    const existingRes = await supabase
      .from("purchases")
      .select("email,stripe_event_id,plan_code,video_seconds,granted_at")
      .eq("checkout_session_id", checkoutSessionId)
      .maybeSingle();
    if (existingRes.error) throw existingRes.error;
    const existing = existingRes.data;

    const payment = await resolveApprovedPayment(env, orderId, paymentId, existing?.stripe_event_id || "");
    const validated = validateApprovedSaasPayment(payment);
    if (!validated.ok) {
      return json({ error: "Todavía no confirmamos tu pago con Mercado Pago.", code: "PAYMENT_NOT_APPROVED" }, 409);
    }

    const expectedHash = payment?.metadata?.claim_hash || "";
    if (!(await verifyClaimSecret(claimSecret, expectedHash))) {
      return json({ error: "No pudimos validar esta compra desde este navegador.", code: "CLAIM_MISMATCH" }, 403);
    }

    const appUrl = String(env?.APP_URL || new URL(request.url).origin || "https://creativerushai.com").replace(/\/$/, "");
    await ensureAccount(supabase, targetEmail, `${appUrl}/estudio/nuevo/`);

    if (!existing) {
      await grantMercadoPagoPurchase(supabase, env, payment, {
        overrideEmail: targetEmail,
        waitUntil: context.waitUntil?.bind(context),
      });
    } else if (normalizeEmail(existing.email) !== targetEmail) {
      const { error: reassignError } = await supabase.rpc("reassign_unspent_mp_purchase", {
        p_checkout_session_id: checkoutSessionId,
        p_new_email: targetEmail,
      });
      if (reassignError) {
        const msg = String(reassignError.message || "");
        if (msg.includes("CREDITS_ALREADY_USED")) {
          return json({ error: "Los créditos de esta compra ya fueron usados.", code: "CREDITS_ALREADY_USED" }, 409);
        }
        if (msg.includes("CLAIM_WINDOW_EXPIRED") || msg.includes("ALREADY_REASSIGNED")) {
          return json({ error: "Esta compra ya fue activada. Inicia sesión con tu correo de cuenta.", code: "CLAIM_EXPIRED" }, 409);
        }
        throw reassignError;
      }
      const receiptPromise = sendSaasReceiptEmail(env, {
        email: targetEmail,
        plan: validated.plan,
        orderId,
        appUrl,
      });
      if (typeof context.waitUntil === "function") context.waitUntil(receiptPromise);
      else await receiptPromise;
    }

    const alreadySignedIn = Boolean(signedInEmail && signedInEmail === targetEmail);
    const autoLogin = alreadySignedIn ? null : await mintAutoLoginLink(supabase, targetEmail);

    return json({
      ok: true,
      email: targetEmail,
      plan: validated.plan.code,
      videoSeconds: validated.plan.videoSeconds,
      alreadySignedIn,
      destination: "/estudio/nuevo/",
      ...(autoLogin ? { autoLogin } : {}),
    });
  } catch (error) {
    console.error("purchase_claim_failed", error?.message || error);
    return json({ error: "No pudimos activar tu cuenta en este momento. Inténtalo de nuevo." }, 500);
  }
}

export function onRequest() {
  return json({ error: "Método no permitido." }, 405);
}
