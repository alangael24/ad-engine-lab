-- Paquetes de /edicion (por ejemplo 3 videos por $1,000): un solo pago para varios videos.
-- El pedido principal lleva el pago completo y la llave del enlace. Los videos extra son pedidos "hijos"
-- (pack_id = principal, monto 0, sin llave propia): se abren con la llave del principal y, al confirmarse
-- el pago del principal, se activan todos. Cada video se edita y se cambia como un pedido normal.
alter table public.edicion_orders
 add column pack_id uuid references public.edicion_orders(id) on delete cascade,
 add column pack_size smallint not null default 1 check (pack_size between 1 and 10),
 add column pack_index smallint not null default 1 check (pack_index between 1 and 10),
 drop constraint edicion_orders_amount_mxn_check,
 add constraint edicion_orders_amount_mxn_check check (amount_mxn > 0 or (amount_mxn = 0 and pack_id is not null)),
 drop constraint edicion_orders_owner_check,
 add constraint edicion_orders_owner_check check (user_id is not null or access_hash is not null or pack_id is not null);
create index edicion_orders_pack on public.edicion_orders(pack_id) where pack_id is not null;

create or replace function public.edicion_public(o public.edicion_orders) returns jsonb language sql immutable as $$
 select jsonb_build_object('id', o.id, 'plan', o.plan, 'amountMxn', o.amount_mxn, 'status', o.status,
  'referenceUrl', o.reference_url, 'referenceName', o.reference_upload->>'name', 'sourceName', o.source_upload->>'name',
  'instructions', o.instructions, 'names', o.names, 'note', o.result_note,
  'createdAt', o.created_at, 'paidAt', o.paid_at, 'materialAt', o.material_at, 'version', o.result_version,
  'revisionsUsed', o.revisions_used, 'revisionsMax', public.edicion_revision_max(o.plan), 'revisionStatus', o.revision_status,
  'packId', case when o.pack_size > 1 then coalesce(o.pack_id, o.id) end, 'packSize', o.pack_size, 'packIndex', o.pack_index)
$$;

-- Pago confirmado del pedido principal: también activa los videos del paquete.
create or replace function public.edicion_payment(p_event_id text, p_session_id text, p_order_id uuid, p_amount_total integer, p_currency text, p_email text default null)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare o public.edicion_orders;
begin
 select * into o from public.edicion_orders where id = p_order_id for update;
 if not found then raise exception 'EDICION_NOT_FOUND'; end if;
 if o.stripe_event_id = p_event_id or o.status <> 'awaiting_payment' then
  return jsonb_build_object('applied', false, 'status', o.status, 'duplicatePayment', o.checkout_session_id is distinct from p_session_id);
 end if;
 if o.pack_id is not null or lower(coalesce(p_currency, '')) <> 'mxn' or p_amount_total <> o.amount_mxn * 100 then
  raise exception 'EDICION_PAYMENT_MISMATCH';
 end if;
 update public.edicion_orders set status = case when public.edicion_material_ready(o) then 'paid' else 'awaiting_material' end,
  paid_at = now(), stripe_event_id = p_event_id, checkout_session_id = p_session_id,
  email = coalesce(email, left(nullif(btrim(p_email), ''), 320)), updated_at = now()
  where id = p_order_id returning * into o;
 update public.edicion_orders c set status = case when public.edicion_material_ready(c) then 'paid' else 'awaiting_material' end,
  paid_at = now(), email = o.email, updated_at = now()
  where c.pack_id = p_order_id and c.status = 'awaiting_payment';
 return jsonb_build_object('applied', true, 'status', o.status);
