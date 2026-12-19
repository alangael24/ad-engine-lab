begin;

create or replace function public.reassign_unspent_mp_purchase(
  p_checkout_session_id text,
  p_new_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new_email text := lower(trim(coalesce(p_new_email, '')));
  v_purchase public.purchases;
  v_new_uid uuid;
  v_old_bal public.credit_balances;
  v_voice_clones integer;
  v_reassigned_count integer;
begin
  if p_checkout_session_id is null or p_checkout_session_id not like 'mp_ord_%' then
    raise exception 'INVALID_MP_PURCHASE';
  end if;
  if v_new_email = '' or position('@' in v_new_email) <= 1 then
    raise exception 'INVALID_EMAIL';
  end if;

  perform pg_advisory_xact_lock(hashtext('purchase:' || p_checkout_session_id));

  select * into v_purchase
  from public.purchases
  where checkout_session_id = p_checkout_session_id
  for update;

  if not found then
    raise exception 'PURCHASE_NOT_FOUND';
  end if;

  if lower(v_purchase.email) = v_new_email then
    return jsonb_build_object(
      'reassigned', false,
      'alreadyOwner', true,
      'email', v_new_email,
      'userId', v_purchase.user_id,
      'videoSeconds', v_purchase.video_seconds
    );
  end if;

  if v_purchase.granted_at < now() - interval '30 minutes' then
    raise exception 'CLAIM_WINDOW_EXPIRED';
  end if;

  -- Prevent repeated reassignments of the same order.
  select count(*) into v_reassigned_count
  from public.video_seconds_ledger
  where checkout_session_id = p_checkout_session_id
    and reason = 'reassigned_in';
  if v_reassigned_count > 0 then
    raise exception 'ALREADY_REASSIGNED';
  end if;

  select id into v_new_uid
  from auth.users
  where lower(email) = v_new_email
  order by created_at
  limit 1;

  if v_new_uid is null then
    raise exception 'ACCOUNT_NOT_READY';
  end if;

  -- Lock old balance and ensure none of the granted seconds have been spent or reserved.
  select * into v_old_bal
  from public.credit_balances
  where user_id = v_purchase.user_id
  for update;

  if not found or v_old_bal.video_seconds < v_purchase.video_seconds then
    raise exception 'CREDITS_ALREADY_USED';
  end if;

  if exists (
    select 1
    from public.video_seconds_reservations
    where user_id = v_purchase.user_id
      and status = 'held'
  ) then
    raise exception 'CREDITS_ALREADY_USED';
  end if;

  v_voice_clones := case v_purchase.plan_code
    when 'pack3_voice_648' then 1
    when 'growth_990' then 1
    when 'agencia_2490' then 10
    when 'pack2_200' then 3
    when 'pack6_549' then 3
    when 'bundle14_1000' then 3
    when 'bundle15_1000' then 3
    else 0
  end;

  -- Deduct from original payer account
  update public.credit_balances
     set video_seconds = video_seconds - v_purchase.video_seconds,
         updated_at = now()
   where user_id = v_purchase.user_id;

  insert into public.video_seconds_ledger(user_id, checkout_session_id, delta, reason, external_id)
  values (
    v_purchase.user_id,
    p_checkout_session_id,
    -v_purchase.video_seconds,
    'reassigned_out',
    p_checkout_session_id || ':reassign_out'
  );

  -- Ensure target account & credit balance exist
  insert into public.customer_accounts(user_id, email)
  values (v_new_uid, v_new_email)
  on conflict on constraint customer_accounts_pkey do update
    set email = excluded.email;

  insert into public.credit_balances(user_id)
  values (v_new_uid)
  on conflict (user_id) do nothing;

  update public.credit_balances
     set video_seconds = video_seconds + v_purchase.video_seconds,
         seconds_plan = true,
         voice_clones_quota = greatest(voice_clones_quota, v_voice_clones),
         updated_at = now()
   where user_id = v_new_uid;

  insert into public.video_seconds_ledger(user_id, checkout_session_id, delta, reason, external_id)
  values (
    v_new_uid,
    p_checkout_session_id,
    v_purchase.video_seconds,
    'reassigned_in',
    p_checkout_session_id || ':reassign_in'
  );

  update public.purchases
     set user_id = v_new_uid,
         email = v_new_email
   where checkout_session_id = p_checkout_session_id;

  return jsonb_build_object(
    'reassigned', true,
    'email', v_new_email,
    'userId', v_new_uid,
    'videoSeconds', v_purchase.video_seconds,
    'voiceClonesQuota', v_voice_clones
  );
end $$;

revoke all on function public.reassign_unspent_mp_purchase(text, text) from public, anon, authenticated;
grant execute on function public.reassign_unspent_mp_purchase(text, text) to service_role;

commit;
