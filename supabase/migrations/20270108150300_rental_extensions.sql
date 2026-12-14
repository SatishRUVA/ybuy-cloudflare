-- Phase 14f: rental extensions (holds, quotes, owner approval, payments, payouts).
-- Consolidated on Dec 12, 2026 from four incremental migrations (rental_changes, rental_reservations,
-- rental_approval, rental_payments) that were never applied to a hosted database.
-- Rules: docs/listing-rules.md "Rental extensions"; decisions: docs/phase-14-decisions.md.
-- Layout: 1) config and tables, 2) new functions (each written once), 3) triggers and grants,
-- 4) guarded patches to functions that existed before Phase 14 (one block per function).

-- 1. Config and tables -------------------------------------------------------------------------

alter table public.platform_config
  add column extension_hold_minutes integer not null default 60
    check (extension_hold_minutes between 1 and 10080);

create table public.booking_extensions (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  original_end_date date not null,
  new_end_date date not null check (new_end_date > original_end_date),
  pickup_slot_start timestamptz,
  delivery_slot_id uuid references public.delivery_slots (id) on delete restrict,
  window_start timestamptz not null,
  window_end timestamptz not null check (window_end > window_start),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'released', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  -- Price, captured under the same lock as the hold.
  rental_cents integer check (rental_cents >= 0),
  service_fee_cents integer check (service_fee_cents >= 0),
  total_cents integer check (total_cents >= 0),
  charge_class text check (charge_class in ('zero', 'waived', 'charge')),
  idempotency_key text unique,
  approval_required boolean,
  approved_at timestamptz,
  -- Card payment (Stripe Checkout) and settlement.
  checkout_session_id text unique,
  checkout_expires_at timestamptz,
  payment_intent_id text,
  charge_id text,
  paid_at timestamptz,
  refund_id uuid references public.payment_refunds (id),
  check ((pickup_slot_start is null) <> (delivery_slot_id is null)),
  constraint booking_extensions_money_complete check (
    (rental_cents is null and service_fee_cents is null and total_cents is null
      and charge_class is null and idempotency_key is null and approval_required is null)
    or (rental_cents is not null and service_fee_cents is not null and total_cents is not null
      and total_cents = rental_cents + service_fee_cents and charge_class is not null
      and idempotency_key is not null and approval_required is not null)
  )
);
create unique index booking_extensions_pending_idx on public.booking_extensions (booking_id) where status = 'pending';
create index booking_extensions_delivery_idx on public.booking_extensions (delivery_slot_id) where status = 'pending';
alter table public.booking_extensions enable row level security;
revoke all on public.booking_extensions from public, anon, authenticated, service_role;
grant select on public.booking_extensions to authenticated;
create policy "booking_extensions: parties read" on public.booking_extensions for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                 and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));

-- Refunds of an extension charge record which extension they belong to; owner_cents is capped at its rental.
alter table public.payment_refunds
  add column extension_id uuid references public.booking_extensions (id),
  add column extension_rental_cents integer,
  add constraint payment_refunds_extension_owner_check check (
    (extension_id is null and extension_rental_cents is null)
    or (extension_id is not null and extension_rental_cents is not null
      and owner_cents between 0 and extension_rental_cents)
  );

alter table public.money_ledger drop constraint money_ledger_kind_check;
alter table public.money_ledger add constraint money_ledger_kind_check check (kind in (
  'charge', 'refund', 'stripe_fee', 'hold_capture', 'fee_charge', 'balance_payment', 'transfer',
  'transfer_reversal', 'owner_deduction', 'waiver_payout', 'dispute_withdrawn', 'dispute_reinstated',
  'extension_rental', 'extension_service_fee', 'extension_waiver'
));
-- One owner transfer per extension: kind 'extension', source_part 'extension:<id>'.
alter table public.owner_transfers drop constraint owner_transfers_kind_check;
alter table public.owner_transfers add constraint owner_transfers_kind_check
  check (kind in ('rental_share', 'late_fee', 'damage', 'waiver', 'balance_paid', 'extension'));
alter table public.owner_transfers drop constraint owner_transfers_source_part_check;
alter table public.owner_transfers add constraint owner_transfers_source_part_check
  check (source_part in ('main', 'hold', 'card', 'balance_late_fee', 'balance_damage')
    or (kind = 'extension' and source_part ~ '^extension:[0-9a-f-]{36}$'));
alter table public.payment_disputes drop constraint payment_disputes_kind_check;
alter table public.payment_disputes add constraint payment_disputes_kind_check
  check (kind in ('checkout', 'hold', 'fee', 'balance', 'extension', 'unknown'));
-- Append to the existing ops alert kinds without restating them.
do $$
declare existing text;
begin
  select pg_get_expr(c.conbin, c.conrelid) into strict existing
    from pg_constraint c
   where c.conrelid = 'public.ops_alerts'::regclass and c.conname = 'ops_alerts_kind_check';
  alter table public.ops_alerts drop constraint ops_alerts_kind_check;
  execute 'alter table public.ops_alerts add constraint ops_alerts_kind_check check ('
    || existing || ' or kind = ''extension_amount_mismatch'')';
end $$;

-- 2. New functions -----------------------------------------------------------------------------

-- Last occupied day including a live pending extension (stock math).
create function public.booking_reserved_last_day(b bookings)
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select greatest(coalesce(b.stock_last_day, b.last_day),
    coalesce((select public.rental_last_day(b.start_date, e.new_end_date)
                from public.booking_extensions e
               where e.booking_id = b.id and e.status = 'pending' and e.expires_at > now()),
             coalesce(b.stock_last_day, b.last_day)));
$function$;

-- Delivery-slot use including live pending extensions.
create function public.delivery_slot_used(p_slot uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select ((select count(*) from public.delivery_slot_reservations r
            join public.bookings b on b.id = r.booking_id
           where r.slot_id = p_slot and r.booking_id is distinct from p_exclude
             and public.booking_holds_stock(b.status, b.expires_at))
        + (select count(*) from public.booking_extensions e
            join public.bookings b on b.id = e.booking_id
           where e.delivery_slot_id = p_slot and e.booking_id is distinct from p_exclude
             and e.status = 'pending' and e.expires_at > now()
             and public.booking_holds_stock(b.status, b.expires_at)))::integer;
$function$;

-- True when a transfer's own source charge has an open dispute.
create function public.owner_transfer_disputed(t owner_transfers)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.payment_disputes d
     where d.booking_id = t.booking_id and d.closed_at is null
       and (d.kind <> 'extension' or (
         t.kind = 'extension' and exists (
           select 1 from public.booking_extensions e
            where t.source_part = 'extension:' || e.id
              and (e.payment_intent_id = d.payment_intent_id or e.charge_id = d.charge_id)
         )
       ))
  );
