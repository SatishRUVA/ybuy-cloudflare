-- =============================================================================================
-- Phase 9d: renter balances (block, Pay now, offset from payouts), chargebacks, notifications
-- for the Phase 9 money events, ops alert emails, dashboard money labels.
-- Plus two 9c fixes: an off-session retry is only sent after the previous attempt was recorded
-- as failed (a crashed attempt is re-sent with the same key), and a charge waiting on the bank
-- becomes an unpaid balance after fee_action_hours.
--
-- Amounts are integer cents decided here. booking_money_check covers balance payments and
-- dispute withdrawals (the platform absorbs a lost chargeback unless support recovers it).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column dispute_pauses_payouts boolean not null default true,
  add column fee_action_hours integer not null default 72 check (fee_action_hours between 1 and 336),
  add column balance_checkout_minutes integer not null default 60 check (balance_checkout_minutes between 30 and 1440),
  add column ops_alert_email_batch integer not null default 10 check (ops_alert_email_batch between 1 and 100);

comment on column public.platform_config.fee_action_hours is
  'How long a fee charge waits for the renter''s bank confirmation before it becomes an unpaid balance.';
comment on column public.platform_config.dispute_pauses_payouts is
  'Pause untransferred owner items of a booking while a chargeback on it is open.';

alter table public.ops_alerts drop constraint ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('payout_failed', 'unknown_refund', 'refund_mismatch', 'refund_failed', 'money_check_failed',
                  'transfer_unmatched', 'owner_cancel_review', 'reversal_failed', 'damage_manual_review',
                  'protection_shortfall', 'capture_failed', 'fee_moved_to_balance', 'dispute_opened',
                  'dispute_lost', 'dispute_unmatched', 'double_payment'));

alter table public.booking_charges add column action_due_at timestamptz;

alter table public.owner_transfers drop constraint owner_transfers_source_part_check;
alter table public.owner_transfers add constraint owner_transfers_source_part_check
  check (source_part in ('main', 'hold', 'card', 'balance_late_fee', 'balance_damage'));

-- ---------------------------------------------------------------------------------------------
-- Renter balances: what a fee charge could not collect
-- ---------------------------------------------------------------------------------------------
create table public.renter_balances (
  id uuid primary key default gen_random_uuid(),
  renter_id uuid not null references public.profiles (id) on delete restrict,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  booking_charge_id uuid not null unique references public.booking_charges (id) on delete restrict,
  owner_id uuid not null references public.profiles (id) on delete restrict,
  kind text not null check (kind in ('late_fee', 'damage')),
  amount_cents integer not null check (amount_cents > 0),
  remaining_cents integer not null check (remaining_cents >= 0),
  status text not null default 'open' check (status in ('open', 'paid', 'offset', 'waived')),
  checkout_attempts integer not null default 0,
  checkout_session_id text,
  payment_intent_id text unique,
  charge_id text,
  stripe_fee_cents integer check (stripe_fee_cents >= 0),
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (remaining_cents <= amount_cents),
  check ((status = 'open') = (remaining_cents > 0))
);
create index renter_balances_open_idx on public.renter_balances (renter_id) where status = 'open';

alter table public.renter_balances enable row level security;
revoke all on public.renter_balances from anon, authenticated;
create policy "renter_balances: renter reads own" on public.renter_balances
  for select to authenticated using (renter_id = (select auth.uid()));
grant select on public.renter_balances to authenticated;

create function public.renter_open_balance_cents(p_user uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.remaining_cents), 0)::integer from public.renter_balances r
   where r.renter_id = p_user and r.status = 'open';
$$;

-- moved_to_balance (retries used up, or the bank confirmation expired) opens the balance.
create function public.booking_charges_to_balance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare b public.bookings;
begin
  if new.status = 'moved_to_balance' and old.status is distinct from 'moved_to_balance' and new.off_session_cents > 0 then
    select * into b from public.bookings x where x.id = new.booking_id;
    insert into public.renter_balances (renter_id, booking_id, booking_charge_id, owner_id, kind, amount_cents, remaining_cents)
    values (b.renter_id, b.id, new.id, b.owner_id, new.kind, new.off_session_cents, new.off_session_cents)
    on conflict (booking_charge_id) do nothing;
    if found then
      perform public.log_booking_event(b.id, 'balance_due', null,
                                       jsonb_build_object('kind', new.kind, 'amountCents', new.off_session_cents));
    end if;
  end if;
  return new;
end;
$$;
create trigger booking_charges_to_balance after update of status on public.booking_charges
  for each row execute function public.booking_charges_to_balance();

-- ---------------------------------------------------------------------------------------------
-- Block: no new bookings, bids or auction payments while a balance is open
-- ---------------------------------------------------------------------------------------------
create function public.refuse_if_unpaid_balance(p_user uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user is not null and exists (select 1 from public.renter_balances r where r.renter_id = p_user and r.status = 'open') then
    perform public.raise_code('unpaid_balance');
  end if;
end;
$$;

alter function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz) rename to create_booking_unchecked;
alter function public.place_bid(uuid, integer) rename to place_bid_unchecked;
alter function public.auction_start_payment(uuid, uuid, timestamptz) rename to auction_start_payment_unchecked;

create function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null, delivery_unit text default null,
  delivery_postal_code text default null, drop_off_slot uuid default null, return_slot uuid default null,
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.refuse_if_unpaid_balance(renter);
  return public.create_booking_unchecked(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code, drop_off_slot,
    return_slot, pickup_window, return_window);
end;
$$;

