-- P0/P1 follow-ups from the listing rules audit. Keep this as a forward-only migration.

alter table public.renter_balances
  add column checkout_session_url text,
  add column checkout_session_expires_at timestamptz;

alter table public.ops_alerts drop constraint if exists ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('payout_failed', 'unknown_refund', 'refund_mismatch', 'refund_failed', 'money_check_failed',
                  'transfer_unmatched', 'owner_cancel_review', 'reversal_failed', 'damage_manual_review',
                  'protection_shortfall', 'capture_failed', 'fee_moved_to_balance', 'dispute_opened',
                  'dispute_lost', 'dispute_unmatched', 'double_payment', 'refund_event_out_of_order'));

alter table public.payment_refunds add column last_stripe_event_at timestamptz;

alter table public.auction_events drop constraint auction_events_kind_check;
alter table public.auction_events add constraint auction_events_kind_check
  check (kind in ('created', 'bid_placed', 'extended', 'closed', 'offer_created', 'offer_lapsed',
                  'payment_started', 'offer_paid', 'sold', 'unsold', 'bidder_skipped'));

drop function public.balance_checkout_opened(uuid, text);

create or replace function public.balance_checkout_start(p_balance uuid, p_renter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  bal public.renter_balances;
  previous_session text;
  attempt integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  select * into bal from public.renter_balances r
   where r.id = p_balance and r.renter_id = p_renter for update;
  if bal.id is null then perform public.raise_code('balance_not_found'); end if;
  if bal.status <> 'open' then perform public.raise_code('balance_settled'); end if;

  if bal.checkout_session_id is not null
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

  previous_session := bal.checkout_session_id;
  if previous_session is not null then
    update public.renter_balances
       set checkout_session_id = null, checkout_session_url = null, checkout_session_expires_at = null,
           updated_at = now()
     where id = bal.id;
    select * into bal from public.renter_balances r where r.id = p_balance for update;
  end if;

  if previous_session is null and bal.checkout_attempts > 0 then
    -- A Checkout create/open call is in flight. Its stable Stripe key makes concurrent retries
    -- converge on the same session rather than creating another chargeable session.
    attempt := bal.checkout_attempts;
  else
    update public.renter_balances
       set checkout_attempts = checkout_attempts + 1, updated_at = now()
     where id = bal.id returning checkout_attempts into attempt;
  end if;

  return jsonb_build_object(
    'balanceId', bal.id, 'bookingId', bal.booking_id, 'kind', bal.kind, 'amountCents', bal.remaining_cents,
    'idempotencyKey', 'balance:' || bal.id || ':' || attempt, 'checkoutAttempt', attempt,
    'expiresMinutes', cfg.balance_checkout_minutes,
    'listingTitle', (select l.title from public.bookings b join public.listings l on l.id = b.listing_id where b.id = bal.booking_id),
    'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = p_renter),
    'previousSessionId', previous_session);
end;
$$;

create function public.balance_checkout_opened(
  p_balance uuid, p_session text, p_url text, p_expires_at timestamptz, p_attempt integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.renter_balances
     set checkout_session_id = p_session, checkout_session_url = p_url,
         checkout_session_expires_at = p_expires_at, updated_at = now()
   where id = p_balance and status = 'open' and checkout_attempts = p_attempt;
  if not found then raise exception 'balance_checkout_stale' using errcode = 'P0001'; end if;
end;
$$;

create function public.balance_checkout_closed(p_session text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  update public.renter_balances
     set checkout_session_expires_at = least(coalesce(checkout_session_expires_at, now()), now()),
         updated_at = now()
   where checkout_session_id = p_session and status = 'open';
  if found then return jsonb_build_object('outcome', 'closed'); end if;
  return jsonb_build_object('outcome', 'ignored');
end;
$$;

create or replace function public.apply_balance_payment(o jsonb, p_actor text default 'webhook')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  bal public.renter_balances;
  b public.bookings;
  ref uuid;
  amt integer := coalesce((o ->> 'amount_total')::integer, 0);
  ch text := o ->> 'charge_id';
  pi text := o ->> 'payment_intent';
begin
  begin
    ref := (o -> 'metadata' ->> 'balance_id')::uuid;
  exception when others then ref := null;
  end;
  select * into bal from public.renter_balances r where r.id = ref for update;
  if bal.id is null or o ->> 'payment_status' <> 'paid' or amt <= 0 then
    return jsonb_build_object('outcome', 'ignored');
  end if;

  if bal.status = 'paid' then
    if o ->> 'id' = bal.checkout_session_id or pi = bal.payment_intent_id then
      return jsonb_build_object('outcome', 'already_applied', 'bookingId', bal.booking_id);
    end if;
    select * into b from public.bookings x where x.id = bal.booking_id;
    if pi is null then
      perform public.ops_alert('double_payment', o ->> 'id', bal.booking_id,
        jsonb_build_object('balanceId', bal.id, 'amountCents', amt, 'reason', 'payment_intent_missing'));
      return jsonb_build_object('outcome', 'flagged', 'bookingId', bal.booking_id);
    end if;
    insert into public.payment_refunds (
      payment_intent_id, booking_id, amount_cents, reason, status, idempotency_key, stripe_key, owner_cents, actor)
    values (
      pi, b.id, amt, 'duplicate_balance_payment', 'pending',
      'balance_dup_refund:' || pi, 'balance_dup_refund:' || pi, 0, p_actor)
    on conflict (idempotency_key) do nothing
    returning id into ref;
    if ref is null then
      select r.id into ref from public.payment_refunds r
       where r.idempotency_key = 'balance_dup_refund:' || pi;
    end if;
    perform public.ledger_write(b.id, b.renter_id, 'balance_payment', 'renter', amt,
      'balance_dup_payment:' || pi, p_actor, ch,
      jsonb_build_object('kind', bal.kind, 'duplicate', true, 'balanceId', bal.id));
    perform public.ops_alert('double_payment', o ->> 'id', b.id,
      jsonb_build_object('balanceId', bal.id, 'amountCents', amt, 'paymentIntentId', pi, 'refundId', ref));
    return jsonb_build_object(
      'outcome', 'refunded_duplicate', 'bookingId', b.id, 'paymentIntentId', pi,
      'amountCents', amt, 'refundId', ref, 'refundStripeKey', 'balance_dup_refund:' || pi);
  end if;

  if bal.status <> 'open' then
    perform public.ops_alert('double_payment', o ->> 'id', bal.booking_id,
      jsonb_build_object('balanceId', bal.id, 'balanceStatus', bal.status, 'amountCents', amt));
    return jsonb_build_object('outcome', 'flagged', 'bookingId', bal.booking_id);
  end if;

  select * into b from public.bookings x where x.id = bal.booking_id;
  update public.renter_balances
     set status = 'paid', remaining_cents = 0, checkout_session_id = o ->> 'id',
         payment_intent_id = pi, charge_id = ch, settled_at = now(), updated_at = now()
   where id = bal.id;
  perform public.ledger_write(b.id, b.renter_id, 'balance_payment', 'renter', amt, 'balance_payment:' || bal.id,
    p_actor, ch, jsonb_build_object(bal.kind, amt));
  perform public.charge_owner_item(b, 'balance_paid', 'balance_' || bal.kind, amt, ch);
  if (o ->> 'fee_cents') is not null then
    perform public.record_extra_charge_fee(pi, ch, (o ->> 'fee_cents')::integer, p_actor);
  end if;
  perform public.log_booking_event(b.id, 'balance_paid', null, jsonb_build_object('kind', bal.kind, 'amountCents', amt));
  return jsonb_build_object('outcome', 'balance_paid', 'bookingId', b.id);
end;
$$;

create function public.auction_bidder_eligible(p_bidder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
     where p.id = p_bidder and p.deleted_at is null
       and not exists (
         select 1 from public.account_restrictions r
          where r.user_id = p.id
            and r.status in ('suspended', 'banned', 'deactivated')
            and (r.status <> 'suspended' or r.expires_at is null or r.expires_at > now())
       )
  );
$$;

revoke execute on function public.auction_bidder_eligible(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.balance_checkout_closed(text) from public, anon, authenticated, service_role;
revoke execute on function public.balance_checkout_start(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.balance_checkout_opened(uuid, text, text, timestamptz, integer)
  from public, anon, authenticated;
revoke execute on function public.apply_balance_payment(jsonb, text) from public, anon, authenticated;
grant execute on function public.balance_checkout_start(uuid, uuid) to service_role;
grant execute on function public.balance_checkout_opened(uuid, text, text, timestamptz, integer) to service_role;

create or replace function public.apply_stripe_event(
  p_event_id text, p_type text, p_created timestamptz, p_session_id text, p_booking uuid,
  p_payment_intent text, p_amount_cents integer, p_payment_status text,
  p_capture_before timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.stripe_events (id, type, stripe_created_at, booking_id)
  values (p_event_id, p_type, p_created, p_booking)
  on conflict (id) do nothing;
  if not found then return jsonb_build_object('outcome', 'duplicate'); end if;

  result := case
    when p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
      case when p_payment_status in ('paid', 'no_payment_required')
           then public.payment_session_completed(p_session_id, p_booking, p_payment_intent, p_amount_cents)
           else jsonb_build_object('outcome', 'awaiting_payment') end
    when p_type in ('checkout.session.expired', 'checkout.session.async_payment_failed')
         and exists (select 1 from public.renter_balances r
                      where r.checkout_session_id = p_session_id and r.status = 'open') then
      public.balance_checkout_closed(p_session_id)
    when p_type = 'checkout.session.expired' then
      public.payment_session_closed(p_session_id, p_booking, 'expired')
    when p_type = 'checkout.session.async_payment_failed' then
      public.payment_session_closed(p_session_id, p_booking, 'failed')
    when p_type in ('payment_intent.amount_capturable_updated', 'payment_intent.requires_action',
                    'payment_intent.payment_failed', 'payment_intent.canceled') then
      public.apply_hold_event(p_type, p_payment_intent, p_amount_cents, p_capture_before)
    else jsonb_build_object('outcome', 'ignored') end;

  update public.stripe_events set outcome = result ->> 'outcome' where id = p_event_id;
  return result;
end;
$$;

create or replace function public.apply_refund_event(p_type text, o jsonb, p_created timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.payment_refunds;
  pay public.booking_payments;
  st text := o ->> 'status';
  renter uuid;
begin
  select * into r from public.payment_refunds x where x.stripe_refund_id = o ->> 'id' for update;
  if r.id is null and o -> 'metadata' ? 'payment_refund_id' then
    begin
      select * into r from public.payment_refunds x
       where x.id = (o -> 'metadata' ->> 'payment_refund_id')::uuid for update;
    exception when others then r := null;
    end;
  end if;

  if r.id is null then
    select * into pay from public.booking_payments p where p.payment_intent_id = o ->> 'payment_intent';
    if pay.booking_id is null or st in ('failed', 'canceled') then
      return jsonb_build_object('outcome', 'ignored');
    end if;
    insert into public.payment_refunds (
      payment_intent_id, booking_id, amount_cents, reason, status, stripe_refund_id, idempotency_key, actor,
      last_stripe_event_at)
    values (pay.payment_intent_id, pay.booking_id, (o ->> 'amount')::integer, 'dashboard', 'pending',
      o ->> 'id', 'refund:' || pay.booking_id || ':dashboard:' || (o ->> 'id'), 'support', p_created)
    on conflict (idempotency_key) do nothing
    returning * into r;
    if r.id is null then return jsonb_build_object('outcome', 'duplicate'); end if;
    perform public.payment_refund_succeeded(r, o ->> 'id', 'support');
    perform public.ops_alert('unknown_refund', o ->> 'id', pay.booking_id,
      jsonb_build_object('amountCents', (o ->> 'amount')::integer));
    return jsonb_build_object('outcome', 'recorded_unknown', 'bookingId', pay.booking_id);
  end if;

  if r.last_stripe_event_at is not null and p_created < r.last_stripe_event_at then
    perform public.ops_alert('refund_event_out_of_order', o ->> 'id', r.booking_id,
      jsonb_build_object('status', st, 'eventCreatedAt', p_created, 'lastAppliedAt', r.last_stripe_event_at));
    return jsonb_build_object('outcome', 'ignored_out_of_order', 'bookingId', r.booking_id);
  end if;

  if r.status = 'created' and st in ('failed', 'canceled') then
    update public.payment_refunds set last_stripe_event_at = p_created, updated_at = now() where id = r.id;
    perform public.ops_alert('refund_event_out_of_order', o ->> 'id', r.booking_id,
      jsonb_build_object('status', st, 'eventCreatedAt', p_created, 'lastAppliedAt', r.last_stripe_event_at,
                         'reason', 'refund_already_succeeded'));
    return jsonb_build_object('outcome', 'ignored_out_of_order', 'bookingId', r.booking_id);
  end if;

  update public.payment_refunds
     set last_stripe_event_at = p_created, updated_at = now()
   where id = r.id;
  if st in ('succeeded', 'pending') then
    perform public.payment_refund_succeeded(r, o ->> 'id', 'webhook');
    return jsonb_build_object('outcome', 'applied', 'bookingId', r.booking_id);
  end if;
  if st in ('failed', 'canceled') then
    if r.status = 'created' then
      select b.renter_id into renter from public.bookings b where b.id = r.booking_id;
      perform public.ledger_write(r.booking_id, renter, 'refund', 'renter', r.amount_cents,
        'refund_failed:' || r.id, 'webhook', o ->> 'id');
      update public.booking_payments
         set refunded_cents = greatest(0, refunded_cents - r.amount_cents), updated_at = now()
       where booking_id = r.booking_id and payment_intent_id = r.payment_intent_id;
    end if;
    update public.payment_refunds
       set status = 'failed', attempts = greatest(attempts, 5), last_error = 'refund ' || st, updated_at = now()
     where id = r.id;
    perform public.ops_alert('refund_failed', r.id::text, r.booking_id, jsonb_build_object('status', st));
    return jsonb_build_object('outcome', 'failed', 'bookingId', r.booking_id);
  end if;
  return jsonb_build_object('outcome', 'ignored');
end;
$$;

revoke execute on function public.apply_refund_event(text, jsonb, timestamptz)
  from public, anon, authenticated, service_role;

do $$
declare
  src text := pg_get_functiondef('public.apply_stripe_money_event(text,text,timestamptz,jsonb)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'public.apply_refund_event(p_type, p_object)',
                         'public.apply_refund_event(p_type, p_object, p_created)');
  if fixed = src then raise exception 'apply_stripe_money_event refund call not found'; end if;
  execute fixed;
end;
$$;
drop function public.apply_refund_event(text, jsonb);

do $$
declare
  src text := pg_get_functiondef('public.get_renter_booking_detail(uuid)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'paid := b.status = ''confirmed'' and pay.status = ''paid'';',
                         'paid := public.booking_is_live(b.status) and pay.status = ''paid'';');
  if fixed = src then raise exception 'get_renter_booking_detail paid condition not found'; end if;
  execute fixed;
end;
$$;

do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.auction_next_candidate(uuid)'::regprocedure);
  fixed := replace(src, 'and b.eligible', 'and b.eligible and public.auction_bidder_eligible(b.bidder_id)');
  if fixed = src then raise exception 'auction_next_candidate eligibility filter not found'; end if;
  execute fixed;

  src := pg_get_functiondef('public.auction_advance(uuid)'::regprocedure);
  fixed := replace(src,
    'if b.status = ''pending_payment'' and b.expires_at > now() then return ''offered''; end if;',
    'if not public.auction_bidder_eligible(o.bidder_id) then' || E'\n' ||
    '    if b.status = ''pending_payment'' then update public.bookings set status = ''expired'' where id = b.id; end if;' || E'\n' ||
    '    update public.auction_offers set status = ''lapsed'', resolved_at = now() where id = o.id;' || E'\n' ||
    '    perform public.log_auction_event(a.id, ''bidder_skipped'', null,' || E'\n' ||
    '      jsonb_build_object(''bidId'', o.bid_id, ''rank'', o.rank, ''reason'', ''suspended_or_deleted''));' || E'\n' ||
    '    return public.auction_offer_next(a, o.rank + 1);' || E'\n' ||
    '  end if;' || E'\n' ||
    '  if b.status = ''pending_payment'' and b.expires_at > now() then return ''offered''; end if;');
  if fixed = src then raise exception 'auction_advance pending-offer guard not found'; end if;
  execute fixed;

  src := pg_get_functiondef('public.process_auction_offers(integer)'::regprocedure);
  fixed := replace(src,
    'and not (b.status = ''pending_payment'' and b.expires_at > now())',
    'and (not (b.status = ''pending_payment'' and b.expires_at > now())' ||
    ' or not public.auction_bidder_eligible(o.bidder_id))');
  if fixed = src then raise exception 'process_auction_offers eligibility guard not found'; end if;
  execute fixed;
end;
$$;
