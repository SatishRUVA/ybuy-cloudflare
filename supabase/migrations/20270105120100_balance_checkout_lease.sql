alter table public.renter_balances
  add column checkout_status text,
  add column creating_until timestamptz,
  add column checkout_create_started_at timestamptz;

create or replace function public.balance_checkout_start(p_balance uuid, p_renter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  bal public.renter_balances;
  attempt integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  select * into bal from public.renter_balances r
   where r.id = p_balance and r.renter_id = p_renter for update;
  if bal.id is null then perform public.raise_code('balance_not_found'); end if;
  if bal.status <> 'open' then perform public.raise_code('balance_settled'); end if;

  if bal.checkout_status = 'creating' and bal.creating_until > now() then
    return jsonb_build_object('outcome', 'in_progress');
  end if;

  if bal.checkout_status is distinct from 'creating'
     and bal.checkout_session_id is not null
     and bal.checkout_session_expires_at > now()
     and bal.checkout_session_url is not null then
    return jsonb_build_object(
      'balanceId', bal.id, 'bookingId', bal.booking_id, 'kind', bal.kind, 'amountCents', bal.remaining_cents,
      'idempotencyKey', 'balance:' || bal.id || ':' || bal.checkout_attempts,
      'checkoutAttempt', bal.checkout_attempts, 'expiresMinutes', cfg.balance_checkout_minutes,
      'listingTitle', (select l.title from public.bookings b join public.listings l on l.id = b.listing_id where b.id = bal.booking_id),
      'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = p_renter),
      'openSession', jsonb_build_object('id', bal.checkout_session_id, 'url', bal.checkout_session_url,
                                        'expiresAt', bal.checkout_session_expires_at));
  end if;

  attempt := case when bal.checkout_status = 'creating' then bal.checkout_attempts
                  else bal.checkout_attempts + 1 end;
  update public.renter_balances
     set checkout_status = 'creating',
         creating_until = now() + interval '30 seconds',
         checkout_create_started_at = case when bal.checkout_status = 'creating'
                                           then bal.checkout_create_started_at else now() end,
         checkout_attempts = attempt, updated_at = now()
   where id = bal.id returning * into bal;

  return jsonb_build_object(
    'balanceId', bal.id, 'bookingId', bal.booking_id, 'kind', bal.kind, 'amountCents', bal.remaining_cents,
    'idempotencyKey', 'balance:' || bal.id || ':' || attempt, 'checkoutAttempt', attempt,
    'expiresMinutes', cfg.balance_checkout_minutes, 'createStartedAt', bal.checkout_create_started_at,
    'listingTitle', (select l.title from public.bookings b join public.listings l on l.id = b.listing_id where b.id = bal.booking_id),
    'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = p_renter),
    'previousSessionId', bal.checkout_session_id);
end;
$$;

create function public.balance_checkout_aborted(p_balance uuid, p_session text, p_attempt integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.renter_balances
     set checkout_session_id = p_session, checkout_session_url = null,
         checkout_session_expires_at = now(), checkout_status = 'open',
         creating_until = null, checkout_create_started_at = null, updated_at = now()
   where id = p_balance and status = 'open' and checkout_status = 'creating' and checkout_attempts = p_attempt;
  if not found then raise exception 'balance_checkout_stale' using errcode = 'P0001'; end if;
end;
$$;
revoke execute on function public.balance_checkout_aborted(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.balance_checkout_aborted(uuid, text, integer) to service_role;

create or replace function public.balance_checkout_opened(
  p_balance uuid, p_session text, p_url text, p_expires_at timestamptz, p_attempt integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.renter_balances
     set checkout_session_id = p_session, checkout_session_url = p_url,
         checkout_session_expires_at = p_expires_at, checkout_status = 'open',
         creating_until = null, checkout_create_started_at = null, updated_at = now()
   where id = p_balance and status = 'open' and checkout_status = 'creating' and checkout_attempts = p_attempt;
  if not found then raise exception 'balance_checkout_stale' using errcode = 'P0001'; end if;
end;
$$;