create function public.place_bid(target uuid, p_amount_cents integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.refuse_if_unpaid_balance((select auth.uid()));
  return public.place_bid_unchecked(target, p_amount_cents);
end;
$$;

create function public.auction_start_payment(target uuid, renter uuid, p_session_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.refuse_if_unpaid_balance(renter);
  return public.auction_start_payment_unchecked(target, renter, p_session_expires_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 9c fix: off-session retries only after the previous attempt is recorded as failed
-- ---------------------------------------------------------------------------------------------
-- A claimed charge is 'pending' until its result is recorded. A 'failed' charge is retried with
-- the next key. A 'pending' charge whose claim went stale (crash before the result) is re-sent
-- with the SAME key, so Stripe answers with the first attempt's result instead of charging again.
create or replace function public.claim_offsession_charges(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.booking_charges;
  b public.bookings;
  n integer;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  for c in select x.* from public.booking_charges x
            where x.settled_at is not null and x.off_session_cents > 0
              and ((x.status = 'pending' and (x.claimed_at is null or x.claimed_at < now() - interval '10 minutes'))
                   or (x.status = 'failed' and (x.next_attempt_at is null or x.next_attempt_at <= now())))
              and (x.from_hold_cents = 0
                   or exists (select 1 from public.booking_holds h where h.id = x.hold_id and h.status = 'captured'))
            order by x.settled_at limit p_limit for update skip locked loop
    select * into b from public.bookings x where x.id = c.booking_id;
    n := case when c.status = 'pending' and c.attempts > 0 then c.attempts else c.attempts + 1 end;
    update public.booking_charges set status = 'pending', attempts = n, claimed_at = now(), updated_at = now()
     where id = c.id;
    res := res || jsonb_build_array(jsonb_build_object(
      'chargeId', c.id, 'bookingId', c.booking_id, 'kind', c.kind, 'amountCents', c.off_session_cents,
      'idempotencyKey', 'charge:' || c.id || ':' || n, 'attempt', n,
      'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = b.renter_id),
      'checkoutPaymentIntentId', (select p.payment_intent_id from public.booking_payments p where p.booking_id = b.id)));
  end loop;
  return res;
end;
$$;

-- p_status: succeeded | requires_action | failed. A charge already moved to a balance that
-- succeeds after all (the renter confirmed with the bank at the deadline) pays that balance.
create or replace function public.record_offsession_result(p_charge uuid, p_status text, p_payment_intent text default null,
                                                p_charge_id text default null, p_fee_cents integer default null,
                                                p_error text default null, p_actor text default 'cron')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  c public.booking_charges;
  b public.bookings;
  bal public.renter_balances;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('succeeded', 'requires_action', 'failed') then perform public.raise_code('invalid_request'); end if;
  select * into cfg from public.platform_config limit 1;
  select * into c from public.booking_charges x where x.id = p_charge for update;
  if c.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  select * into b from public.bookings x where x.id = c.booking_id;
  if c.status in ('succeeded', 'waived') then
    return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id);
  end if;
  if c.status = 'moved_to_balance' then
    if p_status <> 'succeeded' then return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id); end if;
    select * into bal from public.renter_balances r where r.booking_charge_id = c.id for update;
    if bal.id is not null and bal.status <> 'open' then
      perform public.ops_alert('double_payment', coalesce(p_payment_intent, c.id::text), b.id,
                               jsonb_build_object('chargeId', c.id, 'balanceStatus', bal.status, 'amountCents', c.off_session_cents));
      return jsonb_build_object('outcome', 'flagged', 'bookingId', b.id);
    end if;
    if bal.id is not null then
      update public.renter_balances
         set status = 'paid', remaining_cents = 0, payment_intent_id = coalesce(payment_intent_id, p_payment_intent),
             charge_id = p_charge_id, settled_at = now(), updated_at = now()
       where id = bal.id;
    end if;
  end if;
  update public.booking_charges set payment_intent_id = coalesce(p_payment_intent, payment_intent_id) where id = c.id;

  if p_status = 'succeeded' then
    update public.booking_charges
       set status = 'succeeded', charge_id = coalesce(p_charge_id, charge_id), paid_at = now(), last_error = null,
           next_attempt_at = null, action_due_at = null, claimed_at = null, updated_at = now()
     where id = c.id;
    perform public.ledger_write(b.id, b.renter_id, 'fee_charge', 'renter', c.off_session_cents, 'fee_charge:' || c.id,
                                p_actor, p_charge_id, jsonb_build_object(c.kind, c.off_session_cents));
    perform public.charge_owner_item(b, c.kind, 'card', c.off_session_cents, p_charge_id);
    if p_fee_cents is not null then
      perform public.record_extra_charge_fee(p_payment_intent, p_charge_id, p_fee_cents, p_actor);
    end if;
    perform public.log_booking_event(b.id, 'fee_charged', null, jsonb_build_object('kind', c.kind, 'amountCents', c.off_session_cents));
    return jsonb_build_object('outcome', 'succeeded', 'bookingId', b.id);
  end if;
  if p_status = 'requires_action' then
    update public.booking_charges
       set status = 'requires_action', last_error = left(p_error, 500), claimed_at = null,
           action_due_at = now() + make_interval(hours => cfg.fee_action_hours), updated_at = now()
     where id = c.id;
    perform public.log_booking_event(b.id, 'fee_needs_action', null,
                                     jsonb_build_object('chargeId', c.id, 'kind', c.kind, 'amountCents', c.off_session_cents));
    return jsonb_build_object('outcome', 'requires_action', 'bookingId', b.id);
  end if;
  if c.attempts >= cfg.offsession_max_attempts then
    update public.booking_charges set status = 'moved_to_balance', last_error = left(p_error, 500), next_attempt_at = null,
           claimed_at = null, updated_at = now() where id = c.id;
    perform public.ops_alert('fee_moved_to_balance', c.id::text, b.id,
                             jsonb_build_object('kind', c.kind, 'amountCents', c.off_session_cents));
    perform public.log_booking_event(b.id, 'fee_moved_to_balance', null,
                                     jsonb_build_object('kind', c.kind, 'amountCents', c.off_session_cents));
    return jsonb_build_object('outcome', 'moved_to_balance', 'bookingId', b.id);
  end if;
  update public.booking_charges
     set status = 'failed', last_error = left(p_error, 500), claimed_at = null,
         next_attempt_at = now() + make_interval(mins => cfg.payout_retry_minutes * c.attempts), updated_at = now()
   where id = c.id;
  return jsonb_build_object('outcome', 'retry', 'bookingId', b.id);
end;
$$;

-- 9c fix: a charge waiting on the bank past its deadline becomes an unpaid balance. Returns the
-- PaymentIntents to cancel so a late confirmation can't charge twice.
create function public.expire_fee_actions(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  c public.booking_charges;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  for c in select x.* from public.booking_charges x
            where x.status = 'requires_action'
              and coalesce(x.action_due_at, x.updated_at + make_interval(hours => cfg.fee_action_hours)) <= now()
            order by x.updated_at limit p_limit for update skip locked loop
    update public.booking_charges set status = 'moved_to_balance', last_error = 'bank_confirmation_expired',
           next_attempt_at = null, updated_at = now() where id = c.id;
    perform public.ops_alert('fee_moved_to_balance', c.id::text, c.booking_id,
                             jsonb_build_object('kind', c.kind, 'amountCents', c.off_session_cents, 'reason', 'action_expired'));
    perform public.log_booking_event(c.booking_id, 'fee_moved_to_balance', null,
                                     jsonb_build_object('kind', c.kind, 'amountCents', c.off_session_cents));
    res := res || jsonb_build_array(jsonb_build_object('chargeId', c.id, 'bookingId', c.booking_id,
                                                       'paymentIntentId', c.payment_intent_id));
  end loop;
  return res;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Pay now (Stripe Checkout, key balance:<id>:<attempt>) and its webhook
-- ---------------------------------------------------------------------------------------------
create function public.balance_checkout_start(p_balance uuid, p_renter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  bal public.renter_balances;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  select * into bal from public.renter_balances r where r.id = p_balance and r.renter_id = p_renter for update;
  if bal.id is null then perform public.raise_code('balance_not_found'); end if;
  if bal.status <> 'open' then perform public.raise_code('balance_settled'); end if;
  update public.renter_balances set checkout_attempts = checkout_attempts + 1, updated_at = now() where id = bal.id;
  return jsonb_build_object(
    'balanceId', bal.id, 'bookingId', bal.booking_id, 'kind', bal.kind, 'amountCents', bal.remaining_cents,
    'idempotencyKey', 'balance:' || bal.id || ':' || (bal.checkout_attempts + 1),
    'expiresMinutes', cfg.balance_checkout_minutes,
    'listingTitle', (select l.title from public.bookings b join public.listings l on l.id = b.listing_id where b.id = bal.booking_id),
    'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = p_renter));
end;
$$;

create function public.balance_checkout_opened(p_balance uuid, p_session text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.renter_balances set checkout_session_id = p_session, updated_at = now()
   where id = p_balance and status = 'open';
end;
$$;

-- checkout.session.completed with metadata kind=balance. o: id, metadata.balance_id,
-- payment_intent, amount_total, payment_status, charge_id, fee_cents.
create function public.apply_balance_payment(o jsonb, p_actor text default 'webhook')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  bal public.renter_balances;
  b public.bookings;
  ref uuid;
  amt integer := coalesce((o ->> 'amount_total')::integer, 0);
  ch text := o ->> 'charge_id';
begin
  begin
    ref := (o -> 'metadata' ->> 'balance_id')::uuid;
  exception when others then ref := null;
  end;
  select * into bal from public.renter_balances r where r.id = ref for update;
  if bal.id is null or o ->> 'payment_status' <> 'paid' or amt <= 0 then return jsonb_build_object('outcome', 'ignored'); end if;
  if bal.status = 'paid' then return jsonb_build_object('outcome', 'already_applied', 'bookingId', bal.booking_id); end if;
  if bal.status <> 'open' then
    perform public.ops_alert('double_payment', o ->> 'id', bal.booking_id,
                             jsonb_build_object('balanceId', bal.id, 'balanceStatus', bal.status, 'amountCents', amt));
    return jsonb_build_object('outcome', 'flagged', 'bookingId', bal.booking_id);
  end if;
  select * into b from public.bookings x where x.id = bal.booking_id;
  update public.renter_balances
     set status = 'paid', remaining_cents = 0, checkout_session_id = o ->> 'id', payment_intent_id = o ->> 'payment_intent',
         charge_id = ch, settled_at = now(), updated_at = now()
   where id = bal.id;
  perform public.ledger_write(b.id, b.renter_id, 'balance_payment', 'renter', amt, 'balance_payment:' || bal.id,
                              p_actor, ch, jsonb_build_object(bal.kind, amt));
  perform public.charge_owner_item(b, 'balance_paid', 'balance_' || bal.kind, amt, ch);
  if (o ->> 'fee_cents') is not null then
    perform public.record_extra_charge_fee(o ->> 'payment_intent', ch, (o ->> 'fee_cents')::integer, p_actor);
  end if;
  perform public.log_booking_event(b.id, 'balance_paid', null, jsonb_build_object('kind', bal.kind, 'amountCents', amt));
  return jsonb_build_object('outcome', 'balance_paid', 'bookingId', b.id);
end;
$$;

-- Fee items now include balance payments.
create or replace function public.apply_charge_fee_to_items(p_charge text, p_fee integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.platform_config;
  t record;
  total bigint;
  n integer;
  i integer := 0;
  left_ integer := coalesce(p_fee, 0);
  share integer;
begin
  select * into c from public.platform_config limit 1;
  select coalesce(sum(o.gross_cents), 0), count(*) into total, n from public.owner_transfers o
   where o.source_charge_id = p_charge and o.kind in ('late_fee', 'damage', 'balance_paid') and o.awaiting_fee;
  if n = 0 then return; end if;
  for t in select o.* from public.owner_transfers o
            where o.source_charge_id = p_charge and o.kind in ('late_fee', 'damage', 'balance_paid') and o.awaiting_fee
            order by o.kind desc, o.id for update loop
    i := i + 1;
    share := case when i = n then left_ else ((p_fee::bigint * t.gross_cents * 2 + total) / (2 * total))::integer end;
    share := greatest(0, least(share, left_, t.gross_cents));
    left_ := left_ - share;
    if c.hold_capture_fee_payer = 'owner' and t.status in ('accruing', 'scheduled', 'failed', 'paused') and t.deducted_cents = 0 then
      update public.owner_transfers
         set stripe_fee_cents = share, amount_cents = gross_cents - share, awaiting_fee = false
       where id = t.id;
    else
      update public.owner_transfers set awaiting_fee = false where id = t.id;
    end if;
  end loop;
end;
$$;

create or replace function public.record_extra_charge_fee(p_payment_intent text, p_charge_id text, p_fee integer, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
  ch public.booking_charges;
  bal public.renter_balances;
  bid uuid;
begin
  if p_fee is null then return jsonb_build_object('outcome', 'ignored'); end if;
  select * into h from public.booking_holds x
   where x.status = 'captured' and (x.capture_charge_id = p_charge_id or x.payment_intent_id = p_payment_intent)
   for update;
  if h.id is not null then
    if h.capture_fee_cents is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', h.booking_id); end if;
    update public.booking_holds set capture_fee_cents = p_fee, capture_charge_id = coalesce(capture_charge_id, p_charge_id),
           updated_at = now() where id = h.id;
    p_charge_id := coalesce(h.capture_charge_id, p_charge_id);
    bid := h.booking_id;
  else
    select * into ch from public.booking_charges x
     where x.status = 'succeeded' and (x.charge_id = p_charge_id or x.payment_intent_id = p_payment_intent) for update;
    if ch.id is not null then
      if ch.stripe_fee_cents is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', ch.booking_id); end if;
      update public.booking_charges set stripe_fee_cents = p_fee, charge_id = coalesce(charge_id, p_charge_id), updated_at = now()
       where id = ch.id;
      p_charge_id := coalesce(ch.charge_id, p_charge_id);
      bid := ch.booking_id;
    else
      select * into bal from public.renter_balances x
       where x.status = 'paid' and x.checkout_session_id is not null
         and (x.charge_id = p_charge_id or x.payment_intent_id = p_payment_intent) for update;
      if bal.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
      if bal.stripe_fee_cents is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', bal.booking_id); end if;
      if bal.charge_id is null and p_charge_id is not null then
        update public.owner_transfers set source_charge_id = p_charge_id
         where booking_id = bal.booking_id and kind = 'balance_paid' and source_part = 'balance_' || bal.kind
           and source_charge_id is null;
      end if;
      update public.renter_balances set stripe_fee_cents = p_fee, charge_id = coalesce(charge_id, p_charge_id), updated_at = now()
       where id = bal.id;
      p_charge_id := coalesce(bal.charge_id, p_charge_id);
      bid := bal.booking_id;
    end if;
  end if;
  if p_fee > 0 then
    perform public.ledger_write(bid, null, 'stripe_fee', 'platform', -p_fee, 'stripe_fee:' || p_charge_id, p_actor, p_charge_id);
  end if;
  perform public.apply_charge_fee_to_items(p_charge_id, p_fee);
  return jsonb_build_object('outcome', 'recorded', 'bookingId', bid);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Offset from the renter's own payouts (renter is also an owner)
-- ---------------------------------------------------------------------------------------------
-- Earnings that can cover a balance: scheduled or accruing items, less open deductions. Pending
-- (in-flight) earnings don't count.
create function public.offset_available_cents(p_user uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0,
    coalesce((select sum(o.amount_cents) from public.owner_transfers o
               where o.owner_id = p_user and o.status in ('scheduled', 'accruing')), 0)
    - coalesce((select sum(d.remaining_cents) from public.owner_deductions d
                 where d.owner_id = p_user and d.status = 'open'), 0))::integer;
$$;

create function public.offset_renter_balance(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  bal public.renter_balances;
  b public.bookings;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  perform pg_advisory_xact_lock(hashtextextended('offset:' || me::text, 0));
  select * into bal from public.renter_balances r where r.id = target and r.renter_id = me for update;
  if bal.id is null then perform public.raise_code('balance_not_found'); end if;
  if bal.status <> 'open' then perform public.raise_code('balance_settled'); end if;
  if public.offset_available_cents(me) < bal.remaining_cents then perform public.raise_code('offset_unavailable'); end if;
  select * into b from public.bookings x where x.id = bal.booking_id;

  insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
  values (me, b.id, 'renter_balance_offset', bal.remaining_cents, bal.remaining_cents, 'Unpaid balance ' || bal.id);
  -- The original owner is paid from the platform balance (no source charge).
  insert into public.owner_transfers (booking_id, owner_id, kind, source_part, source_charge_id, gross_cents,
                                      amount_cents, status, eligible_at, awaiting_fee)
  values (b.id, b.owner_id, 'balance_paid', 'balance_' || bal.kind, null, bal.remaining_cents, bal.remaining_cents,
          case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, now(), false)
  on conflict (booking_id, kind, source_part) do nothing;
  update public.renter_balances set status = 'offset', remaining_cents = 0, settled_at = now(), updated_at = now()
   where id = bal.id;
  perform public.log_booking_event(b.id, 'balance_offset', me, jsonb_build_object('kind', bal.kind, 'amountCents', bal.remaining_cents));
  return jsonb_build_object('status', 'offset', 'amountCents', bal.remaining_cents);
end;
$$;

-- /payments/due: the caller's open balances.
create function public.my_balances()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  avail integer;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  avail := public.offset_available_cents(me);
  return jsonb_build_object(
    'totalCents', public.renter_open_balance_cents(me),
    'offsetAvailableCents', avail,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'bookingId', r.booking_id, 'listingTitle', l.title, 'kind', r.kind,
        'amountCents', r.amount_cents, 'remainingCents', r.remaining_cents, 'createdAt', r.created_at,
        'canOffset', avail >= r.remaining_cents) order by r.created_at)
      from public.renter_balances r
      join public.bookings b on b.id = r.booking_id
      join public.listings l on l.id = b.listing_id
     where r.renter_id = me and r.status = 'open'), '[]'::jsonb));
end;
$$;

create function public.my_unpaid_balance_cents()
returns integer language sql stable security definer set search_path = '' as $$
  select public.renter_open_balance_cents((select auth.uid()));
$$;

-- ---------------------------------------------------------------------------------------------
-- Chargebacks
-- ---------------------------------------------------------------------------------------------
create table public.payment_disputes (
  id text primary key check (id ~ '^(dp|du)_'),
  booking_id uuid references public.bookings (id) on delete restrict,
  charge_id text,
  payment_intent_id text,
  kind text not null check (kind in ('checkout', 'hold', 'fee', 'balance', 'unknown')),
  amount_cents integer not null default 0 check (amount_cents >= 0),
  reason text,
  status text not null,
  evidence_due_by timestamptz,
  outcome text check (outcome in ('won', 'lost')),
  funds_withdrawn_cents integer not null default 0 check (funds_withdrawn_cents >= 0),
  funds_reinstated_cents integer not null default 0 check (funds_reinstated_cents >= 0),
  owner_recovery_cents integer not null default 0 check (owner_recovery_cents >= 0),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payment_disputes_open_idx on public.payment_disputes (booking_id) where closed_at is null;
alter table public.payment_disputes enable row level security;
revoke all on public.payment_disputes from anon, authenticated;

-- New and reopened items of a booking with an open chargeback wait too.
create function public.owner_transfers_dispute_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('accruing', 'scheduled', 'failed')
     and (tg_op = 'INSERT' or old.status is distinct from new.status)
     and (select c.dispute_pauses_payouts from public.platform_config c limit 1)
     and exists (select 1 from public.payment_disputes d where d.booking_id = new.booking_id and d.closed_at is null) then
    new.status := 'paused';
    new.paused_reason := 'dispute';
  end if;
  return new;
end;
$$;
create trigger owner_transfers_dispute_guard before insert or update of status on public.owner_transfers
  for each row execute function public.owner_transfers_dispute_guard();

-- charge.dispute.*: o = id, charge, payment_intent, amount, reason, status, evidence_due_by,
-- withdrawn_cents, reinstated_cents (cumulative, from the dispute's balance transactions).
-- Any event can create the row; a closed dispute is never reopened.
create function public.apply_dispute_event(p_type text, o jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  d public.payment_disputes;
  pi text := o ->> 'payment_intent';
  ch text := o ->> 'charge';
  bid uuid;
  src text := 'unknown';
  st text := coalesce(o ->> 'status', 'needs_response');
  w integer := greatest(coalesce((o ->> 'withdrawn_cents')::integer, 0), 0);
  r integer := greatest(coalesce((o ->> 'reinstated_cents')::integer, 0), 0);
  closing boolean;
  paused integer;
begin
  select * into cfg from public.platform_config limit 1;
  select p.booking_id into bid from public.booking_payments p where p.payment_intent_id = pi or p.charge_id = ch limit 1;
  if bid is not null then src := 'checkout';
  else
    select h.booking_id into bid from public.booking_holds h where h.payment_intent_id = pi or h.capture_charge_id = ch limit 1;
    if bid is not null then src := 'hold';
    else
      select c.booking_id into bid from public.booking_charges c where c.payment_intent_id = pi or c.charge_id = ch limit 1;
      if bid is not null then src := 'fee';
      else
        select x.booking_id into bid from public.renter_balances x where x.payment_intent_id = pi or x.charge_id = ch limit 1;
        if bid is not null then src := 'balance'; end if;
      end if;
    end if;
  end if;

  insert into public.payment_disputes (id, booking_id, charge_id, payment_intent_id, kind, status)
  values (o ->> 'id', bid, ch, pi, src, st)
  on conflict (id) do nothing;
  if found and bid is null then
    perform public.ops_alert('dispute_unmatched', o ->> 'id', null, jsonb_build_object('charge', ch, 'paymentIntent', pi));
  end if;
  select * into d from public.payment_disputes x where x.id = o ->> 'id' for update;

  update public.payment_disputes
     set amount_cents = coalesce((o ->> 'amount')::integer, amount_cents), reason = coalesce(o ->> 'reason', reason),
         status = case when closed_at is null then st else status end,
         evidence_due_by = coalesce((o ->> 'evidence_due_by')::timestamptz, evidence_due_by),
         funds_withdrawn_cents = greatest(funds_withdrawn_cents, w),
         funds_reinstated_cents = greatest(funds_reinstated_cents, r), updated_at = now()
   where id = d.id;
  -- Money moved by the bank, recorded once per new cumulative total.
  if w > d.funds_withdrawn_cents then
    perform public.ledger_write(d.booking_id, null, 'dispute_withdrawn', 'platform', -(w - d.funds_withdrawn_cents),
                                'dispute_withdrawn:' || d.id || ':' || w, 'webhook', d.id);
  end if;
  if r > d.funds_reinstated_cents then
    perform public.ledger_write(d.booking_id, null, 'dispute_reinstated', 'platform', r - d.funds_reinstated_cents,
                                'dispute_reinstated:' || d.id || ':' || r, 'webhook', d.id);
  end if;

  if d.closed_at is not null then
    return jsonb_build_object('outcome', 'already_closed', 'bookingId', d.booking_id);
  end if;
  closing := st in ('won', 'lost', 'warning_closed');
  if closing then
    update public.payment_disputes set closed_at = now(), outcome = case when st = 'lost' then 'lost' else 'won' end
     where id = d.id;
    if st = 'lost' then
      perform public.ops_alert('dispute_lost', d.id, d.booking_id,
                               jsonb_build_object('amountCents', coalesce((o ->> 'amount')::integer, d.amount_cents)));
    end if;
    if d.booking_id is not null and not exists (select 1 from public.payment_disputes x
                                                 where x.booking_id = d.booking_id and x.closed_at is null) then
      update public.owner_transfers o2
         set status = case when public.owner_payouts_on(o2.owner_id) then 'scheduled' else 'accruing' end,
             paused_reason = null, updated_at = now()
       where o2.booking_id = d.booking_id and o2.status = 'paused' and o2.paused_reason = 'dispute';
    end if;
    return jsonb_build_object('outcome', case when st = 'lost' then 'dispute_lost' else 'dispute_won' end,
                              'bookingId', d.booking_id);
  end if;

  if d.booking_id is not null and cfg.dispute_pauses_payouts then
    update public.owner_transfers o2 set status = 'paused', paused_reason = 'dispute', updated_at = now()
     where o2.booking_id = d.booking_id and o2.status in ('accruing', 'scheduled', 'failed');
    get diagnostics paused = row_count;
    if paused > 0 then
      perform public.log_booking_event(d.booking_id, 'payout_on_hold', null, jsonb_build_object('disputeId', d.id));
    end if;
  end if;
  perform public.ops_alert('dispute_opened', d.id, d.booking_id,
                           jsonb_build_object('kind', d.kind, 'amountCents', (o ->> 'amount')::integer,
                                              'reason', o ->> 'reason', 'evidenceDueBy', o ->> 'evidence_due_by'));
  return jsonb_build_object('outcome', 'dispute_open', 'bookingId', d.booking_id);
end;
$$;

-- Support only (SQL editor): the owner was at fault, so recover up to their earnings from the
-- booking as a deduction from future payouts.
create function public.recover_dispute_from_owner(p_dispute text, p_cents integer, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  d public.payment_disputes;
  b public.bookings;
  earned integer;
  did uuid;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into d from public.payment_disputes x where x.id = p_dispute for update;
  if d.id is null or d.booking_id is null then perform public.raise_code('dispute_not_found'); end if;
  if coalesce(p_cents, 0) <= 0 or coalesce(trim(p_note), '') = '' then perform public.raise_code('invalid_request'); end if;
  select * into b from public.bookings x where x.id = d.booking_id;
  earned := coalesce((select sum(o.gross_cents - o.stripe_fee_cents - o.reversed_cents) from public.owner_transfers o
                       where o.booking_id = b.id and o.owner_id = b.owner_id and o.status <> 'cancelled'), 0)
            - coalesce((select sum(x.owner_recovery_cents) from public.payment_disputes x where x.booking_id = b.id), 0);
  if p_cents > earned then perform public.raise_code('over_owner_earnings', jsonb_build_object('maxCents', greatest(earned, 0))); end if;
  insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
  values (b.owner_id, b.id, 'chargeback_recovery', p_cents, p_cents, left(p_note, 500))
  returning id into did;
  update public.payment_disputes set owner_recovery_cents = owner_recovery_cents + p_cents, updated_at = now() where id = d.id;
  return did;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Webhook router: balance checkouts and disputes join the money events
-- ---------------------------------------------------------------------------------------------
create or replace function public.apply_stripe_money_event(p_event_id text, p_type text, p_created timestamptz, p_object jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  pay public.booking_payments;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.stripe_events (id, type, stripe_created_at) values (p_event_id, p_type, p_created)
  on conflict (id) do nothing;
  if not found then return jsonb_build_object('outcome', 'duplicate'); end if;

  if p_type in ('transfer.created', 'transfer.updated', 'transfer.reversed') then
    result := public.apply_transfer_event(p_type, p_object);
  elsif p_type in ('refund.created', 'refund.updated', 'refund.failed') then
    result := public.apply_refund_event(p_type, p_object);
  elsif p_type in ('charge.succeeded', 'charge.updated', 'charge.captured') then
    result := public.record_charge_fee(p_object ->> 'payment_intent', p_object ->> 'id',
                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'payment_intent.succeeded' then
    result := public.apply_charge_intent_event(p_object);
  elsif p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
    result := public.apply_balance_payment(p_object, 'webhook');
  elsif p_type like 'charge.dispute.%' then
    result := public.apply_dispute_event(p_type, p_object);
  elsif p_type = 'charge.refunded' then
    select * into pay from public.booking_payments p where p.payment_intent_id = p_object ->> 'payment_intent';
    if pay.booking_id is not null
       and (p_object ->> 'amount_refunded')::integer > (select coalesce(sum(r.amount_cents), 0)
                                                         from public.payment_refunds r
                                                        where r.payment_intent_id = pay.payment_intent_id
                                                          and r.status <> 'failed') then
      perform public.ops_alert('refund_mismatch', p_event_id, pay.booking_id,
                               jsonb_build_object('amountRefunded', (p_object ->> 'amount_refunded')::integer));
      result := jsonb_build_object('outcome', 'flagged', 'bookingId', pay.booking_id);
    else
      result := jsonb_build_object('outcome', 'ignored');
    end if;
  else
    result := jsonb_build_object('outcome', 'ignored');
  end if;
  update public.stripe_events set outcome = result ->> 'outcome', booking_id = (result ->> 'bookingId')::uuid
   where id = p_event_id;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Money check: balance payments are collected cash; dispute withdrawals are the platform's loss
-- ---------------------------------------------------------------------------------------------
create or replace function public.booking_money_check(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  pay public.booking_payments;
  share public.owner_transfers;
  cash integer;
  refunded integer;
  fees integer;
  transferred integer;
  pending integer;
  retained integer;
  owner_refunded integer;
  deducted integer;
  collected integer;
  extra integer;
  disputed integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into pay from public.booking_payments p where p.booking_id = target;
  select coalesce(sum(amount_cents) filter (where kind not in ('transfer', 'transfer_reversal', 'waiver_payout',
                                                                'owner_deduction')), 0),
         coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0),
         coalesce(-sum(amount_cents) filter (where kind = 'stripe_fee'), 0),
         coalesce(-sum(amount_cents) filter (where kind in ('transfer', 'transfer_reversal', 'waiver_payout')), 0),
         coalesce(sum(amount_cents) filter (where kind in ('hold_capture', 'fee_charge', 'balance_payment')), 0),
         coalesce(sum(amount_cents) filter (where kind in ('dispute_withdrawn', 'dispute_reinstated')), 0)
    into cash, refunded, fees, transferred, collected, disputed
    from public.money_ledger where booking_id = target;
  select coalesce(sum(r.owner_cents), 0) into owner_refunded
    from public.payment_refunds r where r.booking_id = target and r.status = 'created';
  select coalesce(sum(a.amount_cents), 0) into deducted
    from public.owner_deduction_applications a join public.owner_transfers o on o.id = a.owner_transfer_id
   where o.booking_id = target and o.status = 'transferred';
  select * into share from public.owner_transfers o where o.booking_id = target and o.kind = 'rental_share';
  pending := coalesce((select sum(o.amount_cents + o.deducted_cents) from public.owner_transfers o
                        where o.booking_id = target and o.status not in ('transferred', 'cancelled')), 0);
  extra := coalesce((select sum(o.gross_cents - o.stripe_fee_cents) from public.owner_transfers o
                      where o.booking_id = target and o.kind <> 'rental_share' and o.status <> 'cancelled'), 0);
  if pay.booking_id is null or pay.payment_intent_id is null then
    retained := 0;
  elsif share.status = 'cancelled' or (share.id is null and pay.status <> 'paid') then
    retained := pay.amount_cents - refunded - fees;
  else
    if share.id is null then
      pending := pending + greatest(0, pay.owner_share_cents - owner_refunded);
    end if;
    retained := pay.platform_share_cents - (refunded - owner_refunded) - fees + deducted;
  end if;
  if pay.booking_id is not null and pay.payment_intent_id is not null then
    retained := retained + collected - extra + disputed;
  end if;
  return jsonb_build_object(
    'ok', cash = transferred + pending + retained,
    'net', cash, 'refunded', refunded, 'stripeFees', fees, 'collected', collected, 'disputed', disputed,
    'ownerTransferred', transferred, 'ownerPending', pending, 'platformRetained', retained);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notifications for the Phase 9 money events
-- ---------------------------------------------------------------------------------------------
insert into public.notification_types (type, label, description, critical, default_email, email_priority) values
  ('payout_sent', 'Payouts sent', 'Money sent to your payout account.', false, false, 2),
  ('payout_failed', 'Payout failed', 'A payout could not be sent after several tries.', true, true, 2),
  ('payout_on_hold', 'Payouts on hold', 'A payout waits while a bank dispute is open.', false, false, 2),
  ('owner_deduction', 'Deductions from earnings', 'Cancellation fees, unpaid balances and other deductions.', false, false, 2),
  ('listings_paused', 'Listings paused for review', 'Too many owner cancellations paused your listings.', true, true, 1),
  ('fee_charged', 'Late fees and charges', 'A late fee or damage amount was added or charged.', false, false, 2),
  ('fee_needs_action', 'Charge needs your bank''s confirmation', 'Confirm a late fee or damage charge.', true, true, 0),
  ('balance_due', 'Unpaid balance', 'A charge could not be collected and is now due.', true, true, 0),
  ('damage_claim', 'Damage claim filed', 'The owner filed a damage claim on your rental.', true, true, 1),
  ('damage_claim_update', 'Damage claim updates', 'Answers, expiry and resolution of damage claims.', false, false, 2);

-- Damage is filed through file_damage_claim (it logs damage_claim_filed); the older
-- condition:damage event would duplicate it.
delete from public.notification_event_map where event_kind = 'condition:damage';

insert into public.notification_event_map (event_kind, type, audience, title, body) values
  ('payout_sent', 'payout_sent', 'owner', 'Payout sent', 'Money for this booking is on its way to your payout account.'),
  ('payout_failed', 'payout_failed', 'owner', 'Payout failed', 'We could not send a payout for this booking. Check your payout account.'),
  ('payout_on_hold', 'payout_on_hold', 'owner', 'Payout on hold', 'A payment on this booking is disputed with the bank. The payout waits until it is settled.'),
  ('late_fee', 'fee_charged', 'renter', 'Late fee added', 'The item came back late, so a late fee was added. It is taken from your security hold first.'),
  ('fee_needs_action', 'fee_needs_action', 'renter', 'Confirm a charge with your bank', 'Your bank needs you to confirm a charge on this booking.'),
  ('balance_due', 'balance_due', 'renter', 'Unpaid balance', 'We could not collect a charge on this booking. Pay it to keep booking and bidding.'),
  ('damage_claim_filed', 'damage_claim', 'renter', 'Damage claim filed', 'The owner filed a damage claim. Review it and respond before the deadline.'),
  ('damage_claim_accepted', 'damage_claim_update', 'owner', 'Damage claim accepted', 'The renter accepted your damage claim.'),
  ('damage_claim_disputed', 'damage_claim_update', 'owner', 'Damage claim disputed', 'The renter disputed your damage claim. Support will review it.'),
  ('damage_claim_expired', 'damage_claim_update', 'owner', 'Damage claim not answered', 'The renter did not respond in time, so the claim counts as accepted.'),
  ('damage_claim_settled', 'damage_claim_update', 'both', 'Damage claim resolved', 'The damage claim on this booking is resolved.');

-- A notification for one user (owner-level events, or a booking where the user's role isn't
-- the one the event map would pick). Never fails the caller.
create function public.notify_user(p_user uuid, p_type text, p_booking uuid, p_role text, p_event text,
                                   p_title text, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  t public.notification_types;
  nid bigint;
begin
  select * into t from public.notification_types where type = p_type;
  if t.type is null or p_user is null then return; end if;
  if not t.critical and not coalesce(
       (select p.in_app from public.notification_preferences p where p.user_id = p_user and p.type = t.type),
       t.default_in_app) then
    return;
  end if;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (p_user, t.type, p_booking, jsonb_build_object(
    'event', p_event, 'title', p_title, 'body', p_body, 'role', p_role,
    'listingTitle', (select l.title from public.bookings b join public.listings l on l.id = b.listing_id where b.id = p_booking)))
  returning id into nid;
  if t.critical then
    insert into public.notification_emails (booking_id, kind, recipient_role, recipient_id, notification_id)
    values (p_booking, 'notification', p_role, p_user, nid);
  end if;
exception when others then
  raise warning 'notify_user failed for %: %', p_event, sqlerrm;
end;
$$;

create function public.owner_transfers_notify()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'transferred' and old.status is distinct from 'transferred' and new.amount_cents > 0 then
    perform public.log_booking_event(new.booking_id, 'payout_sent', null,
                                     jsonb_build_object('kind', new.kind, 'amountCents', new.amount_cents));
  end if;
  return new;
end;
$$;
create trigger owner_transfers_notify after update of status on public.owner_transfers
  for each row execute function public.owner_transfers_notify();

create function public.owner_deductions_notify()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify_user(new.owner_id, 'owner_deduction', new.booking_id,
    case when exists (select 1 from public.bookings b where b.id = new.booking_id and b.renter_id = new.owner_id)
         then 'renter' else 'owner' end,
    case new.kind when 'cancellation_fee' then 'owner_cancel_fee' else 'owner_deduction' end,
    case new.kind when 'cancellation_fee' then 'Cancellation fee'
                  when 'renter_balance_offset' then 'Balance deducted from your payouts'
                  else 'Deduction from your payouts' end,
    case new.kind when 'cancellation_fee' then 'You cancelled a paid booking, so a fee comes out of your next payouts.'
                  when 'renter_balance_offset' then 'Your unpaid balance will come out of your next payouts.'
                  else 'Support recorded a deduction after a bank dispute. It comes out of your next payouts.' end);
  return new;
end;
$$;
create trigger owner_deductions_notify after insert on public.owner_deductions
  for each row execute function public.owner_deductions_notify();

create function public.ops_alerts_notify()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'payout_failed' and new.booking_id is not null then
    perform public.log_booking_event(new.booking_id, 'payout_failed', null, new.detail);
  elsif new.kind = 'owner_cancel_review' then
    perform public.notify_user(new.ref::uuid, 'listings_paused', null, 'owner', 'listings_paused_cancel_review',
      'Listings paused for review',
      'You cancelled several bookings in a short time, so your listings are paused. Support will review and contact you.');
  end if;
  return new;
exception when others then
  raise warning 'ops_alerts_notify failed for %: %', new.id, sqlerrm;
  return new;
end;
$$;
create trigger ops_alerts_notify after insert on public.ops_alerts
  for each row execute function public.ops_alerts_notify();

-- Notification emails without a booking (listings paused): the 'notification' branch already
-- left-joins the booking; the recipient comes from recipient_id.

-- ---------------------------------------------------------------------------------------------
-- Ops alert emails (to platform_config.ops_alert_email when set)
-- ---------------------------------------------------------------------------------------------
alter table public.ops_alerts add column email_attempts integer not null default 0;

create function public.claim_ops_alert_emails()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  res jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  if cfg.ops_alert_email is null then return '[]'::jsonb; end if;
  with picked as (
    select a.id from public.ops_alerts a
     where a.emailed_at is null and a.email_attempts < 5 and a.created_at > now() - interval '7 days'
     order by a.created_at limit cfg.ops_alert_email_batch for update skip locked
  ), upd as (
    update public.ops_alerts a set emailed_at = now(), email_attempts = a.email_attempts + 1
      from picked where a.id = picked.id returning a.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'ref', u.ref, 'bookingId', u.booking_id,
                                               'detail', u.detail, 'createdAt', u.created_at, 'to', cfg.ops_alert_email)
                            order by u.created_at), '[]'::jsonb)
    into res from upd u;
  return res;
end;
$$;

create function public.mark_ops_alert_email(p_id uuid, p_sent boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not p_sent then update public.ops_alerts set emailed_at = null where id = p_id; end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Dashboard labels: damage claim, late fee, charge needing the bank, unpaid charge
-- ---------------------------------------------------------------------------------------------
create function public.dashboard_money_flags(b public.bookings)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(array_remove(array[
    case when exists (select 1 from public.damage_claims c where c.booking_id = b.id
                       and c.status in ('open', 'disputed', 'manual_review')) then 'damage_claim' end,
    case when exists (select 1 from public.booking_charges c where c.booking_id = b.id and c.kind = 'late_fee'
                       and c.status <> 'waived') then 'late_fee' end,
    case when exists (select 1 from public.booking_charges c where c.booking_id = b.id
                       and c.status = 'requires_action') then 'charge_needs_action' end,
    case when exists (select 1 from public.renter_balances r where r.booking_id = b.id and r.status = 'open')
         then 'unpaid_charge' end], null));
$$;

do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.dashboard_renter_bookings(text,integer,integer)'::regprocedure);
  fixed := replace(src, '''needsWindows'', b.needs_windows_at is not null)',
                        '''needsWindows'', b.needs_windows_at is not null, ''moneyFlags'', public.dashboard_money_flags(b))');
  if fixed = src then raise exception 'dashboard_renter_bookings: patch not applied'; end if;
  execute fixed;

  -- Earnings: a late fee or damage paid later (balance) counts under its kind.
  src := pg_get_functiondef('public.owner_earnings_bookings(text,integer)'::regprocedure);
  fixed := replace(src, 'o.booking_id = x.id and o.kind = ''late_fee'')',
                        'o.booking_id = x.id and (o.kind = ''late_fee'' or o.source_part = ''balance_late_fee''))');
  fixed := replace(fixed, 'o.booking_id = x.id and o.kind = ''damage'')',
                          'o.booking_id = x.id and (o.kind = ''damage'' or o.source_part = ''balance_damage''))');
  if fixed = src then raise exception 'owner_earnings_bookings: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.dashboard_owner_bookings(integer,integer)'::regprocedure);
  fixed := replace(src, '''needsWindows'', b.needs_windows_at is not null)',
                        '''needsWindows'', b.needs_windows_at is not null, ''moneyFlags'', public.dashboard_money_flags(b))');
  if fixed = src then raise exception 'dashboard_owner_bookings: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public.renter_open_balance_cents(uuid),
  public.booking_charges_to_balance(),
  public.refuse_if_unpaid_balance(uuid),
  public.create_booking_unchecked(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
    public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz),
  public.place_bid_unchecked(uuid, integer),
  public.auction_start_payment_unchecked(uuid, uuid, timestamptz),
  public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
    public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz),
  public.place_bid(uuid, integer),
  public.auction_start_payment(uuid, uuid, timestamptz),
  public.expire_fee_actions(integer),
  public.balance_checkout_start(uuid, uuid),
  public.balance_checkout_opened(uuid, text),
  public.apply_balance_payment(jsonb, text),
  public.offset_available_cents(uuid),
  public.offset_renter_balance(uuid),
  public.my_balances(),
  public.my_unpaid_balance_cents(),
  public.owner_transfers_dispute_guard(),
  public.apply_dispute_event(text, jsonb),
  public.recover_dispute_from_owner(text, integer, text),
  public.notify_user(uuid, text, uuid, text, text, text, text),
  public.owner_transfers_notify(),
  public.owner_deductions_notify(),
  public.ops_alerts_notify(),
  public.claim_ops_alert_emails(),
  public.mark_ops_alert_email(uuid, boolean),
  public.dashboard_money_flags(public.bookings)
from public, anon, authenticated;

grant execute on function public.place_bid(uuid, integer) to anon, authenticated;
grant execute on function
  public.offset_renter_balance(uuid),
  public.my_balances(),
  public.my_unpaid_balance_cents()
to authenticated;
grant execute on function
  public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
    public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz),
  public.auction_start_payment(uuid, uuid, timestamptz),
  public.expire_fee_actions(integer),
  public.balance_checkout_start(uuid, uuid),
  public.balance_checkout_opened(uuid, text),
  public.claim_ops_alert_emails(),
  public.mark_ops_alert_email(uuid, boolean)
to service_role;
