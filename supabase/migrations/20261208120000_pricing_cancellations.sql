-- =============================================================================================
-- Phase 9b: pricing config (minimum service fee, hold tiers, protection offer and price), item
-- value / protection terms / tax snapshots on bookings, tax on refunded parts, paid
-- cancellations (renter tiers, owner fee and limit), transfer reversals, owner earnings.
-- All amounts are integer cents decided here; the UI only formats.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column service_fee_min_cents integer not null default 150 check (service_fee_min_cents between 0 and 100000),
  add column protection_offered boolean not null default true,
  add column protection_pricing_mode text not null default 'rental_bps'
    check (protection_pricing_mode in ('rental_bps', 'item_value_bps')),
  add column protection_item_value_bps integer not null default 300 check (protection_item_value_bps between 0 and 10000),
  add column protection_min_cents integer not null default 500 check (protection_min_cents between 0 and 100000),
  add column damage_waiver_deductible_cents integer not null default 5000
    check (damage_waiver_deductible_cents between 0 and 10000000),
  add column cancel_full_refund_hours integer not null default 48 check (cancel_full_refund_hours between 0 and 720),
  add column cancel_partial_refund_hours integer not null default 24 check (cancel_partial_refund_hours between 0 and 720),
  add column cancel_partial_rental_refund_bps integer not null default 5000
    check (cancel_partial_rental_refund_bps between 0 and 10000),
  add column cancel_renter_refunds_service_fee boolean not null default false,
  add column cancel_owner_refunds_service_fee boolean not null default true,
  add column owner_cancel_fee_mode text not null default 'stripe_fee'
    check (owner_cancel_fee_mode in ('stripe_fee', 'fixed', 'none')),
  add column owner_cancel_fee_fixed_cents integer not null default 0 check (owner_cancel_fee_fixed_cents between 0 and 100000),
  add column owner_cancel_limit integer not null default 3 check (owner_cancel_limit between 1 and 100),
  add column owner_cancel_window_days integer not null default 90 check (owner_cancel_window_days between 1 and 365),
  add constraint platform_config_cancel_tiers_check check (cancel_partial_refund_hours <= cancel_full_refund_hours);

comment on column public.platform_config.service_fee_min_cents is
  'Service fee = max(service_fee_bps of the rental after discount, this). New quotes only.';
comment on column public.platform_config.protection_offered is
  'Kill switch: false stops offering protection on new quotes; existing bookings keep their terms.';
comment on column public.platform_config.damage_waiver_deductible_cents is
  'Most a protected renter pays per claim (placeholder). Protection is hidden when item value <= this.';

-- Hold by declared item value: the highest tier at or below the value.
create table public.hold_amount_tiers (
  min_item_value_cents integer primary key check (min_item_value_cents >= 0),
  hold_cents integer not null check (hold_cents between 0 and 10000000)
);
insert into public.hold_amount_tiers (min_item_value_cents, hold_cents) values (0, 1500);
alter table public.hold_amount_tiers enable row level security;
create policy "hold_amount_tiers: public read" on public.hold_amount_tiers for select to anon, authenticated using (true);
grant select on public.hold_amount_tiers to anon, authenticated;

create function public.hold_for_item_value(p_value integer)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce((select t.hold_cents from public.hold_amount_tiers t
                    where t.min_item_value_cents <= coalesce(p_value, 0)
                    order by t.min_item_value_cents desc limit 1),
                  (select c.hold_amount_cents from public.platform_config c limit 1));
$$;

