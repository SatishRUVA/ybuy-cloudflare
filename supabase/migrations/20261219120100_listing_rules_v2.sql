-- =============================================================================================
-- Phase 12a: listing rules v2 (docs/listing-rules.md). Database side only.
--
-- * platform_config: pricing, window, handoff and bidding keys; exposed in get_app_config.
-- * listings: a listing window (opens_on .. closes_on), notice, open weekdays, turnaround days;
--   status `closed` when the window ends (cron), listing_reopen for another window.
-- * Pricing: weekly / monthly discount on listing_pricing (generic tiers are no longer written;
--   existing tiers are copied once). Quote inputs and the listing detail read the new columns.
-- * Booking rules (window, weekday, notice, same-day lead, turnaround) in create_booking, the
--   calendar RPC, the slot RPCs and the quote inputs.
-- * Handoff: pickup hours from presets or custom ranges; delivery is one round-trip fee
--   (delivery_fee_cents); the one-way trip fee and round-trip discount are no longer written.
-- * Publishing no longer needs payouts; only owners whose payouts were on and then turned off
--   are paused. Earnings stay held (owner_transfers `accruing`) until payouts are on.
-- * Bidding: opened only on published listings; per-day bids between floor and cap of the daily
--   rate; Book now at the cap ends the auction; closes before the first pickup; pickup only.
--   Existing auctions keep their old rules (no floor/cap snapshot).
-- Errors use SQLSTATE P0001 with a stable code as the message.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column weekly_discount_min_days integer not null default 7 check (weekly_discount_min_days between 2 and 365),
  add column monthly_discount_min_days integer not null default 30 check (monthly_discount_min_days between 2 and 365),
  add column suggested_rate_bps integer not null default 400 check (suggested_rate_bps between 1 and 10000),
  add column suggested_rate_min_cents integer not null default 500 check (suggested_rate_min_cents >= 0),
  add column listing_max_advance_days integer not null default 180 check (listing_max_advance_days between 0 and 730),
  add column listing_max_open_days integer not null default 30 check (listing_max_open_days between 1 and 365),
  add column listing_notice_options integer[] not null default array[0, 1, 2]
    check (cardinality(listing_notice_options) between 1 and 10 and 0 <= all (listing_notice_options)
           and 30 >= all (listing_notice_options)),
  add column same_day_min_lead_minutes integer not null default 120 check (same_day_min_lead_minutes between 0 and 1440),
  add column handoff_presets jsonb not null default '[
      {"id": "mornings", "label": "Mornings", "open": "08:00", "close": "12:00"},
      {"id": "afternoons", "label": "Afternoons", "open": "12:00", "close": "17:00"},
      {"id": "evenings", "label": "Evenings", "open": "17:00", "close": "21:00"}]'::jsonb
    check (jsonb_typeof(handoff_presets) = 'array'),
  add column max_turnaround_days integer not null default 2 check (max_turnaround_days between 0 and 14),
  add column bid_min_start_days integer not null default 2 check (bid_min_start_days between 0 and 60),
  add column bid_floor_bps integer not null default 7000 check (bid_floor_bps between 1 and 10000),
  add column bid_cap_bps integer not null default 13000 check (bid_cap_bps between 10000 and 100000),
  add column bid_increment_cents integer not null default 100 check (bid_increment_cents >= 1),
  add column bid_close_before_pickup_hours integer not null default 24 check (bid_close_before_pickup_hours between 1 and 168),
  add column listing_close_reminder_days integer not null default 3 check (listing_close_reminder_days between 0 and 30),
  add constraint platform_config_discount_days_order check (weekly_discount_min_days < monthly_discount_min_days);

comment on column public.platform_config.pickup_window_minutes is
  'Pickup window length (listing-rules pickup_slot_minutes). Exposed as listing.handoff.pickupSlotMinutes.';

-- 2-hour delivery windows; one handoff at a time unless the owner raises it.
update public.platform_config set delivery_slot_minutes = 120, default_slot_capacity = 1, updated_at = now() where id;

-- ---------------------------------------------------------------------------------------------
-- Payout accounts: remember whether payouts were ever on (only those owners are paused later)
-- ---------------------------------------------------------------------------------------------
alter table public.owner_payout_accounts add column payouts_enabled_once boolean not null default false;
update public.owner_payout_accounts set payouts_enabled_once = true where details_submitted and payouts_enabled;

create function public.owner_payout_accounts_once()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.details_submitted and new.payouts_enabled then
    new.payouts_enabled_once := true;
  elsif tg_op = 'UPDATE' then
    new.payouts_enabled_once := old.payouts_enabled_once or new.payouts_enabled_once;
  end if;
  return new;
end;
$$;
create trigger owner_payout_accounts_once before insert or update on public.owner_payout_accounts
  for each row execute function public.owner_payout_accounts_once();

-- True when the owner's payouts were on and are now off (Stripe disabled them).
create function public.owner_payouts_lost(p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.owner_payout_accounts a
                  where a.owner_id = p_owner and a.payouts_enabled_once
                    and not (a.details_submitted and a.payouts_enabled));
$$;

