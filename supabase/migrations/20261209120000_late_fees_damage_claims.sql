-- =============================================================================================
-- Phase 9c: late fees, hold settlement (capture once, then the saved card off-session), the
-- Stripe fee payer, damage claims with evidence for large claims, the damage waiver, the early
-- return refund hook. Plus two 9b fixes: protection is refused by the database when the item is
-- worth no more than the deductible, and every refund row records its tax.
--
-- Amounts are integer cents decided here. Collected amounts become owner_transfers items sourced
-- from the charge that collected them (eligible right away); waiver payouts come from the
-- platform balance. booking_money_check covers the extra charges.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column late_fee_grace_minutes integer not null default 60 check (late_fee_grace_minutes between 0 and 1440),
  add column late_fee_daily_rate_bps integer not null default 10000 check (late_fee_daily_rate_bps between 0 and 100000),
  add column late_fee_max_days integer not null default 30 check (late_fee_max_days between 0 and 365),
  add column hold_capture_fee_payer text not null default 'owner' check (hold_capture_fee_payer in ('owner', 'platform')),
  add column damage_response_hours integer not null default 48 check (damage_response_hours between 1 and 168),
  add column damage_claim_min_cents integer not null default 100 check (damage_claim_min_cents between 1 and 1000000),
  add column damage_auto_max_cents integer not null default 15000 check (damage_auto_max_cents between 0 and 100000000),
  add column offsession_max_attempts integer not null default 3 check (offsession_max_attempts between 1 and 10),
  add column protection_alert_window_days integer not null default 90 check (protection_alert_window_days between 1 and 365);

comment on column public.platform_config.late_fee_daily_rate_bps is
  'Late fee per started late day, as a share of the booking''s daily rate (rental / rental days).';
comment on column public.platform_config.hold_capture_fee_payer is
  'Who pays Stripe''s fee on captured holds and off-session fee charges: owner (deducted from the owner item) or platform.';
comment on column public.platform_config.damage_auto_max_cents is
  'Claims above this go to manual review (protected or not) and need evidence before they are resolved.';

alter table public.ops_alerts drop constraint ops_alerts_kind_check;
alter table public.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('payout_failed', 'unknown_refund', 'refund_mismatch', 'refund_failed', 'money_check_failed',
                  'transfer_unmatched', 'owner_cancel_review', 'reversal_failed', 'damage_manual_review',
                  'protection_shortfall', 'capture_failed', 'fee_moved_to_balance'));

-- ---------------------------------------------------------------------------------------------
-- Fix (9b): protection is refused by the database too when the item is worth <= the deductible
-- or protection is switched off. Only new bookings; existing ones keep their terms.
-- ---------------------------------------------------------------------------------------------
create or replace function public.bookings_snapshot_terms()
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
  if new.protection_cents > 0 then
    if not public.protection_available(new.item_value_cents) then
      perform public.raise_code('protection_unavailable');
    end if;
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

-- ---------------------------------------------------------------------------------------------
-- Fix (9b): every refund row records its tax (payment_refunds.parts.tax), so the tax cap in
-- booking_tax_refund_cents counts all refunds. Callers pass their parts; rows inserted without
-- a tax part (late payment, Dashboard refunds) get one here: a full refund gets the rest of the
-- tax, a partial one its share of the tax by amount (half up), both capped at what is left.
-- ---------------------------------------------------------------------------------------------
create function public.payment_refunds_tax_part()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  already integer;
  left_ integer;
  share integer;
begin
  if coalesce(new.parts, '{}'::jsonb) ? 'tax' then return new; end if;
  select * into b from public.bookings x where x.id = new.booking_id;
  if b.id is null then return new; end if;
  select coalesce(sum((r.parts ->> 'tax')::integer), 0) into already
    from public.payment_refunds r where r.booking_id = b.id and r.parts ? 'tax';
  left_ := greatest(0, b.tax_cents - already);
  if new.amount_cents >= b.total_cents then
    share := left_;
  elsif b.total_cents > 0 then
    share := least(left_, ((b.tax_cents::bigint * new.amount_cents * 2 + b.total_cents) / (2 * b.total_cents))::integer);
  else
    share := 0;
  end if;
  new.parts := coalesce(new.parts, '{}'::jsonb) || jsonb_build_object('tax', share);
  return new;
end;
$$;
create trigger payment_refunds_tax_part before insert on public.payment_refunds
  for each row execute function public.payment_refunds_tax_part();

-- Rows already queued without a tax part (no-show refunds before this migration).
update public.payment_refunds r
   set parts = coalesce(r.parts, '{}'::jsonb) || jsonb_build_object('tax', least(b.tax_cents,
         case when r.amount_cents >= b.total_cents then b.tax_cents
              when b.total_cents > 0 then ((b.tax_cents::bigint * r.amount_cents * 2 + b.total_cents) / (2 * b.total_cents))::integer
              else 0 end))
  from public.bookings b
 where b.id = r.booking_id and not (coalesce(r.parts, '{}'::jsonb) ? 'tax');

