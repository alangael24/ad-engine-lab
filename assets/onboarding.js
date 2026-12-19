import {giftCheckoutReturn} from './gift-checkout-model.js';
import { getAuthClient, getAuthProviders, apiRequest, requestAccess, requestGoogleAccess, accountDestination } from './auth-client.js';
import { startDirectCheckout } from './direct-checkout.js';
const $ = selector => document.querySelector(selector);
const isPlans = document.body.dataset.onboarding === 'plans';
const params = new URLSearchParams(location.search);
const login = params.get('mode') === 'login';
const next = ['editor','planes','estudio','ads-sales-v1','creator-v1','regalos','gift-orders','gift-admin','gift-checkout'].includes(params.get('next')) ? params.get('next') : 'tool';
const VALID_PLANS = ['pack2_200', 'pack6_549', 'bundle15_1000', 'bundle14_1000', 'prueba_299', 'pack3_599', 'pack3_voice_648', 'growth_990', 'agencia_2490'];
const rawPlan = params.get('plan');
const selectedPlan = VALID_PLANS.includes(rawPlan) ? rawPlan : (VALID_PLANS.includes(sessionStorage.getItem('creative-rush-selected-plan')) ? sessionStorage.getItem('creative-rush-selected-plan') : '');
if (VALID_PLANS.includes(rawPlan)) sessionStorage.setItem('creative-rush-selected-plan', rawPlan);
if(next==='planes')sessionStorage.setItem('creative-rush-return','planes');
if(next==='estudio')sessionStorage.setItem('creative-rush-return','estudio');
if(next==='editor')sessionStorage.setItem('creative-rush-return','editor');
if(next==='ads-sales-v1')sessionStorage.setItem('creative-rush-return','ads-sales-v1');
if(next==='creator-v1')sessionStorage.setItem('creative-rush-return','creator-v1');
if(next==='gift-checkout')sessionStorage.setItem('creative-rush-return','gift-checkout');
if(next==='gift-admin')sessionStorage.setItem('creative-rush-return','gift-admin');
if(next==='gift-orders')sessionStorage.setItem('creative-rush-return','gift-orders');
if(next==='regalos')sessionStorage.setItem('creative-rush-return','regalos');
let client, ready = false, routing = false, waiting = false, googleEnabled = false, googlePending = false, currentAccessToken = '';
function message(text, tone = 'neutral') { $('#on-message').textContent = text; $('#on-message').dataset.tone = tone; }
function highlightSelectedPlan() {
  if (!isPlans || !selectedPlan) return;
  const targetBtn = document.querySelector(`[data-plan="${selectedPlan}"]`) || (selectedPlan === 'pack3_voice_648' ? $('#pack3-cta') : null);
  if (selectedPlan === 'pack3_voice_648' && $('#pack3-voice-addon')) {
    $('#pack3-voice-addon').checked = true;
    $('#pack3-voice-addon').dispatchEvent(new Event('change'));
  }
  if (targetBtn) {
    const card = targetBtn.closest('.plan-card');
    if (card) {
      card.classList.add('plan-selected');
      const banner = $('#selected-plan-banner');
      const heading = card.querySelector('h2')?.textContent?.trim();
      if (banner && heading) {
        banner.textContent = `Plan preseleccionado: ${heading} — haz clic para continuar al pago seguro con Mercado Pago`;
        banner.hidden = false;
      }
    }
  }
}
async function routeSession(session) {
  if (routing) return;
  currentAccessToken = session?.access_token || '';
  if (!session) {
    if (isPlans) {
      document.querySelectorAll('[data-plan]').forEach(button=>{button.disabled=false;button.textContent=button.dataset.label;});
      highlightSelectedPlan();
      $('#signout').hidden = true;
      $('#open-studio').hidden = true;
      message(params.get('pago') === 'cancelado' ? 'El pago se canceló antes de completarse. Puedes volver a intentarlo cuando gustes; no se realizó ningún cobro.' : '');
    }
    return;
  }
  routing = true;
  try {
    if(!isPlans&&next==='editor'){sessionStorage.removeItem('creative-rush-return');location.replace('/editor/');return;}
    if(!isPlans&&next==='estudio'){sessionStorage.removeItem('creative-rush-return');location.replace('/estudio/nuevo/');return;}
    if(!isPlans&&next==='ads-sales-v1'){sessionStorage.removeItem('creative-rush-return');location.replace('/anuncios-lab/');return;}
    if(!isPlans&&next==='creator-v1'){sessionStorage.removeItem('creative-rush-return');location.replace('/crear/');return;}
    if(!isPlans&&next==='gift-checkout'){sessionStorage.removeItem('creative-rush-return');location.replace(giftCheckoutReturn(sessionStorage.getItem('gift-checkout-context')));return;}
    if(!isPlans&&next==='gift-admin'){sessionStorage.removeItem('creative-rush-return');location.replace('/regalos/admin/');return;}
    if(!isPlans&&next==='gift-orders'){sessionStorage.removeItem('creative-rush-return');location.replace('/regalos/pedido/');return;}
    if(!isPlans&&next==='regalos'){sessionStorage.removeItem('creative-rush-return');location.replace('/regalos/');return;}
    const account = await apiRequest('/api/account');
    if (!isPlans) {
      const dest = accountDestination(account, next);
      if (selectedPlan && dest.startsWith('/planes')) {
        const sep = dest.includes('?') ? '&' : '?';
        location.replace(`${dest}${sep}plan=${encodeURIComponent(selectedPlan)}`);
        return;
      }
      location.replace(dest);
      return;
    }
    $('#account-email').textContent = `Sesión activa: ${account.email}`;
    document.querySelectorAll('[data-plan]').forEach(button=>{button.disabled=false;button.textContent=button.dataset.label;});
    highlightSelectedPlan();
    $('#seconds-balance').textContent=account.seconds?.enabled?`${account.seconds.available} s disponibles · ${account.seconds.reserved} s en producción`:'';
    $('#signout').hidden = false;
    $('#open-studio').hidden = !account.hasPack; $('#open-studio').href=accountDestination(account);
    message(params.get('pago') === 'cancelado' ? 'El pago se canceló antes de completarse. Puedes volver a intentarlo cuando gustes; no se realizó ningún cobro.' : '');
  } catch (error) {
    currentAccessToken = '';
    if (isPlans) {
      document.querySelectorAll('[data-plan]').forEach(button=>{button.disabled=false;button.textContent=button.dataset.label;});
      highlightSelectedPlan();
    } else if (error.code !== 'UNAUTHORIZED') {
      message('No pudimos comprobar tu cuenta. Recarga para intentarlo de nuevo. No se realizó ningún cobro.', 'error');
    }
  } finally { routing = false; }
}