-- ---------------------------------------------------------------------------------------------
-- Listings: window, notice, open weekdays, turnaround
-- ---------------------------------------------------------------------------------------------
alter table public.listings
  add column opens_on date,
  add column closes_on date,
  add column notice_days smallint not null default 0 check (notice_days between 0 and 30),
  add column available_weekdays smallint[] not null default array[0, 1, 2, 3, 4, 5, 6]::smallint[]
    check (cardinality(available_weekdays) between 1 and 7
           and available_weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  add column turnaround_days smallint not null default 0 check (turnaround_days between 0 and 14),
  -- When the "closes soon" reminder was queued for the current window.
  add column close_reminder_at timestamptz,
  add constraint listings_window_pair check ((opens_on is null) = (closes_on is null)),
  add constraint listings_window_order check (closes_on >= opens_on);
comment on column public.listings.opens_on is 'First day of the listing window (listing-local date). Null: legacy, no window.';
comment on column public.listings.closes_on is 'Last day a rental can start; the return may be the day after.';
create index listings_closes_on_idx on public.listings (closes_on) where status = 'published';

-- Bidding no longer makes the whole listing pickup-only: auctions themselves are pickup-only.
alter table public.listings drop constraint listings_bidding_pickup_only;
create or replace function public.listings_normalize()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'paused' then
    new.paused_reason := coalesce(new.paused_reason, 'owner');
  else
    new.paused_reason := null;
  end if;
  return new;
end;
$$;

create function public.listing_today(target uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone public.listing_tz(target))::date;
$$;

-- Config limits on the window (direct draft writes and the RPCs alike). Checked when it changes.
create function public.listings_window_check()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  today date;
begin
  select * into cfg from public.platform_config;
  today := (now() at time zone coalesce(new.timezone, cfg.default_listing_timezone))::date;
  if new.opens_on is not null and (tg_op = 'INSERT' or new.opens_on is distinct from old.opens_on
                                   or new.closes_on is distinct from old.closes_on) then
    if new.closes_on - new.opens_on + 1 > cfg.listing_max_open_days then
      raise exception 'listing window cannot exceed % days', cfg.listing_max_open_days using errcode = 'check_violation';
    end if;
    if (tg_op = 'INSERT' or new.opens_on is distinct from old.opens_on)
       and new.opens_on > today + cfg.listing_max_advance_days then
      raise exception 'listing cannot open more than % days ahead', cfg.listing_max_advance_days
        using errcode = 'check_violation';
    end if;
  end if;
  if (tg_op = 'INSERT' or new.notice_days is distinct from old.notice_days)
     and not (new.notice_days = any (cfg.listing_notice_options)) then
    raise exception 'notice must be one of %', cfg.listing_notice_options using errcode = 'check_violation';
  end if;
  if (tg_op = 'INSERT' or new.turnaround_days is distinct from old.turnaround_days)
     and new.turnaround_days > cfg.max_turnaround_days then
    raise exception 'time between rentals cannot exceed % days', cfg.max_turnaround_days using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger listings_window_check before insert or update on public.listings
  for each row execute function public.listings_window_check();

-- Reopening a closed listing with the same value skips the value review it already passed.
create or replace function public.listings_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  tier_outcome public.listing_value_outcome;
  photo_count integer;
  privileged boolean := public.is_privileged_caller();
begin
  if tg_op = 'UPDATE' and new.owner_id <> old.owner_id then
    raise exception 'listing owner cannot change' using errcode = 'check_violation';
  end if;

  if new.status = 'pending_review' and not privileged
     and (tg_op = 'INSERT' or old.status <> 'pending_review') then
    raise exception 'status pending_review is set by the platform' using errcode = 'check_violation';
  end if;

  if new.status = 'published' and not privileged
     and (tg_op = 'INSERT' or old.status <> 'published' or old.item_value_cents <> new.item_value_cents)
     and not (tg_op = 'UPDATE' and old.status = 'closed' and old.published_at is not null
              and old.item_value_cents = new.item_value_cents) then
    select * into cfg from public.platform_config;
    select t.outcome into tier_outcome from public.listing_value_tiers t
      where new.item_value_cents >= t.min_value_cents
        and (t.max_value_cents is null or new.item_value_cents < t.max_value_cents);

    if tier_outcome = 'reject' then
      raise exception 'item value is above the allowed maximum' using errcode = 'check_violation';
    end if;
    if tg_op = 'INSERT' then
      raise exception 'create the listing as a draft, then publish it' using errcode = 'check_violation';
    end if;
    if new.approx_lat is null or new.approx_lng is null or new.approx_area is null then
      raise exception 'a pickup address and area are required to publish' using errcode = 'check_violation';
    end if;
    if not exists (select 1 from public.listing_pricing p where p.listing_id = new.id)
       or not exists (select 1 from public.listing_handoff h where h.listing_id = new.id) then
      raise exception 'pricing and handoff details are required to publish' using errcode = 'check_violation';
    end if;
    select count(*) into photo_count from public.listing_photos ph where ph.listing_id = new.id;
    if photo_count < cfg.min_listing_photos then
      raise exception 'at least % photo(s) required to publish', cfg.min_listing_photos
        using errcode = 'check_violation';
    end if;

    if tier_outcome = 'review' then
      new.status := 'pending_review';
    end if;
  end if;

  if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') then
    new.published_at := now();
  elsif tg_op = 'UPDATE' then
    new.published_at := old.published_at;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Pricing: weekly and monthly discounts
-- ---------------------------------------------------------------------------------------------
alter table public.listing_pricing
  add column weekly_discount_bps integer not null default 0 check (weekly_discount_bps between 0 and 9000),
  add column monthly_discount_bps integer not null default 0 check (monthly_discount_bps between 0 and 9000),
  add constraint listing_pricing_monthly_ge_weekly check (monthly_discount_bps >= weekly_discount_bps);

create function public.listing_pricing_discount_check()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  cap integer := (select c.max_discount_bps from public.platform_config c);
begin
  if (tg_op = 'INSERT' or new.weekly_discount_bps <> old.weekly_discount_bps
      or new.monthly_discount_bps <> old.monthly_discount_bps)
     and greatest(new.weekly_discount_bps, new.monthly_discount_bps) > cap then
    raise exception 'discount cannot exceed % bps', cap using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger listing_pricing_discount_check before insert or update on public.listing_pricing
  for each row execute function public.listing_pricing_discount_check();

-- One-time copy: the tier that applied at 7 and at 30 days keeps those rentals' price.
with v as (
  select p.listing_id,
         coalesce((select t.percent_off_bps from public.listing_discount_tiers t
                    where t.listing_id = p.listing_id and t.min_days <= c.weekly_discount_min_days
                    order by t.min_days desc limit 1), 0) as w,
         coalesce((select t.percent_off_bps from public.listing_discount_tiers t
                    where t.listing_id = p.listing_id and t.min_days <= c.monthly_discount_min_days
                    order by t.min_days desc limit 1), 0) as m,
         c.max_discount_bps as cap
    from public.listing_pricing p cross join public.platform_config c
   where exists (select 1 from public.listing_discount_tiers t where t.listing_id = p.listing_id)
)
update public.listing_pricing p
   set weekly_discount_bps = least(v.w, v.cap), monthly_discount_bps = least(greatest(v.m, v.w), v.cap)
  from v where v.listing_id = p.listing_id;

-- The discounts in the tier shape the quote engine reads ({minDays, percentOffBps}, rising).
create function public.listing_discount_tiers_json(target uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('minDays', x.days, 'percentOffBps', x.bps) order by x.days), '[]'::jsonb)
    from public.listing_pricing p
    cross join public.platform_config c
    cross join lateral (values (c.weekly_discount_min_days, p.weekly_discount_bps),
                               (c.monthly_discount_min_days, p.monthly_discount_bps)) as x(days, bps)
   where p.listing_id = target and x.bps > 0
     and not (x.days = c.monthly_discount_min_days and p.monthly_discount_bps = p.weekly_discount_bps);
$$;

-- ---------------------------------------------------------------------------------------------
-- Handoff: one round-trip delivery fee; setup only with delivery
-- ---------------------------------------------------------------------------------------------
alter table public.listing_handoff
  add column delivery_fee_cents integer check (delivery_fee_cents >= 0);
comment on column public.listing_handoff.delivery_fee_cents is
  'One fee for both trips (drop off and pick up again). trip_fee_cents / round_trip_discount_bps are legacy.';

