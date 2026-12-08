import {readProductionClipProgress} from './h3-production-status.js';
import {secondsBalance} from './video-packages.js';
import {json} from './backend.js';
import {authContext,readJson,rpc,UUID} from './generations.js';
import {dispatchModalOrchestrator} from './modal-dispatch.js';
import {own,studioError} from './studio.js';
export const PRODUCTION_ERRORS={
 GIFT_MANUAL:[409,'Esta película se prepara con nuestro equipo. Revisa el guion y la entrega en Mis películas.'],
 INSUFFICIENT_VIDEO_SECONDS:[402,'No quedan suficientes segundos disponibles. Tu avance está guardado; puedes añadir otro paquete en Planes.'],
 AWAITING_STILL_APPROVAL:[200,'Tus imágenes y voz de preview están listas. Revísalas y aprueba para animar el video.'],
 STILL_REGEN_LIMIT:[429,'Alcanzaste el máximo de 2 cambios gratuitos de imagen para esta escena antes de animar.'],
 PREVIEW_QUOTA_EXCEEDED:[429,'Tienes varios previews pendientes sin animar. Aprueba o descarta uno antes de crear otro.'],
 VIDEO_DURATION_LIMIT:[422,'La narración supera la duración máxima de esta película. Acorta o divide el guion. Conservamos tu avance y liberamos los segundos reservados.'],
 PRODUCTION_TIMEOUT:[409,'No pudimos completar el video dentro del plazo. Tu proyecto y los recursos terminados siguen guardados.'],
 PRODUCTION_GENERATION_OFFLINE:[503,'La animación no está disponible ahora. Conservamos tu avance sin iniciar nuevas imágenes ni voces.'],
 WORKER_OFFLINE:[503,'La animación se detuvo. Las imágenes y la voz están guardadas.'],
 PRODUCTION_VOICE_CONFIG:[503,'La voz no está configurada. Tu avance está guardado.'],
 PRODUCTION_VOICE_HTTP:[503,'El servicio de voz no respondió correctamente. No repetimos la solicitud automáticamente.'],
 PRODUCTION_VOICE_REJECTED:[503,'El proveedor rechazó la narración. Tu avance está guardado.'],
 PRODUCTION_VOICE_UNCERTAIN:[409,'No pudimos confirmar la narración. No la generaremos otra vez automáticamente.'],
 PRODUCTION_VOICE_AUDIO:[503,'La respuesta de voz no contenía un audio válido. Tu avance está guardado.'],
 PRODUCTION_VOICE_SUBTITLES:[503,'La voz se generó, pero falta recuperar su sincronización. Conservamos el audio.'],
 PRODUCTION_VOICE_ALIGNMENT:[422,'La voz está guardada, pero sus palabras no coinciden con el guion. Hay que revisar la sincronización.'],
 PRODUCTION_REPAIR_OUTSIDE_SCOPE:[409,'La revisión encontró otro cambio necesario fuera de lo solicitado. Conservamos el video anterior sin generar tomas adicionales.'],
 PRODUCTION_NARRATION_BASE:[409,'Falta la narración editable de esta versión. Conservamos el audio y no generamos una narración completa.'],
 PRODUCTION_NARRATION_BOUNDARY:[409,'La frase necesita un corte de audio más preciso. Conservamos la versión anterior.'],
 PRODUCTION_REFERENCE_REQUIRED:[422,'Necesitamos la referencia visual del producto antes de generar.'],
 PRODUCTION_IMAGES_BLOCKED:[422,'Las imágenes necesitan correcciones. No se generaron clips con esas imágenes.'],
 PRODUCTION_IMAGE_REVIEW_INVALID:[422,'No pudimos confirmar la revisión de las imágenes.'],
 PRODUCTION_REPAIR_NO_CHANGE:[422,'La corrección no produjo cambios. Conservamos el avance sin repetirla.'],
 PRODUCTION_BUDGET_DISABLED:[503,'La generación está pausada. Tu avance está guardado.'],
 PRODUCTION_BUDGET_EXCEEDED:[409,'Alcanzamos el presupuesto de generación. Conservamos tu avance y detuvimos los intentos.'],
 PRODUCTION_IMAGE_QUOTA:[503,'La creación de imágenes no está disponible ahora. Tu avance está guardado y el crédito del intento fue devuelto.'],
 INSUFFICIENT_CREDITS:[402,'No hay créditos suficientes para terminar este anuncio. El avance está guardado.'],
 PRODUCTION_QUALITY_REQUIRED:[409,'Tu video sigue en revisión.'],
 PRODUCTION_QUALITY_OFFLINE:[503,'No pudimos terminar la revisión del video. El avance sigue guardado.'],
 PRODUCTION_QUALITY_INVALID:[422,'La revisión no pudo confirmarse. Conservamos el video para revisarlo de nuevo.'],
 PRODUCTION_QUALITY_MEDIA:[422,'El montaje necesita revisión antes de entregarlo.'],
 PRODUCTION_QUALITY_BLOCKED:[422,'El video aún necesita ajustes. Conservamos el avance y detuvimos los intentos automáticos.'],
 PRODUCTION_OFFLINE:[503,'La producción automática está temporalmente sin conexión. Tu guion sigue guardado.'],
 PRODUCTION_SCRIPT:[400,'Prepara y guarda el guion antes de producir el video.'],
 PRODUCTION_PRODUCT:[400,'Añade una foto del producto para conservar su apariencia.'],
 PRODUCTION_BUSY:[409,'Ya hay una producción en curso. Puedes consultar su avance.'],
 PRODUCTION_LIMIT:[429,'Alcanzaste el límite de producciones de esta prueba.'],
 PRODUCTION_INVALID:[400,'No se pudo validar la producción.'],
 PRODUCTION_PLAN:[422,'La dirección de escenas necesita revisión.'],
 PRODUCTION_SCRIPT_CHANGED:[422,'La dirección no conservó el guion aprobado.'],
 PRODUCTION_TIMING:[422,'No pudimos alinear la narración con el guion con suficiente precisión.'],
 PRODUCTION_UNCERTAIN:[409,'Una generación quedó sin confirmación. Conservamos el avance y no repetimos el cargo automáticamente.'],
 PRODUCTION_PROVIDER:[503,'No se completó una generación. Conservamos los pasos terminados.'],
};
export function productionError(e){const code=Object.keys(PRODUCTION_ERRORS).find(c=>c===e.code||c===e.message);return code?json({code,error:PRODUCTION_ERRORS[code][1]},PRODUCTION_ERRORS[code][0]):studioError(e);}
export function publicProduction(j){return {id:j.id,projectId:j.project_id,status:j.status,stage:j.stage,error:j.error_code?PRODUCTION_ERRORS[j.error_code]?.[1]||'La producción se detuvo; tu avance está guardado.':null,completedSteps:Object.values(j.steps||{}).filter(s=>s.status==='done').length,renderId:j.status==='succeeded'?Object.values(j.steps||{}).find(s=>s.status==='done'&&s.result?.verdict==='pass')?.result?.renderId||j.steps?.render?.result?.id||null:null,createdAt:j.created_at};}
export const productionEnabled=(env,userId)=>env.PRODUCTION_ENABLED==='true'&&(!env.PRODUCTION_ALLOWED_USERS||env.PRODUCTION_ALLOWED_USERS.split(',').map(s=>s.trim()).includes(userId));
export async function productionAccess(db,env,userId){if(productionEnabled(env,userId))return true;if(env.PRODUCTION_ENABLED!=='true'||!userId)return false;const q=await db.from('credit_balances').select('seconds_plan').eq('user_id',userId).maybeSingle();if(q.error)throw q.error;return q.data?.seconds_plan===true;}
export async function productionAvailable(db,env,userId){if(!await productionAccess(db,env,userId))return false;if(env.MODAL_ORCHESTRATOR_URL)return true;if(env.PRODUCTION_ENABLED!=='true')return false;const q=await db.from('studio_production_workers').select('id').gt('last_seen_at',new Date(Date.now()-90000).toISOString()).limit(1);return !q.error&&q.data?.length>0;}
export async function getProduction(context){try{
 const {db,user}=await authContext(context),id=new URL(context.request.url).searchParams.get('project');await own(db,'studio_projects',user.id,id);
 const q=await db.from('studio_productions').select('*').eq('project_id',id).eq('user_id',user.id).order('created_at',{ascending:false}).limit(10);if(q.error)throw q.error;
 return json({seconds:await secondsBalance(db,user.id),enabled:await productionAvailable(db,context.env,user.id),productions:await Promise.all(q.data.map(async j=>({...publicProduction(j),...(['queued','running'].includes(j.status)&&['clips','repair','waiting_gpu'].includes(j.stage)?{compute:await readProductionClipProgress(db,j)}:{})})))});
}catch(e){return productionError(e);}}
export async function ensureServerlessWorkerHeartbeat(db,env){
 if(!env?.MODAL_ORCHESTRATOR_URL)return;
 try{await db.from('studio_production_workers').upsert({id:'modal-serverless',last_seen_at:new Date().toISOString()},{onConflict:'id'});}catch{}
}
export async function postProduction(context){try{
 const {db,user}=await authContext(context),b=await readJson(context.request,2000);
 if(!UUID.test(b.requestId||'')||!UUID.test(b.projectId||'')||!Number.isInteger(b.expected)||b.expected<1)throw Error('PRODUCTION_INVALID');
 await ensureServerlessWorkerHeartbeat(db,context.env);
 const j=await rpc(db,'studio_production_start',{p_user:user.id,p_id:b.requestId,p_project:b.projectId,p_expected:b.expected,p_enabled:await productionAccess(db,context.env,user.id)});
 const pub=publicProduction(j);
 if(context.env?.MODAL_ORCHESTRATOR_URL){
  const dispatch=await dispatchModalOrchestrator(context.env,{action:'render_final',productionId:pub.id,projectId:b.projectId,userId:user.id});
  if(!dispatch.dispatched)return json({code:'PRODUCTION_OFFLINE',error:PRODUCTION_ERRORS.PRODUCTION_OFFLINE[1],reason:dispatch.reason||'modal_dispatch_failed',production:pub},503);
  return json({production:pub,dispatch},202);
 }
 return json({production:pub},202);
}catch(e){return productionError(e);}}