if (!isPlans) {
  if (params.get('auth_error') === 'retry') message('No se completó el acceso. Inténtalo de nuevo con Google o con tu correo.', 'error');
  $('#google-signin').addEventListener('click', async () => {
    if (!ready || !googleEnabled || googlePending) return;
    googlePending = true;
    $('#google-signin').disabled = true;
    $('#signup-submit').disabled = true;
    $('#google-label').textContent = 'Abriendo Google…';
    message('');
    try {
      await requestGoogleAccess();
    } catch (error) {
      googlePending = false;
      $('#google-signin').disabled = !googleEnabled;
      $('#signup-submit').disabled = waiting;
      $('#google-label').textContent = 'Continuar con Google';
      message(error.message, 'error');
    }
  });
  // Restore controls if the customer returns from Google's screen with Back.
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    googlePending = false;
    $('#google-signin').disabled = !ready || !googleEnabled;
    $('#signup-submit').disabled = !ready || waiting;
    $('#google-label').textContent = 'Continuar con Google';
  });
  if (login) {
    $('#account-title').textContent = 'Qué bueno verte de nuevo.';
    $('#account-intro').textContent = 'Entra a tu cuenta y continúa donde te quedaste.';
    $('#account-switch').replaceChildren(document.createTextNode('¿Primera vez aquí? '));
    const signup = document.createElement('a'); signup.href = next==='editor'?'/cuenta/?next=editor':'/cuenta/'; signup.textContent = 'Crea tu cuenta'; $('#account-switch').append(signup);
  }
  if(next==='editor'){
    $('#account-title').textContent='Tu editor empieza aquí.';$('#account-intro').textContent='Entra para guardar tus clips y editar por conversación.';
    document.querySelector('.on-steps').hidden=true;document.querySelector('.on-eyebrow').textContent='CREATIVERUSH EDITOR';document.querySelector('.on-bottom').textContent='Tus clips. Tu estilo. Tu video.';
    $('#account-switch a').href=login?'/cuenta/?next=editor':'/cuenta/?mode=login&next=editor';
  }
  if(next==='regalos'){
    $('#account-title').textContent='Su historia empieza aquí.';$('#account-intro').textContent='Entra para guardar sus recuerdos, añadir fotos y preparar la película.';
    document.querySelector('.on-steps').hidden=true;document.querySelector('.on-eyebrow').textContent='CREATIVERUSH REGALOS';document.querySelector('.on-bottom').textContent='Una historia que solo ustedes podrían protagonizar.';
    $('#account-switch a').href=login?'/cuenta/?next=regalos':'/cuenta/?mode=login&next=regalos';
  }
  if(next==='gift-admin'||next==='gift-orders'||next==='gift-checkout'){
    $('#account-title').textContent=next==='gift-admin'?'Administrar Regalos.':'Tus películas te esperan.';$('#account-intro').textContent=next==='gift-admin'?'Entra con la cuenta autorizada para consultar los pedidos.':'Entra para revisar tus guiones y descargar tus películas.';
    document.querySelector('.on-steps').hidden=true;document.querySelector('.on-eyebrow').textContent='CREATIVERUSH REGALOS';document.querySelector('.on-bottom').textContent='Tu cuenta. Tus películas.';
    $('#account-switch a').href=login?'/cuenta/?next='+next:'/cuenta/?mode=login&next='+next;
  }
  if(next==='gift-checkout'){$('#account-title').textContent='Tu regalo está a un paso.';$('#account-intro').textContent='Entra con tu correo para vincular la compra a tu película. Después volverás al resumen de tu regalo.';}
  if(next==='creator-v1'){
    $('#account-title').textContent='Tu próxima historia empieza aquí.';$('#account-intro').textContent='Crea contenido con IA a partir de una idea, un guion o una referencia.';
    document.querySelector('.on-steps').hidden=true;document.querySelector('.on-eyebrow').textContent='CREATIVERUSH CREADOR';document.querySelector('.on-bottom').textContent='Tu idea. Tu mundo. Tu video.';
    $('#account-switch a').href=login?'/cuenta/?next=creator-v1':'/cuenta/?mode=login&next=creator-v1';
  }
  if(next==='ads-sales-v1'){
    $('#account-title').textContent='Tu anuncio empieza aquí.';$('#account-intro').textContent='Entra al laboratorio para preparar el argumento y el guion de tu anuncio.';
    $('#account-switch a').href=login?'/cuenta/?next=ads-sales-v1':'/cuenta/?mode=login&next=ads-sales-v1';
  }
  $('#signup-form').addEventListener('submit', async event => {
    event.preventDefault(); if (!ready || waiting || googlePending) return;
    waiting = true; $('#signup-submit').disabled = true; $('#google-signin').disabled = true; message('Enviando tu enlace seguro…');
    try {
      await requestAccess($('#signup-email').value, !login);
      message(next==='gift-admin'||next==='gift-orders'||next==='gift-checkout'?'Revisa tu correo y abre el enlace en este navegador para consultar los pedidos.':next==='editor'?'Revisa tu correo y abre el enlace en este navegador para entrar al editor.':'Revisa tu correo y confirma el enlace en este navegador. Después verás tu plan; si ya tienes uno, entrarás a tu estudio.', 'success');
      $('#signup-submit').textContent = 'Enlace enviado';
      setTimeout(() => { waiting = false; $('#signup-submit').disabled = googlePending; $('#signup-submit').textContent = 'Enviar otro enlace'; }, 60000);
    } catch (error) {
      waiting = false; $('#signup-submit').disabled = false;
      message(error.message, 'error'); $('#signup-submit').textContent = login ? 'Enviarme mi acceso →' : 'Crear mi cuenta gratis →';
    } finally {
      $('#google-signin').disabled = !googleEnabled || googlePending;
    }
  });
} else {
  $('#signout').addEventListener('click', async () => { if (client) { await client.auth.signOut(); location.replace('/cuenta/'); } });
  const voiceAddon = $('#pack3-voice-addon');
  if (voiceAddon) {
    voiceAddon.addEventListener('change', () => {
      const withVoice = voiceAddon.checked;
      const cta = $('#pack3-cta');
      const priceEl = $('#pack3-price');
      const detailEl = $('#pack3-detail');
      if (priceEl) priceEl.innerHTML = withVoice ? '$648 <span>MXN</span>' : '$599 <span>MXN</span>';
      if (detailEl) detailEl.innerHTML = withVoice ? '<strong>3 anuncios + 1 voz clonada</strong> (180 s) · pago único' : '<strong>$200 MXN por anuncio</strong> (180 s) · pago único';
      if (cta) {
        cta.dataset.plan = withVoice ? 'pack3_voice_648' : 'pack3_599';
        cta.dataset.label = withVoice ? 'Elegir Pack 3 + Voz →' : 'Elegir Pack 3 →';
        if (!cta.disabled) cta.textContent = cta.dataset.label;
      }
    });
  }
  document.querySelectorAll('[data-plan]').forEach(button=>button.addEventListener('click', async () => {
    if (waiting) return; waiting = true; document.querySelectorAll('[data-plan]').forEach(b=>b.disabled=true);
    button.textContent = 'Abriendo Mercado Pago…'; message('');
    try {
      await startDirectCheckout(button.dataset.plan, { accessToken: currentAccessToken });
    } catch (error) {
      message(error.message, 'error'); waiting = false; document.querySelectorAll('[data-plan]').forEach(b=>{b.disabled=false;b.textContent=b.dataset.label;});
    }
  }));
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    waiting = false;
    document.querySelectorAll('[data-plan]').forEach(b=>{b.disabled=false;b.textContent=b.dataset.label;});
  });
  highlightSelectedPlan();
  if (params.get('pago') === 'cancelado') {
    message('El pago se canceló antes de completarse. Puedes volver a intentarlo cuando gustes; no se realizó ningún cobro.');
  }
  const timerNodes = [...document.querySelectorAll('[data-midnight-timer]')];
  if (timerNodes.length) {
    const tick = () => {
      const now = new Date();
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      const sec = Math.max(0, Math.floor((end.getTime() - now.getTime()) / 1000));
      const formatted = [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':');
      timerNodes.forEach((el) => { el.textContent = formatted; });
    };
    tick();
    window.setInterval(tick, 1000);
  }
}