-- Protection is offered only while the switch is on and the item is worth more than the deductible.
create function public.protection_available(p_value integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select c.protection_offered and coalesce(p_value, 0) > c.damage_waiver_deductible_cents
    from public.platform_config c limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- Quote inputs: item value, hold tier, new pricing config
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_quote_inputs(target uuid, start_date date, end_date date,
                                                   delivery_zip text default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'listingId', l.id,
    'dailyRateCents', pr.daily_rate_cents,
    'totalUnits', pr.quantity,
    'unitsAvailable', public.listing_units_available(l.id, start_date, end_date),
    'itemValueCents', l.item_value_cents,
    'discountTiers', coalesce((select jsonb_agg(jsonb_build_object('minDays', d.min_days,
                                                                    'percentOffBps', d.percent_off_bps)
                                                order by d.min_days)
                                 from public.listing_discount_tiers d where d.listing_id = l.id), '[]'::jsonb),
    'deliveryEnabled', h.delivery_enabled,
    'tripFeeCents', h.trip_fee_cents,
    'roundTripDiscountBps', nullif(h.round_trip_discount_bps, 0),
    'installationOffered', h.installation_offered,
    'installationFeeCents', h.installation_fee_cents,
    'deliveryZipCheck', case when delivery_zip is null then null
                             else public.listing_delivery_zip_check(l.id, delivery_zip) end,
    'blockedRanges', coalesce((select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                order by a.starts_on)
                                 from public.listing_availability a
                                where a.listing_id = l.id and a.kind = 'blocked'
                                  and a.starts_on <= public.rental_last_day(start_date, end_date)
                                  and a.ends_on >= start_date), '[]'::jsonb),
    'config', jsonb_build_object(
      'serviceFeeBps', cfg.service_fee_bps,
      'serviceFeeMinCents', cfg.service_fee_min_cents,
      'taxRateBps', cfg.tax_rate_bps,
      'taxBase', cfg.tax_base,
      'taxIncludesProtection', cfg.tax_includes_protection,
      'taxIncludesInstallation', cfg.tax_includes_installation,
      'holdAmountCents', public.hold_for_item_value(l.item_value_cents),
      'maxRentalDays', cfg.max_rental_days,
      'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
      'protectionRateBps', cfg.protection_rate_bps,
      'protectionCoverageCents', cfg.protection_coverage_cents,
      'protectionOffered', cfg.protection_offered,
      'protectionPricingMode', cfg.protection_pricing_mode,
      'protectionItemValueBps', cfg.protection_item_value_bps,
      'protectionMinCents', cfg.protection_min_cents,
      'damageWaiverDeductibleCents', cfg.damage_waiver_deductible_cents,
      'bookingHoldMinutes', cfg.booking_hold_minutes)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;

-- The SQL winner quote (auction offers) follows the same minimum fee and hold tier.
do $$
declare
  src text := pg_get_functiondef('public.auction_booking_quote(public.auctions,integer)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'fee := public.apply_bps(rental, cfg.service_fee_bps);',
    'fee := greatest(public.apply_bps(rental, cfg.service_fee_bps), cfg.service_fee_min_cents);');
  fixed := replace(fixed, 'cfg.hold_amount_cents',
    'public.hold_for_item_value((select l.item_value_cents from public.listings l where l.id = a.listing_id))');
  if length(fixed) - length(src) < 150 then raise exception 'auction_booking_quote: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Booking snapshots: item value, protection terms, tax per part
-- ---------------------------------------------------------------------------------------------
alter table public.bookings
  add column item_value_cents integer check (item_value_cents >= 0),
  add column protection_terms jsonb,
  add column tax_lines jsonb;

-- Tax per part with today's rules; the largest line absorbs rounding so the lines sum to tax_cents.
create function public.booking_tax_lines(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c public.platform_config;
  parts jsonb;
  lines jsonb := '{}'::jsonb;
  k text;
  v integer;
  total integer := 0;
  big text := 'rental';
begin
  select * into c from public.platform_config limit 1;
  parts := jsonb_build_object(
    'rental', b.rental_cents - b.discount_cents,
    'service_fee', case when c.tax_base <> 'rental' then b.service_fee_cents else 0 end,
    'delivery', case when c.tax_base = 'rental_service_fee_and_delivery' then b.delivery_cents else 0 end,
    'installation', case when c.tax_includes_installation then b.installation_cents else 0 end,
    'protection', case when c.tax_includes_protection then b.protection_cents else 0 end);
  foreach k in array array['rental', 'service_fee', 'delivery', 'installation', 'protection'] loop
    v := public.apply_bps(greatest((parts ->> k)::integer, 0), c.tax_rate_bps)::integer;
    lines := lines || jsonb_build_object(k, v);
    total := total + v;
    if v > (lines ->> big)::integer then big := k; end if;
  end loop;
  lines := jsonb_set(lines, array[big], to_jsonb(greatest(0, (lines ->> big)::integer + b.tax_cents - total)));
  return lines;
end;
$$;

-- Charged amount per part (rental after discount).
create function public.booking_part_cents(b public.bookings, p_part text)
returns integer language sql immutable set search_path = '' as $$
  select case p_part when 'rental' then b.rental_cents - b.discount_cents
                     when 'service_fee' then b.service_fee_cents
                     when 'delivery' then b.delivery_cents
                     when 'installation' then b.installation_cents
                     when 'protection' then b.protection_cents
                     else 0 end;
$$;

-- Tax on refunded parts: per part round_half_up(tax_line x refunded / charged), capped at the
-- tax paid minus tax already refunded (payment_refunds.parts.tax).
create function public.booking_tax_refund_cents(b public.bookings, p_parts jsonb)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare
  lines jsonb := coalesce(b.tax_lines, public.booking_tax_lines(b));
  k text;
  refunded bigint;
  charged bigint;
  line bigint;
  t bigint := 0;
  already integer;
begin
  foreach k in array array['rental', 'service_fee', 'delivery', 'installation', 'protection'] loop
    refunded := coalesce((p_parts ->> k)::bigint, 0);
    charged := public.booking_part_cents(b, k);
    line := coalesce((lines ->> k)::bigint, 0);
    if refunded > 0 and charged > 0 then
      t := t + (line * least(refunded, charged) * 2 + charged) / (2 * charged);
    end if;
  end loop;
  select coalesce(sum((r.parts ->> 'tax')::integer), 0) into already
    from public.payment_refunds r where r.booking_id = b.id and r.parts ? 'tax';
  return least(t, greatest(0, b.tax_cents - already))::integer;
end;
$$;

-- No-show and missed-return refunds use the snapshot.
create or replace function public.booking_refund_tax_cents(b public.bookings, p_protection integer,
                                                           p_installation integer, p_delivery integer)
returns integer language sql stable security definer set search_path = '' as $$
  select public.booking_tax_refund_cents(b, jsonb_build_object(
    'protection', p_protection, 'installation', p_installation, 'delivery', p_delivery));
$$;

-- Backfill existing bookings (before the guard trigger exists).
update public.bookings b
   set item_value_cents = l.item_value_cents
  from public.listings l where l.id = b.listing_id;
update public.bookings b
   set protection_terms = jsonb_build_object(
         'priceCents', b.protection_cents, 'pricingMode', c.protection_pricing_mode,
         'deductibleCents', c.damage_waiver_deductible_cents, 'coverageCents', c.protection_coverage_cents)
  from public.platform_config c where b.protection_cents > 0;
update public.bookings b set tax_lines = public.booking_tax_lines(b);

create function public.bookings_snapshot_terms()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.platform_config;
begin
  if tg_op = 'UPDATE' then
    if (new.item_value_cents, new.protection_terms, new.tax_lines)
       is distinct from (old.item_value_cents, old.protection_terms, old.tax_lines) then
      raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  select * into c from public.platform_config limit 1;
  new.item_value_cents := (select l.item_value_cents from public.listings l where l.id = new.listing_id);
  -- Whether protection may be sold is decided by the quote engine (protection_unavailable).
  if new.protection_cents > 0 then
    new.protection_terms := jsonb_build_object(
      'priceCents', new.protection_cents, 'pricingMode', c.protection_pricing_mode,
      'deductibleCents', c.damage_waiver_deductible_cents, 'coverageCents', c.protection_coverage_cents);
  else
    new.protection_terms := null;
  end if;
  new.tax_lines := public.booking_tax_lines(new);
  return new;
end;
$$;
create trigger bookings_snapshot_terms before insert or update on public.bookings
  for each row execute function public.bookings_snapshot_terms();

-- ---------------------------------------------------------------------------------------------
-- Check constraints that gain values
-- ---------------------------------------------------------------------------------------------
alter table public.listings drop constraint listings_paused_reason_check;
alter table public.listings add constraint listings_paused_reason_check
  check (paused_reason in ('owner', 'payouts_disabled', 'cancel_review'));
alter table public.listing_review_events drop constraint listing_review_events_action_check;
alter table public.listing_review_events add constraint listing_review_events_action_check
  check (action in ('approved', 'rejected', 'paused_cancel_review', 'released_cancel_review'));
alter table public.ops_alerts drop constraint ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('payout_failed', 'unknown_refund', 'refund_mismatch', 'refund_failed', 'money_check_failed',
                  'transfer_unmatched', 'owner_cancel_review', 'reversal_failed'));
alter table public.owner_deductions drop constraint owner_deductions_kind_check;
alter table public.owner_deductions add constraint owner_deductions_kind_check
  check (kind in ('cancellation_fee', 'chargeback_recovery', 'renter_balance_offset', 'refund_recovery'));

-- Owners cannot lift a cancel-review pause (support only: release_cancel_review).
create function public.listings_cancel_review_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.paused_reason = 'cancel_review' and not public.is_privileged_caller()
     and (new.status <> 'paused' or new.paused_reason is distinct from 'cancel_review') then
    raise exception 'cancel_review' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger listings_cancel_review_guard before update on public.listings
  for each row execute function public.listings_cancel_review_guard();

create or replace function public.listing_set_paused(target uuid, p_paused boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  new_status public.listing_status;
begin
  l := public.owner_listing_for_write(target, null);
  if l.paused_reason = 'cancel_review' then
    perform public.raise_code('cancel_review');
  end if;
  if p_paused then
    if l.status not in ('published', 'paused') then
      perform public.raise_code('not_published');
    end if;
    update public.listings set status = 'paused', paused_reason = 'owner' where id = target
    returning status into new_status;
  else
    if l.status <> 'paused' then
      return jsonb_build_object('status', l.status);
    end if;
    if l.paused_reason = 'payouts_disabled'
       or not exists (select 1 from public.owner_payout_accounts a
                       where a.owner_id = l.owner_id and a.details_submitted and a.payouts_enabled) then
      perform public.raise_code('connect_required');
    end if;
    update public.listings set status = 'published' where id = target returning status into new_status;
  end if;
  return jsonb_build_object('status', new_status);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Transfer reversals: owner-share refunds after the rental share was sent
-- ---------------------------------------------------------------------------------------------
create table public.transfer_reversals (
  id uuid primary key default gen_random_uuid(),
  owner_transfer_id uuid not null references public.owner_transfers (id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'reversed', 'failed')),
  stripe_reversal_id text unique,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_transfer_id, reason)
);
alter table public.transfer_reversals enable row level security;
revoke all on public.transfer_reversals from anon, authenticated;

