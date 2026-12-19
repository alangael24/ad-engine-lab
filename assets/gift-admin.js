import {apiRequest,getAuthClient} from './auth-client.js';
const $=s=>document.querySelector(s),params=new URLSearchParams(location.search),id=params.get('id');
let page=0,busy=false,pollTimer=null,currentOrder=null;
const states={received:'Historia recibida',script_ready:'Guion por aprobar',approved:'Aprobado · por producir',producing:'En producción',ready:'Entregado',cancelled:'Cancelado'};
const pipeStages={
 queued_preview:'En cola · generando guion e imágenes…',
 preparing_storyboard:'Analizando fotos y escribiendo guion Pixar…',
 generating_stills:'Generando cast 3D, escenas y narración…',
 awaiting_storyboard_approval:'Checkpoint 1 · Listo para aprobar guion e imágenes',
 queued_render:'En cola · iniciando GPUs H100 en Modal…',
 rendering_clips:'Renderizando clips Pixar 3D en H100…',
 assembling_movie:'Ensamblando película final con FFmpeg…',
 awaiting_delivery_approval:'Checkpoint 2 · MP4 candidato listo para revisar y entregar',
 delivered:'Entregado al cliente',
 failed:'Error en producción',
};
const activeStages=new Set(['queued_preview','preparing_storyboard','generating_stills','queued_render','rendering_clips','assembling_movie']);
const date=value=>value?new Date(value).toLocaleString('es-MX'):'—';
const el=(tag,text,className)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(className)n.className=className;return n;};
function fact(name,value){const box=el('div','');box.append(el('dt',name),el('dd',String(value??'—')));$('#facts').append(box);}
function stopPolling(){if(pollTimer){clearTimeout(pollTimer);pollTimer=null;}}
function readVoiceSelection(){
 const raw=String($('#pipe-voice').value||'qwen3_tts:latam_documental_profundo');
 const [voiceProvider,voiceId]=raw.split(':');
 return {voiceProvider:voiceProvider||'qwen3_tts',voiceId:voiceId||'latam_documental_profundo'};
}
function collectSceneEdits(){
 const edits={};
 for(const card of document.querySelectorAll('.scene-card[data-scene-index]')){
  const idx=card.dataset.sceneIndex;
  const narration=card.querySelector('textarea[data-role="narration"]')?.value?.trim();
  if(narration)edits[idx]={narrationText:narration};
 }
 return edits;
}
async function postAdmin(body){
 return apiRequest('/api/gift-admin',{method:'POST',body:JSON.stringify({id,...body})});
}
function renderPipeline(o){
 const pipe=o.pipeline||null;
 const stage=pipe?.stage||'';
 $('#pipeline-stage-badge').textContent=pipe?(pipeStages[stage]||stage):'Sin iniciar';
 if(pipe?.error){
  $('#pipeline-status-msg').textContent='Error: '+pipe.error;
 }else if(activeStages.has(stage)){
  $('#pipeline-status-msg').textContent='Trabajando en Modal Serverless ($0 idle). Esta página se actualiza automáticamente cada 5 segundos…';
 }else if(stage==='awaiting_storyboard_approval'){
  $('#pipeline-status-msg').textContent=`${pipe.scenes?.length||0} escenas listas (~${pipe.estimatedTotalSeconds||o.targetSeconds} s estimados). Revisa guion, cast e imágenes antes de gastar GPU H3.`;
 }else if(stage==='awaiting_delivery_approval'){
  $('#pipeline-status-msg').textContent='Reproduce el MP4 candidato abajo. Nada se ha enviado al cliente todavía.';
 }else if(stage==='delivered'){
  $('#pipeline-status-msg').textContent='Película aprobada y entregada al cliente.';
 }else{
  $('#pipeline-status-msg').textContent=o.needsPersonalization?'Esperando a que el cliente complete su historia y fotos.':'Haz clic en Fase 1 para generar guion, hoja de personajes Pixar 3D, escenas y narración.';
 }

 if(pipe?.voiceProvider&&pipe?.voiceId){
  const val=`${pipe.voiceProvider}:${pipe.voiceId}`;
  if([...$('#pipe-voice').options].some(opt=>opt.value===val))$('#pipe-voice').value=val;
 }
 if(pipe&&pipe.bgmFile!==undefined)$('#pipe-bgm').value=pipe.bgmFile||'';
 if(pipe)$('#pipe-subtitles').checked=Boolean(pipe.subtitlesEnabled);

 const isRunning=activeStages.has(stage);
 const isCancelled=o.status==='cancelled';
 $('#btn-prepare-preview').disabled=isRunning||isCancelled||o.needsPersonalization;

 // Checkpoint 1: Cast + 12/24 scene stills
 const hasScenes=Boolean(pipe?.scenes?.length);
 $('#checkpoint-1').hidden=!hasScenes;
 if(hasScenes){
  $('#cast-box').hidden=!pipe.castImageUrl;
  if(pipe.castImageUrl){
   $('#cast-img').src=pipe.castImageUrl;
   $('#cast-summary').textContent=pipe.castSummary||pipe.castPrompt||'';
  }
  $('#btn-regen-cast').disabled=isRunning||isCancelled;

  const grid=$('#storyboard-grid');
  grid.replaceChildren();
  for(const sc of pipe.scenes){
   const card=el('div',null,'scene-card');
   card.dataset.sceneIndex=String(sc.index);
   const head=el('div',null,'scene-card-head');
   head.append(el('span',`Escena ${String(sc.index).padStart(2,'0')} · ${sc.beatTitle||''}`),el('span',sc.voiceDuration?`${sc.voiceDuration}s`:'5s'));
   card.append(head);
   if(sc.imageUrl){
    const img=document.createElement('img');
    img.src=sc.imageUrl;img.alt=`Escena ${sc.index}`;img.loading='lazy';
    card.append(img);
   }
   if(sc.voiceUrl){
    const audio=document.createElement('audio');
    audio.controls=true;audio.preload='none';audio.src=sc.voiceUrl;
    card.append(audio);
   }
   const ta=document.createElement('textarea');
   ta.rows=2;ta.dataset.role='narration';ta.value=sc.narrationText||'';
   card.append(ta);

   const row=el('div',null,'inline-row');
   const inp=document.createElement('input');
   inp.type='text';inp.placeholder='Corrección de imagen (opcional)';
   const regenBtn=el('button','Regenerar img','back');
   regenBtn.type='button';regenBtn.disabled=isRunning||isCancelled;
   regenBtn.onclick=async()=>{
    regenBtn.disabled=true;
    try{
     await postAdmin({action:'regen_still',target:'scene',sceneIndex:sc.index,instruction:inp.value.trim()});
     $('#pipeline-status-msg').textContent=`Regenerando imagen de escena ${sc.index} en Modal…`;
     setTimeout(load,4500);
    }catch(err){$('#notice').textContent=err.message;}finally{regenBtn.disabled=false;}
   };
   row.append(inp,regenBtn);
   card.append(row);

   if(sc.clipUrl){
    const clipRow=el('div',null,'inline-row');
    const a=el('a','Ver clip H3','back');a.href=sc.clipUrl;a.target='_blank';a.rel='noopener noreferrer';
    const reClip=el('button','Re-render solo este clip','back');
    reClip.type='button';reClip.disabled=isRunning||isCancelled;
    reClip.onclick=async()=>{
     reClip.disabled=true;
     try{
      await postAdmin({action:'render_movie',...readVoiceSelection(),bgmFile:$('#pipe-bgm').value,subtitlesEnabled:$('#pipe-subtitles').checked,sceneEdits:collectSceneEdits(),regenSceneIndices:[sc.index]});
      await load();
     }catch(err){$('#notice').textContent=err.message;reClip.disabled=false;}
    };
    clipRow.append(a,reClip);
    card.append(clipRow);
   }
   grid.append(card);
  }
  $('#btn-save-storyboard').disabled=isRunning||isCancelled;
  $('#btn-publish-script').disabled=isRunning||isCancelled||!['received','script_ready'].includes(o.status);
  $('#btn-render-movie').disabled=isRunning||isCancelled;
 }

 // Checkpoint 2: Candidate MP4 review + delivery
 const cand=pipe?.candidate||null;
 $('#checkpoint-2').hidden=!(cand&&cand.url);
 if(cand&&cand.url){
  const video=$('#candidate-video');
  if(video.dataset.renderId!==cand.renderId){
   video.src=cand.url;
   video.dataset.renderId=cand.renderId||'';
  }
  const mb=(Number(cand.sizeBytes||0)/(1024*1024)).toFixed(1);
  $('#candidate-meta').textContent=`Duración: ${cand.durationSeconds} s (paquete ${o.targetSeconds} s) · ${cand.width}×${cand.height} · ${mb} MiB · Música: ${cand.bgmUsed||'ninguna'}`;
  if(!$('#deliver-review-note').value.trim()){
   $('#deliver-review-note').value=`Revisado en Checkpoint 2: historia fiel a recuerdos, personajes consistentes, narración completa y MP4 verificado (${cand.durationSeconds}s, ${mb} MiB).`;
  }
  $('#btn-deliver-movie').disabled=isRunning||isCancelled||o.status==='ready';
 }

 stopPolling();
 if(activeStages.has(stage)){
  pollTimer=setTimeout(load,5000);
 }
}