do $$
declare
  c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.listing_handoff'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%trip_fee_cents IS NOT NULL%' loop
    execute format('alter table public.listing_handoff drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.listing_handoff
  add constraint listing_handoff_delivery_fee
    check (not delivery_enabled or (coalesce(delivery_fee_cents, trip_fee_cents) is not null
                                    and delivery_radius_miles is not null)),
  add constraint listing_handoff_installation_needs_delivery
    check (not installation_offered or delivery_enabled) not valid;

create or replace function public.listing_handoff_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
begin
  select * into cfg from public.platform_config;
  if new.trip_fee_cents > cfg.max_delivery_fee_cents or new.delivery_fee_cents > cfg.max_delivery_fee_cents then
    raise exception 'delivery fee cannot exceed % cents', cfg.max_delivery_fee_cents using errcode = 'check_violation';
  end if;
  if new.delivery_radius_miles > cfg.max_delivery_radius_miles then
    raise exception 'delivery radius cannot exceed % miles', cfg.max_delivery_radius_miles
      using errcode = 'check_violation';
  end if;
  if new.installation_fee_cents > cfg.max_installation_fee_cents then
    raise exception 'installation fee cannot exceed % cents', cfg.max_installation_fee_cents
      using errcode = 'check_violation';
  end if;
  if new.slot_capacity > cfg.max_slot_capacity then
    raise exception 'slot capacity cannot exceed %', cfg.max_slot_capacity using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Auctions: floor / cap snapshot (null on auctions created before 12a: old rules)
-- ---------------------------------------------------------------------------------------------
alter table public.auctions
  add column floor_cents integer check (floor_cents > 0),
  add column cap_cents integer check (cap_cents > 0),
  add constraint auctions_floor_cap check ((floor_cents is null) = (cap_cents is null) and cap_cents >= floor_cents);

-- ---------------------------------------------------------------------------------------------
-- Booking rules
-- ---------------------------------------------------------------------------------------------
-- Null when a rental from p_start (pickup at p_pickup_at, if known) to p_end fits the listing's
-- window, open weekdays, notice and same-day lead; else the error code.
create function public.listing_booking_rule_error(target uuid, p_start date, p_end date,
                                                  p_pickup_at timestamptz default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  l public.listings;
  lead interval := make_interval(mins => (select c.same_day_min_lead_minutes from public.platform_config c));
  tz text := public.listing_tz(target);
  today date := (now() at time zone tz)::date;
begin
  select * into l from public.listings x where x.id = target;
  if l.id is null or p_start is null or p_end is null then
    return null;
  end if;
  if p_start < today then
    return 'start_in_past';
  end if;
  if l.opens_on is not null and (p_start < l.opens_on or p_start > l.closes_on or p_end > l.closes_on + 1) then
    return 'outside_window';
  end if;
  if not (extract(dow from p_start)::smallint = any (l.available_weekdays)) then
    return 'closed_day';
  end if;
  if p_start < today + l.notice_days then
    return 'notice_required';
  end if;
  if p_start = today then
    if p_pickup_at is not null then
      if p_pickup_at < now() + lead then return 'too_soon'; end if;
    elsif ((now() + lead) at time zone tz)::date > today then
      return 'too_soon';
    end if;
  end if;
  return null;
end;
$$;

create function public.listing_booking_rules_check(target uuid, p_start date, p_end date,
                                                   p_pickup_at timestamptz default null)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  err text := public.listing_booking_rule_error(target, p_start, p_end, p_pickup_at);
  l public.listings;
begin
  if err is null then return; end if;
  select * into l from public.listings x where x.id = target;
  perform public.raise_code(err, jsonb_build_object('opensOn', l.opens_on, 'closesOn', l.closes_on,
    'noticeDays', l.notice_days, 'leadMinutes', (select c.same_day_min_lead_minutes from public.platform_config c)));
end;
$$;

-- Units free on every day of the rental. Each booking / auction also holds the listing's
-- turnaround days after its last day, and so does the new rental.
create or replace function public.listing_units_available(target uuid, start_date date, end_date date)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(0, p.quantity - coalesce((
    select max(used.units)
    from (
      select sum(x.units) as units
      from generate_series(
             listing_units_available.start_date,
             least(public.rental_last_day(listing_units_available.start_date,
                                          listing_units_available.end_date) + l.turnaround_days,
                   listing_units_available.start_date + 400),
             interval '1 day') as d(day)
      join (
        select b.start_date, coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
          from public.bookings b
         where b.listing_id = target
           and public.booking_holds_stock(b.status, b.expires_at)
        union all
        select a.start_date, a.last_day + l.turnaround_days, a.quantity
          from public.auctions a
         where a.listing_id = target
           and (a.status = 'open'
                or (a.status = 'offered' and exists (
                      select 1 from public.auction_offers o
                        join public.bookings ob on ob.id = o.booking_id
                       where o.auction_id = a.id and o.status = 'pending'
                         and not public.booking_holds_stock(ob.status, ob.expires_at))))
      ) x on x.start_date <= d.day::date and x.last_day >= d.day::date
      group by d.day
    ) used), 0))::integer
  from public.listing_pricing p
  join public.listings l on l.id = p.listing_id
  where p.listing_id = target;
$$;

-- Calendar: blocked days, days outside the window, days inside the notice period, and days
-- without enough free units (each booking also holds the turnaround days on both sides, so a
-- new rental can't end or start inside them). The return day may still be "return only".
create or replace function public.listing_unavailable_days(target uuid, p_quantity integer, p_from date, p_to date)
returns date[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(d.day::date order by d.day), '{}'::date[])
  from public.listing_pricing p
  join public.listings l on l.id = p.listing_id and l.status = 'published'
  cross join generate_series(p_from, least(p_to, p_from + 400), interval '1 day') as d(day)
  where p.listing_id = target
    and (
      exists (select 1 from public.listing_availability a
               where a.listing_id = target and a.kind = 'blocked'
                 and a.starts_on <= d.day::date and a.ends_on >= d.day::date)
      or (l.opens_on is not null and (d.day::date < l.opens_on or d.day::date > l.closes_on))
      or d.day::date < public.listing_today(target) + l.notice_days
      or p.quantity - coalesce((
        select sum(x.units)
        from (
          select b.start_date - l.turnaround_days as start_date,
                 coalesce(b.stock_last_day, b.last_day) + l.turnaround_days as last_day, b.quantity as units
            from public.bookings b
           where b.listing_id = target and public.booking_holds_stock(b.status, b.expires_at)
          union all
          select a.start_date - l.turnaround_days, a.last_day + l.turnaround_days, a.quantity
            from public.auctions a
           where a.listing_id = target
             and (a.status = 'open'
                  or (a.status = 'offered' and exists (
                        select 1 from public.auction_offers o
                          join public.bookings ob on ob.id = o.booking_id
                         where o.auction_id = a.id and o.status = 'pending'
                           and not public.booking_holds_stock(ob.status, ob.expires_at))))
        ) x
        where x.start_date <= d.day::date and x.last_day >= d.day::date
      ), 0) < least(greatest(coalesce(p_quantity, 1), 1), p.quantity)
    );
$$;

-- Days a rental can't START on (closed weekday, or today once the same-day lead has passed).
-- Separate from listing_unavailable_days: a rental may run through these days.
create function public.listing_no_pickup_days(target uuid, p_from date, p_to date)
returns date[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(d.day::date order by d.day), '{}'::date[])
    from public.listings l
   cross join generate_series(p_from, least(p_to, p_from + 400), interval '1 day') as d(day)
   where l.id = target and l.status = 'published'
     and public.listing_booking_rule_error(target, d.day::date, d.day::date + 1) in ('closed_day', 'too_soon');
$$;

-- Public pickup windows: same as before, minus windows inside the same-day lead.
create or replace function public.pickup_slots(target uuid, p_date date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'start', g.slot_start, 'end', g.slot_end,
           'full', public.pickup_slot_used(target, g.slot_start) >= g.capacity) order by g.slot_start), '[]'::jsonb)
    from public.listing_pickup_grid(target, p_date) g
   where g.slot_start > now() + make_interval(mins => (select c.same_day_min_lead_minutes from public.platform_config c))
     and exists (select 1 from public.listings l where l.id = target and l.status = 'published');
$$;

create or replace function public.get_delivery_slots(target uuid, start_date date, end_date date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id,
           'date', s.slot_date,
           'windowStart', to_char(s.window_start, 'HH24:MI'),
           'windowEnd', to_char(s.window_end, 'HH24:MI'),
           'full', (select count(*) from public.delivery_slot_reservations r
                      join public.bookings b on b.id = r.booking_id
                     where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
                   >= s.capacity)
         order by s.slot_date, s.window_start), '[]'::jsonb)
  from public.delivery_slots s
  join public.listings l on l.id = s.listing_id and l.status = 'published'
  where s.listing_id = target and s.slot_date in (start_date, end_date)
    and (s.slot_date + s.window_start) at time zone public.listing_tz(target)
        > now() + make_interval(mins => (select c.same_day_min_lead_minutes from public.platform_config c));
$$;

-- create_booking (rate-limit wrapper) also checks the listing rules. Auction bookings (quote has
-- `auction`) keep their dates and must be pickup.
create or replace function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null, delivery_unit text default null,
  delivery_postal_code text default null, drop_off_slot uuid default null, return_slot uuid default null,
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pickup_at timestamptz := pickup_window;
begin
  perform public.refuse_if_unpaid_balance(renter);
  if renter is not null and (select count(*) from public.bookings x where x.renter_id = renter
       and x.created_at > now() - interval '1 hour') >= (select c.booking_rate_limit_per_hour from public.platform_config c) then
    perform public.raise_code('rate_limited');
  end if;
  if coalesce(quote ? 'auction', false) then
    if handoff is distinct from 'pickup' then
      perform public.raise_code('pickup_only');
    end if;
  else
    if pickup_at is null and drop_off_slot is not null then
      select (s.slot_date + s.window_start) at time zone public.listing_tz(target) into pickup_at
        from public.delivery_slots s where s.id = drop_off_slot and s.listing_id = target;
    end if;
    perform public.listing_booking_rules_check(target, start_date, end_date, pickup_at);
  end if;
  return public.create_booking_unchecked(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code, drop_off_slot,
    return_slot, pickup_window, return_window);
end;
$$;