$function$;

-- Locks the listing and booking and checks renter, state, dates, window, blocks, stock.
create function public.lock_rental_extension(p_booking uuid, p_new_end date)
 RETURNS bookings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  l public.listings;
  cfg public.platform_config;
  available integer;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = p_booking;
  if b.id is null or b.renter_id <> me then perform public.raise_code('booking_not_found'); end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = p_booking for update;
  if b.status not in ('confirmed', 'ready', 'in_progress')
     or public.listing_today(b.listing_id) >= b.end_date then
    perform public.raise_code('not_allowed');
  end if;
  select * into l from public.listings where id = b.listing_id;
  select * into strict cfg from public.platform_config;
  if p_new_end is null or p_new_end <= b.end_date
     or greatest(p_new_end - b.start_date, 1) > cfg.max_rental_days then
    perform public.raise_code('invalid_dates');
  end if;
  if l.opens_on is not null and p_new_end > l.closes_on + 1 then
    perform public.raise_code('outside_window');
  end if;
  if exists (
    select 1 from public.listing_availability a
     where a.listing_id = b.listing_id and a.kind = 'blocked'
       and a.starts_on <= public.rental_last_day(b.start_date, p_new_end)
       and a.ends_on >= b.end_date
  ) then
    perform public.raise_code('dates_unavailable');
  end if;
  select p.quantity - coalesce(max(used.units), 0)::integer into available
    from public.listing_pricing p
    left join lateral (
      select sum(x.units) as units
        from generate_series(b.end_date,
               public.rental_last_day(b.start_date, p_new_end) + l.turnaround_days, interval '1 day') d(day)
        join (
          select ob.start_date, public.booking_reserved_last_day(ob) + l.turnaround_days as last_day,
                 ob.quantity as units
            from public.bookings ob
           where ob.listing_id = b.listing_id and ob.id <> b.id
             and public.booking_holds_stock(ob.status, ob.expires_at)
          union all
          select a.start_date, a.last_day + l.turnaround_days, a.quantity
            from public.auctions a
           where a.listing_id = b.listing_id
             and (a.status = 'open' or (a.status = 'offered' and exists (
               select 1 from public.auction_offers o
                 join public.bookings ob on ob.id = o.booking_id
                where o.auction_id = a.id and o.status = 'pending'
                  and not public.booking_holds_stock(ob.status, ob.expires_at))))
        ) x on x.start_date <= d.day::date and x.last_day >= d.day::date
       group by d.day
    ) used on true
   where p.listing_id = b.listing_id
   group by p.quantity;
  if available is null or available < b.quantity then perform public.raise_code('dates_unavailable'); end if;
  return b;
end $function$;

-- Prices an extension from the booking's snapshot terms (caller holds the lock).
create function public.extension_quote_locked(b bookings, p_new_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  first_end date;
  previous integer;
  rental integer;
  fee integer;
  amounts jsonb;
  mode public.booking_mode;
  cfg public.platform_config;
begin
  select coalesce(min(e.original_end_date), b.end_date), coalesce(sum(e.rental_cents), 0)::integer
    into first_end, previous from public.booking_extensions e
   where e.booking_id = b.id and e.status = 'confirmed';
  select * into strict cfg from public.platform_config;
  select l.booking_mode into strict mode from public.listings l where l.id = b.listing_id;
  rental := public.extension_rental_cents(b, first_end, p_new_end, previous);
  fee := case when rental = 0 then 0
              else greatest(public.apply_bps(rental, cfg.service_fee_bps), cfg.service_fee_min_cents) end;
  amounts := public.extension_charge_amounts(rental, fee);
  return amounts || jsonb_build_object(
    'extraDays', p_new_end - b.end_date,
    'totalCents', rental + fee,
    'chargeClass', case when rental + fee = 0 then 'zero'
                        when (amounts ->> 'waivedCents')::integer > 0 then 'waived' else 'charge' end,
    'approvalRequired', mode = 'request');
end $function$;

-- Renter: quote and return windows for a new end date.
create function public.quote_booking_extension(p_booking uuid, p_new_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  b public.bookings;
  leg public.booking_legs;
  tz text;
  windows jsonb;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  select * into leg from public.booking_legs x where x.booking_id = b.id and x.leg = 'return';
  if leg.id is null or leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  tz := public.listing_tz(b.listing_id);
  if leg.mode = 'self' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'start', g.slot_start, 'end', g.slot_end, 'deliverySlotId', null,
      'full', public.pickup_slot_used(b.listing_id, g.slot_start) >= g.capacity,
      'sameTime', (g.slot_start at time zone tz)::time = (leg.window_start at time zone tz)::time
    ) order by g.slot_start), '[]'::jsonb) into windows
      from public.listing_pickup_grid(b.listing_id, p_new_end) g where g.slot_start > now();
  else
    select coalesce(jsonb_agg(jsonb_build_object(
      'start', (s.slot_date + s.window_start) at time zone tz,
      'end', (s.slot_date + s.window_end) at time zone tz,
      'deliverySlotId', s.id, 'full', public.delivery_slot_used(s.id) >= s.capacity,
      'sameTime', s.window_start = (leg.window_start at time zone tz)::time
    ) order by s.window_start), '[]'::jsonb) into windows
      from public.delivery_slots s where s.listing_id = b.listing_id and s.slot_date = p_new_end
        and (s.slot_date + s.window_start) at time zone tz > now();
  end if;
  return public.extension_quote_locked(b, p_new_end)
    || jsonb_build_object('windows', windows, 'timezone', tz, 'newEndDate', p_new_end);
end $function$;

