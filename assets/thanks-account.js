import {lastPrivateAccess} from './gift-guest-client.js';
import {trackGiftPurchase} from './gift-tracking.js';
import {clearClaimToken, readClaimToken, startDirectCheckout} from './direct-checkout.js';
import {getAuthClient, getAuthProviders, requestGoogleAccess} from './auth-client.js';

const params = new URLSearchParams(window.location.search);
const sessionId = params.get("session_id") || "";
const orderId = params.get("order") || "";
const paymentId = params.get("payment_id") || params.get("collection_id") || "";
const mpStatus = (params.get("collection_status") || params.get("status") || "").toLowerCase();
const googleClaimReturn = params.get("google_claim") === "1";
const isMp = Boolean(orderId) || params.get("mp") === "1";
const providerLabel = isMp ? "Mercado Pago" : "Stripe";

const status = document.querySelector("#access-status");
const statusDetail = document.querySelector("#access-detail");
const toolButton = document.querySelector("#open-tool");
const planName = document.querySelector("#plan-name");
const planIncludes = document.querySelector("#plan-includes");
const claimBox = document.querySelector("#claim-account-box");
const claimForm = document.querySelector("#claim-form");
const claimEmailInput = document.querySelector("#claim-email");
const claimSubmit = document.querySelector("#claim-submit");
const claimGoogleBtn = document.querySelector("#claim-google");
const claimGoogleLabel = document.querySelector("#claim-google-label");
const claimMessage = document.querySelector("#claim-message");

const planNames = {
  gift_60:'CreativeRush Regalos — Película de 1 minuto', gift_120:'CreativeRush Regalos — Película de 2 minutos',
  esencial: "CreativeRush AI — Launch",
  pro: "CreativeRush AI — Pro",
  minute_1:"CreativeRush — 1 anuncio completo", minute_3:"CreativeRush — 3 anuncios completos", minute_8:"CreativeRush — 8 anuncios completos",
  prueba_299:"CreativeRush Prueba — 1 anuncio de 1 min",
  pack3_599:"CreativeRush Pack 3 — 3 anuncios de 1 min",
  pack3_voice_648:"CreativeRush Pack 3 + Clona tu voz",
  growth_990:"CreativeRush Growth — 10 anuncios/mes + 1 voz clonada",
  agencia_2490:"CreativeRush Agencia — 30 anuncios/mes + 10 voces clonadas",
  pack2_200:"CreativeRush Bienvenida 2×1 — 2 anuncios de 1 min",
  pack6_549:"CreativeRush Pack 6 — 6 anuncios de 1 min",
  bundle15_1000:"CreativeRush Bundle Pro 15 — 15 anuncios de 1 min",
  bundle14_1000:"CreativeRush Bundle Pro 15 — 15 anuncios de 1 min",
};

let activeAccessToken = '';
let claiming = false;

