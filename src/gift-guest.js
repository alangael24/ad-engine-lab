import {isPayFirst,giftPurchaseRequest} from '../assets/gift-pay-first-model.js';
import {giftBriefMissing} from '../assets/gift-brief.js';
import {getSupabaseAdmin,json,normalizeEmail,isExistingUserError} from './backend.js';
import {readJson,readBounded,imageType,rpc,UUID,apiError} from './generations.js';
import {giftRequest} from '../assets/gift-model.js';
import {projectData} from '../assets/studio-model.js';
import {VIDEO_PACKAGES} from './video-packages.js';
import {createGiftPreference,mercadoPagoEnabled,searchApprovedByOrder} from './mercadopago.js';
import {extractMetaCookies,sendMetaPurchaseEvent} from './meta-capi.js';
import {dispatchGiftModalAction,maybeAutoDispatchGiftPreview} from './gift-pipeline.js';
import {generateOrGetDraftPreview,readDraftPreview} from './gift-preview.js';

const TOKEN=/^[a-f0-9]{64}$/;
export const guestEnabled=env=>env.GIFT_GUEST_ENABLED==='true'&&Boolean(env.RESEND_API_KEY&&env.GIFT_EMAIL_FROM&&env.GIFT_EMAIL_VERIFIED==='true');
export const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
export async function digest(value){const bytes=typeof value==='string'?new TextEncoder().encode(value):value;return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');}
const fail=code=>{throw Error(code);};
async function one(db,table,column,value){const q=await db.from(table).select('*').eq(column,value).maybeSingle();if(q.error)throw q.error;return q.data;}
function stripPreviewField(fields){if(!fields||typeof fields!=='object')return {};const copy={...fields};delete copy._preview;delete copy._meta;delete copy._transferIntent;delete copy._resumeHash;delete copy._mpRejection;delete copy._mpRejections;delete copy._mpPaymentMeta;return copy;}

export async function guestOrderContext(context,id){
 const token=context.request.headers.get('x-gift-access')||'';
 if(!TOKEN.test(token)||!UUID.test(id||''))fail('GIFT_NOT_FOUND');
 const db=getSupabaseAdmin(context.env),c=await one(db,'gift_guest_checkouts','access_token',token);
 if(!c?.order_id||c.order_id!==id)fail('GIFT_NOT_FOUND');
 const order=await one(db,'gift_orders','id',id);if(!order)fail('GIFT_NOT_FOUND');
 return {db,user:{id:order.user_id},guest:true};
}
async function draftContext(context){
 const url=new URL(context.request.url),id=url.searchParams.get('draft'),token=context.request.headers.get('x-gift-draft')||'';
 if(!UUID.test(id||'')||!TOKEN.test(token))fail('GIFT_NOT_FOUND');
 const db=getSupabaseAdmin(context.env),d=await one(db,'gift_guest_drafts','id',id),tokenHash=await digest(token);
 if(!d||(d.secret_hash!==tokenHash&&d.fields?._resumeHash!==tokenHash)||Date.parse(d.expires_at)<=Date.now())fail('GIFT_NOT_FOUND');
 return {db,d,url};
}
function guestError(e){
 if(e.message==='GIFT_NOT_FOUND')return json({error:'Este enlace privado no está disponible. Abre el enlace original de tu pedido.',code:e.message},404);
 if(e.message==='GIFT_WHATSAPP_INVALID')return json({error:'Escribe tu WhatsApp de 10 dígitos (México: +52) para ver tu póster gratis.',code:e.message},400);
 if(e.message==='GIFT_INVALID')return json({error:'Revisa tu historia y las fotos antes de continuar.',code:e.message},400);
 if(e.message==='GIFT_PREVIEW_LIMIT')return json({error:'Alcanzaste el límite diario de vistas previas gratuitas. Puedes continuar con tu póster guardado o intentarlo mañana.',code:e.message},429);
 if(e.message==='GIFT_PREVIEW_UNAVAILABLE'||String(e.message||'').startsWith('GIFT_PREVIEW_IMAGE_FAILED'))return json({error:'No pudimos ilustrar tu póster en este momento. Inténtalo de nuevo en unos segundos.',code:'GIFT_PREVIEW_UNAVAILABLE'},503);
 return apiError(e);
}
export async function guestGet(context){try{
 const url=new URL(context.request.url);
 if(url.searchParams.has('config'))return json({enabled:guestEnabled(context.env),mercadoPago:mercadoPagoEnabled(context.env)});
 if(url.searchParams.has('order')){
  const token=context.request.headers.get('x-gift-access')||'';if(!TOKEN.test(token))fail('GIFT_NOT_FOUND');
  const db=getSupabaseAdmin(context.env);
  let c=await one(db,'gift_guest_checkouts','access_token',token);
  if(!c)fail('GIFT_NOT_FOUND');
  if(!c.order_id&&mercadoPagoEnabled(context.env)){
   try{
    const payment=await searchApprovedByOrder(context.env,`gift_${c.id}`);
    if(payment){
     const fulfilled=await fulfillGuestMercadoPago(db,context.env,payment,{waitUntil:context.waitUntil?.bind(context)});
     if(fulfilled?.orderId){
      const planMeta=VIDEO_PACKAGES[c.plan];
      return json({orderId:fulfilled.orderId,pending:false,checkoutId:c.id,plan:c.plan,amountTotal:(planMeta?.amount||0)*100,currency:'mxn',eventId:`mp_gift_${c.id}`});
     }
     c=await one(db,'gift_guest_checkouts','access_token',token);
    }
   }catch(err){console.error('[gift-guest] mp reconcile failed:',err?.message||err);}
  }
  const planMeta=VIDEO_PACKAGES[c.plan];
  return json({orderId:c.order_id,pending:!c.order_id,checkoutId:c.id,plan:c.plan,amountTotal:(planMeta?.amount||0)*100,currency:'mxn',eventId:c.checkout_session_id||`mp_gift_${c.id}`});
 }
 const {db,d}=await draftContext(context);
 if(url.searchParams.has('preview')){
  const preview=await readDraftPreview(db,d);
  return json({
   ...preview,
   plan:d.fields?.package||'gift_120',
   recipient:d.fields?.recipient||'',
   fields:stripPreviewField(d.fields),
   photoCount:Array.isArray(d.photos)?d.photos.length:0,
  });
 }
 const preview=await readDraftPreview(db,d);
 return json({
  title:(isPayFirst(d.fields)?giftPurchaseRequest(d.fields.package):giftRequest(d.fields,d.photos)).title,
  plan:d.fields.package,
  preview:preview.ready?preview:null,
 });
}catch(e){return guestError(e);}}

export async function guestPost(context){try{
 if(!guestEnabled(context.env))return json({error:'El pago sin registro todavía no está disponible.',code:'GIFT_GUEST_DISABLED'},503);
 const url=new URL(context.request.url),db=getSupabaseAdmin(context.env);
 if(url.searchParams.has('autopilot')){
  const auth=String(context.request.headers.get('authorization')||'').trim();
  const svcKey=String(context.env?.SUPABASE_SERVICE_ROLE_KEY||'').trim();
  if(!svcKey||auth!==`Bearer ${svcKey}`)return json({error:'UNAUTHORIZED'},401);
  const b=await readJson(context.request,4000);
  if(!UUID.test(b.orderId||'')||!UUID.test(b.userId||''))fail('GIFT_INVALID');
  const res=await dispatchGiftModalAction(context.env,'gift_autopilot',{
   orderId:b.orderId,
   userId:b.userId,
   trigger:String(b.trigger||'agy_watcher'),
   imageProvider:'nano_banana',
   voiceId:'latam_cine_mx',
   voiceSpeed:1.0,
   subtitlesEnabled:true,
  });
  return json({ok:Boolean(res?.dispatched),...res},res?.dispatched?200:502);
 }
 if(url.searchParams.has('create')){
  const b=await readJson(context.request,24000);
  if(!UUID.test(b.id||'')||!TOKEN.test(b.token||'')||!Array.isArray(b.photos))fail('GIFT_INVALID');
  const photos=b.photos.map(p=>({id:p.id,label:p.label,hash:p.hash,mime:p.mime,size:p.size}));
  if(new Set(photos.map(p=>p.id)).size!==photos.length||photos.some(p=>!UUID.test(p.id||'')||!TOKEN.test(p.hash||'')||!['image/png','image/jpeg','image/webp'].includes(p.mime)||!Number.isInteger(p.size)||p.size<1||p.size>6291456))fail('GIFT_INVALID');
  const cleanFields=stripPreviewField(b.fields);
  try{if(isPayFirst(cleanFields)){giftPurchaseRequest(cleanFields.package);if(photos.length||Object.keys(cleanFields).some(k=>!['flow','package'].includes(k)))fail('GIFT_INVALID');}else giftRequest(cleanFields,photos);}catch{fail('GIFT_INVALID');}
  const secretHash=await digest(b.token);
  const existing=await one(db,'gift_guest_drafts','id',b.id);
  if(existing){
   if(existing.secret_hash===secretHash&&JSON.stringify(stripPreviewField(existing.fields))===JSON.stringify(cleanFields)&&JSON.stringify(existing.photos)===JSON.stringify(photos)){
    return json({id:b.id});
   }
   fail('GIFT_INVALID');
  }
  const ip=context.request.headers.get('cf-connecting-ip')||context.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();if(!ip)fail('GIFT_INVALID');
  const {fbp:draftFbp,fbc:draftFbc}=extractMetaCookies(context.request);
  const draftUa=context.request.headers.get('user-agent')||'';
  const draftRef=context.request.headers.get('referer')||'';
  const storedFields={
   ...cleanFields,
   _meta:{
    ...(draftFbp?{fbp:draftFbp}:{}),
    ...(draftFbc?{fbc:draftFbc}:{}),
    clientIp:ip,
    ...(draftUa?{userAgent:draftUa.slice(0,300)}:{}),
    ...(draftRef?{eventSourceUrl:draftRef.slice(0,500)}:{}),
    capturedAt:new Date().toISOString(),
   },
  };
  await rpc(db,'gift_guest_create',{p_id:b.id,p_hash:secretHash,p_ip:await digest(ip),p_fields:storedFields,p_photos:photos});
  return json({id:b.id});
 }
 const {d}=await draftContext(context);
 if(url.searchParams.has('upload')){
  const photo=d.photos.find(p=>p.id===url.searchParams.get('upload'));if(!photo)fail('GIFT_NOT_FOUND');
  const bytes=await readBounded(context.request,6291456);
  if(bytes.length!==photo.size||imageType(bytes)[0]!==photo.mime||await digest(bytes)!==photo.hash)fail('GIFT_INVALID');
  // Hash-locked slots: retries can only restore the same photo, never overwrite it.
  const path=`gift-guests/${d.id}/${photo.id}`;
  const uploaded=await db.storage.from('studio-media').upload(path,bytes,{contentType:photo.mime,upsert:true});if(uploaded.error)throw uploaded.error;
  return json({id:photo.id});
 }
 if(url.searchParams.has('preview')){
  if(isPayFirst(d.fields))fail('GIFT_INVALID');
  for(const p of d.photos){const info=await db.storage.from('studio-media').info(`gift-guests/${d.id}/${p.id}`);if(info.error||Number(info.data?.size)!==p.size)fail('GIFT_INVALID');}
  const result=await generateOrGetDraftPreview(db,context.env,d,{waitUntil:context.waitUntil?.bind(context)});
  return json(result,result.pending?202:200);
 }
 if(url.searchParams.has('intent')){
  const b=await readJson(context.request,600);
  const action=String(b?.action||'').trim();
  if(!['open','copy_clabe','wa_click'].includes(action))fail('GIFT_INVALID');
  const plan=['gift_60','gift_120'].includes(b?.plan)?b.plan:(d.fields?.package||'gift_120');
  const nowIso=new Date().toISOString();
  const prev=(d.fields&&typeof d.fields._transferIntent==='object'&&d.fields._transferIntent)?d.fields._transferIntent:{};
  const nextIntent={
   ...prev,
   plan,
   lastAction:action,
   lastAt:nowIso,
   count:Number(prev.count||0)+1,
   ...(action==='open'&&!prev.openedAt?{openedAt:nowIso}:{}),
   ...(action==='copy_clabe'?{copiedClabeAt:nowIso}:{}),
   ...(action==='wa_click'?{waClickedAt:nowIso}:{}),
  };
  const nextFields={...(d.fields||{}),_transferIntent:nextIntent};
  const up=await db.from('gift_guest_drafts').update({fields:nextFields}).eq('id',d.id);
  if(up.error)throw up.error;
  return json({ok:true,action,plan});
 }
 if(url.searchParams.has('checkout')){
  const b=await readJson(context.request,2500),plan=VIDEO_PACKAGES[b.plan];if(!['gift_60','gift_120'].includes(b.plan)||!plan)fail('GIFT_INVALID');
  const patchMemory2=typeof b.memory2==='string'?b.memory2.trim().slice(0,300):'';
  const patchEmail=typeof b.email==='string'&&b.email.includes('@')?normalizeEmail(b.email):'';
  if(!isPayFirst(d.fields)&&((patchMemory2&&patchMemory2!==String(d.fields.memory2||'').trim())||(patchEmail&&patchEmail!==String(d.fields.buyerEmail||'')))){
   const nextFields={...d.fields,...(patchMemory2?{memory2:patchMemory2}:{}),...(patchEmail?{buyerEmail:patchEmail}:{})};
   try{giftRequest({...stripPreviewField(nextFields),package:b.plan},d.photos);}catch{fail('GIFT_INVALID');}
   const up=await db.from('gift_guest_drafts').update({fields:nextFields}).eq('id',d.id);if(up.error)throw up.error;
   d.fields=nextFields;
  }
  if(!isPayFirst(d.fields)&&d.fields.briefVersion==='1'&&giftBriefMissing(d.fields,b.plan).length)return json({error:'Completa los recuerdos y la dedicatoria de esta opción antes de pagar.',code:'GIFT_BRIEF_INCOMPLETE'},400);
  for(const p of d.photos){const info=await db.storage.from('studio-media').info(`gift-guests/${d.id}/${p.id}`);if(info.error||Number(info.data?.size)!==p.size)fail('GIFT_INVALID');}
  const c=await rpc(db,'gift_guest_checkout',{p_draft:d.id,p_plan:b.plan,p_token:randomToken()});
  const portal=`/regalos/pedido/#gift=${c.access_token}`;
  if(c.order_id)return json({paid:true,portal});

  const forceStripe=b.provider==='stripe'&&context.env?.STRIPE_FALLBACK_ENABLED==='true';
  if(mercadoPagoEnabled(context.env)&&!forceStripe){
   const rawEmail=String(b.email||d.fields?.buyerEmail||'').trim();
   const email=rawEmail&&rawEmail.includes('@')?normalizeEmail(rawEmail):'';
   const draftMeta=d.fields?._meta||{};
   const {fbp:cookieFbp,fbc:cookieFbc}=extractMetaCookies(context.request);
   const fbp=cookieFbp||draftMeta.fbp||'';
   const fbc=cookieFbc||draftMeta.fbc||'';
   const clientIp=context.request.headers.get('cf-connecting-ip')||context.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()||draftMeta.clientIp||'';
   const userAgent=context.request.headers.get('user-agent')||draftMeta.userAgent||'';
   const reqOrigin=new URL(context.request.url).origin;
   const appUrl=String(context.env?.APP_URL||reqOrigin||'https://creativerushai.com').replace(/\/$/,'');
   const eventSourceUrl=context.request.headers.get('referer')||draftMeta.eventSourceUrl||`${appUrl}/regalos/crear/`;
   const payerName=String(d.fields?.senderName||d.fields?.additionalNames||'').trim();
   const payerPhone=String(d.fields?.whatsapp||'').trim();
   const recipientName=String(d.fields?.recipient||'').trim();
   const draftToken=String(context.request.headers.get('x-gift-draft')||'').trim();
   const pref=await createGiftPreference(context.env,{
    checkoutId:c.id,
    draftId:d.id,
    draftToken:TOKEN.test(draftToken)?draftToken:'',
    accessToken:c.access_token,
    plan,
    email,
    payerName,
    payerPhone,
    recipientName,
    appUrl,
    fbp,
    fbc,
    clientIp,
    userAgent,
    eventSourceUrl,
   });
   return json({provider:'mercadopago',url:pref.url,portal,checkoutId:c.id,plan:plan.code,amount:plan.amount});
  }

  const payment=new URL(plan.url);payment.searchParams.set('client_reference_id','gift_'+c.id);payment.searchParams.set('locale','es');
  return json({provider:'stripe',url:payment.href,portal,checkoutId:c.id,plan:plan.code,amount:plan.amount});
 }
 fail('GIFT_INVALID');
}catch(e){return guestError(e);}}

export async function fulfillGuest(db,event,session,plan,paymentLinkId){
 const id=String(session.client_reference_id||'').slice(5);if(!UUID.test(id))fail('GIFT_INVALID');
 let c=await one(db,'gift_guest_checkouts','id',id);
 if(!c||c.plan!==plan.code||session.payment_status!=='paid'||session.currency!=='mxn'||session.amount_total!==plan.amount*100)fail('GIFT_INVALID');
 if(c.order_id&&c.checkout_session_id===session.id)return {applied:false,orderId:c.order_id};
 if(c.order_id)c=await rpc(db,'gift_guest_repeat_payment',{p_parent:c.id,p_session:session.id,p_token:randomToken()});
 if(c.order_id)return {applied:false,orderId:c.order_id};
 // Do not mark an email as verified merely because it was entered during payment.
 const email=normalizeEmail(session.customer_details?.email||session.customer_email);if(!email||!email.includes('@'))fail('GIFT_INVALID');
 const created=await db.auth.admin.createUser({email,email_confirm:false});if(created.error&&!isExistingUserError(created.error))throw created.error;
 const d=await one(db,'gift_guest_drafts','id',c.draft_id);if(!d)fail('GIFT_NOT_FOUND');
 const photos=[],assets=[];
 for(const p of d.photos){
  const hex=await digest(`${c.id}:${p.id}`),assetId=`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
  const path=`gift-orders/${c.id}/${assetId}`;
  const info=await db.storage.from('studio-media').info(path);
  if(info.error){const copy=await db.storage.from('studio-media').copy(`gift-guests/${d.id}/${p.id}`,path);if(copy.error)throw copy.error;}
  photos.push({id:assetId,label:p.label});assets.push({id:assetId,kind:'image',name:p.label,bucket:'studio-media',storage_path:path,mime_type:p.mime,size_bytes:p.size});
 }
 const data=projectData(isPayFirst(d.fields)?giftPurchaseRequest(plan.code):giftRequest({...d.fields,package:plan.code},photos));
 const fulfilled=await rpc(db,'gift_guest_fulfill',{p_checkout:c.id,p_event:event.id,p_session:session.id,p_link:paymentLinkId,p_email:email,p_customer:typeof session.customer==='string'?session.customer:null,p_plan:plan.code,p_amount:session.amount_total,p_currency:session.currency,p_data:data,p_assets:assets});
 const pre=d.fields?._preview;
 if(pre?.posterPath){
  try{
   const ext=pre.posterPath.split('.').pop()||'png';
   const targetPoster=`gift-orders/${c.id}/precheckout-poster.${ext}`;
   const info=await db.storage.from('studio-media').info(targetPoster);
   if(info.error){await db.storage.from('studio-media').copy(pre.posterPath,targetPoster);}
   const qProj=await db.from('studio_projects').select('id,data').eq('id',c.id).maybeSingle();
   if(!qProj.error&&qProj.data){
    const nextData={
     ...(qProj.data.data||{}),
     giftPrecheckoutPreview:{
      movieTitle:pre.movieTitle||'',
      tagline:pre.tagline||'',
      synopsis:pre.synopsis||'',
      openingBeat:pre.openingBeat||'',
      posterPath:targetPoster,
      model:pre.model||null,
      generatedAt:pre.generatedAt||null,
     },
    };
    await db.from('studio_projects').update({data:nextData}).eq('id',c.id);
   }
  }catch(err){console.error('[gift-guest] carry precheckout poster failed:',err?.message||err);}
 }
 return {...fulfilled,whatsapp:d?.fields?.whatsapp||''};
}

export async function fulfillGuestMercadoPago(db,env,payment,{waitUntil=null,fetchImpl=fetch}={}){
 if(!payment||payment.status!=='approved')return {applied:false,ignored:true,reason:'not_approved'};
 const meta=payment.metadata||{};
 const extRef=String(payment.external_reference||'').trim();
 const checkoutId=extRef.startsWith('gift_')?extRef.slice(5):String(meta.checkout_id||'').trim();
 if(!UUID.test(checkoutId))fail('GIFT_INVALID');
 const planCode=String(meta.plan||'').trim();
 const plan=['gift_60','gift_120'].includes(planCode)?VIDEO_PACKAGES[planCode]:null;
 if(!plan)fail('GIFT_INVALID');
 const currency=String(payment.currency_id||'').toLowerCase();
 const amountCentavos=Math.round(Number(payment.transaction_amount||0)*100);
 if(currency!=='mxn'||amountCentavos!==plan.amount*100)fail('GIFT_INVALID');
 const email=normalizeEmail(meta.user_email||payment.payer?.email);
 if(!email||!email.includes('@'))fail('GIFT_INVALID');

 const syntheticEvent={id:`mp_pay_${payment.id}`};
 const syntheticSession={
  id:`mp_gift_${checkoutId}`,
  client_reference_id:`gift_${checkoutId}`,
  payment_status:'paid',
  currency:'mxn',
  amount_total:amountCentavos,
  customer:null,
  customer_email:email,
  customer_details:{email},
 };
 const fulfilled=await fulfillGuest(db,syntheticEvent,syntheticSession,plan,`mp_${plan.code}`);
 const giftOrderId=fulfilled?.orderId||fulfilled?.order_id||fulfilled?.id;

 if(fulfilled?.applied){
  const draftId=String(meta.draft_id||'').trim();
  if(UUID.test(draftId)){
   try{
    const dq=await db.from('gift_guest_drafts').select('id,fields').eq('id',draftId).maybeSingle();
    if(!dq.error&&dq.data){
     const nextFields={
      ...(dq.data.fields||{}),
      _mpPaymentMeta:{
       paymentId:String(payment.id||''),
       method:String(payment.payment_method_id||''),
       type:String(payment.payment_type_id||''),
       installments:Number(payment.installments||1),
       amount:Number(payment.transaction_amount||0),
       approvedAt:new Date().toISOString(),
      },
     };
     await db.from('gift_guest_drafts').update({fields:nextFields}).eq('id',draftId);
    }
   }catch(err){console.error('[gift-guest] save _mpPaymentMeta failed:',err?.message||err);}
  }
  const appUrl=String(env?.APP_URL||'https://creativerushai.com').replace(/\/$/,'');
  const postWork=sendMetaPurchaseEvent(env,{
   eventId:`mp_gift_${checkoutId}`,
   email,
   phone:fulfilled?.whatsapp||'',
   valueMxn:plan.amount,
   planCode:plan.code,
   planName:plan.name,
   fbp:meta.fbp||'',
   fbc:meta.fbc||'',
   clientIp:meta.client_ip||'',
   userAgent:meta.user_agent||'',
   eventSourceUrl:meta.event_source_url||`${appUrl}/regalos/crear/`,
   fetchImpl,
  }).catch(()=>{});
  if(typeof waitUntil==='function')waitUntil(postWork);
  else await postWork;
 }

 if(fulfilled?.applied&&giftOrderId&&env?.GIFT_AUTO_PIPELINE_ENABLED==='true'){
  const q=await db.from('gift_orders').select('id,user_id,status,personalization').eq('id',giftOrderId).maybeSingle();
  if(!q.error&&q.data)maybeAutoDispatchGiftPreview({env,waitUntil},q.data,{db});
 }
 return fulfilled;
}

export async function recordGiftMercadoPagoRejection(db,payment){
 try{
  if(!payment)return {tracked:false,reason:'missing_payment'};
  const meta=payment.metadata||{};
  let draftId=String(meta.draft_id||'').trim();
  const extRef=String(payment.external_reference||'').trim();
  const checkoutId=extRef.startsWith('gift_')?extRef.slice(5):String(meta.checkout_id||'').trim();
  if(!UUID.test(draftId)&&UUID.test(checkoutId)){
   const cq=await db.from('gift_guest_checkouts').select('draft_id,order_id').eq('id',checkoutId).maybeSingle();
   if(!cq.error&&cq.data){
    if(cq.data.order_id)return {tracked:false,reason:'already_paid'};
    draftId=String(cq.data.draft_id||'').trim();
   }
  }
  if(!UUID.test(draftId))return {tracked:false,reason:'no_draft_id'};
  const dq=await db.from('gift_guest_drafts').select('id,fields').eq('id',draftId).maybeSingle();
  if(dq.error||!dq.data)return {tracked:false,reason:'draft_not_found'};
  const curFields=dq.data.fields||{};
  if(curFields._paidOrderId||curFields.paidOrderId)return {tracked:false,reason:'already_paid'};
  const entry={
   paymentId:String(payment.id||''),
   checkoutId:UUID.test(checkoutId)?checkoutId:null,
   status:String(payment.status||'rejected'),
   statusDetail:String(payment.status_detail||''),
   method:String(payment.payment_method_id||''),
   type:String(payment.payment_type_id||''),
   amount:Number(payment.transaction_amount||0),
   plan:String(meta.plan||''),
   rejectedAt:new Date().toISOString(),
  };
  const prevList=Array.isArray(curFields._mpRejections)?curFields._mpRejections:[];
  const deduped=[...prevList.filter((x)=>String(x?.paymentId||'')!==entry.paymentId),entry].slice(-5);
  const nextFields={...curFields,_mpRejection:entry,_mpRejections:deduped};
  const up=await db.from('gift_guest_drafts').update({fields:nextFields}).eq('id',draftId);
  if(up.error)throw up.error;
  return {tracked:true,draftId,paymentId:entry.paymentId,statusDetail:entry.statusDetail};
 }catch(err){
  console.error('[gift-guest] recordGiftMercadoPagoRejection failed:',err?.message||err);
  return {tracked:false,error:String(err?.message||err)};
 }
}