-- Internal: reserves days and the new return window as a pending hold.
create function public.request_booking_extension(p_booking uuid, p_new_end date, p_pickup_slot timestamp with time zone DEFAULT NULL::timestamp with time zone, p_delivery_slot uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  b public.bookings;
  return_leg public.booking_legs;
  s public.delivery_slots;
  e public.booking_extensions;
  ws timestamptz;
  we timestamptz;
  expiry timestamptz;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  update public.booking_extensions set status = 'expired', resolved_at = now()
   where booking_id = b.id and status = 'pending' and expires_at <= now();
  select * into e from public.booking_extensions where booking_id = b.id and status = 'pending';
  if e.id is not null then
    if e.new_end_date = p_new_end and e.pickup_slot_start is not distinct from p_pickup_slot
       and e.delivery_slot_id is not distinct from p_delivery_slot then
      return jsonb_build_object('id', e.id, 'expiresAt', e.expires_at);
    end if;
    perform public.raise_code('extension_pending');
  end if;
  select * into return_leg from public.booking_legs where booking_id = b.id and leg = 'return' for update;
  if return_leg.id is null or return_leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  if return_leg.mode = 'self' then
    if p_delivery_slot is not null then perform public.raise_code('invalid_request'); end if;
    we := public.pickup_slot_check(b.listing_id, p_pickup_slot, p_new_end);
    ws := p_pickup_slot;
  else
    if p_pickup_slot is not null or p_delivery_slot is null then perform public.raise_code('invalid_request'); end if;
    select * into s from public.delivery_slots where id = p_delivery_slot for update;
    if s.id is null or s.listing_id <> b.listing_id or s.slot_date <> p_new_end then
      perform public.raise_code('slot_invalid');
    end if;
    ws := (s.slot_date + s.window_start) at time zone public.listing_tz(b.listing_id);
    we := (s.slot_date + s.window_end) at time zone public.listing_tz(b.listing_id);
    if ws <= now() then perform public.raise_code('slot_invalid'); end if;
    if public.delivery_slot_used(s.id) >= s.capacity then perform public.raise_code('slot_full'); end if;
  end if;
  select least(now() + make_interval(mins => c.extension_hold_minutes), ws,
               b.end_date::timestamp at time zone public.listing_tz(b.listing_id))
    into strict expiry from public.platform_config c;
  insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, delivery_slot_id, window_start, window_end, expires_at)
  values (b.id, b.end_date, p_new_end, p_pickup_slot, p_delivery_slot, ws, we, expiry)
  returning * into e;
  return jsonb_build_object('id', e.id, 'expiresAt', e.expires_at);
end $function$;

