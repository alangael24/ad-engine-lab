// Test-only transport: real supabase-js requests execute against isolated PostgreSQL.
// This module is never imported by production code or the static build.
const tables = new Set(['gift_guest_drafts','gift_guest_checkouts','gift_email_outbox','gift_orders','production_spend_reservations','video_seconds_reservations','h3_pod_control','h3_pod_runs','h3_generation_attempts','generation_jobs','generation_workers','generation_references','credit_balances','purchases','studio_assets','studio_brands','studio_projects','studio_scene_versions','studio_renders','studio_workers','studio_reference_analyses','studio_chat_edits','studio_productions','studio_production_workers','video_edit_sessions','video_edit_jobs','video_edit_workers','edicion_orders','edicion_workers','edicion_revisions']);
const functions = new Set(['gift_personalization_save','gift_personalization_complete','gift_order_whatsapp','gift_guest_checkout_contact','gift_guest_create','gift_guest_checkout','gift_guest_repeat_payment','gift_guest_fulfill','gift_email_claim','gift_email_finish','gift_order_customer','recover_production_step','apply_video_seconds_purchase','h3_pod_work','h3_attempt_progress','h3_pod_ready','h3_pod_boot_progress','h3_pod_download_progress','account_production_spend','serverless_idle_work','reserve_production_spend','gpu_idle_check','reserve_generation','register_generation_reference','claim_generation','claim_serverless_generation','generation_provider_progress','generation_serverless_shutdown','heartbeat_generation','finish_generation','cancel_generation','sweep_generations','apply_saas_purchase','studio_read','studio_write','studio_render_worker','studio_editorial_begin','studio_editorial_checkpoint','studio_editorial_manifest','studio_reference_write','studio_chat_write','studio_chat_prepare','studio_chat_commit','studio_production_start','studio_production_work','video_edit_write','video_edit_work','edicion_write','edicion_payment','edicion_work','edicion_revision_write','edicion_revision_work','edicion_guest']);
const safe = name => { if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw Error('Invalid test identifier'); return `"${name}"`; };
export function mockSupabase(db) {
  const users = new Map(), media = new Map(), invites = [];
  const respond=(data,status=200,headers={})=>new Response(data==null ? null : JSON.stringify(data),{status,headers:{'content-type':'application/json',...headers}});
  async function fetchMock(input, options={}) {
    const request=input instanceof Request ? input : new Request(input,options);
    const url=new URL(request.url);
    if (url.origin!=='http://supabase.test') throw Error(`Unexpected network request in test: ${url.origin}`);
    const path=url.pathname;
    if (path==='/auth/v1/user') {
      const u=users.get(request.headers.get('authorization')?.replace('Bearer ',''));
      return u ? respond(u) : respond({message:'Invalid token'},401);
    }
    if(path.startsWith('/auth/v1/admin/users/')){const u=users.get(path.split('/').at(-1));return u?respond({user:u}):respond({message:'Not found'},404);}
    if(path==='/auth/v1/admin/users' && request.method==='POST') {
      const body=await request.json();
      const found=await db.query('select id,email from auth.users where email=$1',[body.email]);
      if(found.rows.length)return respond({msg:'User already registered'},422);
      const u={id:crypto.randomUUID(),email:body.email,email_confirmed_at:body.email_confirm?'now':null};
      await db.query('insert into auth.users(id,email) values($1,$2)',[u.id,u.email]);users.set(u.id,u);return respond(u);
    }
    if (path==='/auth/v1/invite') {
      const body=await request.json(); invites.push({email:body.email,redirectTo:url.searchParams.get('redirect_to')});
      const found=await db.query('select id,email from auth.users where email=$1',[body.email]);
      if(found.rows.length) return respond({msg:'User already registered'},422);
      const u={id:crypto.randomUUID(),email:body.email}; await db.query('insert into auth.users(id,email) values($1,$2)',[u.id,u.email]);
      return respond(u);
    }
    if(path.startsWith('/rest/v1/rpc/')) {
      const name=path.split('/').at(-1); if(!functions.has(name)) throw Error('Unexpected RPC');
      const args=await request.json();
      const expr=`public.${safe(name)}(${Object.keys(args).map((key,i)=>`${safe(key)} => $${i+1}`).join(',')})`;
      try {
        const result=await db.query(name==='apply_saas_purchase' ? `select * from ${expr}` : `select to_jsonb(${expr}) as value`,Object.values(args));
        return respond(name==='apply_saas_purchase' ? result.rows : result.rows[0].value);
      } catch(error) {return respond({message:error.message,code:error.code},400);}
    }
    if(path.startsWith('/rest/v1/')) {
      const name=path.split('/').at(-1); if(!tables.has(name)) throw Error('Unexpected table');
      if(request.method==='POST') {
        const body=await request.json(); const keys=Object.keys(body);
        await db.query(`insert into public.${safe(name)}(${keys.map(safe).join(',')}) values(${keys.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(body));
        return respond(null,201);
      }
      const args=[],conditions=[];
      for (const [key,value] of url.searchParams) {
        if(['select','order','limit','offset'].includes(key)) continue;
        if(value==='not.is.null'){conditions.push(`${safe(key)} is not null`);continue;}
        if(value==='is.null'){conditions.push(`${safe(key)} is null`);continue;}
        const dot=value.indexOf('.'),op=value.slice(0,dot),rhs=value.slice(dot+1);
        if(op==='in'){args.push(rhs.slice(1,-1).split(',').map(v=>v.replace(/^"|"$/g,'')));conditions.push(`${safe(key)} = any($${args.length})`);continue;}
        if(!['eq','gt'].includes(op)) throw Error(`Unexpected filter ${op}`);
        args.push(rhs);conditions.push(`${safe(key)} ${op==='eq'?'=':'>'} $${args.length}`);
      }
      if(request.method==='PATCH') {
        const body=await request.json();const sets=Object.entries(body).map(([key,value])=>{args.push(value);return `${safe(key)}=$${args.length}`;});
        const result=await db.query(`update public.${safe(name)} set ${sets.join(',')}${conditions.length?' where '+conditions.join(' and '):''} returning *`,args);
        return respond(result.rows);
      }
      const columns=(url.searchParams.get('select') || '*').split(',').map(x=>x==='*'?'*':safe(x));
      let query=`select ${columns.join(',')} from public.${safe(name)}${conditions.length?' where '+conditions.join(' and '):''}`;
      if(url.searchParams.get('order'))query+=' order by '+url.searchParams.get('order').split(',').map(part=>{const [col,direction]=part.split('.');return safe(col)+' '+(direction==='desc'?'desc':'asc');}).join(',');
      if(url.searchParams.get('limit')){args.push(Number(url.searchParams.get('limit')));query+=` limit $${args.length}`;}
      if(url.searchParams.get('offset')){args.push(Number(url.searchParams.get('offset')));query+=` offset $${args.length}`;}
      const result=await db.query(query,args); const singular=request.headers.get('accept')?.includes('vnd.pgrst.object');
      if(singular && result.rows.length!==1) return respond({message:'JSON object requested, multiple (or no) rows returned',code:'PGRST116'},406);
      return respond(request.method==='HEAD'?null:singular?result.rows[0]:result.rows,200,{'content-range':`0-${Math.max(result.rows.length-1,0)}/${result.rows.length}`});
    }
    if(path==='/storage/v1/object/copy') {
      const b=await request.json(),source=media.get(`${b.bucketId}/${b.sourceKey}`);
      if(!source)return respond({message:'Not found'},404);
      media.set(`${b.destinationBucket||b.bucketId}/${b.destinationKey}`,source);return respond({Key:b.destinationKey});
    }
    if(path.startsWith('/storage/v1/object/upload/sign/')) {
      const key=path.slice('/storage/v1/object/upload/sign/'.length);
      if(request.method==='POST') return respond({url:`/object/upload/sign/${key}?token=test-signed`});
      const blob=await request.blob(); media.set(key,{size:blob.size,contentType:blob.type}); return respond({Key:key});
    }
    if(path.startsWith('/storage/v1/object/info/')) {
      const key=path.slice('/storage/v1/object/info/'.length); return media.has(key)?respond(media.get(key)):respond({message:'Not found',statusCode:'404',error:'not_found'},404);
    }
    if(path.startsWith('/storage/v1/object/list/')) {
      // Hijos directos de un prefijo, como la API de Storage.
      const bucket=path.slice('/storage/v1/object/list/'.length),b=await request.json(),base=`${bucket}/${b.prefix.replace(/\/$/,'')}/`;
      const rows=[...media].filter(([k])=>k.startsWith(base)&&!k.slice(base.length).includes('/')).map(([k,v])=>({name:k.slice(base.length),id:k,metadata:{size:v.size,mimetype:v.contentType}}));
      return respond(rows);
    }
    if(path.startsWith('/storage/v1/object/sign/')) {
      const key=path.slice('/storage/v1/object/sign/'.length);
      if(!key.includes('/')) { const b=await request.json(); return respond(b.paths.map(p=>({path:p,signedURL:`/object/sign/${key}/${p}?token=test-private`,error:null}))); }
      return respond({signedURL:`/object/sign/${key}?token=test-private`});
    }
    if(path.startsWith('/storage/v1/object/') && request.method==='POST') {
      const key=path.slice('/storage/v1/object/'.length);const blob=await request.blob();media.set(key,{size:blob.size,contentType:blob.type});return respond({Key:key});
    }
    if(path.startsWith('/storage/v1/object/') && request.method==='DELETE') {
      const bucket=path.split('/').at(-1);for(const key of (await request.json()).prefixes)media.delete(`${bucket}/${key}`);return respond([]);
    }
    throw Error(`Unhandled test request ${request.method} ${path}`);
  }
  return {fetch:fetchMock,users,media,invites};
}