function trackPurchase(data) {
  if (['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return;
  if (sessionId.startsWith('cs_test_')) return;
  const eventId = data.eventId || (orderId ? `mp_ord_${orderId}` : sessionId);
  if (!eventId) return;
  if (['gift_60','gift_120'].includes(data.plan)) { trackGiftPurchase(data, eventId); return; }
  if (typeof window.fbq !== "function" || !Number.isFinite(data.amountTotal)) return;

  const storageKey = `meta_purchase_${eventId}`;
  if (window.localStorage.getItem(storageKey)) return;

  window.fbq(
    "track",
    "Purchase",
    {
      content_name: planNames[data.plan] || 'CreativeRush AI',
      content_ids: [data.plan || 'creativerush'],
      content_type: 'product',
      currency: String(data.currency || 'mxn').toUpperCase(),
      value: data.amountTotal / 100,
    },
    { eventID: eventId },
  );
  window.localStorage.setItem(storageKey, "1");
}

function setStatus(title, detail, ready = false) {
  if (status) status.textContent = title;
  if (statusDetail) statusDetail.textContent = detail;
  if (ready) {
    toolButton?.removeAttribute("aria-disabled");
  }
}

function setClaimMessage(text, tone = 'neutral') {
  if (!claimMessage) return;
  claimMessage.textContent = text;
  claimMessage.dataset.tone = tone;
}

async function applyAutoLogin(autoLogin) {
  if (!autoLogin?.tokenHash) return '';
  try {
    const client = await getAuthClient();
    const { data: current } = await client.auth.getSession();
    if (current?.session?.user?.email?.toLowerCase() === autoLogin.email?.toLowerCase()) {
      activeAccessToken = current.session.access_token || '';
      clearClaimToken(orderId);
      return autoLogin.email;
    }
    const { data, error } = await client.auth.verifyOtp({
      token_hash: autoLogin.tokenHash,
      type: 'magiclink',
    });
    if (!error && data?.session) {
      activeAccessToken = data.session.access_token || '';
      clearClaimToken(orderId);
      return data.session.user?.email || autoLogin.email || '';
    }
  } catch {
    // Fallback cleanly to manual login message if OTP fails.
  }
  return '';
}

async function submitPurchaseClaim({ email = '', accessToken = '' } = {}) {
  if (claiming) return;
  const claimToken = readClaimToken(orderId);
  if (!claimToken) {
    setClaimMessage('Tu sesión de activación expiró. Inicia sesión con tu correo de compra.', 'error');
    return;
  }
  claiming = true;
  if (claimSubmit) {
    claimSubmit.disabled = true;
    claimSubmit.textContent = 'Activando tu cuenta…';
  }
  if (claimGoogleBtn) claimGoogleBtn.disabled = true;
  setClaimMessage('Acreditando tu saldo y abriendo tu estudio…');

  try {
    const headers = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-purchase-claim': claimToken,
    };
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;

    const res = await fetch('/api/purchase-claim', {
      method: 'POST',
      headers,
      body: JSON.stringify({ orderId, paymentId, email }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.ok) {
      throw new Error(payload.error || 'No pudimos activar tu cuenta. Inténtalo de nuevo.');
    }

    let signedInEmail = payload.alreadySignedIn ? payload.email : '';
    if (!signedInEmail && payload.autoLogin) {
      signedInEmail = await applyAutoLogin(payload.autoLogin);
    }
    clearClaimToken(orderId);

    if (claimBox) claimBox.hidden = true;
    if (toolButton) {
      toolButton.hidden = false;
      toolButton.style.display = 'block';
      toolButton.href = payload.destination || '/estudio/nuevo/';
      toolButton.textContent = 'Crear mi primer anuncio →';
      toolButton.removeAttribute('aria-disabled');
    }

    if (signedInEmail) {
      setStatus(
        '¡Cuenta activada! Entrando a tu estudio…',
        `Tus créditos ya están listos en ${signedInEmail}.`,
        true,
      );
      window.location.assign(payload.destination || '/estudio/nuevo/');
      return;
    }

    setStatus(
      '¡Cuenta activada!',
      `Tus créditos ya están listos en ${payload.email}. Haz clic abajo para entrar a tu estudio.`,
      true,
    );
  } catch (error) {
    claiming = false;
    if (claimSubmit) {
      claimSubmit.disabled = false;
      claimSubmit.textContent = 'Activar cuenta y crear mi primer anuncio →';
    }
    if (claimGoogleBtn) claimGoogleBtn.disabled = false;
    setClaimMessage(error?.message || 'No pudimos activar tu cuenta. Inténtalo de nuevo.', 'error');
  }
}

function wireClaimBox(suggestedEmail) {
  if (!claimBox || claimBox.dataset.wired) return;
  claimBox.dataset.wired = '1';
  if (claimEmailInput && suggestedEmail && !claimEmailInput.value) {
    claimEmailInput.value = suggestedEmail;
  }

  claimForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = (claimEmailInput?.value || '').trim();
    if (!email) return;
    await submitPurchaseClaim({ email });
  });

  if (claimGoogleBtn) {
    getAuthProviders()
      .then((providers) => {
        if (!providers.google) claimGoogleBtn.hidden = true;
      })
      .catch(() => {
        // Keep button visible; requestGoogleAccess handles errors cleanly.
      });

    claimGoogleBtn.addEventListener('click', async () => {
      if (claiming) return;
      claimGoogleBtn.disabled = true;
      if (claimGoogleLabel) claimGoogleLabel.textContent = 'Abriendo Google…';
      setClaimMessage('');
      try {
        const returnUrl = new URL(window.location.href);
        returnUrl.searchParams.set('google_claim', '1');
        sessionStorage.setItem('creative-rush-return-url', returnUrl.pathname + returnUrl.search);
        await requestGoogleAccess();
      } catch (error) {
        claimGoogleBtn.disabled = false;
        if (claimGoogleLabel) claimGoogleLabel.textContent = 'Continuar con Google';
        setClaimMessage(error?.message || 'No pudimos abrir Google. Activa con tu correo arriba.', 'error');
      }
    });
  }
}

function wireUpsellButton() {
  const upsellBtn = document.querySelector('#post-purchase-upsell [data-direct-plan]');
  if (!upsellBtn || upsellBtn.dataset.wired) return;
  upsellBtn.dataset.wired = '1';
  const original = upsellBtn.textContent.trim();
  upsellBtn.addEventListener('click', async (event) => {
    event.preventDefault();
    upsellBtn.textContent = 'Abriendo Mercado Pago…';
    upsellBtn.style.pointerEvents = 'none';
    try {
      await startDirectCheckout(upsellBtn.dataset.directPlan, { accessToken: activeAccessToken });
    } catch {
      upsellBtn.textContent = original;
      upsellBtn.style.pointerEvents = '';
    }
  });
}

async function checkPurchase(attempt = 0) {
  if (!orderId && !sessionId) {
    setStatus(
      "Revisa tu correo",
      "Tu recibo y el enlace seguro de acceso llegarán al correo que usaste en tu compra.",
    );
    return;
  }

  try {
    const query = orderId
      ? `order=${encodeURIComponent(orderId)}${paymentId ? `&payment_id=${encodeURIComponent(paymentId)}` : ""}`
      : `session_id=${encodeURIComponent(sessionId)}`;
    const claimToken = orderId ? readClaimToken(orderId) : "";
    const headers = { accept: "application/json" };
    if (claimToken) headers["x-purchase-claim"] = claimToken;

    const response = await fetch(`/api/purchase-status?${query}`, { headers });
    const data = await response.json();
    if (response.ok && data.ready) {
      if (planNames[data.plan]) planName.textContent = planNames[data.plan];
      const gift=['gift_60','gift_120'].includes(data.plan);
      planIncludes.textContent = gift
        ? `Tu película personalizada de ${data.videoSeconds===120?'2 minutos':'1 minuto'}, con guion, animación, narración, subtítulos, dedicatoria y descarga.`
        : data.videoSeconds
          ? `Hasta 1 minuto por anuncio, con imágenes, voz, animación, edición y subtítulos. También puedes repartir la duración incluida en videos más cortos.`
          : `${data.videoCredits} clips de video + ${data.imageCredits} generaciones de imágenes.`;
      const privateToken = gift && lastPrivateAccess();
      if (toolButton) {
        toolButton.href = privateToken ? '/regalos/pedido/#gift=' + privateToken : gift ? "/regalos/pedido/" : data.videoSeconds ? "/estudio/nuevo/" : "/herramienta/";
        if (gift) toolButton.textContent = "Ver mi pedido →";
        else if (data.videoSeconds) toolButton.textContent = "Crear mi primer anuncio →";
      }
      if (data.paymentStatus === "paid") {
        document.querySelector('#payment-title').textContent = '¡Pago confirmado!';
        document.querySelector('#plan-price').textContent = new Intl.NumberFormat('es-MX', { style:'currency', currency:data.currency || 'MXN' }).format(data.amountTotal / 100);
        trackPurchase(data);
        const upsellBox = document.querySelector('#post-purchase-upsell');
        if (upsellBox && ['pack2_200', 'pack6_549', 'prueba_299', 'pack3_599'].includes(data.plan)) {
          upsellBox.hidden = false;
          wireUpsellButton();
        }
      }

      // Option 1: explicit post-payment account activation on /gracias/
      if (!gift && data.needsActivation && claimToken) {
        if (toolButton) toolButton.style.display = 'none';
        if (claimBox) claimBox.hidden = false;
        setStatus(
          'Último paso: activa tu cuenta',
          'Tu pago ya está confirmado. Elige el correo con el que entrarás a CreativeRush.',
          false,
        );
        wireClaimBox(data.suggestedEmail || '');

        if (googleClaimReturn) {
          try {
            const client = await getAuthClient();
            const { data: sess } = await client.auth.getSession();
            if (sess?.session?.access_token && sess?.session?.user?.email) {
              activeAccessToken = sess.session.access_token;
              await submitPurchaseClaim({
                email: sess.session.user.email,
                accessToken: sess.session.access_token,
              });
              return;
            }
          } catch {
            // Fall back to visible activation card.
          }
        }
        return;
      }

      const autoLoggedEmail = !gift ? await applyAutoLogin(data.autoLogin) : '';
      if (autoLoggedEmail) {
        setStatus(
          "¡Listo! Sesión iniciada automáticamente",
          `Acreditamos tu saldo en ${autoLoggedEmail} y ya estás conectado. Haz clic abajo para crear tu primer anuncio ahora mismo.`,
          true,
        );
      } else {
        setStatus(
          privateToken ? "Tu pedido está confirmado" : "Tu cuenta y tu saldo están listos",
          privateToken
            ? `Abre tu pedido para personalizar tu película, seguir el avance y, si quieres, añadir WhatsApp. También recibirás sus enlaces en el correo que usaste en ${providerLabel}.`
            : data.maskedEmail
              ? `Tu saldo ya está acreditado en ${data.maskedEmail}. Entra con ese mismo correo para ir directo a tu estudio.`
              : "Entra con el mismo correo de tu compra. Tu saldo ya está acreditado en CreativeRush.",
          true,
        );
      }
      return;
    }

    if (response.ok && (data.pending || ["pending", "in_process"].includes(mpStatus))) {
      document.querySelector('#payment-title').textContent = 'Pago pendiente de acreditación.';
      setStatus(
        "Esperando confirmación de OXXO / SPEI",
        "Si elegiste pagar en OXXO o por transferencia SPEI, completa el pago con el comprobante de Mercado Pago. En cuanto se acredite, tu saldo aparecerá automáticamente en tu cuenta y te avisaremos por correo.",
      );
      if (attempt < 5) {
        window.setTimeout(() => checkPurchase(attempt + 1), 4000);
      }
      return;
    }
  } catch (error) {
    console.error("purchase_poll_failed", error?.message || error);
  }

  if (attempt < 7) {
    setStatus("Estamos acreditando tu pack…", `Esperamos la confirmación de ${providerLabel}. No cierres esta página ni vuelvas a pagar.`);
    window.setTimeout(() => checkPurchase(attempt + 1), Math.min(1800 + attempt * 700, 5000));
    return;
  }

  setStatus(
    "Todavía no pudimos confirmar la activación",
    `Revisa el comprobante de ${providerLabel} y tu correo antes de volver a pagar. Puedes intentar acceder a tu cuenta con el correo de tu compra.`,
  );
}

checkPurchase();
