begin;

alter table public.purchases drop constraint if exists purchases_plan_code_check;
alter table public.purchases add constraint purchases_plan_code_check check (
  plan_code in (
    'esencial', 'pro',
    'minute_1', 'minute_3', 'minute_8',
    'gift_60', 'gift_120',
    'prueba_299', 'pack3_599', 'pack3_voice_648', 'growth_990', 'agencia_2490',
    'pack2_200', 'pack6_549', 'bundle14_1000'
  )
);

alter table public.credit_balances
  add column if not exists voice_clones_quota integer not null default 0 check (voice_clones_quota >= 0);

create or replace function public.apply_video_seconds_purchase(
  p_event_id text,
  p_checkout_session_id text,
  p_payment_link_id text,
  p_email text,
  p_stripe_customer_id text,
  p_plan_code text,
  p_amount_total bigint,
  p_currency text,
  p_payment_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  seconds integer;
  expected_amount integer;
  voice_clones integer;
  prior public.purchases;
begin
  seconds := case p_plan_code
    when 'minute_1' then 60
    when 'minute_3' then 180
    when 'minute_8' then 480
    when 'gift_60' then 60
    when 'gift_120' then 120
    when 'prueba_299' then 60
    when 'pack3_599' then 180
    when 'pack3_voice_648' then 180
    when 'growth_990' then 600
    when 'agencia_2490' then 1800
    when 'pack2_200' then 120
    when 'pack6_549' then 360
    when 'bundle14_1000' then 840
  end;

  expected_amount := case p_plan_code
    when 'minute_1' then 50000
    when 'minute_3' then 100000
    when 'minute_8' then 200000
    when 'gift_60' then 29900
    when 'gift_120' then 49900
    when 'prueba_299' then 29900
    when 'pack3_599' then 59900
    when 'pack3_voice_648' then 64800
    when 'growth_990' then 99000
    when 'agencia_2490' then 249000
    when 'pack2_200' then 20000
    when 'pack6_549' then 54900
    when 'bundle14_1000' then 100000
  end;

  voice_clones := case p_plan_code
    when 'pack3_voice_648' then 1
    when 'growth_990' then 1
    when 'agencia_2490' then 10
    when 'pack2_200' then 3
    when 'pack6_549' then 3
    when 'bundle14_1000' then 3
    else 0
  end;

  if seconds is null
     or p_amount_total is distinct from expected_amount
     or p_currency is distinct from 'mxn'
     or p_payment_status is distinct from 'paid' then
    raise exception 'INVALID_PURCHASE';
  end if;

  select id into uid from auth.users where lower(email) = lower(trim(p_email)) order by created_at limit 1;
  if uid is null then raise exception 'ACCOUNT_NOT_READY'; end if;

  perform pg_advisory_xact_lock(hashtext('purchase:' || p_checkout_session_id));
  select * into prior from public.purchases where checkout_session_id = p_checkout_session_id;
  if found then
    if prior.user_id <> uid
       or prior.plan_code <> p_plan_code
       or prior.video_seconds <> seconds
       or prior.amount_total <> p_amount_total
       or prior.stripe_payment_link_id <> p_payment_link_id then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('applied', false);
  end if;

  insert into public.customer_accounts(user_id, email, stripe_customer_id)
  values (uid, lower(trim(p_email)), nullif(p_stripe_customer_id, ''))
  on conflict on constraint customer_accounts_pkey do update
    set stripe_customer_id = coalesce(excluded.stripe_customer_id, public.customer_accounts.stripe_customer_id);

  insert into public.credit_balances(user_id) values (uid) on conflict(user_id) do nothing;

  insert into public.purchases(
    checkout_session_id, stripe_event_id, stripe_payment_link_id,
    user_id, email, plan_code, amount_total, currency, payment_status,
    video_credits, image_credits, video_seconds, course_access
  )
  values (
    p_checkout_session_id, p_event_id, p_payment_link_id,
    uid, lower(trim(p_email)), p_plan_code, p_amount_total, 'mxn', 'paid',
    0, 0, seconds, false
  );

  update public.credit_balances
     set video_seconds = video_seconds + seconds,
         seconds_plan = true,
         voice_clones_quota = greatest(voice_clones_quota, voice_clones),
         updated_at = now()
   where user_id = uid;

  insert into public.video_seconds_ledger(user_id, checkout_session_id, delta, reason, external_id)
  values (uid, p_checkout_session_id, seconds, 'purchase', p_checkout_session_id);

  return jsonb_build_object('applied', true, 'videoSeconds', seconds, 'voiceClonesQuota', voice_clones);
end $$;

revoke all on function public.apply_video_seconds_purchase(text, text, text, text, text, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.apply_video_seconds_purchase(text, text, text, text, text, text, bigint, text, text) to service_role;

commit;