end $$;
revoke all on function public.edicion_payment(text, text, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.edicion_payment(text, text, uuid, integer, text, text) to service_role;

-- Igual que antes, más: crear paquetes, listar sus videos y abrir los videos hijos con la llave del principal.
create or replace function public.edicion_guest(p_action text, p_id uuid, p_hash text, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare o public.edicion_orders; r public.edicion_revisions; kind text; instr text; nm text; req text; n integer; i integer;
begin
 if coalesce(p_hash, '') !~ '^[0-9a-f]{64}$' then raise exception 'EDICION_NOT_FOUND'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text, 418));
 if p_action = 'create' then
  select * into o from public.edicion_orders where id = p_id;
  if found then
   if o.access_hash is distinct from p_hash then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
   return public.edicion_public(o);
  end if;
  if (select count(*) from public.edicion_orders where user_id is null and created_at > now() - interval '1 hour') >= 300 then
   raise exception 'EDICION_LIMIT';
  end if;
  n := coalesce((p_data->>'videos')::integer, 1);
  if coalesce(p_data->>'plan', '') not in ('basico','pro','premium') or coalesce((p_data->>'amountMxn')::integer, 0) <= 0
   or n not between 1 and 10 then
   raise exception 'EDICION_INVALID';
  end if;
  insert into public.edicion_orders(id, plan, amount_mxn, access_hash, pack_size, pack_index)
  values (p_id, p_data->>'plan', (p_data->>'amountMxn')::integer, p_hash, n, 1) returning * into o;
  for i in 2..n loop
   insert into public.edicion_orders(id, plan, amount_mxn, pack_id, pack_size, pack_index)
   values (gen_random_uuid(), o.plan, 0, o.id, n, i);
  end loop;
  return public.edicion_public(o);
 elsif p_action = 'recover' then
  -- La API ya confirmó con Stripe o Mercado Pago que ese pago es de este pedido: se emite una llave nueva
  -- (los videos del paquete se abren con la llave del principal, así que también quedan recuperados).
  update public.edicion_orders set access_hash = p_hash, updated_at = now()
   where id = p_id and checkout_session_id = p_data->>'sessionId' and status <> 'awaiting_payment' and user_id is null
   returning * into o;
  if not found then raise exception 'EDICION_NOT_FOUND'; end if;
  return public.edicion_public(o);
 end if;

 select * into o from public.edicion_orders where id = p_id
  and (access_hash = p_hash or pack_id = (select id from public.edicion_orders where access_hash = p_hash)) for update;
 if not found then raise exception 'EDICION_NOT_FOUND'; end if;
 if p_action = 'get' then
  return public.edicion_public(o);
 elsif p_action = 'pack' then
  return coalesce((select jsonb_agg(public.edicion_public(x) order by x.pack_index) from public.edicion_orders x
   where x.id = coalesce(o.pack_id, o.id) or x.pack_id = coalesce(o.pack_id, o.id)), '[]'::jsonb);
 elsif p_action = 'attach_session' then
  if o.pack_id is not null then raise exception 'EDICION_INVALID'; end if;
  if o.status <> 'awaiting_payment' then raise exception 'EDICION_ALREADY_PAID'; end if;
  if length(coalesce(p_data->>'checkoutSessionId', '')) < 8 then raise exception 'EDICION_INVALID'; end if;
  update public.edicion_orders set checkout_session_id = p_data->>'checkoutSessionId', updated_at = now() where id = p_id returning * into o;
  return public.edicion_public(o);
 elsif p_action = 'material' then
  if o.status not in ('awaiting_payment','awaiting_material') then raise exception 'EDICION_ALREADY_SUBMITTED'; end if;
  kind := p_data->>'kind';
  if kind = 'source' and jsonb_typeof(p_data->'upload') = 'object' then
   update public.edicion_orders set source_upload = p_data->'upload', source_asset_id = null, updated_at = now() where id = p_id returning * into o;
  elsif kind = 'reference' and nullif(p_data->>'referenceUrl', '') is not null then
   update public.edicion_orders set reference_url = p_data->>'referenceUrl', reference_upload = null, reference_asset_id = null, updated_at = now()
    where id = p_id returning * into o;
  elsif kind = 'reference' and jsonb_typeof(p_data->'upload') = 'object' then
   update public.edicion_orders set reference_upload = p_data->'upload', reference_url = null, reference_asset_id = null, updated_at = now()
    where id = p_id returning * into o;
  else
   raise exception 'EDICION_INVALID';
  end if;
  return public.edicion_public(o);
 elsif p_action = 'submit' then
  if o.status = 'awaiting_payment' then raise exception 'EDICION_NOT_PAID'; end if;
  if o.status <> 'awaiting_material' then return public.edicion_public(o); end if; -- reintento: ya está en cola
  if not public.edicion_material_ready(o) then raise exception 'EDICION_MATERIAL_MISSING'; end if;
  instr := btrim(coalesce(p_data->>'instructions', '')); nm := btrim(coalesce(p_data->>'names', ''));
  if length(instr) > 1500 or length(nm) > 300 then raise exception 'EDICION_INVALID'; end if;
  update public.edicion_orders set instructions = instr, names = nm, status = 'paid', material_at = now(), updated_at = now()
   where id = p_id returning * into o;
  return public.edicion_public(o);
 elsif p_action = 'revision' then
  select * into r from public.edicion_revisions where id = (p_data->>'revisionId')::uuid;
  if found then
   if r.order_id <> p_id then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
   return public.edicion_public(o);
  end if;
  req := btrim(coalesce(p_data->>'request', ''));
  if o.status <> 'delivered' then raise exception 'EDICION_NOT_READY'; end if;
  if o.revision_status in ('queued','processing') then raise exception 'EDICION_REVISION_BUSY'; end if;
  if o.revisions_used >= public.edicion_revision_max(o.plan) then raise exception 'EDICION_REVISION_LIMIT'; end if;
  if length(req) not between 3 and 1000 then raise exception 'EDICION_INVALID'; end if;
  insert into public.edicion_revisions(id, order_id, user_id, version, request)
   values ((p_data->>'revisionId')::uuid, p_id, o.user_id,
    greatest(o.result_version, coalesce((select max(version) from public.edicion_revisions where order_id = p_id), 1)) + 1, req);
  update public.edicion_orders set revisions_used = revisions_used + 1, revision_status = 'queued', updated_at = now()
   where id = p_id returning * into o;
  return public.edicion_public(o);
 elsif p_action = 'versions' then
  return coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'path', v.path, 'request', v.request) order by v.version)
   from (select 1 as version, coalesce(o.user_id::text, 'invitados') || '/edicion/' || o.id || '.mp4' as path, null::text as request
          where o.status = 'delivered'
         union all
         select version, result_path, request from public.edicion_revisions where order_id = p_id and status = 'delivered') v), '[]'::jsonb);
 end if;
 raise exception 'EDICION_INVALID';
end $$;
revoke all on function public.edicion_guest(text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.edicion_guest(text, uuid, text, jsonb) to service_role;