-- create_booking_unchecked: the round-trip fee counts as the delivery fee, and round-trip
-- listings take both-ways delivery only.
do $$
declare
  src text := pg_get_functiondef('public.create_booking_unchecked(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'not h.delivery_enabled or h.trip_fee_cents is null then',
    'not h.delivery_enabled or coalesce(h.delivery_fee_cents, h.trip_fee_cents) is null then');
  fixed := replace(fixed, 'if h.trip_fee_cents > cfg.max_delivery_fee_cents then',
    'if coalesce(h.delivery_fee_cents, h.trip_fee_cents) > cfg.max_delivery_fee_cents then');
  fixed := replace(fixed, 'if delivery_type is null or nullif(btrim(delivery_street), '''') is null',
    'if h.delivery_fee_cents is not null and delivery_type is distinct from ''both_ways'' then '
    || 'raise exception ''round_trip_only'' using errcode = ''P0001''; end if; '
    || 'if delivery_type is null or nullif(btrim(delivery_street), '''') is null');
  if (length(fixed) - length(replace(fixed, 'coalesce(h.delivery_fee_cents, h.trip_fee_cents)', ''))) / 48 <> 2
     or position('round_trip_only' in fixed) = 0 then
    raise exception 'create_booking_unchecked: patch not applied';
  end if;
  execute fixed;
end $$;