async function load(){if(busy)return;busy=true;$('#refresh').disabled=true;$('#notice').textContent='Cargando pedidos…';$('#authorized').hidden=true;$('#login').hidden=true;$('#switch-account').hidden=true;
 try{
  const q=new URLSearchParams(id?{id}:{page:String(page),status:$('#status-filter').value});const r=await apiRequest('/api/gift-admin?'+q);
  $('#authorized').hidden=false;$('#notice').textContent='';$('#list-view').hidden=Boolean(id);$('#detail-view').hidden=!id;
  if(!id){stopPolling();$('#orders').replaceChildren();$('#page-label').textContent=`Página ${page+1}`;$('#previous').disabled=page===0;$('#next').disabled=!r.hasMore;
   if(!r.orders.length)$('#orders').append(el('p','No hay pedidos con este estado.'));
   for(const o of r.orders){const a=el('a','','admin-card');a.href='/regalos/admin/?id='+o.id;a.append(el('h2',o.title),el('span',(o.needsPersonalization?'Pagado · pendiente de personalizar':states[o.status]),'admin-badge'),el('p',`${o.targetSeconds/60} min · ${o.targetSeconds===120?'Prioritaria · 1 hora':'Estándar · 24 h'} · ${date(o.createdAt)} · ${o.id.slice(0,8)}`));$('#orders').append(a);}return;
  }
  const o=r.order;currentOrder=o;$('#detail-title').textContent=o.title;$('#facts').replaceChildren();
  for(const [k,v]of [['Pedido',o.id],['Cliente',o.customerEmail||'Correo no disponible'],['Estado',(o.needsPersonalization?'Pagado · pendiente de personalizar':states[o.status])],['Duración',o.targetSeconds/60+' minuto(s)'],['Entrega',o.targetSeconds===120?'Prioritaria · 1 hora':'Estándar · 24 horas'],['Formato',o.brief.aspectRatio],['Estilo',o.brief.creative?.look==='clay'?'Plastilina':o.brief.creative?.look==='3d'?'Animación 3D Pixar':o.brief.creative?.look||'—'],['Recibido',date(o.createdAt)],['Último cambio',date(o.updatedAt)],['Guion aprobado',date(o.approvedAt)],['Entregado',date(o.deliveredAt)],['Duración reservada',o.reservedSeconds+' s'],['Duración entregada',o.deliveredSeconds==null?'—':o.deliveredSeconds+' s']])fact(k,v);
  renderPipeline(o);
  const pre=o.precheckoutPreview;
  $('#precheckout-section').hidden=!(pre&&(pre.posterUrl||pre.movieTitle));
  if(pre&&(pre.posterUrl||pre.movieTitle)){
   $('#precheckout-poster').hidden=!pre.posterUrl;
   if(pre.posterUrl)$('#precheckout-poster').src=pre.posterUrl;
   $('#precheckout-title').textContent=pre.movieTitle||'Vista previa personalizada';
   $('#precheckout-tagline').textContent=pre.tagline||'';
   $('#precheckout-opening').textContent=pre.openingBeat||'';
   $('#precheckout-synopsis').textContent=pre.synopsis||'';
  }
  $('#brief').textContent=o.brief.idea||'Sin instrucciones.';$('#script').textContent=o.script||'El guion todavía no está preparado.';$('#changes').textContent=o.customerNote||'Sin cambios solicitados.';$('#review').textContent=o.reviewNote||'Todavía no hay revisión de entrega.';$('#photo-notes').textContent=o.brief.referenceNotes||'';$('#photos').replaceChildren();
  if(!o.photos.length)$('#photos').append(el('p','Este pedido no incluye fotos. Los personajes tendrán una apariencia inventada.'));
  for(const p of o.photos){const f=el('figure',''),a=el('a',''),img=document.createElement('img');a.href=p.url;a.target='_blank';a.rel='noopener noreferrer';img.src=p.url;img.alt=p.name||'Referencia del cliente';img.loading='lazy';a.append(img);f.append(a,el('figcaption',p.name));$('#photos').append(f);}
  $('#download').hidden=o.status!=='ready';
  $('#whatsapp-delivery').hidden=!o.whatsapp;$('#whatsapp-open').hidden=true;$('#whatsapp-contact').textContent=o.whatsapp?`${o.whatsapp.phone} · Autorizado el ${date(o.whatsapp.consentedAt)}`:'';$('#send-whatsapp').hidden=!o.whatsapp||!['script_ready','ready'].includes(o.status);
 }catch(e){$('#notice').textContent=e.message||'No pudimos abrir los pedidos.';$('#login').hidden=e.code!=='UNAUTHORIZED';$('#switch-account').hidden=e.code!=='FORBIDDEN';}
 finally{busy=false;$('#refresh').disabled=false;}}