-- Renter: request an extension at the quoted total; $0/waived instant ones confirm.
create function public.submit_booking_extension(p_booking uuid, p_new_end date, p_pickup_slot timestamp with time zone, p_delivery_slot uuid, p_expected_total integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  b public.bookings;
  e public.booking_extensions;
  quote jsonb;
  reservation jsonb;
  expiry timestamptz;
  cfg public.platform_config;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  quote := public.extension_quote_locked(b, p_new_end);
  if p_expected_total is null or p_expected_total <> (quote ->> 'totalCents')::integer then
    perform public.raise_code('price_changed');
  end if;
  if quote ->> 'chargeClass' = 'charge' then perform public.raise_code('extension_payment_unavailable'); end if;
  reservation := public.request_booking_extension(p_booking, p_new_end, p_pickup_slot, p_delivery_slot);
  select * into e from public.booking_extensions where id = (reservation ->> 'id')::uuid for update;
  if e.charge_class is not null then
    if e.total_cents <> p_expected_total then perform public.raise_code('price_changed'); end if;
    return jsonb_build_object('id', e.id, 'status', e.status, 'expiresAt', e.expires_at);
  end if;
  select * into strict cfg from public.platform_config;
  expiry := case when (quote ->> 'approvalRequired')::boolean
    then least(now() + make_interval(hours => cfg.booking_request_hours), e.window_start,
               b.end_date::timestamp at time zone public.listing_tz(b.listing_id))
    else e.expires_at end;
  update public.booking_extensions set rental_cents = (quote ->> 'rentalCents')::integer,
    service_fee_cents = (quote ->> 'serviceFeeCents')::integer,
    total_cents = (quote ->> 'totalCents')::integer, charge_class = quote ->> 'chargeClass',
    idempotency_key = 'extension:' || e.id, approval_required = (quote ->> 'approvalRequired')::boolean,
    expires_at = expiry where id = e.id returning * into e;
  if e.approval_required then
    insert into public.notifications (user_id, type, booking_id, payload)
    values (b.owner_id, 'booking_update', b.id,
      jsonb_build_object('event', 'extension_requested', 'extensionId', e.id, 'endDate', e.new_end_date,
        'title', 'Extension requested', 'body', 'Open the booking to approve or decline.',
        'role', 'owner', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
    return jsonb_build_object('id', e.id, 'status', 'pending', 'expiresAt', e.expires_at);
  end if;
  return public.confirm_booking_extension(e.id);
end $function$;

-- Service only: moves the end date and return window once approval/payment allow it.
create function public.confirm_booking_extension(p_extension uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  e public.booking_extensions;
  b public.bookings;
  return_leg public.booking_legs;
begin
  select * into e from public.booking_extensions where id = p_extension;
  if e.id is null then perform public.raise_code('extension_not_found'); end if;
  select * into b from public.bookings where id = e.booking_id;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = e.booking_id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status = 'confirmed' then return jsonb_build_object('id', e.id, 'status', e.status); end if;
  if e.status <> 'pending' or e.expires_at <= now() or b.end_date <> e.original_end_date
     or public.listing_today(b.listing_id) >= b.end_date
     or b.status not in ('confirmed', 'ready', 'in_progress') then
    perform public.raise_code('extension_closed');
  end if;
  if e.charge_class is null or (e.charge_class = 'charge' and e.paid_at is null) then perform public.raise_code('extension_payment_required'); end if;
  if e.approval_required and e.approved_at is null then perform public.raise_code('extension_approval_required'); end if;
  select * into return_leg from public.booking_legs where booking_id = b.id and leg = 'return' for update;
  if return_leg.id is null or return_leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  if e.pickup_slot_start is not null then
    update public.pickup_slot_reservations set slot_start = e.pickup_slot_start
     where booking_id = b.id and leg = 'return';
    if not found then
      insert into public.pickup_slot_reservations (booking_id, listing_id, slot_start, leg)
      values (b.id, b.listing_id, e.pickup_slot_start, 'return');
    end if;
  else
    perform 1 from public.delivery_slots where id = e.delivery_slot_id for update;
    update public.delivery_slot_reservations set slot_id = e.delivery_slot_id
     where booking_id = b.id and leg = 'return_pickup';
    if not found then perform public.raise_code('slot_invalid'); end if;
  end if;
  update public.booking_extensions set status = 'confirmed', resolved_at = now() where id = e.id;
  if e.charge_class = 'charge' then
    perform public.ledger_write(b.id, b.renter_id, 'extension_rental', 'renter', e.rental_cents, 'extension_rental:' || e.id, 'webhook', e.charge_id);
    perform public.ledger_write(b.id, b.renter_id, 'extension_service_fee', 'renter', e.service_fee_cents, 'extension_service_fee:' || e.id, 'webhook', e.charge_id);
  elsif e.charge_class = 'waived' then
    perform public.ledger_write(b.id, b.renter_id, 'extension_rental', 'renter', e.rental_cents, 'extension_rental:' || e.id, 'system');
    perform public.ledger_write(b.id, b.renter_id, 'extension_service_fee', 'renter', e.service_fee_cents, 'extension_service_fee:' || e.id, 'system');
    perform public.ledger_write(b.id, null, 'extension_waiver', 'platform', -e.total_cents, 'extension_waiver:' || e.id, 'system');
  end if;
  update public.bookings set end_date = e.new_end_date, stock_last_day = null where id = b.id;
  update public.booking_legs set window_start = e.window_start, window_end = e.window_end, updated_at = now()
   where id = return_leg.id;
  update public.handoff_pins set voided_at = now()
   where leg_id = return_leg.id and used_at is null and voided_at is null;
  update public.reschedule_proposals set status = 'expired', responded_at = now()
   where leg_id = return_leg.id and status = 'pending';
  return jsonb_build_object('id', e.id, 'status', 'confirmed');
end $function$;

-- Renter, owner or service: ends a pending hold and keeps the original dates.
create function public.release_booking_extension(p_extension uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  e public.booking_extensions;
  b public.bookings;
  me uuid := (select auth.uid());
begin
  select * into e from public.booking_extensions where id = p_extension;
  if e.id is null then perform public.raise_code('extension_not_found'); end if;
  select * into b from public.bookings where id = e.booking_id;
  if not public.is_privileged_caller() and (me is null or me not in (b.renter_id, b.owner_id)) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status = 'pending' and e.checkout_expires_at > now() and e.paid_at is null then
    perform public.raise_code('extension_payment_in_progress');
  end if;
  if e.status = 'pending' then
    update public.booking_extensions set status = case when e.expires_at <= now() then 'expired' else 'released' end,
      resolved_at = now() where id = e.id returning * into e;
  end if;
  return jsonb_build_object('id', e.id, 'status', e.status);
end $function$;

-- Owner: approve or decline a request-mode extension.
create function public.respond_booking_extension(p_booking uuid, p_extension uuid, p_approve boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  e public.booking_extensions;
  b public.bookings;
  result jsonb;
begin
  select * into e from public.booking_extensions where id = p_extension;
  select * into b from public.bookings where id = e.booking_id;
  if b.id is null or b.id <> p_booking or b.owner_id is distinct from (select auth.uid()) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status <> 'pending' or e.expires_at <= now() or not coalesce(e.approval_required, false) then
    perform public.raise_code('extension_closed');
  end if;
  if p_approve is null then perform public.raise_code('invalid_request'); end if;
  if not p_approve then
    result := public.release_booking_extension(e.id);
  else
    update public.booking_extensions set approved_at = now() where id = e.id;
    if e.charge_class = 'charge' then
      result := jsonb_build_object('id', e.id, 'status', 'pending', 'expiresAt', e.expires_at);
    else
      result := public.confirm_booking_extension(e.id);
    end if;
  end if;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (b.renter_id, 'booking_update', b.id,
    jsonb_build_object('event', case when p_approve then 'extension_approved' else 'extension_declined' end,
      'extensionId', e.id, 'endDate', e.new_end_date,
      'title', case when p_approve then 'Extension approved' else 'Extension declined' end,
      'body', case when p_approve then case when e.charge_class = 'charge' then 'Approved. Pay by ' || e.expires_at::text || ' to confirm.' else 'Your return date has changed.' end else 'Your original return date stays the same.' end,
      'role', 'renter', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
  return result;
end $function$;

-- Parties: the booking's live pending extension, if any (with approval and any open Checkout).
create function public.pending_booking_extension(p_booking uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b public.bookings; e public.booking_extensions;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null or (select auth.uid()) is null
     or (select auth.uid()) not in (b.renter_id, b.owner_id) then
    perform public.raise_code('booking_not_found');
  end if;
  select * into e from public.booking_extensions where booking_id = b.id
    and status = 'pending' and expires_at > now() and charge_class is not null;
  if e.id is null then return null; end if;
  return jsonb_build_object('id', e.id, 'newEndDate', e.new_end_date, 'expiresAt', e.expires_at,
    'totalCents', e.total_cents, 'chargeClass', e.charge_class, 'approvalRequired', e.approval_required,
    'approved', e.approved_at is not null,
    -- An unpaid Checkout that is still open, so the renter can return to it instead of starting another.
    'checkoutSessionId', case when (select auth.uid()) = b.renter_id and e.paid_at is null
      and e.checkout_expires_at > now() then e.checkout_session_id end,
    'checkoutExpiresAt', case when e.paid_at is null and e.checkout_expires_at > now() then e.checkout_expires_at end);
end $function$;

-- Renter: records the Stripe Checkout session for a paid extension.
create function public.begin_extension_checkout(p_extension uuid, p_session_id text, p_session_expires_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  e public.booking_extensions;
  b public.bookings;
  cfg public.platform_config;
begin
  select * into e from public.booking_extensions where id = p_extension;
  select * into b from public.bookings where id = e.booking_id;
  if b.id is null or b.renter_id is distinct from (select auth.uid()) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status <> 'pending' or e.expires_at <= now() or e.charge_class <> 'charge'
     or e.paid_at is not null then
    perform public.raise_code('extension_closed');
  end if;
  if e.approval_required and e.approved_at is null then
    perform public.raise_code('extension_approval_required');
  end if;
  if e.checkout_expires_at > now() then
    if e.checkout_session_id = p_session_id and e.checkout_expires_at = p_session_expires_at then
      return jsonb_build_object('id', e.id, 'expiresAt', e.checkout_expires_at);
    end if;
    perform public.raise_code('extension_payment_in_progress');
  end if;
  select * into strict cfg from public.platform_config;
  if e.expires_at < now() + make_interval(mins => greatest(30, cfg.checkout_session_minutes) + 5)
     or p_session_expires_at is null
     or p_session_expires_at < now() + interval '30 minutes'
     or p_session_expires_at > e.expires_at - interval '5 minutes' then
    perform public.raise_code('extension_hold_too_short');
  end if;
  if nullif(p_session_id, '') is null then perform public.raise_code('invalid_request'); end if;
  update public.booking_extensions set checkout_session_id = p_session_id,
    checkout_expires_at = p_session_expires_at where id = e.id;
  return jsonb_build_object('id', e.id, 'expiresAt', p_session_expires_at);
end $function$;

-- Webhook: confirms a paid extension or queues a full refund when it can't be confirmed.
create function public.apply_extension_payment(o jsonb, p_actor text DEFAULT 'webhook'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ref uuid;
  e public.booking_extensions;
  b public.bookings;
  r public.payment_refunds;
  amount integer;
  pi text := nullif(o ->> 'payment_intent', '');
  ch text := nullif(o ->> 'charge_id', '');
  mismatch boolean;
  confirmed boolean := false;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if o ->> 'payment_status' is distinct from 'paid'
     or coalesce(o -> 'metadata' ->> 'extension_id', '') !~*
       '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  ref := (o -> 'metadata' ->> 'extension_id')::uuid;
  select * into e from public.booking_extensions where id = ref;
  if e.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  select * into b from public.bookings where id = e.booking_id;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = ref for update;
  if e.refund_id is not null then
    select * into strict r from public.payment_refunds where id = e.refund_id;
    return jsonb_build_object('outcome', 'refund_required', 'bookingId', b.id,
      'refundId', r.id, 'paymentIntentId', r.payment_intent_id,
      'amountCents', r.amount_cents, 'refundStripeKey', r.stripe_key);
  end if;
  if e.paid_at is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id); end if;
  amount := (o ->> 'amount_total')::integer;
  if pi is null or amount is null or amount <= 0 then
    raise exception 'invalid extension payment event' using errcode = '22023';
  end if;
  mismatch := amount <> e.total_cents or e.charge_class is distinct from 'charge';
  if mismatch then
    perform public.ops_alert('extension_amount_mismatch', e.id::text, b.id,
      jsonb_build_object('extensionId', e.id, 'expectedCents', e.total_cents, 'amountCents', amount));
  else
    begin
      update public.booking_extensions set payment_intent_id = pi, charge_id = ch, paid_at = now()
       where id = e.id;
      perform public.confirm_booking_extension(e.id);
      confirmed := true;
    exception when raise_exception then
      null;
    end;
    if confirmed then
      if o ->> 'fee_cents' is not null then
        perform public.record_extra_charge_fee(pi, ch, (o ->> 'fee_cents')::integer, p_actor);
      end if;
      return jsonb_build_object('outcome', 'confirmed', 'bookingId', b.id);
    end if;
  end if;
  perform public.ledger_write(b.id, b.renter_id, 'charge', 'renter', amount,
    'extension_failed_charge:' || e.id, p_actor, ch, jsonb_build_object('extensionId', e.id));
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason, idempotency_key, extension_id, owner_cents)
  values (pi, b.id, amount, 'extension_unconfirmed', 'extension_refund:' || e.id, e.id, e.rental_cents)
  on conflict (idempotency_key) do update set idempotency_key = excluded.idempotency_key
  returning * into r;
  update public.booking_extensions set payment_intent_id = pi, charge_id = ch, refund_id = r.id,
    status = case when status = 'pending' then case when expires_at <= now() then 'expired' else 'released' end else status end,
    resolved_at = coalesce(resolved_at, now()) where id = e.id;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (b.renter_id, 'booking_update', b.id,
    jsonb_build_object('event', 'extension_refunded', 'extensionId', e.id,
      'title', 'Extension not confirmed', 'body', 'Your extension couldn''t be confirmed, so we refunded you.',
      'role', 'renter', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
  return jsonb_build_object('outcome', 'refund_required', 'bookingId', b.id, 'refundId', r.id,
    'paymentIntentId', pi, 'amountCents', amount, 'refundStripeKey', r.stripe_key);
end $function$;

-- One owner transfer per confirmed extension, scheduled with the rental share.
create function public.payout_schedule_extensions(b bookings)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cfg public.platform_config;
  eligible timestamptz;
begin
  select * into strict cfg from public.platform_config;
  eligible := case when b.status = 'cancelled' then coalesce(b.cancelled_at, now())
                   else coalesce(b.review_ends_at, b.completed_at, now()) end
              + make_interval(hours => cfg.payout_delay_hours);
  insert into public.owner_transfers
    (booking_id, owner_id, kind, source_part, source_charge_id, gross_cents, amount_cents,
     status, eligible_at, awaiting_fee)
  select b.id, b.owner_id, 'extension', 'extension:' || e.id, e.charge_id, e.rental_cents, e.rental_cents,
    case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, eligible, false
    from public.booking_extensions e
   where e.booking_id = b.id and e.status = 'confirmed' and e.rental_cents > 0
  on conflict (booking_id, kind, source_part) do nothing;
end $function$;

-- Trigger: links extension refunds to their extension and caps the owner share.
create function public.extension_refund_terms()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.booking_extensions;
begin
  if new.extension_id is null then
    select * into e from public.booking_extensions
     where payment_intent_id = new.payment_intent_id and charge_class = 'charge';
    if e.id is not null then new.extension_id := e.id; end if;
  end if;
  if new.extension_id is not null then
    select * into strict e from public.booking_extensions where id = new.extension_id;
    if e.booking_id <> new.booking_id
       or (e.payment_intent_id is not null and e.payment_intent_id <> new.payment_intent_id) then
      raise exception 'extension refund does not match payment';
    end if;
    new.extension_rental_cents := e.rental_cents;
  else
    new.extension_rental_cents := null;
  end if;
  return new;
end $function$;

-- Trigger: a paid extension's transfer stays accruing until its charge id is known.
create function public.extension_transfer_charge_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.kind = 'extension' and new.status = 'scheduled' and new.source_charge_id is null
     and exists (select 1 from public.booking_extensions e
       where new.source_part = 'extension:' || e.id and e.charge_class = 'charge') then
    new.status := 'accruing';
  end if;
  return new;
end $function$;

-- 3. Triggers and grants -----------------------------------------------------------------------

create trigger payment_refunds_extension_terms before insert or update on public.payment_refunds
  for each row execute function public.extension_refund_terms();
create trigger owner_transfers_extension_charge_guard
  before insert or update of status, source_charge_id on public.owner_transfers
  for each row execute function public.extension_transfer_charge_guard();

revoke all on function public.booking_reserved_last_day(bookings) from public, anon, authenticated, service_role;
revoke all on function public.delivery_slot_used(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function public.owner_transfer_disputed(owner_transfers) from public, anon, authenticated, service_role;
revoke all on function public.lock_rental_extension(uuid,date) from public, anon, authenticated, service_role;
revoke all on function public.extension_quote_locked(bookings,date) from public, anon, authenticated, service_role;
revoke all on function public.quote_booking_extension(uuid,date) from public, anon, authenticated, service_role;
grant execute on function public.quote_booking_extension(uuid,date) to authenticated;
revoke all on function public.request_booking_extension(uuid,date,timestamp with time zone,uuid) from public, anon, authenticated, service_role;
revoke all on function public.submit_booking_extension(uuid,date,timestamp with time zone,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.submit_booking_extension(uuid,date,timestamp with time zone,uuid,integer) to authenticated;
revoke all on function public.confirm_booking_extension(uuid) from public, anon, authenticated, service_role;
grant execute on function public.confirm_booking_extension(uuid) to service_role;
revoke all on function public.release_booking_extension(uuid) from public, anon, authenticated, service_role;
grant execute on function public.release_booking_extension(uuid) to authenticated;
grant execute on function public.release_booking_extension(uuid) to service_role;
revoke all on function public.respond_booking_extension(uuid,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.respond_booking_extension(uuid,uuid,boolean) to authenticated;
revoke all on function public.pending_booking_extension(uuid) from public, anon, authenticated, service_role;
grant execute on function public.pending_booking_extension(uuid) to authenticated;
revoke all on function public.begin_extension_checkout(uuid,text,timestamp with time zone) from public, anon, authenticated, service_role;
grant execute on function public.begin_extension_checkout(uuid,text,timestamp with time zone) to authenticated;
revoke all on function public.apply_extension_payment(jsonb,text) from public, anon, authenticated, service_role;
grant execute on function public.apply_extension_payment(jsonb,text) to service_role;
revoke all on function public.payout_schedule_extensions(bookings) from public, anon, authenticated, service_role;
revoke all on function public.extension_refund_terms() from public, anon, authenticated, service_role;
revoke all on function public.extension_transfer_charge_guard() from public, anon, authenticated, service_role;

-- 4. Changes to functions that existed before Phase 14 -------------------------------------------
-- Each block patches the live definition in place and fails loudly if its anchor text is missing,
-- so an unexpected earlier change is caught instead of overwritten.

-- apply_dispute_event: Disputes on an extension charge are matched to it and pause only that extension's transfer.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.apply_dispute_event(text,jsonb)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$        if bid is not null then src := 'balance'; end if;
$p$ in fixed) = 0 then raise exception 'apply_dispute_event: patch anchor missing'; end if;
  fixed := replace(fixed, $p$        if bid is not null then src := 'balance'; end if;
$p$, $p$        if bid is not null then src := 'balance';
        else
          select e.booking_id into bid from public.booking_extensions e
           where e.paid_at is not null and (e.payment_intent_id = pi or e.charge_id = ch) limit 1;
          if bid is not null then src := 'extension'; end if;
        end if;
$p$);
  if position($p$    if d.booking_id is not null and not exists (select 1 from public.payment_disputes x
                                                 where x.booking_id = d.booking_id and x.closed_at is null) then
$p$ in fixed) = 0 then raise exception 'apply_dispute_event: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    if d.booking_id is not null and not exists (select 1 from public.payment_disputes x
                                                 where x.booking_id = d.booking_id and x.closed_at is null) then
$p$, $p$    if d.booking_id is not null then
$p$);
  if position($p$       where o2.booking_id = d.booking_id and o2.status = 'paused' and o2.paused_reason = 'dispute';
$p$ in fixed) = 0 then raise exception 'apply_dispute_event: patch anchor missing'; end if;
  fixed := replace(fixed, $p$       where o2.booking_id = d.booking_id and o2.status = 'paused' and o2.paused_reason = 'dispute';
$p$, $p$       where o2.booking_id = d.booking_id and o2.status = 'paused' and o2.paused_reason = 'dispute' and not public.owner_transfer_disputed(o2);
$p$);
  if position($p$     where o2.booking_id = d.booking_id and o2.status in ('accruing', 'scheduled', 'failed');
$p$ in fixed) = 0 then raise exception 'apply_dispute_event: patch anchor missing'; end if;
  fixed := replace(fixed, $p$     where o2.booking_id = d.booking_id and o2.status in ('accruing', 'scheduled', 'failed');
$p$, $p$     where o2.booking_id = d.booking_id and o2.status in ('accruing', 'scheduled', 'failed') and public.owner_transfer_disputed(o2);
$p$);
  execute fixed;
end $$;

-- apply_stripe_money_event: payment_intent.succeeded for an extension backfills its charge id and Stripe fee.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.apply_stripe_money_event(text,text,timestamp with time zone,jsonb)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'payment_intent.succeeded' then
$p$ in fixed) = 0 then raise exception 'apply_stripe_money_event: patch anchor missing'; end if;
  fixed := replace(fixed, $p$                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'payment_intent.succeeded' then
$p$, $p$                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'payment_intent.succeeded' and p_object -> 'metadata' ->> 'kind' = 'extension' then
    result := public.record_extra_charge_fee(p_object ->> 'id', p_object ->> 'latest_charge', null, 'webhook');
  elsif p_type = 'payment_intent.succeeded' then
$p$);
  execute fixed;
end $$;

-- booking_money_check: Reconciliation counts extension charges, refunds and owner shares.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.booking_money_check(uuid)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$    from public.payment_refunds r where r.booking_id = target and r.status = 'created';
$p$ in fixed) = 0 then raise exception 'booking_money_check: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    from public.payment_refunds r where r.booking_id = target and r.status = 'created';
$p$, $p$    from public.payment_refunds r where r.booking_id = target and r.status = 'created' and r.payment_intent_id = pay.payment_intent_id;
$p$);
  if position($p$    retained := retained + collected - extra + disputed;
  end if;
$p$ in fixed) = 0 then raise exception 'booking_money_check: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    retained := retained + collected - extra + disputed;
  end if;
$p$, $p$    retained := retained + collected - extra + disputed;
    retained := retained + coalesce((select sum(case when e.refund_id is not null then r.amount_cents else e.total_cents end)
      from public.booking_extensions e left join public.payment_refunds r on r.id = e.refund_id
      where e.booking_id = target and (e.paid_at is not null or e.refund_id is not null)), 0);
    if pay.status = 'paid' then
      pending := pending + coalesce((select sum(e.rental_cents) from public.booking_extensions e
        where e.booking_id = target and e.status = 'confirmed' and not exists
          (select 1 from public.owner_transfers o where o.booking_id = target and o.kind = 'extension' and o.source_part = 'extension:' || e.id)), 0);
      retained := retained - coalesce((select sum(e.rental_cents) from public.booking_extensions e
        where e.booking_id = target and e.status = 'confirmed' and not exists
          (select 1 from public.owner_transfers o where o.booking_id = target and o.kind = 'extension' and o.source_part = 'extension:' || e.id)), 0);
    end if;
  end if;
$p$);
  execute fixed;
end $$;

-- booking_owner_net_cents: The rental share is reduced only by refunds of the booking's own payment.
create or replace function public.booking_owner_net_cents(b bookings)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select greatest(0, p.owner_share_cents - coalesce((select sum(r.owner_cents)
    from public.payment_refunds r where r.booking_id = b.id
      and r.payment_intent_id = p.payment_intent_id), 0))::integer
    from public.booking_payments p where p.booking_id = b.id;
$function$;

-- bookings_before_write: A booking's end date may change only to match a confirmed extension.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.bookings_before_write()'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$  if (new.renter_id, new.listing_id, new.owner_id, new.start_date, new.end_date, new.quantity,
$p$ in fixed) = 0 then raise exception 'bookings_before_write: patch anchor missing'; end if;
  fixed := replace(fixed, $p$  if (new.renter_id, new.listing_id, new.owner_id, new.start_date, new.end_date, new.quantity,
$p$, $p$  if (new.renter_id, new.listing_id, new.owner_id, new.start_date, new.quantity,
$p$);
  if position($p$     (old.renter_id, old.listing_id, old.owner_id, old.start_date, old.end_date, old.quantity,
$p$ in fixed) = 0 then raise exception 'bookings_before_write: patch anchor missing'; end if;
  fixed := replace(fixed, $p$     (old.renter_id, old.listing_id, old.owner_id, old.start_date, old.end_date, old.quantity,
$p$, $p$     (old.renter_id, old.listing_id, old.owner_id, old.start_date, old.quantity,
$p$);
  if position($p$    raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and not (
$p$ in fixed) = 0 then raise exception 'bookings_before_write: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and not (
$p$, $p$    raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
  end if;

  if new.end_date is distinct from old.end_date and not exists (
    select 1 from public.booking_extensions e where e.booking_id = old.id
      and e.status = 'confirmed' and e.original_end_date = old.end_date and e.new_end_date = new.end_date
  ) then raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation'; end if;

  if new.status is distinct from old.status and not (
$p$);
  execute fixed;
end $$;

-- claim_due_transfers: Extension transfers are sized from their extension (rental minus its refunds) and cancelled with the booking.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.claim_due_transfers(integer)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$  pay public.booking_payments;
  gross integer;
$p$ in fixed) = 0 then raise exception 'claim_due_transfers: patch anchor missing'; end if;
  fixed := replace(fixed, $p$  pay public.booking_payments;
  gross integer;
$p$, $p$  pay public.booking_payments;
  ext public.booking_extensions;
  extension_gross integer;
  restore_cents integer;
  gross integer;
$p$);
  if position($p$    select * into pay from public.booking_payments p where p.booking_id = t.booking_id;
    if t.kind = 'rental_share' then
$p$ in fixed) = 0 then raise exception 'claim_due_transfers: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    select * into pay from public.booking_payments p where p.booking_id = t.booking_id;
    if t.kind = 'rental_share' then
$p$, $p$    select * into pay from public.booking_payments p where p.booking_id = t.booking_id;
    if t.kind = 'extension' then
      select * into b from public.bookings x where x.id = t.booking_id;
      select * into ext from public.booking_extensions e
       where e.booking_id = t.booking_id and t.source_part = 'extension:' || e.id;
      extension_gross := case when pay.status is distinct from 'paid' or b.status = 'cancelled'
          or ext.id is null or ext.status <> 'confirmed'
          or exists (select 1 from public.owner_transfers r where r.booking_id = t.booking_id
            and r.kind = 'rental_share' and r.status = 'cancelled') then 0
        else greatest(0, ext.rental_cents - coalesce((select sum(r.owner_cents)
          from public.payment_refunds r where r.extension_id = ext.id), 0)) end;
      if t.stripe_fee_cents <> 0 then raise exception 'extension transfer has owner Stripe fee'; end if;
      restore_cents := greatest(0, t.deducted_cents - extension_gross);
      for d in select a.deduction_id, a.amount_cents from public.owner_deduction_applications a
        join public.owner_deductions od on od.id = a.deduction_id
        where a.owner_transfer_id = t.id order by od.created_at desc, od.id desc for update of a, od loop
        exit when restore_cents <= 0;
        take := least(restore_cents, d.amount_cents);
        update public.owner_deductions set remaining_cents = remaining_cents + take,
          status = case when status = 'waived' then 'waived' else 'open' end, updated_at = now()
         where id = d.deduction_id;
        if take = d.amount_cents then
          delete from public.owner_deduction_applications where deduction_id = d.deduction_id and owner_transfer_id = t.id;
        else
          update public.owner_deduction_applications set amount_cents = amount_cents - take
           where deduction_id = d.deduction_id and owner_transfer_id = t.id;
        end if;
        update public.owner_transfers set deducted_cents = deducted_cents - take, amount_cents = amount_cents + take
         where id = t.id returning * into t;
        restore_cents := restore_cents - take;
      end loop;
      if restore_cents > 0 then raise exception 'extension deduction applications inconsistent'; end if;
      if extension_gross <= 0 then
        update public.owner_transfers set status = 'cancelled', next_attempt_at = null where id = t.id;
        continue;
      end if;
      if ext.charge_class = 'charge' and t.source_charge_id is null then continue; end if;
      update public.owner_transfers set gross_cents = extension_gross,
        amount_cents = extension_gross - deducted_cents where id = t.id returning * into t;
    end if;
    if t.kind = 'rental_share' then
$p$);
  execute fixed;
end $$;

-- create_booking_unchecked: Delivery capacity counts pending extensions.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.create_booking_unchecked(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,delivery_type,text,text,text,uuid,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$    if (select count(*) from public.delivery_slot_reservations r
          join public.bookings b on b.id = r.booking_id
         where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
$p$ in fixed) = 0 then raise exception 'create_booking_unchecked: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    if (select count(*) from public.delivery_slot_reservations r
          join public.bookings b on b.id = r.booking_id
         where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
$p$, $p$    if public.delivery_slot_used(s.id)
$p$);
  execute fixed;
end $$;

-- get_delivery_slots: Delivery capacity counts pending extensions.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.get_delivery_slots(uuid,date,date)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$           'full', (select count(*) from public.delivery_slot_reservations r
                      join public.bookings b on b.id = r.booking_id
                     where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
$p$ in fixed) = 0 then raise exception 'get_delivery_slots: patch anchor missing'; end if;
  fixed := replace(fixed, $p$           'full', (select count(*) from public.delivery_slot_reservations r
                      join public.bookings b on b.id = r.booking_id
                     where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
$p$, $p$           'full', public.delivery_slot_used(s.id)
$p$);
  execute fixed;
end $$;

-- listing_unavailable_days: Stock counts pending extension days.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.listing_unavailable_days(uuid,integer,date,date)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$                 coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
$p$ in fixed) = 0 then raise exception 'listing_unavailable_days: patch anchor missing'; end if;
  fixed := replace(fixed, $p$                 coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
$p$, $p$                 public.booking_reserved_last_day(b) + l.turnaround_days as last_day, b.quantity as units
$p$);
  execute fixed;
end $$;

-- listing_units_available: Stock counts pending extension days.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.listing_units_available(uuid,date,date)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$        select b.start_date, coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
$p$ in fixed) = 0 then raise exception 'listing_units_available: patch anchor missing'; end if;
  fixed := replace(fixed, $p$        select b.start_date, coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
$p$, $p$        select b.start_date, public.booking_reserved_last_day(b) + l.turnaround_days as last_day, b.quantity as units
$p$);
  execute fixed;
end $$;

-- owner_transfers_dispute_guard: Only a dispute on a transfer's own source charge pauses it.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.owner_transfers_dispute_guard()'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$     and exists (select 1 from public.payment_disputes d where d.booking_id = new.booking_id and d.closed_at is null) then
$p$ in fixed) = 0 then raise exception 'owner_transfers_dispute_guard: patch anchor missing'; end if;
  fixed := replace(fixed, $p$     and exists (select 1 from public.payment_disputes d where d.booking_id = new.booking_id and d.closed_at is null) then
$p$, $p$     and public.owner_transfer_disputed(new) then
$p$);
  execute fixed;
end $$;

-- payout_reconcile_candidates: Lists paid extensions whose charge id is still missing.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.payout_reconcile_candidates(integer)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$             order by p.paid_at nulls last limit p_limit) p), '[]'::jsonb),
    'moneyCheckFailures', failures);
$p$ in fixed) = 0 then raise exception 'payout_reconcile_candidates: patch anchor missing'; end if;
  fixed := replace(fixed, $p$             order by p.paid_at nulls last limit p_limit) p), '[]'::jsonb),
    'moneyCheckFailures', failures);
$p$, $p$             order by p.paid_at nulls last limit p_limit) p), '[]'::jsonb),
    'extensionsMissingCharge', coalesce((select jsonb_agg(jsonb_build_object('extensionId', e.id, 'bookingId', e.booking_id, 'paymentIntentId', e.payment_intent_id)) from (select * from public.booking_extensions where status = 'confirmed' and paid_at is not null and payment_intent_id is not null and charge_id is null order by paid_at limit p_limit) e), '[]'::jsonb),
    'moneyCheckFailures', failures);