async function boot() {
  try {
    client = await getAuthClient(); ready = true;
    const { data } = await client.auth.getSession();
    await routeSession(data.session);
    if (!isPlans) {
      $('#signup-submit').disabled = false;
      $('#signup-submit').textContent = login ? 'Enviarme mi acceso →' : 'Crear mi cuenta gratis →';
      // A disabled/misconfigured provider must not send customers to an error page.
      getAuthProviders().then(providers => {
        googleEnabled = providers.google;
        $('#google-signin').disabled = !googleEnabled || googlePending;
        $('#google-status').hidden = googleEnabled;
        $('#google-status').textContent = googleEnabled ? '' : 'Google aún no está disponible. Puedes continuar con tu correo.';
      }).catch(() => {
        $('#google-status').hidden = false;
        $('#google-status').textContent = 'No pudimos comprobar Google. Puedes continuar con tu correo.';
      });
    }
    client.auth.onAuthStateChange((_event, session) => setTimeout(() => routeSession(session), 0));
  } catch (error) {
    if (error.code === 'AUTH_CALLBACK_ERROR') { location.replace('/cuenta/?auth_error=retry'); return; }
    if (!isPlans) {
      message('No pudimos conectar con el registro. Recarga la página para intentarlo de nuevo; no se ha realizado ningún cobro.', 'error');
    }
  }
}
boot();