-- Quote inputs and listing detail: new discounts, round-trip fee, and the booking-rule result.
do $$
declare
  tiers_re text := $re$'discountTiers', coalesce\(\(select jsonb_agg.*?from public\.listing_discount_tiers d where d\.listing_id = l\.id\), '\[\]'::jsonb\)$re$;
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.get_quote_inputs(uuid,date,date,text)'::regprocedure);
  fixed := regexp_replace(src, tiers_re, $r$'discountTiers', public.listing_discount_tiers_json(l.id)$r$);
  fixed := replace(fixed, '''tripFeeCents'', h.trip_fee_cents,',
    '''tripFeeCents'', coalesce(h.delivery_fee_cents, h.trip_fee_cents), '
    || '''deliveryRoundTrip'', h.delivery_fee_cents is not null,');
  fixed := replace(fixed, '''listingId'', l.id,',
    '''listingId'', l.id, ''bookingRuleError'', public.listing_booking_rule_error(l.id, start_date, end_date),');
  if fixed = src or position('listing_discount_tiers_json' in fixed) = 0 or position('bookingRuleError' in fixed) = 0
     or position('deliveryRoundTrip' in fixed) = 0 then
    raise exception 'get_quote_inputs: patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.get_listing_detail(uuid)'::regprocedure);
  fixed := regexp_replace(src, tiers_re, $r$'discountTiers', public.listing_discount_tiers_json(l.id)$r$);
  fixed := replace(fixed, '''tripFeeCents'', h.trip_fee_cents,',
    '''tripFeeCents'', coalesce(h.delivery_fee_cents, h.trip_fee_cents), '
    || '''deliveryRoundTrip'', h.delivery_fee_cents is not null,');
  if position('listing_discount_tiers_json' in fixed) = 0 or position('deliveryRoundTrip' in fixed) = 0 then
    raise exception 'get_listing_detail: patch not applied';
  end if;
  execute fixed;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Owner RPCs
-- ---------------------------------------------------------------------------------------------
drop function public.listing_save_pricing(uuid, integer, integer, jsonb, timestamptz);
create function public.listing_save_pricing(
  target uuid, p_daily_rate_cents integer, p_quantity integer,
  p_weekly_discount_bps integer default 0, p_monthly_discount_bps integer default 0,
  p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  pr public.listing_pricing;
  facts jsonb;
  weekly integer := coalesce(p_weekly_discount_bps, 0);
  monthly integer := coalesce(p_monthly_discount_bps, 0);
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  if p_daily_rate_cents is null or p_daily_rate_cents <= 0 then
    perform public.raise_code('invalid_rate');
  end if;
  if p_quantity is null or p_quantity not between 1 and 999 then
    perform public.raise_code('invalid_quantity');
  end if;
  if weekly < 0 or monthly < 0 then
    perform public.raise_code('invalid_discount');
  end if;
  if greatest(weekly, monthly) > cfg.max_discount_bps then
    perform public.raise_code('discount_over_max', jsonb_build_object('maxBps', cfg.max_discount_bps));
  end if;
  if monthly < weekly then
    perform public.raise_code('monthly_below_weekly');
  end if;

  select * into pr from public.listing_pricing p where p.listing_id = target;
  if pr.listing_id is not null and p_quantity <> pr.quantity then
    facts := public.listing_lock_facts(target);
    if (facts ->> 'quantityLocked')::boolean or p_quantity < (facts ->> 'minQuantity')::integer then
      perform public.raise_code('locked_quantity', jsonb_build_object('minQuantity', facts -> 'minQuantity'));
    end if;
  end if;

  -- New quotes use the new price; existing bookings keep their stored snapshot.
  insert into public.listing_pricing (listing_id, daily_rate_cents, quantity, weekly_discount_bps, monthly_discount_bps)
  values (target, p_daily_rate_cents, p_quantity, weekly, monthly)
  on conflict (listing_id) do update
    set daily_rate_cents = excluded.daily_rate_cents, quantity = excluded.quantity,
        weekly_discount_bps = excluded.weekly_discount_bps, monthly_discount_bps = excluded.monthly_discount_bps;

  token := public.listing_touch(target, 4);
  return jsonb_build_object('updatedAt', token, 'suggestedDailyCents',
    greatest(public.apply_bps(l.item_value_cents, cfg.suggested_rate_bps), cfg.suggested_rate_min_cents));
end;
$$;

-- Window, notice, open weekdays and blocked ranges. Null arguments keep the stored value
-- (p_ranges null keeps the blocked ranges; [] clears them).
drop function public.listing_save_availability(uuid, jsonb, timestamptz);
create function public.listing_save_availability(
  target uuid, p_ranges jsonb default null, p_expected_updated_at timestamptz default null,
  p_opens_on date default null, p_closes_on date default null, p_notice_days integer default null,
  p_weekdays smallint[] default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  today date;
  opens date;
  closes date;
  weekdays smallint[];
  merged jsonb;
  r record;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  today := public.listing_today(target);

  opens := coalesce(p_opens_on, l.opens_on);
  closes := coalesce(p_closes_on, l.closes_on);
  if p_opens_on is not null or p_closes_on is not null then
    opens := coalesce(opens, today);
    closes := coalesce(closes, opens + cfg.listing_max_open_days - 1);
    if p_opens_on is not null and p_opens_on is distinct from l.opens_on
       and (p_opens_on < today or p_opens_on > today + cfg.listing_max_advance_days) then
      perform public.raise_code('invalid_open_date', jsonb_build_object('maxAdvanceDays', cfg.listing_max_advance_days));
    end if;
    if closes < opens or closes < today or closes - opens + 1 > cfg.listing_max_open_days then
      perform public.raise_code('invalid_window', jsonb_build_object('maxOpenDays', cfg.listing_max_open_days));
    end if;
  end if;
  if p_notice_days is not null and not (p_notice_days = any (cfg.listing_notice_options)) then
    perform public.raise_code('invalid_notice', jsonb_build_object('options', to_jsonb(cfg.listing_notice_options)));
  end if;
  weekdays := l.available_weekdays;
  if p_weekdays is not null then
    select array_agg(distinct d order by d) into weekdays from unnest(p_weekdays) d where d is not null;
    if weekdays is null or not weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[] then
      perform public.raise_code('invalid_weekdays');
    end if;
  end if;

  if p_ranges is not null then
    if jsonb_typeof(p_ranges) <> 'array' then
      perform public.raise_code('invalid_range');
    end if;
    for r in select (e ->> 'startsOn')::date as s, (e ->> 'endsOn')::date as e
               from jsonb_array_elements(p_ranges) e loop
      if r.s is null or r.e is null or r.e < r.s then
        perform public.raise_code('invalid_range');
      end if;
      if r.e < current_date then
        perform public.raise_code('range_in_past');
      end if;
    end loop;

    with x as (
      select greatest((e ->> 'startsOn')::date, current_date) as s, (e ->> 'endsOn')::date as e
        from jsonb_array_elements(p_ranges) e
    ), o as (
      select s, e, max(e) over (order by s, e rows between unbounded preceding and 1 preceding) as prev_end
        from x
    ), g as (
      select s, e, sum(case when prev_end is null or s > prev_end + 1 then 1 else 0 end)
                     over (order by s, e) as grp
        from o
    )
    select coalesce(jsonb_agg(jsonb_build_object('startsOn', m.s, 'endsOn', m.e) order by m.s), '[]'::jsonb)
      into merged
      from (select min(s) as s, max(e) as e from g group by grp) m;

    if jsonb_array_length(merged) > cfg.max_blocked_ranges then
      perform public.raise_code('too_many_ranges', jsonb_build_object('max', cfg.max_blocked_ranges));
    end if;
    if exists (select 1 from jsonb_array_elements(merged) m
                 cross join jsonb_array_elements(public.listing_lock_facts(target) -> 'lockedRanges') k
                where (m ->> 'startsOn')::date <= (k ->> 'endsOn')::date
                  and (m ->> 'endsOn')::date >= (k ->> 'startsOn')::date) then
      perform public.raise_code('locked_dates');
    end if;

    delete from public.listing_availability where listing_id = target and kind = 'blocked';
    insert into public.listing_availability (listing_id, starts_on, ends_on, kind)
    select target, (m ->> 'startsOn')::date, (m ->> 'endsOn')::date, 'blocked'
      from jsonb_array_elements(merged) m;
  end if;

  update public.listings
     set opens_on = opens, closes_on = closes, available_weekdays = weekdays,
         notice_days = coalesce(p_notice_days, notice_days),
         close_reminder_at = case when closes is distinct from l.closes_on then null else close_reminder_at end
   where id = target;
  if p_ranges is not null and exists (select 1 from public.listing_handoff h where h.listing_id = target) then
    perform public.listing_generate_delivery_slots(target);
  end if;

  token := public.listing_touch(target, 5);
  return jsonb_build_object(
    'ranges', coalesce(merged, (select coalesce(jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                          order by a.starts_on), '[]'::jsonb)
                                  from public.listing_availability a where a.listing_id = target and a.kind = 'blocked')),
    'opensOn', opens, 'closesOn', closes, 'noticeDays', coalesce(p_notice_days, l.notice_days),
    'weekdays', to_jsonb(weekdays), 'updatedAt', token);
end;
$$;

-- Pickup area + ZIP, optional delivery (one round-trip fee), setup help (delivery only),
-- time between rentals. Bidding no longer turns delivery off: auctions are pickup-only.
drop function public.listing_save_handoff(uuid, text, text, text, boolean, integer, integer, numeric,
  smallint[], time, time, integer, boolean, integer, timestamptz);
create function public.listing_save_handoff(
  target uuid, p_area text, p_pickup_area text, p_zip text,
  p_delivery_enabled boolean default false, p_delivery_fee_cents integer default null,
  p_delivery_radius_miles numeric default null,
  p_delivery_days smallint[] default null, p_delivery_start time default null,
  p_delivery_end time default null, p_slot_capacity integer default null,
  p_installation_offered boolean default false, p_installation_fee_cents integer default null,
  p_turnaround_days integer default null,
  p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  z public.zip_centroids;
  facts jsonb;
  delivery boolean := coalesce(p_delivery_enabled, false);
  install boolean := coalesce(p_installation_offered, false);
  radius numeric := p_delivery_radius_miles;
  capacity integer := p_slot_capacity;
  days smallint[];
  slots integer;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  if p_area is null or char_length(btrim(p_area)) not between 2 and 80 then
    perform public.raise_code('invalid_area');
  end if;
  if p_pickup_area is null or char_length(btrim(p_pickup_area)) not between 2 and 120 then
    perform public.raise_code('invalid_pickup_area');
  end if;
  select * into z from public.zip_centroids c where c.zip = p_zip;
  if z.zip is null then
    perform public.raise_code('unknown_zip');
  end if;
  if install and not delivery then
    perform public.raise_code('installation_requires_delivery');
  end if;
  if p_turnaround_days is not null and p_turnaround_days not between 0 and cfg.max_turnaround_days then
    perform public.raise_code('invalid_turnaround', jsonb_build_object('maxDays', cfg.max_turnaround_days));
  end if;

  if delivery then
    if p_delivery_fee_cents is null or p_delivery_fee_cents < 0 then
      perform public.raise_code('invalid_fee');
    end if;
    if p_delivery_fee_cents > cfg.max_delivery_fee_cents then
      perform public.raise_code('fee_over_max', jsonb_build_object('maxCents', cfg.max_delivery_fee_cents));
    end if;
    radius := coalesce(radius, cfg.default_delivery_radius_miles);
    if radius <= 0 or radius > cfg.max_delivery_radius_miles then
      perform public.raise_code('radius_over_max', jsonb_build_object('maxMiles', cfg.max_delivery_radius_miles));
    end if;
    select array_agg(distinct d order by d) into days from unnest(p_delivery_days) d;
    if days is null or not days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[] then
      perform public.raise_code('invalid_delivery_days');
    end if;
    if p_delivery_start is null or p_delivery_end is null or p_delivery_end <= p_delivery_start
       or extract(epoch from (p_delivery_end - p_delivery_start)) / 60 < cfg.delivery_slot_minutes then
      perform public.raise_code('invalid_delivery_hours', jsonb_build_object('slotMinutes', cfg.delivery_slot_minutes));
    end if;
    capacity := coalesce(capacity, cfg.default_slot_capacity);
    if capacity < 1 or capacity > cfg.max_slot_capacity then
      perform public.raise_code('capacity_over_max', jsonb_build_object('max', cfg.max_slot_capacity));
    end if;
  end if;
  if install then
    if p_installation_fee_cents is null or p_installation_fee_cents < 0 then
      perform public.raise_code('invalid_fee');
    end if;
    if p_installation_fee_cents > cfg.max_installation_fee_cents then
      perform public.raise_code('installation_fee_over_max',
        jsonb_build_object('maxCents', cfg.max_installation_fee_cents));
    end if;
  end if;

  facts := public.listing_lock_facts(target);
  if not delivery and (facts ->> 'deliveryLocked')::boolean then
    perform public.raise_code('locked_delivery');
  end if;
  if not install and (facts ->> 'installationLocked')::boolean then
    perform public.raise_code('locked_installation');
  end if;

  insert into public.listing_handoff (listing_id, pickup_area, pickup_zip, delivery_enabled,
    delivery_fee_cents, trip_fee_cents, round_trip_discount_bps, delivery_radius_miles, delivery_days,
    delivery_start, delivery_end, slot_capacity, installation_offered, installation_fee_cents)
  values (target, btrim(p_pickup_area), p_zip, delivery,
    case when delivery then p_delivery_fee_cents end, null, null,
    case when delivery then radius end, case when delivery then days end,
    case when delivery then p_delivery_start end, case when delivery then p_delivery_end end,
    case when delivery then capacity end, install, case when install then p_installation_fee_cents end)
  on conflict (listing_id) do update set
    pickup_area = excluded.pickup_area, pickup_zip = excluded.pickup_zip,
    delivery_enabled = excluded.delivery_enabled, delivery_fee_cents = excluded.delivery_fee_cents,
    trip_fee_cents = null, round_trip_discount_bps = null,
    delivery_radius_miles = excluded.delivery_radius_miles, delivery_days = excluded.delivery_days,
    delivery_start = excluded.delivery_start, delivery_end = excluded.delivery_end,
    slot_capacity = excluded.slot_capacity, installation_offered = excluded.installation_offered,
    installation_fee_cents = excluded.installation_fee_cents;

  update public.listings
     set approx_area = btrim(p_area),
         approx_lat = round(z.lat::numeric, 2), approx_lng = round(z.lng::numeric, 2),
         turnaround_days = coalesce(p_turnaround_days, turnaround_days)
   where id = target;
  slots := public.listing_generate_delivery_slots(target);
  token := public.listing_touch(target, 6);
  return jsonb_build_object('deliverySlots', slots, 'updatedAt', token);
end;
$$;

-- Pickup hours: several ranges per weekday, either custom (p_hours) or built from presets
-- (p_presets: ids from platform_config.handoff_presets, applied to every open weekday).
drop function public.listing_save_pickup_hours(uuid, text, jsonb, timestamptz);
create function public.listing_save_pickup_hours(target uuid, p_timezone text, p_hours jsonb default null,
                                                 p_expected_updated_at timestamptz default null,
                                                 p_presets text[] default null, p_capacity integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.listings;
  cfg public.platform_config;
  hours jsonb := coalesce(p_hours, '[]'::jsonb);
  h jsonb;
  cap integer;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  if p_timezone is not null then
    begin
      perform now() at time zone p_timezone;
    exception when others then
      perform public.raise_code('invalid_timezone');
    end;
  end if;
  if p_capacity is not null and p_capacity not between 1 and cfg.max_slot_capacity then
    perform public.raise_code('capacity_over_max', jsonb_build_object('max', cfg.max_slot_capacity));
  end if;
  if p_presets is not null then
    if cardinality(p_presets) = 0 or exists (
         select 1 from unnest(p_presets) x
          where not exists (select 1 from jsonb_array_elements(cfg.handoff_presets) p where p ->> 'id' = x)) then
      perform public.raise_code('invalid_preset');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('weekday', w, 'open', p ->> 'open', 'close', p ->> 'close')
                              order by w, p ->> 'open'), '[]'::jsonb)
      into hours
      from unnest(l.available_weekdays) w
      cross join jsonb_array_elements(cfg.handoff_presets) p
     where p ->> 'id' = any (p_presets);
  end if;
  if jsonb_typeof(hours) <> 'array' or jsonb_array_length(hours) > 42 then
    perform public.raise_code('invalid_hours');
  end if;
  delete from public.listing_pickup_hours where listing_id = target;
  for h in select * from jsonb_array_elements(hours) loop
    begin
      if ((h ->> 'close')::time - (h ->> 'open')::time) < make_interval(mins => cfg.pickup_window_minutes) then
        perform public.raise_code('invalid_hours');
      end if;
      cap := coalesce((h ->> 'capacity')::integer, p_capacity, cfg.default_slot_capacity);
      if cap > cfg.max_slot_capacity then
        perform public.raise_code('capacity_over_max', jsonb_build_object('max', cfg.max_slot_capacity));
      end if;
      insert into public.listing_pickup_hours (listing_id, weekday, open_time, close_time, capacity)
      values (target, (h ->> 'weekday')::smallint, (h ->> 'open')::time, (h ->> 'close')::time, cap);
    exception when check_violation or unique_violation or invalid_text_representation
                   or invalid_datetime_format or not_null_violation then
      perform public.raise_code('invalid_hours');
    end;
  end loop;
  if exists (select 1 from public.listing_pickup_hours a join public.listing_pickup_hours b
                on a.listing_id = b.listing_id and a.weekday = b.weekday and a.id < b.id
               and a.open_time < b.close_time and b.open_time < a.close_time
              where a.listing_id = target) then
    perform public.raise_code('invalid_hours');
  end if;
  update public.listings set timezone = p_timezone where id = target;
  token := public.listing_touch(target, 0);
  return jsonb_build_object('updatedAt', token, 'timezone', public.listing_tz(target),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', x.weekday, 'open', to_char(x.open_time, 'HH24:MI'),
                'close', to_char(x.close_time, 'HH24:MI'), 'capacity', x.capacity) order by x.weekday, x.open_time), '[]'::jsonb)
                from public.listing_pickup_hours x where x.listing_id = target));