-- Before transfer: the item is reduced. After: a reversal is queued, capped at what is left on
-- the transfer; the rest becomes an owner deduction. A repeated reason is a no-op.
create function public.queue_transfer_reversal(b public.bookings, p_amount integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.owner_transfers;
  room integer;
  take integer;
  rest integer;
  g integer;
begin
  if coalesce(p_amount, 0) <= 0 then return jsonb_build_object('outcome', 'nothing'); end if;
  select * into t from public.owner_transfers o where o.booking_id = b.id and o.kind = 'rental_share' for update;
  if t.id is null or t.status = 'cancelled' then return jsonb_build_object('outcome', 'no_item'); end if;
  if t.status in ('accruing', 'scheduled', 'failed', 'paused') then
    if t.deducted_cents > 0 then perform public.owner_transfer_release_deductions(t.id); end if;
    g := greatest(0, t.gross_cents - p_amount);
    update public.owner_transfers
       set gross_cents = g, amount_cents = greatest(0, g - stripe_fee_cents),
           stripe_fee_cents = least(stripe_fee_cents, g),
           status = case when g = 0 then 'cancelled' else status end,
           paused_reason = case when g = 0 then null else paused_reason end
     where id = t.id;
    return jsonb_build_object('outcome', 'reduced', 'grossCents', g);
  end if;
  -- pending (in flight) or transferred: reverse once it has been sent.
  select t.amount_cents - greatest(t.reversed_cents, coalesce(sum(r.amount_cents), 0))::integer into room
    from public.transfer_reversals r where r.owner_transfer_id = t.id and r.status <> 'failed';
  take := least(p_amount, greatest(room, 0));
  rest := p_amount - take;
  if take > 0 then
    insert into public.transfer_reversals (owner_transfer_id, amount_cents, reason)
    values (t.id, take, p_reason) on conflict (owner_transfer_id, reason) do nothing;
    if not found then return jsonb_build_object('outcome', 'duplicate'); end if;
  elsif exists (select 1 from public.owner_deductions d
                 where d.booking_id = b.id and d.kind = 'refund_recovery' and d.note = p_reason) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;
  if rest > 0 then
    insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
    values (t.owner_id, b.id, 'refund_recovery', rest, rest, p_reason);
  end if;
  return jsonb_build_object('outcome', 'reversal_queued', 'reversalCents', take, 'deductedCents', rest);
end;
$$;

create function public.claim_due_reversals(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r record;
  claimed jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for r in select x.id, x.amount_cents, x.attempts, o.stripe_transfer_id, o.booking_id
             from public.transfer_reversals x join public.owner_transfers o on o.id = x.owner_transfer_id
            where o.status = 'transferred' and o.stripe_transfer_id is not null
              and (x.status = 'pending' and (x.next_attempt_at is null or x.next_attempt_at <= now())
                   or (x.status = 'sending' and x.updated_at < now() - interval '10 minutes'))
            order by x.created_at limit p_limit
            for update of x skip locked loop
    update public.transfer_reversals set status = 'sending', attempts = attempts + 1, updated_at = now()
     where id = r.id;
    claimed := claimed || jsonb_build_array(jsonb_build_object(
      'id', r.id, 'transferId', r.stripe_transfer_id, 'bookingId', r.booking_id, 'amountCents', r.amount_cents));
  end loop;
  return claimed;
end;
$$;

-- p_amount_reversed: the transfer's amount_reversed after the reversal (same ledger key as the
-- transfer.reversed webhook, so the movement is recorded once).
create function public.record_reversal_result(p_id uuid, p_reversal_id text, p_ok boolean,
                                              p_error text default null, p_amount_reversed integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  x public.transfer_reversals;
  t public.owner_transfers;
  total integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config limit 1;
  select * into x from public.transfer_reversals r where r.id = p_id for update;
  if x.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if x.status = 'reversed' then return jsonb_build_object('outcome', 'already_applied'); end if;
  select * into t from public.owner_transfers o where o.id = x.owner_transfer_id for update;
  if p_ok then
    update public.transfer_reversals
       set status = 'reversed', stripe_reversal_id = p_reversal_id, last_error = null, updated_at = now()
     where id = x.id;
    total := least(t.amount_cents, coalesce(p_amount_reversed, t.reversed_cents + x.amount_cents));
    if total > t.reversed_cents then
      update public.owner_transfers set reversed_cents = total where id = t.id;
      perform public.ledger_write(t.booking_id, t.owner_id, 'transfer_reversal', 'owner', total - t.reversed_cents,
                                  'transfer_reversal:' || t.stripe_transfer_id || ':' || total, 'cron', p_reversal_id,
                                  jsonb_build_object('reversalId', x.id, 'reason', x.reason));
    end if;
    return jsonb_build_object('outcome', 'reversed');
  end if;
  if x.attempts < cfg.payout_max_attempts then
    update public.transfer_reversals
       set status = 'pending', last_error = left(p_error, 500), updated_at = now(),
           next_attempt_at = now() + make_interval(mins => cfg.payout_retry_minutes * x.attempts)
     where id = x.id;
    return jsonb_build_object('outcome', 'retry');
  end if;
  update public.transfer_reversals set status = 'failed', last_error = left(p_error, 500), updated_at = now()
   where id = x.id;
  perform public.ops_alert('reversal_failed', x.id::text, t.booking_id,
                           jsonb_build_object('attempts', x.attempts, 'error', left(p_error, 500)));
  return jsonb_build_object('outcome', 'failed', 'alert', true);
end;
$$;

-- Every refund with an owner part also reduces or reverses the owner's rental share.
create or replace function public.booking_queue_refund(b public.bookings, p_amount integer, p_reason text, p_full boolean,
                                                       p_owner_cents integer default null, p_parts jsonb default '{}'::jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  pay public.booking_payments;
  queued integer;
  room integer;
  owner_part integer;
begin
  select * into pay from public.booking_payments p where p.booking_id = b.id for update;
  if pay.payment_intent_id is null or pay.status <> 'paid' or coalesce(p_amount, 0) <= 0 then
    return 0;
  end if;
  select pay.amount_cents - coalesce(sum(r.amount_cents), 0) into room
    from public.payment_refunds r where r.booking_id = b.id and r.payment_intent_id = pay.payment_intent_id;
  queued := least(p_amount, room);
  if queued <= 0 then return 0; end if;
  owner_part := least(coalesce(p_owner_cents, case
                  when p_full then pay.owner_share_cents
                  when p_reason = 'renter_no_show'
                    then b.installation_cents + coalesce(public.booking_return_leg_fee_cents(b), 0)
                  when p_reason = 'owner_missed_return' then coalesce(public.booking_return_leg_fee_cents(b), 0)
                  else 0 end), public.booking_owner_net_cents(b), queued);
  owner_part := greatest(owner_part, 0);
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason, owner_cents, parts)
  values (pay.payment_intent_id, b.id, queued, p_reason, owner_part, coalesce(p_parts, '{}'::jsonb))
  on conflict (idempotency_key) do nothing;
  if not found then return 0; end if;
  if owner_part > 0 then
    perform public.queue_transfer_reversal(b, owner_part, p_reason);
  end if;
  if p_full then
    update public.booking_payments
       set status = 'refund_pending', transfer_status = 'not_due', updated_at = now()
     where booking_id = b.id;
  end if;
  insert into public.notification_emails (booking_id, kind, recipient_role)
  values (b.id, 'payment_refunded', 'renter') on conflict do nothing;
  return queued;
end;
$$;

-- A cancelled booking whose owner keeps part of the rental gets its share right away.
create or replace function public.payout_schedule_booking(b public.bookings)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  pay public.booking_payments;
  gross integer;
  t public.owner_transfers;
  eligible timestamptz;
begin
  select * into cfg from public.platform_config limit 1;
  select * into pay from public.booking_payments p where p.booking_id = b.id;
  if pay.booking_id is null or pay.status <> 'paid' then
    return jsonb_build_object('outcome', 'not_paid');
  end if;
  if not (b.status in ('completed', 'cancelled')
          or (b.status = 'owner_review' and b.damage_reported_at is not null and b.review_ends_at <= now())) then
    return jsonb_build_object('outcome', 'not_due');
  end if;
  gross := public.booking_owner_net_cents(b);
  if gross <= 0 then
    update public.booking_payments set transfer_status = 'not_due', updated_at = now() where booking_id = b.id;
    return jsonb_build_object('outcome', 'nothing_owed');
  end if;
  eligible := case when b.status = 'cancelled' then coalesce(b.cancelled_at, now())
                   else coalesce(b.review_ends_at, b.completed_at, now()) end
              + make_interval(hours => cfg.payout_delay_hours);
  insert into public.owner_transfers (booking_id, owner_id, kind, source_charge_id, gross_cents, amount_cents,
                                      status, eligible_at)
  values (b.id, b.owner_id, 'rental_share', pay.charge_id, gross, gross,
          case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, eligible)
  on conflict (booking_id, kind) do update
    set gross_cents = excluded.gross_cents, amount_cents = excluded.gross_cents - public.owner_transfers.stripe_fee_cents,
        source_charge_id = coalesce(public.owner_transfers.source_charge_id, excluded.source_charge_id)
    where public.owner_transfers.status in ('accruing', 'scheduled') and public.owner_transfers.deducted_cents = 0
  returning * into t;
  return jsonb_build_object('outcome', 'scheduled', 'ownerTransferId', t.id, 'status', t.status);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Cancellations
-- ---------------------------------------------------------------------------------------------
create table public.booking_cancellations (
  booking_id uuid primary key references public.bookings (id) on delete restrict,
  cancelled_by uuid not null references public.profiles (id) on delete restrict,
  tier text not null check (tier in ('full', 'partial', 'late', 'owner')),
  pickup_at timestamptz not null,
  hours_before numeric(10, 2) not null,
  policy jsonb not null,
  refund_parts jsonb not null,
  refund_cents integer not null check (refund_cents >= 0),
  owner_cents integer not null check (owner_cents >= 0),
  owner_fee_cents integer not null default 0 check (owner_fee_cents >= 0),
  -- stripe_fee mode with the charge's fee not yet known: the deduction is added when it is.
  owner_fee_pending boolean not null default false,
  reason text check (char_length(reason) <= 500),
  created_at timestamptz not null default now()
);
create index booking_cancellations_owner_idx on public.booking_cancellations (tier, created_at);
alter table public.booking_cancellations enable row level security;
revoke all on public.booking_cancellations from anon, authenticated;
create policy "booking_cancellations: parties read" on public.booking_cancellations
  for select to authenticated using (exists (select 1 from public.bookings b where b.id = booking_id
    and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));
grant select on public.booking_cancellations to authenticated;

-- Pickup leg window start, else the start date at midnight in the listing's time zone.
create function public.booking_pickup_at(b public.bookings)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select coalesce((select l.window_start from public.booking_legs l where l.booking_id = b.id and l.leg = 'pickup'),
                  b.start_date::timestamp at time zone public.listing_tz(b.listing_id));
$$;

create function public.booking_is_auction(b public.bookings)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.auction_offers o where o.booking_id = b.id);
$$;

create function public.owner_cancellations_in_window(p_owner uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.booking_cancellations c join public.bookings b on b.id = c.booking_id
   where b.owner_id = p_owner and c.tier = 'owner'
     and c.created_at > now() - make_interval(days => (select x.owner_cancel_window_days from public.platform_config x limit 1));
$$;

-- What a cancellation by p_by ('renter' | 'owner') refunds right now. Pure read.
create function public.booking_cancel_terms(b public.bookings, p_by text, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c public.platform_config;
  pay public.booking_payments;
  pickup timestamptz := public.booking_pickup_at(b);
  hours numeric := round(extract(epoch from (pickup - p_now)) / 3600.0, 2);
  tier text;
  rental integer := b.rental_cents - b.discount_cents;
  ret_fee integer := coalesce(public.booking_return_leg_fee_cents(b), 0);
  outbound_done boolean;
  parts jsonb;
  tax integer;
  refund integer;
  owner_part integer;
  next_at timestamptz;
  fee integer := 0;
  fee_pending boolean := false;
  room integer;
begin
  select * into c from public.platform_config limit 1;
  select * into pay from public.booking_payments p where p.booking_id = b.id;
  select coalesce(l.mode = 'delivery' and l.on_my_way_at is not null, false) into outbound_done
    from public.booking_legs l where l.booking_id = b.id and l.leg = 'pickup';
  outbound_done := coalesce(outbound_done, false);
  if p_by = 'owner' then
    tier := 'owner';
    parts := jsonb_build_object('rental', rental,
      'service_fee', case when c.cancel_owner_refunds_service_fee then b.service_fee_cents else 0 end,
      'delivery', b.delivery_cents, 'installation', b.installation_cents, 'protection', b.protection_cents);
  else
    tier := case when pickup - p_now >= make_interval(hours => c.cancel_full_refund_hours) then 'full'
                 when pickup - p_now >= make_interval(hours => c.cancel_partial_refund_hours) then 'partial'
                 else 'late' end;
    next_at := case tier when 'full' then pickup - make_interval(hours => c.cancel_full_refund_hours)
                         when 'partial' then pickup - make_interval(hours => c.cancel_partial_refund_hours) end;
    parts := jsonb_build_object(
      'rental', case tier when 'full' then rental
                          when 'partial' then public.apply_bps(rental, c.cancel_partial_rental_refund_bps)::integer
                          else 0 end,
      'service_fee', case when tier <> 'late' and c.cancel_renter_refunds_service_fee then b.service_fee_cents else 0 end,
      -- "Performed": outbound delivery once the owner tapped On my way; the return leg, installation
      -- and protection never before pickup.
      'delivery', case when tier = 'late' and outbound_done then ret_fee else b.delivery_cents end,
      'installation', b.installation_cents,
      'protection', b.protection_cents);
  end if;
  tax := public.booking_tax_refund_cents(b, parts);
  parts := parts || jsonb_build_object('tax', tax);
  refund := (parts ->> 'rental')::integer + (parts ->> 'service_fee')::integer + (parts ->> 'delivery')::integer
          + (parts ->> 'installation')::integer + (parts ->> 'protection')::integer + tax;
  room := coalesce(pay.amount_cents - (select coalesce(sum(r.amount_cents), 0) from public.payment_refunds r
                                        where r.booking_id = b.id and r.payment_intent_id = pay.payment_intent_id), 0);
  refund := least(refund, greatest(room, 0));
  owner_part := least((parts ->> 'rental')::integer + (parts ->> 'delivery')::integer + (parts ->> 'installation')::integer,
                      coalesce(public.booking_owner_net_cents(b), 0), refund);
  if p_by = 'owner' then
    if c.owner_cancel_fee_mode = 'stripe_fee' then
      fee := coalesce(pay.stripe_fee_cents, 0);
      fee_pending := pay.stripe_fee_cents is null;
    elsif c.owner_cancel_fee_mode = 'fixed' then
      fee := c.owner_cancel_fee_fixed_cents;
    end if;
  end if;
  return jsonb_build_object(
    'tier', tier, 'pickupAt', pickup, 'hoursBefore', hours, 'nextTierAt', next_at,
    'parts', parts, 'refundCents', refund, 'ownerCents', owner_part,
    'ownerFeeCents', fee, 'ownerFeePending', fee_pending,
    'cancellationsLeft', case when p_by = 'owner'
                              then greatest(0, c.owner_cancel_limit - public.owner_cancellations_in_window(b.owner_id) - 1) end,
    'policy', jsonb_build_object(
      'fullRefundHours', c.cancel_full_refund_hours, 'partialRefundHours', c.cancel_partial_refund_hours,
      'partialRentalRefundBps', c.cancel_partial_rental_refund_bps,
      'renterRefundsServiceFee', c.cancel_renter_refunds_service_fee,
      'ownerRefundsServiceFee', c.cancel_owner_refunds_service_fee,
      'ownerFeeMode', c.owner_cancel_fee_mode, 'ownerCancelLimit', c.owner_cancel_limit,
      'ownerCancelWindowDays', c.owner_cancel_window_days));
end;
$$;

-- Raises the reason a party cannot cancel this paid booking now.
create function public.booking_cancel_check(b public.bookings, p_by text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if b.status = 'cancelled' then perform public.raise_code('already_cancelled'); end if;
  if b.status not in ('confirmed', 'ready')
     or exists (select 1 from public.booking_legs l where l.booking_id = b.id and l.leg = 'pickup'
                                                      and l.status = 'completed') then
    perform public.raise_code('not_cancellable');
  end if;
  if not exists (select 1 from public.booking_payments p where p.booking_id = b.id and p.status = 'paid') then
    perform public.raise_code('not_cancellable');
  end if;
  if p_by = 'renter' and public.booking_is_auction(b) then
    perform public.raise_code('auction_not_cancellable');
  end if;
end;
$$;

create function public.booking_cancel_quote(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  by_role text := case when b.owner_id = (select auth.uid()) then 'owner' else 'renter' end;
  terms jsonb;
begin
  perform public.booking_cancel_check(b, by_role);
  terms := public.booking_cancel_terms(b, by_role);
  if by_role = 'renter' then
    terms := terms - 'ownerFeeCents' - 'ownerFeePending' - 'cancellationsLeft' - 'ownerCents';
  end if;
  return terms || jsonb_build_object('role', by_role);
end;
$$;

-- Pauses every published listing of an owner over the cancellation limit.
create function public.owner_cancel_limit_check(p_owner uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c public.platform_config;
  n integer := public.owner_cancellations_in_window(p_owner);
  l record;
begin
  select * into c from public.platform_config limit 1;
  if n < c.owner_cancel_limit then return false; end if;
  for l in update public.listings set status = 'paused', paused_reason = 'cancel_review'
            where owner_id = p_owner and status = 'published' returning id loop
    insert into public.listing_review_events (listing_id, action, reason)
    values (l.id, 'paused_cancel_review', n || ' owner cancellations in ' || c.owner_cancel_window_days || ' days');
  end loop;
  perform public.ops_alert('owner_cancel_review', p_owner::text, null,
                           jsonb_build_object('cancellations', n, 'windowDays', c.owner_cancel_window_days));
  return true;
end;
$$;

create function public.booking_cancel_paid(target uuid, p_reason text, p_expected_tier text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings := public.booking_for_party(target);
  by_role text := case when b.owner_id = me then 'owner' else 'renter' end;
  terms jsonb;
  queued integer;
  fee integer;
  paused boolean := false;
begin
  if b.status = 'cancelled' or exists (select 1 from public.booking_cancellations x where x.booking_id = b.id) then
    perform public.raise_code('already_cancelled');
  end if;
  perform public.booking_cancel_check(b, by_role);
  if by_role = 'owner' and char_length(btrim(coalesce(p_reason, ''))) < 3 then
    perform public.raise_code('reason_required');
  end if;
  terms := public.booking_cancel_terms(b, by_role);
  if p_expected_tier is distinct from terms ->> 'tier' then
    perform public.raise_code('tier_changed', jsonb_build_object('tier', terms ->> 'tier'));
  end if;

  update public.bookings set status = 'cancelled' where id = b.id;
  update public.booking_legs set status = 'missed', updated_at = now()
   where booking_id = b.id and status <> 'completed';
  queued := public.booking_queue_refund(b, (terms ->> 'refundCents')::integer, 'cancel',
                                        by_role = 'owner', (terms ->> 'ownerCents')::integer, terms -> 'parts');
  fee := (terms ->> 'ownerFeeCents')::integer;
  insert into public.booking_cancellations (booking_id, cancelled_by, tier, pickup_at, hours_before, policy,
                                            refund_parts, refund_cents, owner_cents, owner_fee_cents,
                                            owner_fee_pending, reason)
  values (b.id, me, terms ->> 'tier', (terms ->> 'pickupAt')::timestamptz, (terms ->> 'hoursBefore')::numeric,
          terms -> 'policy', terms -> 'parts', queued, (terms ->> 'ownerCents')::integer, fee,
          coalesce((terms ->> 'ownerFeePending')::boolean, false), nullif(btrim(coalesce(p_reason, '')), ''));
  if by_role = 'owner' then
    if fee > 0 then
      insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
      values (b.owner_id, b.id, 'cancellation_fee', fee, fee, 'Owner cancellation');
    end if;
    paused := public.owner_cancel_limit_check(b.owner_id);
  else
    -- The owner keeps the part of the rental that was not refunded.
    perform public.payout_schedule_booking((select x from public.bookings x where x.id = b.id));
  end if;
  perform public.log_booking_event(b.id, 'cancelled_paid', me,
    jsonb_build_object('by', by_role, 'tier', terms ->> 'tier', 'refundCents', queued, 'ownerFeeCents', fee));
  -- The route sends the refund right away (reconciliation retries it otherwise).
  return jsonb_build_object('status', 'cancelled', 'tier', terms ->> 'tier', 'refundCents', queued,
                            'ownerFeeCents', case when by_role = 'owner' then fee end, 'listingsPaused', paused,
                            'refund', (select jsonb_build_object('refundId', r.id, 'stripeKey', r.stripe_key,
                                                                 'paymentIntentId', r.payment_intent_id,
                                                                 'amountCents', r.amount_cents)
                                         from public.payment_refunds r
                                        where r.booking_id = b.id and r.reason = 'cancel' and r.status = 'pending'));
end;
$$;

-- stripe_fee mode: the fee becomes a deduction once the charge's fee is known.
create function public.booking_payments_cancel_fee()
returns trigger language plpgsql security definer set search_path = '' as $$
declare x public.booking_cancellations;
begin
  select * into x from public.booking_cancellations c where c.booking_id = new.booking_id and c.owner_fee_pending
    for update;
  if x.booking_id is null then return null; end if;
  update public.booking_cancellations set owner_fee_pending = false, owner_fee_cents = new.stripe_fee_cents
   where booking_id = x.booking_id;
  if new.stripe_fee_cents > 0 then
    insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
    select b.owner_id, b.id, 'cancellation_fee', new.stripe_fee_cents, new.stripe_fee_cents, 'Owner cancellation'
      from public.bookings b where b.id = new.booking_id;
  end if;
  return null;
end;
$$;
create trigger booking_payments_cancel_fee after update of stripe_fee_cents on public.booking_payments
  for each row when (new.stripe_fee_cents is not null and old.stripe_fee_cents is null)
  execute function public.booking_payments_cancel_fee();

-- Support only (SQL editor): lifts a cancel-review pause. Listings go back to published when
-- payouts are on, else stay paused for payouts.
create function public.release_cancel_review(p_owner uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  on_ boolean := public.owner_payouts_on(p_owner);
  l record;
  n integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for l in update public.listings
              set status = case when on_ then 'published' else 'paused' end::public.listing_status,
                  paused_reason = case when on_ then null else 'payouts_disabled' end
            where owner_id = p_owner and status = 'paused' and paused_reason = 'cancel_review' returning id loop
    insert into public.listing_review_events (listing_id, action) values (l.id, 'released_cancel_review');
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner earnings
-- ---------------------------------------------------------------------------------------------
create function public.owner_earnings_summary()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'pendingCents', coalesce((select sum(public.booking_owner_net_cents(b)) from public.bookings b
        join public.booking_payments p on p.booking_id = b.id
       where b.owner_id = me and p.status = 'paid'
         and b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review')
         and not exists (select 1 from public.owner_transfers o where o.booking_id = b.id and o.kind = 'rental_share')), 0),
    'scheduledCents', coalesce((select sum(o.amount_cents) from public.owner_transfers o
       where o.owner_id = me and o.status in ('scheduled', 'pending', 'failed')), 0),
    'nextEligibleAt', (select min(o.eligible_at) from public.owner_transfers o
       where o.owner_id = me and o.status = 'scheduled'),
    'accruingCents', coalesce((select sum(o.amount_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = 'accruing'), 0),
    'onHoldCents', coalesce((select sum(o.amount_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = 'paused'), 0),
    'paidCents', coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = 'transferred'), 0),
    'paidLast30Cents', coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = 'transferred' and o.transferred_at > now() - interval '30 days'), 0),
    'deductionsCents', coalesce((select sum(d.remaining_cents) from public.owner_deductions d
       where d.owner_id = me and d.status = 'open'), 0),
    'payoutsEnabled', public.owner_payouts_on(me),
    'cancelReview', exists (select 1 from public.listings l where l.owner_id = me and l.paused_reason = 'cancel_review'));
end;
$$;

-- Tabs: pending (paid, not yet scheduled) | scheduled (scheduled, accruing, sending) | paid | on_hold.
create function public.owner_earnings_bookings(p_tab text, p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  pg integer := greatest(coalesce(p_page, 1), 1);
  per integer := 10;
  total integer;
  rows_ jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_tab not in ('pending', 'scheduled', 'paid', 'on_hold') then perform public.raise_code('invalid_tab'); end if;
  with mine as (
    select b.*, p.owner_share_cents, o.id as item_id, o.status as item_status, o.eligible_at, o.transferred_at
      from public.bookings b
      join public.booking_payments p on p.booking_id = b.id
      left join public.owner_transfers o on o.booking_id = b.id and o.kind = 'rental_share'
     where b.owner_id = me and p.payment_intent_id is not null
       and case p_tab
             when 'pending' then o.id is null and p.status = 'paid'
               and b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review')
             when 'scheduled' then o.status in ('scheduled', 'accruing', 'pending', 'failed')
             when 'paid' then o.status = 'transferred'
             else o.status = 'paused' end
  ), counted as (select count(*)::integer as n from mine),
  page as (select * from mine order by coalesce(transferred_at, eligible_at, start_date::timestamptz) desc, id
           limit per offset (pg - 1) * per)
  select (select n from counted),
         coalesce(jsonb_agg(jsonb_build_object(
           'bookingId', x.id, 'title', l.title, 'startDate', x.start_date, 'endDate', x.end_date,
           'renterFirstName', pr.first_name,
           'grossCents', x.owner_share_cents,
           'refundsCents', coalesce((select sum(r.owner_cents) from public.payment_refunds r where r.booking_id = x.id), 0),
           'lateFeeCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = x.id and o.kind = 'late_fee'), 0),
           'damageCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = x.id and o.kind = 'damage'), 0),
           'waiverCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = x.id and o.kind = 'waiver'), 0),
           'stripeFeesCents', coalesce((select sum(o.stripe_fee_cents) from public.owner_transfers o where o.booking_id = x.id), 0),
           'deductionsCents', coalesce((select sum(o.deducted_cents) from public.owner_transfers o where o.booking_id = x.id), 0),
           'reversedCents', coalesce((select sum(o.reversed_cents) from public.owner_transfers o where o.booking_id = x.id), 0),
           'netCents', case when x.item_id is null
                            then (select public.booking_owner_net_cents(bb) from public.bookings bb where bb.id = x.id)
                            else coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
                                            where o.booking_id = x.id and o.status <> 'cancelled'), 0) end,
           'status', coalesce(x.item_status, 'pending'), 'bookingStatus', x.status,
           'eligibleAt', x.eligible_at, 'transferredAt', x.transferred_at)
           order by coalesce(x.transferred_at, x.eligible_at, x.start_date::timestamptz) desc, x.id), '[]'::jsonb)
    into total, rows_
    from page x
    join public.listings l on l.id = x.listing_id
    left join public.profiles pr on pr.id = x.renter_id;
  return jsonb_build_object(
    'tab', p_tab, 'page', pg, 'pageSize', per, 'total', coalesce(total, 0), 'rows', rows_,
    'deductions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'bookingId', d.booking_id, 'amountCents', d.amount_cents,
        'remainingCents', d.remaining_cents, 'note', d.note, 'createdAt', d.created_at) order by d.created_at)
      from public.owner_deductions d where d.owner_id = me and d.status = 'open'), '[]'::jsonb));
