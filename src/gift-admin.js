import {json} from './backend.js';
import {authContext,apiError,readJson,rpc,UUID} from './generations.js';
import {own,signed} from './studio.js';
import {
 deliverGiftCandidate,
 dispatchGiftModalAction,
 hydrateGiftPipelineMedia,
 patchGiftPipeline,
 readGiftPipeline,
 readHydratedPrecheckoutPreview,
} from './gift-pipeline.js';
// Only server-managed metadata from a freshly verified Auth user grants access.
// user_metadata, request headers and query parameters never grant this role.
// An explicitly configured email is allowed only after Auth verifies ownership.
export const isGiftAdmin=(user,env={})=>user?.app_metadata?.creativerush_gift_admin===true||Boolean(user?.email_confirmed_at&&user?.email&&(env.GIFT_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean).includes(user.email.toLowerCase()));
const statuses=['received','script_ready','approved','producing','ready','cancelled'];
const summary=o=>({id:o.id,title:o.brief?.title||'Película personalizada',status:o.status,needsPersonalization:o.personalization?.state==='pending',targetSeconds:o.target_seconds,reservedSeconds:o.reserved_seconds,deliveredSeconds:o.delivered_seconds,createdAt:o.created_at,updatedAt:o.updated_at});
export async function getGiftAdmin(context){try{
 const {db,user}=await authContext(context);
 if(!isGiftAdmin(user,context.env))return json({code:'FORBIDDEN',error:'Esta sección está disponible únicamente para la cuenta administradora.'},403);
 const url=new URL(context.request.url),id=url.searchParams.get('id');
 if(id){
  if(!UUID.test(id))return json({error:'Pedido no válido.'},400);
  const q=await db.from('gift_orders').select('*').eq('id',id).maybeSingle();if(q.error)throw q.error;
  const o=q.data;if(!o)return json({error:'No encontramos ese pedido.'},404);
  if(url.searchParams.has('download')){
   if(o.status!=='ready'||!o.asset_id)return json({error:'La película todavía no está entregada.'},409);
   const asset=await own(db,'studio_assets',o.user_id,o.asset_id);return json({url:await signed(db,asset.bucket,asset.storage_path,true)});
  }
  const contact=await db.from('gift_guest_checkouts').select('whatsapp_phone,whatsapp_consented_at,access_token').eq('order_id',o.id).maybeSingle();if(contact.error)throw contact.error;
  const delivery=contact.data?.whatsapp_phone&&contact.data?.whatsapp_consented_at?{phone:contact.data.whatsapp_phone,consentedAt:contact.data.whatsapp_consented_at}:null;
  if(url.searchParams.has('whatsapp')){
   if(!delivery||!['script_ready','ready'].includes(o.status))return json({error:'WhatsApp estará disponible cuando el cliente lo haya solicitado y el guion o la película estén listos.'},409);
   const portal=new URL('/regalos/pedido/',context.env.APP_URL||'https://creativerushai.com');if(portal.protocol!=='https:')throw Error('INVALID_APP_URL');portal.hash='gift='+contact.data.access_token;
   const message=o.status==='ready'?'Tu película de CreativeRush está lista. Descárgala aquí:':'Tu guion de CreativeRush está listo. Revísalo y apruébalo aquí:';
   return json({url:'https://wa.me/'+delivery.phone.slice(1)+'?text='+encodeURIComponent(message+'\n'+portal.href+'\nEste enlace es privado. Guárdalo y no lo compartas.')});
  }
  const customer=await db.auth.admin.getUserById(o.user_id);if(customer.error)throw customer.error;
  const ids=[...new Set(o.brief?.creativeMemory?.characterAssetIds||[])].filter(x=>UUID.test(x)).slice(0,20);
  const photos=await Promise.all(ids.map(async assetId=>{
   // The project snapshot is never authority to sign another customer's asset.
   const a=await own(db,'studio_assets',o.user_id,assetId);
   if(a.kind!=='image'||!['image/jpeg','image/png','image/webp'].includes(a.mime_type))throw Error('GIFT_REFERENCE_INVALID');
   return {id:a.id,name:a.name,url:await signed(db,a.bucket,a.storage_path)};
  }));
  const [rawPipeline,precheckoutPreview]=await Promise.all([
   readGiftPipeline(db,o.id),
   readHydratedPrecheckoutPreview(db,o.id),
  ]);
  const pipeline=await hydrateGiftPipelineMedia(db,rawPipeline);
  return json({order:{...summary(o),revision:o.revision,script:o.script,brief:o.brief,customerNote:o.customer_note,reviewNote:o.review_note,approvedAt:o.approved_at,deliveredAt:o.delivered_at,whatsapp:delivery,customerEmail:customer.data.user?.email||'',photos,pipeline,precheckoutPreview}});
 }
 const status=url.searchParams.get('status')||'',page=Number(url.searchParams.get('page')||0);
 if(status&&!statuses.includes(status)||!Number.isInteger(page)||page<0||page>10000)return json({error:'Filtro no válido.'},400);
 let q=db.from('gift_orders').select('id,brief,personalization,status,target_seconds,reserved_seconds,delivered_seconds,created_at,updated_at').order('created_at',{ascending:false}).order('id',{ascending:false}).range(page*50,page*50+50);
 if(status)q=q.eq('status',status);
 const r=await q;if(r.error)throw r.error;
 return json({orders:r.data.slice(0,50).map(summary),page,hasMore:r.data.length>50});
}catch(e){return apiError(e);}}