end;
$$;

-- Bidding on a live listing: dates inside the window, at least bid_min_start_days away; the
-- owner's lowest bid between floor and cap of the daily rate. Closes bid_close_before_pickup_hours
-- before the first day's first pickup window. Pickup only (the listing keeps delivery for other dates).
drop function public.listing_save_bidding(uuid, boolean, date, date, integer, integer, timestamptz,
  timestamptz, timestamptz, timestamptz);
create function public.listing_save_bidding(
  target uuid, p_enabled boolean, p_start_date date default null, p_end_date date default null,
  p_quantity integer default null, p_min_bid_cents integer default null,
  p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  pr public.listing_pricing;
  facts jsonb;
  today date;
  v_floor integer;
  v_cap integer;
  min_bid integer;
  rule text;
  first_open time;
  pickup_at timestamptz;
  ends_at timestamptz;
  cutoff timestamptz;
  auction jsonb;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  if l.status <> 'published' then
    perform public.raise_code('not_published');
  end if;
  facts := public.listing_lock_facts(target);
  if (facts ->> 'auctionLocked')::boolean then
    perform public.raise_code('locked_auction');
  end if;

  if not coalesce(p_enabled, false) then
    delete from public.listing_auction_drafts where listing_id = target;
    update public.listings set bidding_enabled = false where id = target;
    token := public.listing_touch(target, 0);
    return jsonb_build_object('biddingEnabled', false, 'auction', null, 'updatedAt', token);
  end if;

  select * into cfg from public.platform_config;
  select * into pr from public.listing_pricing p where p.listing_id = target;
  today := public.listing_today(target);
  if l.closes_on is not null and l.closes_on < today + cfg.bid_min_start_days then
    perform public.raise_code('window_too_short', jsonb_build_object('minStartDays', cfg.bid_min_start_days));
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date
     or greatest(p_end_date - p_start_date, 1) > cfg.max_rental_days then
    perform public.raise_code('invalid_dates', jsonb_build_object('maxDays', cfg.max_rental_days));
  end if;
  if p_start_date < today + cfg.bid_min_start_days then
    perform public.raise_code('too_soon', jsonb_build_object('minStartDays', cfg.bid_min_start_days));
  end if;
  rule := public.listing_booking_rule_error(target, p_start_date, p_end_date);
  if rule is not null then
    perform public.raise_code(rule, jsonb_build_object('opensOn', l.opens_on, 'closesOn', l.closes_on));
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > pr.quantity then
    perform public.raise_code('insufficient_quantity');
  end if;

  v_floor := public.apply_bps(pr.daily_rate_cents, cfg.bid_floor_bps);
  v_cap := public.apply_bps(pr.daily_rate_cents, cfg.bid_cap_bps);
  min_bid := coalesce(p_min_bid_cents, v_floor);
  if min_bid < v_floor or min_bid > v_cap then
    perform public.raise_code('min_bid_out_of_range',
      jsonb_build_object('floorCents', v_floor, 'capCents', v_cap));
  end if;

  select min(h.open_time) into first_open from public.listing_pickup_hours h
   where h.listing_id = target and h.weekday = extract(dow from p_start_date)::integer;
  pickup_at := (p_start_date + coalesce(first_open, time '00:00')) at time zone public.listing_tz(target);
  ends_at := pickup_at - make_interval(hours => cfg.bid_close_before_pickup_hours);
  cutoff := greatest(pickup_at, ends_at + make_interval(mins => cfg.auction_min_end_before_cutoff_minutes));
  if ends_at <= now() then
    perform public.raise_code('too_soon', jsonb_build_object('minStartDays', cfg.bid_min_start_days));
  end if;

  delete from public.listing_auction_drafts where listing_id = target;
  update public.listings set bidding_enabled = true where id = target;
  auction := public.create_auction(target, p_start_date, p_end_date, p_quantity, min_bid, now(), ends_at, cutoff);
  update public.auctions a set floor_cents = v_floor, cap_cents = v_cap
   where a.id = (auction ->> 'id')::uuid;
  token := public.listing_touch(target, 0);
  return jsonb_build_object('biddingEnabled', true, 'auction', public.auction_state_json((auction ->> 'id')::uuid),
    'floorCents', v_floor, 'capCents', v_cap, 'minBidCents', min_bid, 'endsAt', ends_at,
    'updatedAt', token);
end;
$$;

-- draft -> published | pending_review, or incomplete / value_too_high. Payouts are not needed.
-- A draft without a window opens today for listing_max_open_days. Bidding never starts here.
create or replace function public.listing_publish(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  t public.listing_value_tiers;
  missing text[] := array[]::text[];
  new_status public.listing_status;
  today date;
begin
  l := public.owner_listing_for_write(target, null);
  if l.status in ('published', 'pending_review') then
    return jsonb_build_object('status', l.status, 'payoutsReady', public.owner_payouts_on(l.owner_id));
  end if;
  if l.status = 'paused' then
    perform public.raise_code('listing_paused');
  end if;
  if l.status = 'closed' then
    perform public.raise_code('listing_closed');
  end if;

  select * into cfg from public.platform_config;
  today := public.listing_today(target);
  if char_length(btrim(l.title)) < 3 or l.category_id is null or l.item_value_cents < 100 then
    missing := missing || 'basics'::text;
  end if;
  if (select count(*) from public.listing_photos p where p.listing_id = target) < cfg.min_listing_photos then
    missing := missing || 'photos'::text;
  end if;
  if not exists (select 1 from public.listing_pricing p where p.listing_id = target) then
    missing := missing || 'pricing'::text;
  end if;
  if l.closes_on is not null and l.closes_on < today then
    missing := missing || 'availability'::text;
  end if;
  if not exists (select 1 from public.listing_handoff h where h.listing_id = target)
     or l.approx_lat is null or l.approx_area is null then
    missing := missing || 'handoff'::text;
  end if;
  if cardinality(missing) > 0 then
    perform public.raise_code('incomplete', jsonb_build_object('missing', to_jsonb(missing)));
  end if;
  select * into t from public.listing_value_tiers x
   where l.item_value_cents >= x.min_value_cents
     and (x.max_value_cents is null or l.item_value_cents < x.max_value_cents);
  if t.outcome = 'reject' then
    perform public.raise_code('value_too_high');
  end if;

  if l.opens_on is null then
    update public.listings set opens_on = today, closes_on = today + cfg.listing_max_open_days - 1 where id = target;
  end if;
  delete from public.listing_auction_drafts where listing_id = target;
  -- listings_before_write sends review-tier values to pending_review.
  update public.listings set status = 'published', review_note = null, bidding_enabled = false where id = target
  returning status into new_status;
  if new_status = 'published' and public.owner_payouts_lost(l.owner_id) then
    update public.listings set status = 'paused', paused_reason = 'payouts_disabled' where id = target
    returning status into new_status;
  end if;
  return jsonb_build_object('status', new_status, 'outcome', t.outcome,
                            'payoutsReady', public.owner_payouts_on(l.owner_id));
end;
$$;

-- Platform approval: published unless the owner's payouts were turned off.
create or replace function public.approve_listing(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  lost boolean;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into l from public.listings x where x.id = target for update;
  if l.id is null then
    perform public.raise_code('listing_not_found');
  end if;
  if l.status <> 'pending_review' then
    perform public.raise_code('not_pending_review');
  end if;
  lost := public.owner_payouts_lost(l.owner_id);
  update public.listings
     set status = case when lost then 'paused' else 'published' end::public.listing_status,
         paused_reason = case when lost then 'payouts_disabled' end,
         review_note = null
   where id = target;
  insert into public.listing_review_events (listing_id, action) values (target, 'approved');
  return jsonb_build_object('status', case when lost then 'paused' else 'published' end,
                            'auction', null, 'auctionError', null);
end;
$$;

-- Owner pause / resume. Refused while payouts are lost; a payouts_disabled pause is lifted only
-- by owner_payouts_changed. Owners who never set up payouts can resume.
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
    if l.paused_reason = 'payouts_disabled' or public.owner_payouts_lost(l.owner_id) then
      perform public.raise_code('connect_required');
    end if;
    update public.listings set status = 'published' where id = target returning status into new_status;
  end if;
  return jsonb_build_object('status', new_status);
end;
$$;

create or replace function public.release_cancel_review(p_owner uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  lost boolean := public.owner_payouts_lost(p_owner);
  l record;
  n integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for l in update public.listings
              set status = case when lost then 'paused' else 'published' end::public.listing_status,
                  paused_reason = case when lost then 'payouts_disabled' end
            where owner_id = p_owner and status = 'paused' and paused_reason = 'cancel_review' returning id loop
    insert into public.listing_review_events (listing_id, action) values (l.id, 'released_cancel_review');
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Listings paused only because payouts were never set up go live again.
update public.listings x set status = 'published', paused_reason = null
 where x.status = 'paused' and x.paused_reason = 'payouts_disabled' and not public.owner_payouts_lost(x.owner_id);

-- A closed listing opens again today for a window of the same length, with the same details.
create function public.listing_reopen(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  len integer;
  today date;
  new_status public.listing_status;
begin
  l := public.owner_listing_for_write(target, null);
  if l.status <> 'closed' then
    perform public.raise_code('not_closed');
  end if;
  select * into cfg from public.platform_config;
  today := public.listing_today(target);
  len := least(coalesce(l.closes_on - l.opens_on + 1, cfg.listing_max_open_days), cfg.listing_max_open_days);
  update public.listings
     set opens_on = today, closes_on = today + len - 1, close_reminder_at = null, status = 'published'
   where id = target
  returning status into new_status;
  if new_status = 'published' and public.owner_payouts_lost(l.owner_id) then
    update public.listings set status = 'paused', paused_reason = 'payouts_disabled' where id = target
    returning status into new_status;
  end if;
  return jsonb_build_object('status', new_status, 'opensOn', today, 'closesOn', today + len - 1,
    'updatedAt', (select x.updated_at from public.listings x where x.id = target));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Bids: per-auction floor / cap; a bid at the cap is "Book now" and ends the auction at once
-- ---------------------------------------------------------------------------------------------
create or replace function public.place_bid_unchecked(target uuid, p_amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  bidder uuid := (select auth.uid());
  a public.auctions;
  cfg public.platform_config;
  rate integer;
  highest integer;
  min_bid integer;
  placed integer;
  book_now boolean := false;
  new_bid public.bids;
  new_end timestamptz;
begin
  if bidder is null then
    raise exception 'not_eligible' using errcode = 'P0001';
  end if;
  select * into a from public.auctions x where x.id = target for update;
  if a.id is null or not exists (select 1 from public.listings l
                                  where l.id = a.listing_id and l.status = 'published') then
    raise exception 'auction_not_found' using errcode = 'P0001';
  end if;
  if a.status <> 'open' or now() >= a.ends_at then
    raise exception 'ended' using errcode = 'P0001';
  end if;
  if now() < a.starts_at then
    raise exception 'not_started' using errcode = 'P0001';
  end if;
  if a.owner_id = bidder then
    raise exception 'own_auction' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles p
                  where p.id = bidder and p.onboarding_completed_at is not null) then
    raise exception 'not_eligible' using errcode = 'P0001';
  end if;

  select * into cfg from public.platform_config;
  select count(*) into placed from public.bids b where b.auction_id = a.id and b.bidder_id = bidder;
  if placed >= cfg.auction_max_bids_per_bidder then
    raise exception 'max_bids' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'too_low' using errcode = 'P0001';
  end if;
  select max(b.amount_cents) into highest from public.bids b where b.auction_id = a.id and b.eligible;

  if a.cap_cents is not null then
    if p_amount_cents < a.floor_cents then
      raise exception 'below_floor' using errcode = 'P0001',
        detail = json_build_object('floorCents', a.floor_cents)::text;
    end if;
    if p_amount_cents > a.cap_cents then
      raise exception 'above_cap' using errcode = 'P0001',
        detail = json_build_object('capCents', a.cap_cents)::text;
    end if;
    book_now := p_amount_cents = a.cap_cents and a.cap_cents > coalesce(highest, 0);
    min_bid := least(coalesce(highest + cfg.bid_increment_cents, a.starting_price_cents), a.cap_cents);
  else
    select p.daily_rate_cents into rate from public.listing_pricing p where p.listing_id = a.listing_id;
    if cfg.auction_floor_enabled and p_amount_cents < public.apply_bps(rate, cfg.auction_floor_bps) then
      raise exception 'below_floor' using errcode = 'P0001';
    end if;
    if cfg.auction_cap_enabled and p_amount_cents > public.apply_bps(rate, cfg.auction_cap_bps) then
      raise exception 'above_cap' using errcode = 'P0001';
    end if;
    min_bid := coalesce(highest + cfg.auction_min_increment_cents, a.starting_price_cents);
  end if;
  if not book_now and p_amount_cents < min_bid then
    raise exception 'too_low' using errcode = 'P0001',
      detail = json_build_object('minBidCents', min_bid)::text;
  end if;

  insert into public.bids (auction_id, bidder_id, amount_cents)
  values (a.id, bidder, p_amount_cents)
  returning * into new_bid;
  perform public.log_auction_event(a.id, 'bid_placed', bidder,
    jsonb_build_object('bidId', new_bid.id, 'amountCents', p_amount_cents, 'bookNow', book_now));

  if book_now then
    -- Book now: bidding ends here and the bidder gets the payment offer straight away.
    update public.auctions set ends_at = now(), original_ends_at = now() where id = a.id;
    perform public.auction_advance(a.id);
  elsif a.ends_at - now() <= make_interval(secs => cfg.auction_extension_window_seconds) then
    -- Anti-sniping: a bid in the final window extends the end, up to the cap and never past the
    -- pickup cutoff.
    new_end := least(a.ends_at + make_interval(secs => cfg.auction_extension_seconds),
                     a.original_ends_at + make_interval(secs => cfg.auction_max_extension_seconds),
                     a.pickup_cutoff);
    if new_end > a.ends_at then
      update public.auctions set ends_at = new_end where id = a.id;
      perform public.log_auction_event(a.id, 'extended', bidder,
        jsonb_build_object('from', a.ends_at, 'to', new_end, 'bidId', new_bid.id));
    end if;
  end if;

  return public.auction_state_json(a.id)
    || jsonb_build_object('bookNow', book_now,
                          'bid', jsonb_build_object('id', new_bid.id, 'amountCents', new_bid.amount_cents,
                                                    'placedAt', new_bid.placed_at));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Window jobs (pg_cron hourly): reminder before closing, then close
-- ---------------------------------------------------------------------------------------------
insert into public.notification_types (type, label, description, critical, default_email) values
  ('listing_closing', 'Listing closing soon', 'A reminder a few days before your listing closes.', true, true)
on conflict (type) do nothing;

create function public.listing_window_jobs()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  l record;
  nid bigint;
  reminded integer := 0;
  closed integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;

  for l in select x.id, x.owner_id, x.title, x.closes_on from public.listings x
            where x.status = 'published' and x.closes_on is not null and x.close_reminder_at is null
              and x.closes_on - public.listing_today(x.id) between 0 and cfg.listing_close_reminder_days
            for update skip locked loop
    insert into public.notifications (user_id, type, payload)
    values (l.owner_id, 'listing_closing', jsonb_build_object(
      'event', 'listing_closing', 'listingId', l.id, 'listingTitle', l.title, 'closesOn', l.closes_on,
      'role', 'owner', 'title', 'Your listing closes soon',
      'body', format('"%s" closes on %s. Reopen it with one tap to keep renting it out.',
                     l.title, to_char(l.closes_on, 'FMMonth FMDD'))))
    returning id into nid;
    insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id)
    values ('notification', 'owner', l.owner_id, nid);
    update public.listings set close_reminder_at = now() where id = l.id;
    reminded := reminded + 1;
  end loop;

  -- Existing bookings and open auctions are not touched.
  update public.listings x set status = 'closed'
   where x.status = 'published' and x.closes_on is not null and x.closes_on < public.listing_today(x.id);
  get diagnostics closed = row_count;
  return jsonb_build_object('reminded', reminded, 'closed', closed);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- App config
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'auth', jsonb_build_object(
      'providers', jsonb_build_array(
        jsonb_build_object('id', 'google', 'enabled', c.auth_google_enabled),
        jsonb_build_object('id', 'facebook', 'enabled', c.auth_facebook_enabled),
        jsonb_build_object('id', 'email', 'enabled', c.auth_email_enabled),
        jsonb_build_object('id', 'apple', 'enabled', c.auth_apple_enabled)),
      'emailResendSeconds', c.email_resend_seconds),
    'legal', jsonb_build_object('termsVersion', c.terms_version, 'termsUrl', c.legal_terms_url,
                                'privacyUrl', c.legal_privacy_url),
    'features', jsonb_build_object('bidMaxCap', c.auction_cap_enabled,
                                   'bidStartFloor', c.auction_floor_enabled),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object(
      'photos', jsonb_build_object(
        'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
        'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
      'pricing', jsonb_build_object(
        'maxRentalDays', c.max_rental_days, 'weeklyDiscountMinDays', c.weekly_discount_min_days,
        'monthlyDiscountMinDays', c.monthly_discount_min_days, 'maxDiscountBps', c.max_discount_bps,
        'suggestedRateBps', c.suggested_rate_bps, 'suggestedRateMinCents', c.suggested_rate_min_cents),
      'window', jsonb_build_object(
        'maxAdvanceDays', c.listing_max_advance_days, 'maxOpenDays', c.listing_max_open_days,
        'noticeOptions', to_jsonb(c.listing_notice_options), 'sameDayMinLeadMinutes', c.same_day_min_lead_minutes,
        'closeReminderDays', c.listing_close_reminder_days, 'maxBlockedRanges', c.max_blocked_ranges),
      'handoff', jsonb_build_object(
        'presets', c.handoff_presets, 'pickupSlotMinutes', c.pickup_window_minutes,
        'deliverySlotMinutes', c.delivery_slot_minutes, 'defaultSlotCapacity', c.default_slot_capacity,
        'maxSlotCapacity', c.max_slot_capacity, 'maxTurnaroundDays', c.max_turnaround_days,
        'maxDeliveryFeeCents', c.max_delivery_fee_cents,
        'defaultDeliveryRadiusMiles', c.default_delivery_radius_miles,
        'maxDeliveryRadiusMiles', c.max_delivery_radius_miles,
        'maxInstallationFeeCents', c.max_installation_fee_cents),
      'bidding', jsonb_build_object(
        'minStartDays', c.bid_min_start_days, 'floorBps', c.bid_floor_bps, 'capBps', c.bid_cap_bps,
        'incrementCents', c.bid_increment_cents, 'closeBeforePickupHours', c.bid_close_before_pickup_hours,
        'antiSnipeWindowSeconds', c.auction_extension_window_seconds,
        'antiSnipeExtensionSeconds', c.auction_extension_seconds,
        'antiSnipeMaxSeconds', c.auction_max_extension_seconds)),
    'places', jsonb_build_object('minChars', c.places_min_chars, 'debounceMs', c.places_debounce_ms,
                                 'countries', to_jsonb(c.places_country_codes)))
  from public.platform_config c limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'owner_payouts_lost(uuid)', 'listing_today(uuid)', 'listing_discount_tiers_json(uuid)',
    'listing_booking_rule_error(uuid,date,date,timestamptz)', 'listing_booking_rules_check(uuid,date,date,timestamptz)',
    'listing_window_jobs()']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'listing_save_pricing(uuid,integer,integer,integer,integer,timestamptz)',
    'listing_save_availability(uuid,jsonb,timestamptz,date,date,integer,smallint[])',
    'listing_save_handoff(uuid,text,text,text,boolean,integer,numeric,smallint[],time,time,integer,boolean,integer,integer,timestamptz)',
    'listing_save_pickup_hours(uuid,text,jsonb,timestamptz,text[],integer)',
    'listing_save_bidding(uuid,boolean,date,date,integer,integer,timestamptz)',
    'listing_reopen(uuid)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
-- get_quote_inputs calls the rule helper as the caller (security invoker).
grant execute on function public.listing_booking_rule_error(uuid, date, date, timestamptz) to anon, authenticated;
grant execute on function public.listing_discount_tiers_json(uuid) to anon, authenticated;
revoke execute on function public.listing_no_pickup_days(uuid, date, date) from public;
grant execute on function public.listing_no_pickup_days(uuid, date, date) to anon, authenticated, service_role;