-- Renter no-show: the refunded parts, with their tax.
create or replace function public.renter_no_show_refund(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  ret integer := coalesce(public.booking_return_leg_fee_cents(b), 0);
  parts jsonb := jsonb_build_object('protection', b.protection_cents, 'installation', b.installation_cents,
                                    'delivery', ret);
  tax integer := public.booking_tax_refund_cents(b, parts);
begin
  return jsonb_build_object('protectionCents', b.protection_cents, 'installationCents', b.installation_cents,
    'returnDeliveryCents', ret, 'taxCents', tax, 'parts', parts || jsonb_build_object('tax', tax),
    'totalCents', b.protection_cents + b.installation_cents + ret + tax);
end;
$$;

-- Owner no-show: everything, with the tax still unrefunded.
create function public.booking_full_refund_parts(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  parts jsonb := jsonb_build_object('rental', b.rental_cents - b.discount_cents, 'service_fee', b.service_fee_cents,
                                    'delivery', b.delivery_cents, 'installation', b.installation_cents,
                                    'protection', b.protection_cents);
begin
  return parts || jsonb_build_object('tax', public.booking_tax_refund_cents(b, parts));
end;
$$;

create or replace function public.booking_mark_no_show(b public.bookings, p_party text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  refund jsonb;
  queued integer;
begin
  update public.bookings set status = 'no_show', no_show_party = p_party where id = b.id;
  update public.booking_legs set status = 'missed', updated_at = now()
   where booking_id = b.id and status <> 'completed';
  if p_party = 'owner' then
    refund := jsonb_build_object('totalCents', b.total_cents, 'parts', public.booking_full_refund_parts(b));
    queued := public.booking_queue_refund(b, b.total_cents, 'owner_no_show', true, null, refund -> 'parts');
  else
    refund := public.renter_no_show_refund(b);
    queued := public.booking_queue_refund(b, (refund ->> 'totalCents')::integer, 'renter_no_show', false, null,
                                          refund -> 'parts');
  end if;
  perform public.log_booking_event(b.id, 'no_show', p_actor,
                                   jsonb_build_object('party', p_party, 'refund', refund, 'queuedCents', queued));
  return jsonb_build_object('status', 'no_show', 'party', p_party, 'refundCents', queued);
end;
$$;

-- Owner missed the return pickup: the return-leg delivery fee plus its tax (total already summed).
create function public.owner_missed_return_parts(b public.bookings, p_total integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('delivery', d, 'tax', greatest(coalesce(p_total, 0) - d, 0))
    from (select least(coalesce(p_total, 0),
                       case when coalesce(p_total, 0) > 0 then coalesce(public.booking_return_leg_fee_cents(b), 0) else 0 end) as d) x;
$$;

do $$
declare
  src text := pg_get_functiondef('public.report_no_show(uuid)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'public.booking_queue_refund(b, ret, ''owner_missed_return'', false)',
    'public.booking_queue_refund(b, ret, ''owner_missed_return'', false, null, public.owner_missed_return_parts(b, ret))');
  if fixed = src then raise exception 'report_no_show: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Holds: capture once at settlement
-- ---------------------------------------------------------------------------------------------
alter table public.booking_holds drop constraint booking_holds_status_check;
alter table public.booking_holds add constraint booking_holds_status_check
  check (status in ('pending', 'requires_action', 'authorized', 'released', 'failed', 'replaced', 'captured'));
alter table public.booking_holds
  add column capture_cents integer check (capture_cents >= 0),
  add column capture_attempts integer not null default 0,
  add column capture_claimed_at timestamptz,
  add column captured_cents integer check (captured_cents >= 0),
  add column captured_at timestamptz,
  add column capture_charge_id text,
  add column capture_fee_cents integer check (capture_fee_cents >= 0),
  add constraint booking_holds_capture_cap check (capture_cents is null or capture_cents <= amount_cents);
create index booking_holds_capture_idx on public.booking_holds (updated_at)
  where status = 'authorized' and capture_cents > 0;

-- ---------------------------------------------------------------------------------------------
-- Owner items: one per (booking, kind, source part). A late fee or damage amount can be
-- collected from the hold and from the card, so each source is its own item.
-- ---------------------------------------------------------------------------------------------
alter table public.owner_transfers
  add column source_part text not null default 'main' check (source_part in ('main', 'hold', 'card')),
  -- Waiting for Stripe's fee on its source charge (owner pays it): not claimed until known.
  add column awaiting_fee boolean not null default false;
alter table public.owner_transfers drop constraint owner_transfers_booking_id_kind_key;
alter table public.owner_transfers add constraint owner_transfers_booking_kind_part_key
  unique (booking_id, kind, source_part);

do $$
declare
  src text := pg_get_functiondef('public.payout_schedule_booking(public.bookings)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'on conflict (booking_id, kind) do update', 'on conflict (booking_id, kind, source_part) do update');
  if fixed = src then raise exception 'payout_schedule_booking: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.claim_due_transfers(integer)'::regprocedure);
  fixed := replace(src, 'where ((o.status = ''scheduled'' and o.eligible_at <= now())',
                        'where not o.awaiting_fee and ((o.status = ''scheduled'' and o.eligible_at <= now())');
  if fixed = src then raise exception 'claim_due_transfers: patch not applied'; end if;
  execute fixed;
end;
$$;

-- Waiver payouts are their own ledger kind.
create or replace function public.owner_transfer_settled(t public.owner_transfers, p_transfer_id text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  update public.owner_transfers
     set status = 'transferred', stripe_transfer_id = coalesce(p_transfer_id, stripe_transfer_id),
         transferred_at = coalesce(transferred_at, now()), next_attempt_at = null, last_error = null
   where id = t.id;
  if t.amount_cents > 0 then
    perform public.ledger_write(t.booking_id, t.owner_id,
                                case when t.kind = 'waiver' then 'waiver_payout' else 'transfer' end, 'owner',
                                -t.amount_cents, 'transfer:' || t.id, p_actor, p_transfer_id,
                                jsonb_build_object('kind', t.kind, 'part', t.source_part));
  end if;
  for a in select * from public.owner_deduction_applications x where x.owner_transfer_id = t.id loop
    perform public.ledger_write(t.booking_id, t.owner_id, 'owner_deduction', 'owner', -a.amount_cents,
                                'deduction:' || a.deduction_id || ':' || t.id, p_actor, null,
                                jsonb_build_object('deductionId', a.deduction_id));
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Booking charges: late fee and the renter's damage part
-- ---------------------------------------------------------------------------------------------
create table public.booking_charges (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete restrict,
  kind text not null check (kind in ('late_fee', 'damage')),
  amount_cents integer not null check (amount_cents > 0),
  -- Set at settlement: the part taken from the hold, the rest charged to the saved card.
  from_hold_cents integer not null default 0 check (from_hold_cents >= 0),
  off_session_cents integer not null default 0 check (off_session_cents >= 0),
  hold_id uuid references public.booking_holds (id),
  payment_intent_id text unique,
  charge_id text,
  stripe_fee_cents integer check (stripe_fee_cents >= 0),
  status text not null default 'pending'
    check (status in ('pending', 'captured', 'succeeded', 'requires_action', 'failed', 'moved_to_balance', 'waived')),
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  claimed_at timestamptz,
  settled_at timestamptz,
  paid_at timestamptz,
  last_error text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (booking_id, kind),
  check (from_hold_cents + off_session_cents <= amount_cents),
  check (settled_at is null or from_hold_cents + off_session_cents = amount_cents)
);
create index booking_charges_due_idx on public.booking_charges (next_attempt_at)
  where status in ('pending', 'failed') and off_session_cents > 0;

alter table public.booking_charges enable row level security;
revoke all on public.booking_charges from anon, authenticated;
create policy "booking_charges: parties read" on public.booking_charges
  for select to authenticated using (public.is_booking_party(booking_id));
grant select on public.booking_charges to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Late fee
-- ---------------------------------------------------------------------------------------------
-- due_at = return window end (agreed window, after accepted reschedules; no window: the day
-- after end_date at local midnight). late_days = ceil((returned - due - grace) / 24h), 0..max.
-- fee = late_days x round_half_up(daily rate x late_fee_daily_rate_bps), daily rate = rental /
-- rental days. Zero when the owner missed the return, an early return was recorded, or the
-- booking ended no_show / unresolved. Untaxed (api-gaps tax-review).
create function public.booking_compute_late_fee(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c public.platform_config;
  rl public.booking_legs;
  due timestamptz;
  returned timestamptz;
  late interval;
  raw_days integer := 0;
  days integer := 0;
  rental_days integer := greatest(b.end_date - b.start_date, 1);
  per_day integer;
  reason text;
begin
  select * into c from public.platform_config limit 1;
  select * into rl from public.booking_legs l where l.booking_id = b.id and l.leg = 'return';
  due := coalesce(rl.window_end, (b.end_date + 1)::timestamp at time zone public.listing_tz(b.listing_id));
  returned := coalesce(rl.completed_at, now());
  per_day := ((b.rental_cents::bigint * c.late_fee_daily_rate_bps * 2 + rental_days * 10000)
              / (2 * rental_days * 10000))::integer;
  reason := case when rl.owner_missed_at is not null then 'owner_missed_return'
                 when exists (select 1 from public.early_returns e where e.booking_id = b.id) then 'early_return'
                 when b.unresolved_at is not null or b.status in ('no_show', 'unresolved') then 'not_returned_normally' end;
  if reason is null then
    late := returned - due - make_interval(mins => c.late_fee_grace_minutes);
    if late > interval '0' then
      raw_days := ceil(extract(epoch from late) / 86400.0)::integer;
      days := least(raw_days, c.late_fee_max_days);
    end if;
  end if;
  return jsonb_build_object('lateDays', days, 'rawLateDays', raw_days, 'capped', raw_days > days,
                            'perDayCents', per_day, 'feeCents', days * per_day, 'dueAt', due,
                            'returnedAt', returned, 'graceMinutes', c.late_fee_grace_minutes,
                            'zeroReason', reason);
end;
$$;

create function public.booking_record_late_fee(b public.bookings)
returns void language plpgsql security definer set search_path = '' as $$
declare fee jsonb := public.booking_compute_late_fee(b);
begin
  if (fee ->> 'feeCents')::integer > 0 then
    insert into public.booking_charges (booking_id, kind, amount_cents, meta)
    values (b.id, 'late_fee', (fee ->> 'feeCents')::integer, fee)
    on conflict (booking_id, kind) do nothing;
    if found then
      perform public.log_booking_event(b.id, 'late_fee', null, fee);
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Settlement (booking -> completed): capture = min(hold, late fee + renter damage), the rest of
-- the hold is released by that capture; anything above the hold is charged off-session.
-- ---------------------------------------------------------------------------------------------
create function public.booking_settle(b public.bookings)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
  c public.booking_charges;
  avail integer;
  take integer;
  capture integer := 0;
  rest integer := 0;
begin
  if not exists (select 1 from public.booking_charges x where x.booking_id = b.id and x.settled_at is null
                   and x.status = 'pending') then
    return jsonb_build_object('captureCents', 0, 'offSessionCents', 0);
  end if;
  select * into h from public.booking_holds x
   where x.booking_id = b.id and x.status = 'authorized' and x.amount_cents > 0 and x.payment_intent_id is not null
   order by x.seq desc limit 1 for update;
  avail := coalesce(h.amount_cents - coalesce(h.capture_cents, 0), 0);
  for c in select * from public.booking_charges x where x.booking_id = b.id and x.settled_at is null and x.status = 'pending'
            order by (x.kind = 'late_fee') desc, x.created_at for update loop
    take := least(avail, c.amount_cents);
    update public.booking_charges
       set from_hold_cents = take, off_session_cents = c.amount_cents - take,
           hold_id = case when take > 0 then h.id end, settled_at = now(), updated_at = now()
     where id = c.id;
    avail := avail - take;
    capture := capture + take;
    rest := rest + c.amount_cents - take;
  end loop;
  if capture > 0 then
    update public.booking_holds set capture_cents = coalesce(capture_cents, 0) + capture, updated_at = now() where id = h.id;
  end if;
  perform public.log_booking_event(b.id, 'hold_settlement', null,
                                   jsonb_build_object('captureCents', capture, 'offSessionCents', rest));
  return jsonb_build_object('captureCents', capture, 'offSessionCents', rest);
end;
$$;

-- Replaces the status side effects: late fee on return, settlement on completion; a hold that
-- will be captured is not released.
create or replace function public.bookings_after_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.log_booking_event(new.id, 'status:' || new.status::text, (select auth.uid()),
                                   jsonb_build_object('from', old.status));
  if new.status = 'confirmed' and old.status = 'pending_payment' then
    perform public.booking_create_legs(new);
  end if;
  if new.status = 'owner_review' then
    perform public.booking_record_late_fee(new);
  end if;
  if new.status = 'completed' then
    perform public.booking_settle(new);
  end if;
  if new.status in ('completed', 'cancelled', 'no_show', 'expired', 'unresolved') then
    update public.booking_holds
       set status = 'released', cancel_due = payment_intent_id is not null or status = 'pending', updated_at = now()
     where booking_id = new.id and status in ('pending', 'requires_action', 'authorized')
       and coalesce(capture_cents, 0) = 0;
    update public.handoff_pins p set voided_at = now()
      from public.booking_legs l
     where l.id = p.leg_id and l.booking_id = new.id and p.used_at is null and p.voided_at is null;
    update public.reschedule_proposals set status = 'expired', responded_at = now()
     where booking_id = new.id and status = 'pending';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner items for collected amounts, and Stripe's fee on their source charge
-- ---------------------------------------------------------------------------------------------
create function public.charge_owner_item(b public.bookings, p_kind text, p_part text, p_gross integer, p_source text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.platform_config;
begin
  if coalesce(p_gross, 0) <= 0 then return; end if;
  select * into c from public.platform_config limit 1;
  insert into public.owner_transfers (booking_id, owner_id, kind, source_part, source_charge_id, gross_cents,
                                      amount_cents, status, eligible_at, awaiting_fee)
  values (b.id, b.owner_id, p_kind, p_part, p_source, p_gross, p_gross,
          case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, now(),
          c.hold_capture_fee_payer = 'owner')
  on conflict (booking_id, kind, source_part) do nothing;
end;
$$;

-- Splits the fee over the late-fee and damage items sourced from the charge (pro rata by gross,
-- the last item takes the rounding). The owner pays it only when hold_capture_fee_payer = owner.
create function public.apply_charge_fee_to_items(p_charge text, p_fee integer)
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
   where o.source_charge_id = p_charge and o.kind in ('late_fee', 'damage') and o.awaiting_fee;
  if n = 0 then return; end if;
  for t in select o.* from public.owner_transfers o
            where o.source_charge_id = p_charge and o.kind in ('late_fee', 'damage') and o.awaiting_fee
            order by o.kind desc, o.id for update loop
    i := i + 1;
    share := case when i = n then left_ else ((p_fee::bigint * t.gross_cents * 2 + total) / (2 * total))::integer end;
    share := greatest(0, least(share, left_, t.gross_cents));
    left_ := left_ - share;
    if c.hold_capture_fee_payer = 'owner' and t.status in ('accruing', 'scheduled', 'failed') and t.deducted_cents = 0 then
      update public.owner_transfers
         set stripe_fee_cents = share, amount_cents = gross_cents - share, awaiting_fee = false
       where id = t.id;
    else
      update public.owner_transfers set awaiting_fee = false where id = t.id;
    end if;
  end loop;
end;
$$;

-- Stripe's fee on a hold capture or an off-session fee charge (cron result, charge.* webhook).
create function public.record_extra_charge_fee(p_payment_intent text, p_charge_id text, p_fee integer, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
  ch public.booking_charges;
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
    if ch.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
    if ch.stripe_fee_cents is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', ch.booking_id); end if;
    update public.booking_charges set stripe_fee_cents = p_fee, charge_id = coalesce(charge_id, p_charge_id), updated_at = now()
     where id = ch.id;
    p_charge_id := coalesce(ch.charge_id, p_charge_id);
    bid := ch.booking_id;
  end if;
  if p_fee > 0 then
    perform public.ledger_write(bid, null, 'stripe_fee', 'platform', -p_fee, 'stripe_fee:' || p_charge_id, p_actor, p_charge_id);
  end if;
  perform public.apply_charge_fee_to_items(p_charge_id, p_fee);
  return jsonb_build_object('outcome', 'recorded', 'bookingId', bid);
end;
$$;

create or replace function public.record_charge_fee(p_payment_intent text, p_charge_id text, p_fee_cents integer,
                                                    p_actor text default 'webhook')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay public.booking_payments;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into pay from public.booking_payments p where p.payment_intent_id = p_payment_intent for update;
  if pay.booking_id is null then
    return public.record_extra_charge_fee(p_payment_intent, p_charge_id, p_fee_cents, p_actor);
  end if;
  update public.booking_payments
     set charge_id = coalesce(charge_id, p_charge_id),
         stripe_fee_cents = coalesce(stripe_fee_cents, p_fee_cents), updated_at = now()
   where booking_id = pay.booking_id;
  update public.owner_transfers set source_charge_id = p_charge_id
   where booking_id = pay.booking_id and kind = 'rental_share' and source_charge_id is null;
  if p_fee_cents is not null and pay.stripe_fee_cents is null then
    perform public.ledger_write(pay.booking_id, null, 'stripe_fee', 'platform', -p_fee_cents,
                                'stripe_fee:' || p_charge_id, p_actor, p_charge_id);
  end if;
  return jsonb_build_object('outcome', 'recorded', 'bookingId', pay.booking_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Hold captures (cron): paymentIntents.capture(pi, {amount_to_capture}, key capture:<hold id>)
-- ---------------------------------------------------------------------------------------------
create function public.claim_hold_captures(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  for h in select x.* from public.booking_holds x
            where x.status = 'authorized' and x.capture_cents > 0 and x.payment_intent_id is not null
              and (x.capture_claimed_at is null or x.capture_claimed_at < now() - interval '10 minutes')
            order by x.updated_at limit p_limit for update skip locked loop
    update public.booking_holds set capture_claimed_at = now(), capture_attempts = capture_attempts + 1, updated_at = now()
     where id = h.id;
    res := res || jsonb_build_array(jsonb_build_object(
      'holdId', h.id, 'bookingId', h.booking_id, 'paymentIntentId', h.payment_intent_id,
      'amountCents', h.capture_cents, 'idempotencyKey', 'capture:' || h.id, 'attempt', h.capture_attempts + 1));
  end loop;
  return res;
end;
$$;

create function public.record_hold_capture_result(p_hold uuid, p_ok boolean, p_charge_id text default null,
                                                  p_fee_cents integer default null, p_amount_cents integer default null,
                                                  p_error text default null, p_actor text default 'cron')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  h public.booking_holds;
  b public.bookings;
  c public.booking_charges;
  amt integer;
  parts jsonb := '{}'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  select * into b from public.bookings x where x.id = (select booking_id from public.booking_holds where id = p_hold) for update;
  select * into h from public.booking_holds x where x.id = p_hold for update;
  if h.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if h.status = 'captured' then return jsonb_build_object('outcome', 'already_applied', 'bookingId', h.booking_id); end if;
  if h.status <> 'authorized' or coalesce(h.capture_cents, 0) = 0 then
    return jsonb_build_object('outcome', 'ignored', 'bookingId', h.booking_id);
  end if;

  if p_ok then
    amt := coalesce(p_amount_cents, h.capture_cents);
    update public.booking_holds
       set status = 'captured', captured_cents = amt, captured_at = now(), capture_charge_id = p_charge_id,
           cancel_due = false, last_error = null, updated_at = now()
     where id = h.id;
    for c in select * from public.booking_charges x where x.hold_id = h.id and x.from_hold_cents > 0 for update loop
      parts := parts || jsonb_build_object(c.kind, c.from_hold_cents);
      perform public.charge_owner_item(b, c.kind, 'hold', c.from_hold_cents, p_charge_id);
      update public.booking_charges
         set status = case when c.off_session_cents = 0 then 'captured' else status end,
             paid_at = case when c.off_session_cents = 0 then now() else paid_at end, updated_at = now()
       where id = c.id;
    end loop;
    perform public.ledger_write(b.id, b.renter_id, 'hold_capture', 'renter', amt, 'hold_capture:' || h.id, p_actor,
                                p_charge_id, parts);
    if p_fee_cents is not null then
      perform public.record_extra_charge_fee(h.payment_intent_id, p_charge_id, p_fee_cents, p_actor);
    end if;
    perform public.log_booking_event(b.id, 'hold_captured', null, jsonb_build_object('amountCents', amt, 'parts', parts));
    return jsonb_build_object('outcome', 'captured', 'bookingId', b.id);
  end if;

  if h.capture_attempts < cfg.hold_max_attempts then
    update public.booking_holds set capture_claimed_at = null, last_error = left(p_error, 500), updated_at = now()
     where id = h.id;
    return jsonb_build_object('outcome', 'retry', 'bookingId', b.id);
  end if;
  -- The hold can't be captured (e.g. the authorization lapsed): the card is charged instead.
  update public.booking_charges
     set off_session_cents = off_session_cents + from_hold_cents, from_hold_cents = 0, hold_id = null, updated_at = now()
   where hold_id = h.id;
  update public.booking_holds
     set status = 'released', capture_cents = null, cancel_due = true, last_error = left(p_error, 500), updated_at = now()
   where id = h.id;
  perform public.ops_alert('capture_failed', h.id::text, b.id, jsonb_build_object('error', left(p_error, 500)));
  perform public.log_booking_event(b.id, 'hold_capture_failed', null, jsonb_build_object('error', left(p_error, 200)));
  return jsonb_build_object('outcome', 'moved_to_card', 'bookingId', b.id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Off-session charges for what the hold didn't cover (key charge:<id>:<attempt>)
-- ---------------------------------------------------------------------------------------------
create function public.claim_offsession_charges(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.booking_charges;
  b public.bookings;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  for c in select x.* from public.booking_charges x
            where x.settled_at is not null and x.off_session_cents > 0 and x.status in ('pending', 'failed')
              and (x.next_attempt_at is null or x.next_attempt_at <= now())
              and (x.claimed_at is null or x.claimed_at < now() - interval '10 minutes')
              -- The hold part is settled first, so the card amount can't change afterwards.
              and (x.from_hold_cents = 0
                   or exists (select 1 from public.booking_holds h where h.id = x.hold_id and h.status = 'captured'))
            order by x.settled_at limit p_limit for update skip locked loop
    select * into b from public.bookings x where x.id = c.booking_id;
    update public.booking_charges set attempts = attempts + 1, claimed_at = now(), updated_at = now() where id = c.id;
    res := res || jsonb_build_array(jsonb_build_object(
      'chargeId', c.id, 'bookingId', c.booking_id, 'kind', c.kind, 'amountCents', c.off_session_cents,
      'idempotencyKey', 'charge:' || c.id || ':' || (c.attempts + 1), 'attempt', c.attempts + 1,
      'customerId', (select pc.stripe_customer_id from public.payment_customers pc where pc.user_id = b.renter_id),
      'checkoutPaymentIntentId', (select p.payment_intent_id from public.booking_payments p where p.booking_id = b.id)));
  end loop;
  return res;
end;
$$;

-- p_status: succeeded | requires_action | failed.
create function public.record_offsession_result(p_charge uuid, p_status text, p_payment_intent text default null,
                                                p_charge_id text default null, p_fee_cents integer default null,
                                                p_error text default null, p_actor text default 'cron')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  c public.booking_charges;
  b public.bookings;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('succeeded', 'requires_action', 'failed') then perform public.raise_code('invalid_request'); end if;
  select * into cfg from public.platform_config limit 1;
  select * into c from public.booking_charges x where x.id = p_charge for update;
  if c.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  select * into b from public.bookings x where x.id = c.booking_id;
  if c.status in ('succeeded', 'moved_to_balance', 'waived') then
    return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id);
  end if;
  update public.booking_charges set payment_intent_id = coalesce(p_payment_intent, payment_intent_id) where id = c.id;

  if p_status = 'succeeded' then
    update public.booking_charges
       set status = 'succeeded', charge_id = coalesce(p_charge_id, charge_id), paid_at = now(), last_error = null,
           next_attempt_at = null, updated_at = now()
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
    update public.booking_charges set status = 'requires_action', last_error = left(p_error, 500), updated_at = now()
     where id = c.id;
    perform public.log_booking_event(b.id, 'fee_needs_action', null,
                                     jsonb_build_object('chargeId', c.id, 'kind', c.kind, 'amountCents', c.off_session_cents));
    return jsonb_build_object('outcome', 'requires_action', 'bookingId', b.id);
  end if;
  if c.attempts >= cfg.offsession_max_attempts then
    -- 9d turns this into a renter balance.
    update public.booking_charges set status = 'moved_to_balance', last_error = left(p_error, 500), next_attempt_at = null,
           updated_at = now() where id = c.id;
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

-- payment_intent.succeeded: an off-session fee charge the renter confirmed, or a capture the
-- cron didn't record.
create function public.apply_charge_intent_event(o jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.booking_charges;
  h public.booking_holds;
  ref uuid;
begin
  select * into c from public.booking_charges x where x.payment_intent_id = o ->> 'id';
  if c.id is null and o -> 'metadata' ? 'booking_charge_id' then
    begin
      ref := (o -> 'metadata' ->> 'booking_charge_id')::uuid;
    exception when others then ref := null;
    end;
    select * into c from public.booking_charges x where x.id = ref;
  end if;
  if c.id is not null then
    return public.record_offsession_result(c.id, 'succeeded', o ->> 'id', o ->> 'latest_charge', null, null, 'webhook');
  end if;
  select * into h from public.booking_holds x where x.payment_intent_id = o ->> 'id';
  if h.id is not null and h.status = 'authorized' and h.capture_cents > 0 then
    return public.record_hold_capture_result(h.id, true, o ->> 'latest_charge', null,
                                             (o ->> 'amount_received')::integer, null, 'webhook');
  end if;
  return jsonb_build_object('outcome', 'ignored');
end;
$$;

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

-- Renter's confirmation page for an off-session fee charge the bank wants confirmed.
create function public.charge_action_context(target uuid, p_charge uuid, renter uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('bookingId', b.id, 'chargeId', c.id, 'kind', c.kind, 'status', c.status,
                            'amountCents', c.off_session_cents,
                            'paymentIntentId', case when c.status = 'requires_action' then c.payment_intent_id end)
    from public.booking_charges c join public.bookings b on b.id = c.booking_id
   where c.id = p_charge and b.id = target and b.renter_id = renter and public.is_privileged_caller();
$$;

-- ---------------------------------------------------------------------------------------------
-- Damage claims
-- ---------------------------------------------------------------------------------------------
create table public.damage_claims (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings (id) on delete restrict,
  owner_id uuid not null references public.profiles (id),
  renter_id uuid not null references public.profiles (id),
  condition_report_id uuid references public.condition_reports (id),
  amount_cents integer not null check (amount_cents > 0),
  -- Snapshots at filing: the cap, the declared value and the booking's protection terms.
  max_cents integer not null check (max_cents >= 0),
  item_value_cents integer not null check (item_value_cents >= 0),
  protected boolean not null,
  deductible_cents integer not null default 0 check (deductible_cents >= 0),
  coverage_cents integer not null default 0 check (coverage_cents >= 0),
  -- The split of amount_cents (shown to the renter), then of payable_cents at settlement.
  renter_cents integer not null default 0 check (renter_cents >= 0),
  waiver_cents integer not null default 0 check (waiver_cents >= 0),
  payable_cents integer check (payable_cents >= 0),
  documented_loss_cents integer check (documented_loss_cents >= 0),
  needs_evidence boolean not null default false,
  loss_kind text check (loss_kind in ('repair', 'replacement')),
  description text not null check (char_length(description) between 1 and 2000),
  status text not null default 'open'
    check (status in ('open', 'accepted', 'disputed', 'expired', 'manual_review', 'withdrawn', 'resolved')),
  renter_response text check (renter_response in ('accept', 'dispute')),
  respond_by timestamptz not null,
  responded_at timestamptz,
  renter_note text check (char_length(renter_note) <= 2000),
  resolved_note text,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (amount_cents <= max_cents),
  check (not needs_evidence or loss_kind is not null)
);
create index damage_claims_open_idx on public.damage_claims (respond_by) where status = 'open';

create table public.damage_claim_evidence (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references public.damage_claims (id) on delete cascade,
  kind text not null check (kind in ('repair_quote', 'invoice', 'receipt', 'comparable_listing')),
  storage_path text unique,
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 2000)),
  amount_cents integer check (amount_cents >= 0),
  note text check (char_length(note) <= 500),
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  check ((storage_path is null) <> (url is null)),
  check (kind <> 'comparable_listing' or url is not null)
);
create index damage_claim_evidence_claim_idx on public.damage_claim_evidence (claim_id, created_at);

alter table public.damage_claims enable row level security;
alter table public.damage_claim_evidence enable row level security;
revoke all on public.damage_claims, public.damage_claim_evidence from anon, authenticated;
create policy "damage_claims: parties read" on public.damage_claims
  for select to authenticated using ((select auth.uid()) in (owner_id, renter_id));
create policy "damage_claim_evidence: parties read" on public.damage_claim_evidence
  for select to authenticated using (exists (select 1 from public.damage_claims c where c.id = claim_id
                                              and (select auth.uid()) in (c.owner_id, c.renter_id)));
grant select on public.damage_claims, public.damage_claim_evidence to authenticated;

-- Private bucket: claim-evidence/<booking id>/<file>; both parties read, the owner uploads.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('claim-evidence', 'claim-evidence', false, 5242880,
        array['image/webp', 'image/jpeg', 'image/png', 'application/pdf'])
on conflict (id) do nothing;

create function public.claim_evidence_folder_owner(object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select split_part(object_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.bookings b where b.id = split_part(object_name, '/', 1)::uuid
                  and b.owner_id = (select auth.uid()));
$$;
create policy "claim-evidence: parties read" on storage.objects
  for select to authenticated using (bucket_id = 'claim-evidence' and public.handoff_photo_folder_party(name));
create policy "claim-evidence: owner upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'claim-evidence' and public.claim_evidence_folder_owner(name));

-- Cap and protection terms for a booking (snapshots, never today's config).
-- Without protection: the declared item value. With protection: min(item value, deductible + coverage).
-- Bookings from before item values were required fall back to the hold amount.
create function public.damage_claim_limits(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c public.platform_config;
  item integer := coalesce(b.item_value_cents, b.hold_cents, 0);
  prot boolean := b.protection_cents > 0 and b.protection_terms is not null;
  ded integer := coalesce((b.protection_terms ->> 'deductibleCents')::integer, 0);
  cov integer := coalesce((b.protection_terms ->> 'coverageCents')::integer, 0);
begin
  select * into c from public.platform_config limit 1;
  return jsonb_build_object(
    'minCents', c.damage_claim_min_cents,
    'maxCents', case when prot then least(item, ded + cov) else item end,
    'autoMaxCents', c.damage_auto_max_cents, 'itemValueCents', item, 'protected', prot,
    'deductibleCents', case when prot then ded end, 'coverageCents', case when prot then cov end,
    'responseHours', c.damage_response_hours);
end;
$$;

-- Renter part and waiver part of an amount: protected renters pay at most the deductible, the
-- platform pays the owner the rest up to the coverage.
create function public.damage_claim_split(p_protected boolean, p_deductible integer, p_coverage integer, p_amount integer)
returns jsonb language sql immutable set search_path = '' as $$
  select case when p_protected
              then jsonb_build_object('renterCents', least(p_amount, p_deductible),
                                      'waiverCents', least(greatest(p_amount - p_deductible, 0), p_coverage))
              else jsonb_build_object('renterCents', p_amount, 'waiverCents', 0) end;
$$;

-- Waiver payouts vs protection fees over the alert window; ops alert when payouts are higher.
create function public.protection_shortfall_check()
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c public.platform_config;
  since timestamptz;
  paid bigint;
  fees bigint;
begin
  select * into c from public.platform_config limit 1;
  since := now() - make_interval(days => c.protection_alert_window_days);
  select coalesce(sum(o.gross_cents), 0) into paid from public.owner_transfers o
   where o.kind = 'waiver' and o.status <> 'cancelled' and o.created_at >= since;
  select coalesce(sum(b.protection_cents), 0)
         - coalesce((select sum(coalesce((r.parts ->> 'protection')::integer, 0)) from public.payment_refunds r
                      where r.created_at >= since and r.status <> 'failed'), 0)
    into fees
    from public.bookings b join public.booking_payments p on p.booking_id = b.id
   where p.payment_intent_id is not null and p.paid_at >= since;
  if paid > fees then
    perform public.ops_alert('protection_shortfall', to_char(now(), 'YYYY-MM-DD'), null,
                             jsonb_build_object('waiverPayoutsCents', paid, 'protectionFeesCents', fees,
                                                'windowDays', c.protection_alert_window_days));
    return true;
  end if;
  return false;
end;
$$;

-- Settles a claim at `payable`: the renter part goes to settlement (hold, then card), the waiver
-- part is an owner item from the platform balance, and the booking completes.
create function public.damage_claim_settle(p_claim uuid, p_payable integer, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cl public.damage_claims;
  b public.bookings;
  split jsonb;
  renter integer;
  waiver integer;
begin
  select * into b from public.bookings x where x.id = (select booking_id from public.damage_claims where id = p_claim) for update;
  select * into cl from public.damage_claims x where x.id = p_claim for update;
  if cl.settled_at is not null then return jsonb_build_object('outcome', 'already_settled'); end if;
  split := public.damage_claim_split(cl.protected, cl.deductible_cents, cl.coverage_cents, p_payable);
  renter := (split ->> 'renterCents')::integer;
  waiver := (split ->> 'waiverCents')::integer;
  update public.damage_claims
     set status = p_status, payable_cents = p_payable, renter_cents = renter, waiver_cents = waiver,
         settled_at = now(), updated_at = now()
   where id = cl.id;
  if renter > 0 then
    insert into public.booking_charges (booking_id, kind, amount_cents, meta)
    values (b.id, 'damage', renter, jsonb_build_object('claimId', cl.id, 'payableCents', p_payable))
    on conflict (booking_id, kind) do nothing;
  end if;
  if waiver > 0 then
    insert into public.owner_transfers (booking_id, owner_id, kind, source_part, source_charge_id, gross_cents,
                                        amount_cents, status, eligible_at)
    values (b.id, b.owner_id, 'waiver', 'main', null, waiver, waiver,
            case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, now())
    on conflict (booking_id, kind, source_part) do nothing;
    perform public.protection_shortfall_check();
  end if;
  perform public.log_booking_event(b.id, 'damage_claim_settled', null,
    jsonb_build_object('claimId', cl.id, 'status', p_status, 'payableCents', p_payable,
                       'renterCents', renter, 'waiverCents', waiver));
  if b.status = 'owner_review' then
    update public.bookings set status = 'completed' where id = b.id;
  end if;
  return jsonb_build_object('outcome', 'settled', 'renterCents', renter, 'waiverCents', waiver);
end;
$$;

-- Accepted or expired: small claims settle at the claimed amount, large ones go to manual review.
create function public.damage_claim_agreed(p_claim uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  cl public.damage_claims;
  c public.platform_config;
begin
  select * into c from public.platform_config limit 1;
  select * into cl from public.damage_claims x where x.id = p_claim;
  if cl.amount_cents > c.damage_auto_max_cents then
    update public.damage_claims set status = 'manual_review', updated_at = now() where id = cl.id;
    perform public.ops_alert('damage_manual_review', cl.id::text, cl.booking_id,
                             jsonb_build_object('reason', 'above_auto_max', 'amountCents', cl.amount_cents,
                                                'renterResponse', cl.renter_response));
  else
    perform public.damage_claim_settle(cl.id, cl.amount_cents, cl.status);
  end if;
end;
$$;

-- Owner, during owner_review before review_ends_at. Keeps the hold (report_damage).
create function public.file_damage_claim(target uuid, p_amount integer, p_description text, p_photos text[],
                                         p_loss_kind text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  c public.platform_config;
  lim jsonb;
  needs boolean;
  rid uuid;
  split jsonb;
begin
  select * into c from public.platform_config limit 1;
  if (select auth.uid()) <> b.owner_id then perform public.raise_code('not_allowed'); end if;
  if exists (select 1 from public.damage_claims x where x.booking_id = b.id) then perform public.raise_code('claim_exists'); end if;
  if not (public.get_handoff_state(target) -> 'actions' ? 'report_damage') then perform public.raise_code('not_allowed'); end if;
  lim := public.damage_claim_limits(b);
  if p_amount is null or p_amount < (lim ->> 'minCents')::integer then
    perform public.raise_code('claim_too_small', jsonb_build_object('minCents', (lim ->> 'minCents')::integer));
  end if;
  if p_amount > (lim ->> 'maxCents')::integer then
    perform public.raise_code('claim_above_max', jsonb_build_object('maxCents', (lim ->> 'maxCents')::integer));
  end if;
  if p_loss_kind is not null and p_loss_kind not in ('repair', 'replacement') then perform public.raise_code('invalid_request'); end if;
  needs := p_amount > c.damage_auto_max_cents;
  if needs and p_loss_kind is null then perform public.raise_code('loss_kind_required'); end if;
  perform public.report_damage(target, p_description, p_photos);
  select r.id into rid from public.condition_reports r where r.booking_id = b.id and r.kind = 'damage'
   order by r.created_at desc limit 1;
  split := public.damage_claim_split((lim ->> 'protected')::boolean, coalesce((lim ->> 'deductibleCents')::integer, 0),
                                     coalesce((lim ->> 'coverageCents')::integer, 0), p_amount);
  insert into public.damage_claims (booking_id, owner_id, renter_id, condition_report_id, amount_cents, max_cents,
                                    item_value_cents, protected, deductible_cents, coverage_cents, renter_cents,
                                    waiver_cents, needs_evidence, loss_kind, description, respond_by)
  values (b.id, b.owner_id, b.renter_id, rid, p_amount, (lim ->> 'maxCents')::integer,
          (lim ->> 'itemValueCents')::integer, (lim ->> 'protected')::boolean,
          coalesce((lim ->> 'deductibleCents')::integer, 0), coalesce((lim ->> 'coverageCents')::integer, 0),
          (split ->> 'renterCents')::integer, (split ->> 'waiverCents')::integer, needs, p_loss_kind,
          btrim(p_description), now() + make_interval(hours => c.damage_response_hours));
  perform public.log_booking_event(b.id, 'damage_claim_filed', (select auth.uid()),
                                   jsonb_build_object('amountCents', p_amount, 'needsEvidence', needs));
  return public.get_handoff_state(b.id);
end;
$$;

-- Renter, while open and before respond_by.
create function public.respond_damage_claim(target uuid, p_response text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  cl public.damage_claims;
begin
  select * into cl from public.damage_claims x where x.booking_id = b.id for update;
  if cl.id is null then perform public.raise_code('claim_not_found'); end if;
  if (select auth.uid()) <> cl.renter_id then perform public.raise_code('not_allowed'); end if;
  if cl.status <> 'open' then perform public.raise_code('claim_closed'); end if;
  if now() >= cl.respond_by then perform public.raise_code('response_window_closed'); end if;
  if p_response not in ('accept', 'dispute') then perform public.raise_code('invalid_request'); end if;
  update public.damage_claims
     set status = case when p_response = 'accept' then 'accepted' else 'manual_review' end,
         renter_response = p_response, responded_at = now(), renter_note = nullif(btrim(coalesce(p_note, '')), ''),
         updated_at = now()
   where id = cl.id;
  perform public.log_booking_event(b.id, 'damage_claim_' || case when p_response = 'accept' then 'accepted' else 'disputed' end,
                                   (select auth.uid()));
  if p_response = 'accept' then
    perform public.damage_claim_agreed(cl.id);
  else
    perform public.ops_alert('damage_manual_review', cl.id::text, b.id,
                             jsonb_build_object('reason', 'disputed', 'amountCents', cl.amount_cents));
  end if;
  return public.get_handoff_state(b.id);
end;
$$;

-- Owner, while open: the claim goes and the booking completes (a late fee still settles).
create function public.withdraw_damage_claim(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  cl public.damage_claims;
begin
  select * into cl from public.damage_claims x where x.booking_id = b.id for update;
  if cl.id is null then perform public.raise_code('claim_not_found'); end if;
  if (select auth.uid()) <> cl.owner_id then perform public.raise_code('not_allowed'); end if;
  if cl.status <> 'open' then perform public.raise_code('claim_closed'); end if;
  update public.damage_claims set status = 'withdrawn', settled_at = now(), updated_at = now() where id = cl.id;
  perform public.log_booking_event(b.id, 'damage_claim_withdrawn', (select auth.uid()));
  if b.status = 'owner_review' then update public.bookings set status = 'completed' where id = b.id; end if;
  return public.get_handoff_state(b.id);
end;
$$;

-- Owner adds evidence (open or manual review); the renter can see it.
create function public.add_damage_claim_evidence(target uuid, p_kind text, p_path text default null,
                                                 p_url text default null, p_amount integer default null,
                                                 p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  cl public.damage_claims;
begin
  select * into cl from public.damage_claims x where x.booking_id = b.id for update;
  if cl.id is null then perform public.raise_code('claim_not_found'); end if;
  if (select auth.uid()) <> cl.owner_id then perform public.raise_code('not_allowed'); end if;
  if cl.status not in ('open', 'manual_review') then perform public.raise_code('claim_closed'); end if;
  if p_kind not in ('repair_quote', 'invoice', 'receipt', 'comparable_listing')
     or (p_path is null) = (p_url is null) or (p_kind = 'comparable_listing' and p_url is null)
     or (p_url is not null and p_url !~ '^https://') or coalesce(p_amount, 0) < 0 then
    perform public.raise_code('invalid_request');
  end if;
  if p_path is not null and (split_part(p_path, '/', 1) <> b.id::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'claim-evidence' and o.name = p_path)
       or exists (select 1 from public.damage_claim_evidence e where e.storage_path = p_path)) then
    perform public.raise_code('photo_invalid');
  end if;
  insert into public.damage_claim_evidence (claim_id, kind, storage_path, url, amount_cents, note, uploaded_by)
  values (cl.id, p_kind, p_path, p_url, p_amount, nullif(btrim(coalesce(p_note, '')), ''), (select auth.uid()));
  perform public.log_booking_event(b.id, 'damage_claim_evidence', (select auth.uid()), jsonb_build_object('kind', p_kind));
  return public.get_handoff_state(b.id);
end;
$$;

-- Renter adds a note while the claim is in manual review.
create function public.damage_claim_renter_note(target uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  cl public.damage_claims;
begin
  select * into cl from public.damage_claims x where x.booking_id = b.id for update;
  if cl.id is null then perform public.raise_code('claim_not_found'); end if;
  if (select auth.uid()) <> cl.renter_id then perform public.raise_code('not_allowed'); end if;
  if cl.status <> 'manual_review' then perform public.raise_code('claim_closed'); end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then perform public.raise_code('note_required'); end if;
  update public.damage_claims set renter_note = left(btrim(p_note), 2000), updated_at = now() where id = cl.id;
  return public.get_handoff_state(b.id);
end;
$$;

-- Cron: open claims past respond_by count as accepted.
create function public.expire_damage_claims(p_limit integer default 50)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  cl public.damage_claims;
  n integer := 0;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  for cl in select x.* from public.damage_claims x where x.status = 'open' and x.respond_by <= now()
             order by x.respond_by limit p_limit for update skip locked loop
    update public.damage_claims set status = 'expired', updated_at = now() where id = cl.id;
    perform public.log_booking_event(cl.booking_id, 'damage_claim_expired');
    perform public.damage_claim_agreed(cl.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Support only (SQL editor). payable = min(documented loss, declared value, claimed amount);
-- large claims need evidence first. See api-gaps damage-dispute.
create function public.resolve_damage_claim(p_claim uuid, p_documented_loss_cents integer, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cl public.damage_claims;
  payable integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cl from public.damage_claims x where x.id = p_claim for update;
  if cl.id is null then perform public.raise_code('claim_not_found'); end if;
  if cl.status <> 'manual_review' then perform public.raise_code('claim_closed'); end if;
  if p_documented_loss_cents is null or p_documented_loss_cents < 0 or nullif(btrim(coalesce(p_note, '')), '') is null then
    perform public.raise_code('invalid_request');
  end if;
  if cl.needs_evidence and not exists (select 1 from public.damage_claim_evidence e where e.claim_id = cl.id) then
    perform public.raise_code('evidence_required');
  end if;
  payable := least(p_documented_loss_cents, cl.item_value_cents, cl.amount_cents);
  update public.damage_claims set documented_loss_cents = p_documented_loss_cents, resolved_note = btrim(p_note)
   where id = cl.id;
  return public.damage_claim_settle(cl.id, payable, 'resolved');
end;
$$;

-- What the handoff view shows of the claim; actions follow the same rules as the functions.
create function public.damage_claim_view(b public.bookings, me uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', cl.id, 'status', cl.status, 'amountCents', cl.amount_cents, 'maxCents', cl.max_cents,
    'itemValueCents', cl.item_value_cents, 'protected', cl.protected,
    'deductibleCents', case when cl.protected then cl.deductible_cents end,
    'renterCents', cl.renter_cents, 'waiverCents', cl.waiver_cents, 'payableCents', cl.payable_cents,
    'needsEvidence', cl.needs_evidence, 'lossKind', cl.loss_kind, 'description', cl.description,
    'respondBy', cl.respond_by, 'respondedAt', cl.responded_at, 'renterResponse', cl.renter_response,
    'renterNote', cl.renter_note, 'settledAt', cl.settled_at,
    'photos', coalesce((select jsonb_agg(p.path order by p.created_at) from public.condition_photos p
                         where p.report_id = cl.condition_report_id), '[]'::jsonb),
    'evidence', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'path', e.storage_path,
                                                              'url', e.url, 'amountCents', e.amount_cents,
                                                              'note', e.note, 'createdAt', e.created_at)
                                           order by e.created_at)
                            from public.damage_claim_evidence e where e.claim_id = cl.id), '[]'::jsonb),
    'actions', to_jsonb(array_remove(array[
      case when me = cl.renter_id and cl.status = 'open' and now() < cl.respond_by then 'respond' end,
      case when me = cl.owner_id and cl.status = 'open' then 'withdraw' end,
      case when me = cl.owner_id and cl.status in ('open', 'manual_review') then 'add_evidence' end,
      case when me = cl.renter_id and cl.status = 'manual_review' then 'add_note' end], null)))
    from public.damage_claims cl where cl.booking_id = b.id;
$$;

create function public.booking_charges_view(b public.bookings, me uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'kind', c.kind, 'amountCents', c.amount_cents, 'fromHoldCents', c.from_hold_cents,
           'cardCents', c.off_session_cents, 'status', c.status,
           'lateDays', (c.meta ->> 'lateDays')::integer,
           'needsAction', c.status = 'requires_action' and me = b.renter_id) order by c.created_at), '[]'::jsonb)
    from public.booking_charges c where c.booking_id = b.id;
$$;

do $$
declare
  src text := pg_get_functiondef('public.get_handoff_state(uuid)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, '''actions'', to_jsonb(acts),',
    '''actions'', to_jsonb(acts), ''damageClaim'', public.damage_claim_view(b, me), '
    || '''claimLimits'', case when ''report_damage'' = any(acts) then public.damage_claim_limits(b) end, '
    || '''charges'', public.booking_charges_view(b, me),');
  if fixed = src then raise exception 'get_handoff_state: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Early return hook: refund for unused days, 0 while early_return_refund_enabled is off.
-- ---------------------------------------------------------------------------------------------
create function public.booking_early_return_refund_cents(b public.bookings)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare
  c public.platform_config;
  e public.early_returns;
  days integer := greatest(b.end_date - b.start_date, 1);
  unused integer;
  rental bigint := b.rental_cents - b.discount_cents;
begin
  select * into c from public.platform_config limit 1;
  if not c.early_return_refund_enabled then return 0; end if;
  select * into e from public.early_returns x where x.booking_id = b.id;
  if e.freed_from_date is null then return 0; end if;
  unused := b.last_day - e.freed_from_date + 1;
  if unused <= 0 then return 0; end if;
  return least(rental, (rental * unused * 2 + days) / (2 * days))::integer;
end;
$$;

create or replace function public.record_early_return(target uuid, p_returned_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  freed date;
  rental integer;
  parts jsonb;
begin
  select * into b from public.bookings x where x.id = target;
  freed := (p_returned_at at time zone public.listing_tz(b.listing_id))::date + 1;
  if freed > b.last_day then return; end if;
  insert into public.early_returns (booking_id, requested_by, returned_at, freed_from_date)
  values (b.id, coalesce((select auth.uid()), b.renter_id), p_returned_at, freed)
  on conflict (booking_id) do update set returned_at = excluded.returned_at, freed_from_date = excluded.freed_from_date;
  update public.bookings set stock_last_day = greatest(freed - 1, start_date) where id = b.id;
  select * into b from public.bookings x where x.id = target;
  rental := public.booking_early_return_refund_cents(b);
  if rental > 0 then
    parts := jsonb_build_object('rental', rental);
    parts := parts || jsonb_build_object('tax', public.booking_tax_refund_cents(b, parts));
    perform public.booking_queue_refund(b, rental + (parts ->> 'tax')::integer, 'early_return', false, rental, parts);
  end if;
  perform public.log_booking_event(b.id, 'early_return', null,
                                   jsonb_build_object('freedFromDate', freed, 'refundRentalCents', rental));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Money check: hold captures and fee charges in, their owner items and waiver payouts out.
--   charged + collected - refunded - stripe_fees = owner_transferred + owner_pending + platform_retained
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
         coalesce(sum(amount_cents) filter (where kind in ('hold_capture', 'fee_charge')), 0)
    into cash, refunded, fees, transferred, collected
    from public.money_ledger where booking_id = target;
  select coalesce(sum(r.owner_cents), 0) into owner_refunded
    from public.payment_refunds r where r.booking_id = target and r.status = 'created';
  select coalesce(sum(a.amount_cents), 0) into deducted
    from public.owner_deduction_applications a join public.owner_transfers o on o.id = a.owner_transfer_id
   where o.booking_id = target and o.status = 'transferred';
  select * into share from public.owner_transfers o where o.booking_id = target and o.kind = 'rental_share';
  pending := coalesce((select sum(o.amount_cents + o.deducted_cents) from public.owner_transfers o
                        where o.booking_id = target and o.status not in ('transferred', 'cancelled')), 0);
  -- Owner side of the extra items (late fee, damage, waiver): gross less the owner's Stripe fee.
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
    retained := retained + collected - extra;
  end if;
  return jsonb_build_object(
    'ok', cash = transferred + pending + retained,
    'net', cash, 'refunded', refunded, 'stripeFees', fees, 'collected', collected, 'ownerTransferred', transferred,
    'ownerPending', pending, 'platformRetained', retained);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public.payment_refunds_tax_part(),
  public.booking_full_refund_parts(public.bookings),
  public.owner_missed_return_parts(public.bookings, integer),
  public.booking_compute_late_fee(public.bookings),
  public.booking_record_late_fee(public.bookings),
  public.booking_settle(public.bookings),
  public.charge_owner_item(public.bookings, text, text, integer, text),
  public.apply_charge_fee_to_items(text, integer),
  public.record_extra_charge_fee(text, text, integer, text),
  public.claim_hold_captures(integer),
  public.record_hold_capture_result(uuid, boolean, text, integer, integer, text, text),
  public.claim_offsession_charges(integer),
  public.record_offsession_result(uuid, text, text, text, integer, text, text),
  public.apply_charge_intent_event(jsonb),
  public.charge_action_context(uuid, uuid, uuid),
  public.claim_evidence_folder_owner(text),
  public.damage_claim_limits(public.bookings),
  public.damage_claim_split(boolean, integer, integer, integer),
  public.protection_shortfall_check(),
  public.damage_claim_settle(uuid, integer, text),
  public.damage_claim_agreed(uuid),
  public.file_damage_claim(uuid, integer, text, text[], text),
  public.respond_damage_claim(uuid, text, text),
  public.withdraw_damage_claim(uuid),
  public.add_damage_claim_evidence(uuid, text, text, text, integer, text),
  public.damage_claim_renter_note(uuid, text),
  public.expire_damage_claims(integer),
  public.resolve_damage_claim(uuid, integer, text),
  public.damage_claim_view(public.bookings, uuid),
  public.booking_charges_view(public.bookings, uuid),
  public.booking_early_return_refund_cents(public.bookings)
from public, anon, authenticated;
-- Damage is reported through file_damage_claim only (it calls report_damage).
revoke execute on function public.report_damage(uuid, text, text[]) from authenticated;

grant execute on function public.claim_evidence_folder_owner(text) to authenticated;
grant execute on function
  public.file_damage_claim(uuid, integer, text, text[], text),
  public.respond_damage_claim(uuid, text, text),
  public.withdraw_damage_claim(uuid),
  public.add_damage_claim_evidence(uuid, text, text, text, integer, text),
  public.damage_claim_renter_note(uuid, text)
to authenticated;
grant execute on function
  public.claim_hold_captures(integer),
  public.record_hold_capture_result(uuid, boolean, text, integer, integer, text, text),
  public.claim_offsession_charges(integer),
  public.record_offsession_result(uuid, text, text, text, integer, text, text),
  public.charge_action_context(uuid, uuid, uuid),
  public.expire_damage_claims(integer)
to service_role;