$('#switch-account').onclick=async()=>{try{const auth=await getAuthClient();const {error}=await auth.auth.signOut();if(error)throw error;location.assign('/cuenta/?next=gift-admin');}catch(e){$('#notice').textContent=e.message;}};
$('#refresh').onclick=load;$('#status-filter').onchange=()=>{page=0;load();};$('#previous').onclick=()=>{if(!busy&&page>0){page--;load();}};$('#next').onclick=()=>{if(!busy){page++;load();}};
$('#download').onclick=async e=>{e.preventDefault();try{const r=await apiRequest('/api/gift-admin?id='+encodeURIComponent(id)+'&download=1');location.assign(r.url);}catch(e){$('#notice').textContent=e.message;}};
$('#send-whatsapp').onclick=async()=>{const button=$('#send-whatsapp');button.disabled=true;try{const r=await apiRequest('/api/gift-admin?id='+encodeURIComponent(id)+'&whatsapp=1');const u=new URL(r.url);if(u.protocol!=='https:'||u.hostname!=='wa.me')throw Error('Enlace de WhatsApp no válido.');const a=$('#whatsapp-open');a.href=u.href;a.hidden=false;a.click();}catch(e){$('#notice').textContent=e.message;}finally{button.disabled=false;}};

$('#btn-prepare-preview').onclick=async()=>{
 const btn=$('#btn-prepare-preview');btn.disabled=true;
 try{
  await postAdmin({action:'prepare_preview',...readVoiceSelection(),bgmFile:$('#pipe-bgm').value,subtitlesEnabled:$('#pipe-subtitles').checked});
  await load();
 }catch(e){$('#notice').textContent=e.message;btn.disabled=false;}
};
$('#btn-regen-cast').onclick=async()=>{
 const btn=$('#btn-regen-cast');btn.disabled=true;
 try{
  await postAdmin({action:'regen_still',target:'cast',instruction:$('#cast-instruction').value.trim()});
  $('#pipeline-status-msg').textContent='Regenerando hoja de cast 3D en Modal…';
  setTimeout(load,4500);
 }catch(e){$('#notice').textContent=e.message;}finally{btn.disabled=false;}
};
$('#btn-save-storyboard').onclick=async()=>{
 const btn=$('#btn-save-storyboard');btn.disabled=true;
 try{
  await postAdmin({action:'save_storyboard',...readVoiceSelection(),bgmFile:$('#pipe-bgm').value,subtitlesEnabled:$('#pipe-subtitles').checked,sceneEdits:collectSceneEdits()});
  $('#pipeline-status-msg').textContent='Ediciones guardadas en el storyboard.';
 }catch(e){$('#notice').textContent=e.message;}finally{btn.disabled=false;}
};
$('#btn-publish-script').onclick=async()=>{
 const btn=$('#btn-publish-script');btn.disabled=true;
 try{
  const edits=collectSceneEdits();
  const script=Object.keys(edits).sort((a,b)=>Number(a)-Number(b)).map(k=>edits[k].narrationText).join('\n');
  await postAdmin({action:'save_storyboard',...readVoiceSelection(),bgmFile:$('#pipe-bgm').value,subtitlesEnabled:$('#pipe-subtitles').checked,sceneEdits:edits});
  await postAdmin({action:'publish_script',script});
  await load();
 }catch(e){$('#notice').textContent=e.message;btn.disabled=false;}
};
$('#btn-render-movie').onclick=async()=>{
 const btn=$('#btn-render-movie');btn.disabled=true;
 try{
  await postAdmin({action:'render_movie',...readVoiceSelection(),bgmFile:$('#pipe-bgm').value,subtitlesEnabled:$('#pipe-subtitles').checked,sceneEdits:collectSceneEdits()});
  await load();
 }catch(e){$('#notice').textContent=e.message;btn.disabled=false;}
};
$('#btn-deliver-movie').onclick=async()=>{
 const btn=$('#btn-deliver-movie');btn.disabled=true;
 try{
  await postAdmin({action:'deliver',reviewNote:$('#deliver-review-note').value.trim()});
  await load();
 }catch(e){$('#notice').textContent=e.message;btn.disabled=false;}
};

load();