end;
$$;

-- Dashboard tile: pending earnings from owner_transfers plus paid bookings not yet scheduled.
create or replace function public.dashboard_owner_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  e jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  e := public.owner_earnings_summary();
  return jsonb_build_object(
    'upcomingBookings', (select count(*) from public.bookings b
       where b.owner_id = me
         and b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review', 'unresolved')
         and b.last_day >= current_date
         and public.booking_visible_to_owner(b.quote, b.renter_id)),
    'listingsByStatus', jsonb_build_object(
      'draft', (select count(*) from public.listings l where l.owner_id = me and l.status = 'draft'),
      'pending_review', (select count(*) from public.listings l where l.owner_id = me and l.status = 'pending_review'),
      'published', (select count(*) from public.listings l where l.owner_id = me and l.status = 'published'),
      'paused', (select count(*) from public.listings l where l.owner_id = me and l.status = 'paused'),
      'archived', (select count(*) from public.listings l where l.owner_id = me and l.status = 'archived')),
    'auctionsRunning', (select count(*) from public.auctions a
       where a.owner_id = me and a.status = 'open' and a.starts_at <= now() and a.ends_at > now()),
    'pendingEarningsCents', (e ->> 'pendingCents')::integer + (e ->> 'scheduledCents')::integer
                            + (e ->> 'accruingCents')::integer + (e ->> 'onHoldCents')::integer,
    'earningsNote', case when (e ->> 'cancelReview')::boolean then 'Listings paused for review'
                         when not (e ->> 'payoutsEnabled')::boolean then 'Payouts start once enabled'
                         when (e ->> 'accruingCents')::integer > 0 then 'Waiting for payouts to be enabled'
                         else 'Paid after each rental''s review' end);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public.hold_for_item_value(integer),
  public.protection_available(integer),
  public.booking_tax_lines(public.bookings),
  public.booking_part_cents(public.bookings, text),
  public.booking_tax_refund_cents(public.bookings, jsonb),
  public.bookings_snapshot_terms(),
  public.listings_cancel_review_guard(),
  public.queue_transfer_reversal(public.bookings, integer, text),
  public.claim_due_reversals(integer),
  public.record_reversal_result(uuid, text, boolean, text, integer),
  public.booking_pickup_at(public.bookings),
  public.booking_is_auction(public.bookings),
  public.owner_cancellations_in_window(uuid),
  public.booking_cancel_terms(public.bookings, text, timestamptz),
  public.booking_cancel_check(public.bookings, text),
  public.booking_cancel_quote(uuid),
  public.owner_cancel_limit_check(uuid),
  public.booking_cancel_paid(uuid, text, text),
  public.booking_payments_cancel_fee(),
  public.release_cancel_review(uuid),
  public.owner_earnings_summary(),
  public.owner_earnings_bookings(text, integer)
from public, anon, authenticated;

grant execute on function public.hold_for_item_value(integer), public.protection_available(integer)
  to anon, authenticated, service_role;
grant execute on function
  public.booking_cancel_quote(uuid),
  public.booking_cancel_paid(uuid, text, text),
  public.owner_earnings_summary(),
  public.owner_earnings_bookings(text, integer)
to authenticated;
grant execute on function
  public.claim_due_reversals(integer),
  public.record_reversal_result(uuid, text, boolean, text, integer)
to service_role;