export async function postGiftAdmin(context){try{
 const {db,user}=await authContext(context);
 if(!isGiftAdmin(user,context.env))return json({code:'FORBIDDEN',error:'Esta sección está disponible únicamente para la cuenta administradora.'},403);
 const b=await readJson(context.request,64000);
 const id=String(b.id||'').trim(),action=String(b.action||'').trim();
 if(!UUID.test(id))return json({error:'Pedido no válido.'},400);
 const q=await db.from('gift_orders').select('*').eq('id',id).maybeSingle();if(q.error)throw q.error;
 const o=q.data;if(!o)return json({error:'No encontramos ese pedido.'},404);
 if(o.status==='cancelled')return json({error:'Este pedido fue cancelado.'},409);

 if(action==='prepare_preview'){
  if(o.personalization?.state==='pending')return json({error:'El cliente todavía no completa la historia y fotos de este pedido.'},409);
  const dispatch=await dispatchGiftModalAction(context.env,'gift_prepare_preview',{
   orderId:o.id,
   userId:o.user_id,
   voiceProvider:b.voiceProvider||undefined,
   voiceId:b.voiceId||undefined,
   voiceSpeed:b.voiceSpeed?Number(b.voiceSpeed):undefined,
   bgmFile:b.bgmFile||undefined,
   subtitlesEnabled:typeof b.subtitlesEnabled==='boolean'?b.subtitlesEnabled:undefined,
  });
  if(!dispatch.dispatched)return json({code:'MODAL_UNAVAILABLE',error:`No se pudo iniciar Modal Serverless (${dispatch.reason||'revisa MODAL_ORCHESTRATOR_URL'}).`},503);
  const pipeline=await patchGiftPipeline(db,o.id,{stage:'queued_preview',error:null,lastCallId:dispatch.callId||null});
  return json({ok:true,action,callId:dispatch.callId||null,pipeline});
 }

 if(action==='save_storyboard'){
  const current=await readGiftPipeline(db,o.id);
  if(!current)return json({error:'Primero genera el guion y storyboard (Fase 1).'},409);
  const scenes=(current.scenes||[]).map(sc=>{
   const ed=b.sceneEdits?.[String(sc.index)]||b.sceneEdits?.[sc.id];
   if(!ed||typeof ed!=='object')return sc;
   return {
    ...sc,
    narrationText:typeof ed.narrationText==='string'&&ed.narrationText.trim()?ed.narrationText.trim():sc.narrationText,
    motionPrompt:typeof ed.motionPrompt==='string'&&ed.motionPrompt.trim()?ed.motionPrompt.trim():sc.motionPrompt,
   };
  });
  const script=typeof b.script==='string'&&b.script.trim()?b.script.trim():scenes.map(s=>s.narrationText).join('\n');
  const pipeline=await patchGiftPipeline(db,o.id,{
   scenes,
   script,
   voiceProvider:b.voiceProvider||current.voiceProvider,
   voiceId:b.voiceId||current.voiceId,
   voiceSpeed:b.voiceSpeed!=null?Number(b.voiceSpeed):current.voiceSpeed,
   bgmFile:b.bgmFile!==undefined?b.bgmFile:current.bgmFile,
   bgmVolume:b.bgmVolume!=null?Number(b.bgmVolume):current.bgmVolume,
   subtitlesEnabled:typeof b.subtitlesEnabled==='boolean'?b.subtitlesEnabled:current.subtitlesEnabled,
  });
  return json({ok:true,action,pipeline});
 }

 if(action==='publish_script'){
  const current=await readGiftPipeline(db,o.id);
  const script=String(b.script||current?.script||'').trim();
  if(!script||script.length>6000)return json({error:'El guion debe tener entre 1 y 6000 caracteres.'},400);
  if(!['received','script_ready'].includes(o.status))return json({error:'El guion ya fue aprobado o el pedido ya está en producción.'},409);
  const updated=await rpc(db,'gift_order_operator',{p_id:o.id,p_action:'script',p_expected:o.revision,p_data:{script}});
  if(current)await patchGiftPipeline(db,o.id,{script,scriptPublishedAt:new Date().toISOString()});
  return json({ok:true,action,order:summary(updated),revision:updated.revision});
 }

 if(action==='regen_still'){
  const target=b.target==='cast'?'cast':'scene';
  const sceneIndex=target==='scene'?Number(b.sceneIndex||0):0;
  if(target==='scene'&&(!Number.isInteger(sceneIndex)||sceneIndex<1||sceneIndex>24))return json({error:'Número de escena no válido.'},400);
  const dispatch=await dispatchGiftModalAction(context.env,'gift_regen_still',{
   orderId:o.id,
   target,
   sceneIndex,
   instruction:String(b.instruction||'').slice(0,500),
   imagePrompt:String(b.imagePrompt||'').slice(0,1500),
  });
  if(!dispatch.dispatched)return json({code:'MODAL_UNAVAILABLE',error:`No se pudo iniciar Modal Serverless (${dispatch.reason||'revisa MODAL_ORCHESTRATOR_URL'}).`},503);
  const pipeline=await patchGiftPipeline(db,o.id,{lastRegenCallId:dispatch.callId||null,error:null});
  return json({ok:true,action,callId:dispatch.callId||null,pipeline});
 }

 if(action==='render_movie'){
  const current=await readGiftPipeline(db,o.id);
  if(!current?.scenes?.length)return json({error:'Primero genera el storyboard e imágenes (Fase 1).'},409);
  let activeOrder=o;
  if(activeOrder.status==='approved'){
   activeOrder=await rpc(db,'gift_order_operator',{p_id:activeOrder.id,p_action:'start',p_expected:activeOrder.revision,p_data:{}});
  }
  const dispatch=await dispatchGiftModalAction(context.env,'gift_render_movie',{
   orderId:o.id,
   resolution:b.resolution||'720p',
   voiceProvider:b.voiceProvider||current.voiceProvider,
   voiceId:b.voiceId||current.voiceId,
   voiceSpeed:b.voiceSpeed!=null?Number(b.voiceSpeed):current.voiceSpeed,
   bgmFile:b.bgmFile!==undefined?b.bgmFile:current.bgmFile,
   bgmVolume:b.bgmVolume!=null?Number(b.bgmVolume):current.bgmVolume,
   subtitlesEnabled:typeof b.subtitlesEnabled==='boolean'?b.subtitlesEnabled:current.subtitlesEnabled,
   sceneEdits:b.sceneEdits||undefined,
   regenSceneIndices:Array.isArray(b.regenSceneIndices)?b.regenSceneIndices.map(Number).filter(n=>Number.isInteger(n)&&n>=1&&n<=24):undefined,
  });
  if(!dispatch.dispatched)return json({code:'MODAL_UNAVAILABLE',error:`No se pudo iniciar Modal Serverless (${dispatch.reason||'revisa MODAL_ORCHESTRATOR_URL'}).`},503);
  const pipeline=await patchGiftPipeline(db,o.id,{stage:'queued_render',error:null,lastRenderCallId:dispatch.callId||null});
  return json({ok:true,action,callId:dispatch.callId||null,order:summary(activeOrder),pipeline});
 }

 if(action==='deliver'){
  const current=await readGiftPipeline(db,o.id);
  try{
   const result=await deliverGiftCandidate(db,o,current,{reviewNote:b.reviewNote});
   return json({ok:true,action,assetId:result.assetId,alreadyDelivered:result.alreadyDelivered,order:summary(result.order)});
  }catch(err){
   const map={
    GIFT_REVIEW_NOTE_REQUIRED:[400,'Escribe una nota breve de revisión antes de entregar la película.'],
    GIFT_CANDIDATE_MISSING:[409,'Todavía no existe un MP4 candidato renderizado para entregar.'],
    GIFT_CANDIDATE_DURATION_INVALID:[409,'La duración del MP4 candidato excede el paquete comprado o no es válida.'],
    GIFT_CANDIDATE_TOO_LARGE:[409,'El MP4 candidato supera el límite de 50 MiB.'],
    GIFT_ORDER_NOT_READY_TO_DELIVER:[409,'El cliente debe haber aprobado el guion (estado aprobado o en producción) antes de entregar.'],
    GIFT_ALREADY_DELIVERED_DIFFERENT:[409,'Este pedido ya fue entregado con una película diferente.'],
   };
   const hit=map[err?.message];
   if(hit)return json({code:err.message,error:hit[1]},hit[0]);
   throw err;
  }
 }

 return json({error:'Acción de administración no válida.'},400);
}catch(e){return apiError(e);}}