$p$);
  execute fixed;
end $$;

-- payout_schedule_booking: Schedules extension transfers in the same run as the rental share.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.payout_schedule_booking(bookings)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$  end if;
  gross := public.booking_owner_net_cents(b);
$p$ in fixed) = 0 then raise exception 'payout_schedule_booking: patch anchor missing'; end if;
  fixed := replace(fixed, $p$  end if;
  gross := public.booking_owner_net_cents(b);
$p$, $p$  end if;
  perform public.payout_schedule_extensions(b);
  gross := public.booking_owner_net_cents(b);
$p$);
  execute fixed;
end $$;

-- pickup_slot_used: Pickup capacity counts pending extensions.
create or replace function public.pickup_slot_used(target uuid, p_start timestamp with time zone, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select ((select count(*) from public.pickup_slot_reservations r
            join public.bookings b on b.id = r.booking_id
           where r.listing_id = target and r.slot_start = p_start
             and public.booking_holds_stock(b.status, b.expires_at)
             and r.booking_id is distinct from p_exclude)
        + (select count(*) from public.booking_extensions e
            join public.bookings b on b.id = e.booking_id
           where b.listing_id = target and e.pickup_slot_start = p_start
             and e.status = 'pending' and e.expires_at > now()
             and public.booking_holds_stock(b.status, b.expires_at)
             and b.id is distinct from p_exclude))::integer;
$function$;

-- record_extra_charge_fee: Backfills a paid extension's charge id and makes its transfer payable.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.record_extra_charge_fee(text,text,integer,text)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$  bal public.renter_balances;
  bid uuid;
$p$ in fixed) = 0 then raise exception 'record_extra_charge_fee: patch anchor missing'; end if;
  fixed := replace(fixed, $p$  bal public.renter_balances;
  bid uuid;
$p$, $p$  bal public.renter_balances;
  ext public.booking_extensions;
  bid uuid;
$p$);
  if position($p$begin
  if p_fee is null then return jsonb_build_object('outcome', 'ignored'); end if;
$p$ in fixed) = 0 then raise exception 'record_extra_charge_fee: patch anchor missing'; end if;
  fixed := replace(fixed, $p$begin
  if p_fee is null then return jsonb_build_object('outcome', 'ignored'); end if;
$p$, $p$begin
  select * into ext from public.booking_extensions e
   where e.status = 'confirmed' and e.paid_at is not null
     and (e.payment_intent_id = p_payment_intent or e.charge_id = p_charge_id) for update;
  if ext.id is not null then
    if p_charge_id is not null and ext.charge_id is not null and ext.charge_id <> p_charge_id then
      raise exception 'extension charge mismatch';
    end if;
    p_charge_id := coalesce(ext.charge_id, p_charge_id);
    if p_charge_id is null then return jsonb_build_object('outcome', 'ignored'); end if;
    update public.booking_extensions set charge_id = p_charge_id where id = ext.id;
    update public.owner_transfers t set source_charge_id = p_charge_id,
      status = case when t.status = 'accruing' and public.owner_payouts_on(t.owner_id) then 'scheduled' else t.status end
      where t.booking_id = ext.booking_id and t.kind = 'extension'
        and t.source_part = 'extension:' || ext.id and t.source_charge_id is null;
    if p_fee > 0 then
      perform public.ledger_write(ext.booking_id, null, 'stripe_fee', 'platform', -p_fee,
        'stripe_fee:' || p_charge_id, p_actor, p_charge_id);
    end if;
    return jsonb_build_object('outcome', 'recorded', 'bookingId', ext.booking_id);
  end if;
  if p_fee is null then return jsonb_build_object('outcome', 'ignored'); end if;
$p$);
  execute fixed;
end $$;

-- respond_reschedule: Delivery capacity counts pending extensions.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.respond_reschedule(uuid,boolean)'::regprocedure), E'\r\n', E'\n');
  fixed := src;
  if position($p$    if (select count(*) from public.delivery_slot_reservations r join public.bookings x on x.id = r.booking_id
         where r.slot_id = s.id and r.booking_id <> b.id and public.booking_holds_stock(x.status, x.expires_at))
$p$ in fixed) = 0 then raise exception 'respond_reschedule: patch anchor missing'; end if;
  fixed := replace(fixed, $p$    if (select count(*) from public.delivery_slot_reservations r join public.bookings x on x.id = r.booking_id
         where r.slot_id = s.id and r.booking_id <> b.id and public.booking_holds_stock(x.status, x.expires_at))
$p$, $p$    if public.delivery_slot_used(s.id, b.id)
$p$);
  execute fixed;
end $$;
