-- =============================================================================================
-- Phase 4a: bookings, extras, delivery slots and slot reservations.
--
-- Status flow: draft -> pending_payment (dates, units and delivery windows held for
-- platform_config.booking_hold_minutes) -> confirmed | expired | cancelled.
-- A booking holds stock while it is `confirmed`, or `pending_payment` with expires_at in the
-- future. Expiry is server-side: every read compares expires_at with now(), create_booking expires
-- stale rows for the listing, and expire_stale_bookings() runs on a schedule (pg_cron, separate
-- _extension_ migration).
--
-- Writes happen only in SECURITY DEFINER functions. Clients get SELECT (RLS: renter sees own,
-- owner sees bookings on their listings) and can cancel their own unpaid booking. Money columns
-- are written once by create_booking (service role, priced by the server quote engine) and are
-- immutable afterwards (trigger).
--
-- Overbooking: create_booking locks the listing's listing_pricing row (SELECT ... FOR UPDATE), so
-- concurrent bookings for one listing run one after another; each re-counts units after the lock.
-- Delivery slot rows are locked the same way before their capacity is checked.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config (placeholders; confirm before launch)
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column booking_hold_minutes integer not null default 15 check (booking_hold_minutes between 1 and 1440),
  add column protection_rate_bps integer not null default 1000 check (protection_rate_bps between 0 and 10000),
  add column protection_coverage_cents integer not null default 15000 check (protection_coverage_cents >= 0),
  add column tax_includes_protection boolean not null default false,
  add column tax_includes_installation boolean not null default false;

comment on column public.platform_config.protection_rate_bps is 'Damage protection price, bps of the rental after discount.';
comment on column public.platform_config.tax_includes_protection is 'Add protection to the tax base (default: excluded).';
comment on column public.platform_config.tax_includes_installation is 'Add installation to the tax base (default: excluded).';

-- ---------------------------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------------------------
create type public.booking_status as enum ('draft', 'pending_payment', 'confirmed', 'expired', 'cancelled');
create type public.delivery_type as enum ('drop_off', 'return_pickup', 'both_ways');
create type public.delivery_leg as enum ('drop_off', 'return_pickup');

-- ---------------------------------------------------------------------------------------------
-- bookings
-- ---------------------------------------------------------------------------------------------
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  renter_id uuid not null references public.profiles (id) on delete restrict,
  listing_id uuid not null references public.listings (id) on delete restrict,
  -- Copied from the listing by trigger; lets RLS check the owner without a join.
  owner_id uuid not null references public.profiles (id) on delete restrict,
  start_date date not null,
  end_date date not null,
  -- Last day the item is out (see public.rental_last_day).
  last_day date generated always as (greatest(end_date - 1, start_date)) stored,
  quantity integer not null check (quantity between 1 and 999),
  handoff text not null check (handoff in ('pickup', 'delivery')),
  status public.booking_status not null default 'draft',
  -- Quote snapshot, integer cents, as priced by the server when the booking was created.
  currency text not null default 'usd' check (currency = 'usd'),
  rental_cents integer not null check (rental_cents >= 0),
  discount_cents integer not null default 0 check (discount_cents >= 0),
  service_fee_cents integer not null check (service_fee_cents >= 0),
  delivery_cents integer not null default 0 check (delivery_cents >= 0),
  installation_cents integer not null default 0 check (installation_cents >= 0),
  protection_cents integer not null default 0 check (protection_cents >= 0),
  tax_cents integer not null check (tax_cents >= 0),
  total_cents integer not null check (total_cents >= 0),
  hold_cents integer not null check (hold_cents >= 0),
  quote jsonb not null,
  expires_at timestamptz,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (renter_id <> owner_id),
  check (status <> 'pending_payment' or expires_at is not null),
  check (total_cents = rental_cents - discount_cents + service_fee_cents + delivery_cents
                       + installation_cents + protection_cents + tax_cents)
);
create index bookings_listing_active_idx on public.bookings (listing_id, start_date, last_day)
  where status in ('pending_payment', 'confirmed');
create index bookings_renter_idx on public.bookings (renter_id, created_at desc);
create index bookings_owner_idx on public.bookings (owner_id, created_at desc);
create index bookings_pending_expiry_idx on public.bookings (expires_at) where status = 'pending_payment';

create table public.booking_extras (
  booking_id uuid primary key references public.bookings (id) on delete cascade,
  protection boolean not null default false,
  delivery_type public.delivery_type,
  installation boolean not null default false,
  -- Renter's delivery address; visible to the renter and the listing owner only.
  delivery_street text check (char_length(btrim(delivery_street)) between 3 and 200),
  delivery_unit text check (char_length(delivery_unit) <= 40),
  delivery_postal_code text check (delivery_postal_code ~ '^[0-9]{5}$'),
  check ((delivery_type is null) = (delivery_street is null)),
  check ((delivery_type is null) = (delivery_postal_code is null)),
  check (not installation or delivery_type in ('drop_off', 'both_ways'))
);

-- ---------------------------------------------------------------------------------------------
-- Delivery windows (owner-defined) and reservations
-- ---------------------------------------------------------------------------------------------
create table public.delivery_slots (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  slot_date date not null,
  window_start time not null,
  window_end time not null,
  capacity integer not null default 1 check (capacity between 1 and 50),
  created_at timestamptz not null default now(),
  check (window_end > window_start),
  unique (listing_id, slot_date, window_start)
);

create table public.delivery_slot_reservations (
  id uuid primary key default gen_random_uuid(),
  slot_id uuid not null references public.delivery_slots (id) on delete restrict,
  booking_id uuid not null references public.bookings (id) on delete cascade,
  leg public.delivery_leg not null,
  created_at timestamptz not null default now(),
  unique (booking_id, leg)
);
create index delivery_slot_reservations_slot_idx on public.delivery_slot_reservations (slot_id);

-- ---------------------------------------------------------------------------------------------
-- Triggers: owner copy, status transitions, immutable money and terms
-- ---------------------------------------------------------------------------------------------
create function public.bookings_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    select l.owner_id into new.owner_id from public.listings l where l.id = new.listing_id;
    if new.status not in ('draft', 'pending_payment') then
      raise exception 'a booking starts as draft or pending_payment' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if (new.renter_id, new.listing_id, new.owner_id, new.start_date, new.end_date, new.quantity,
      new.handoff, new.currency, new.rental_cents, new.discount_cents, new.service_fee_cents,
      new.delivery_cents, new.installation_cents, new.protection_cents, new.tax_cents,
      new.total_cents, new.hold_cents, new.quote, new.created_at)
     is distinct from
     (old.renter_id, old.listing_id, old.owner_id, old.start_date, old.end_date, old.quantity,
      old.handoff, old.currency, old.rental_cents, old.discount_cents, old.service_fee_cents,
      old.delivery_cents, old.installation_cents, old.protection_cents, old.tax_cents,
      old.total_cents, old.hold_cents, old.quote, old.created_at) then
    raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'draft' and new.status in ('pending_payment', 'cancelled'))
    or (old.status = 'pending_payment' and new.status in ('confirmed', 'expired', 'cancelled'))
    or (old.status = 'confirmed' and new.status = 'cancelled')) then
    raise exception 'invalid booking status change % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  if new.status = 'confirmed' and old.status = 'pending_payment' then
    new.confirmed_at := coalesce(new.confirmed_at, now());
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    new.cancelled_at := coalesce(new.cancelled_at, now());
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger bookings_before_write
  before insert or update on public.bookings
  for each row execute function public.bookings_before_write();

-- ---------------------------------------------------------------------------------------------
-- Availability: max units out on any day of the rental, from holding bookings.
-- SECURITY DEFINER so public quotes can count bookings they cannot read; returns a number only.
-- ---------------------------------------------------------------------------------------------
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
      select sum(b.quantity) as units
      from generate_series(
             listing_units_available.start_date,
             -- Bounded so a public caller can't make this scan an arbitrary range.
             least(public.rental_last_day(listing_units_available.start_date,
                                          listing_units_available.end_date),
                   listing_units_available.start_date + 400),
             interval '1 day') as d(day)
      join public.bookings b
        on b.listing_id = target
       and b.start_date <= d.day::date
       and b.last_day >= d.day::date
       and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now()))
      group by d.day
    ) used), 0))::integer
  from public.listing_pricing p
  where p.listing_id = target;
$$;

-- ---------------------------------------------------------------------------------------------
-- Delivery radius: the ZIP's centroid (zip_centroids, no external geocoder) against the exact
-- pickup point (falls back to the rounded public point). Returns only yes/no, never a distance.
-- ---------------------------------------------------------------------------------------------
create function public.listing_delivery_zip_check(target uuid, zip text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'zip', listing_delivery_zip_check.zip,
    'known', z.zip is not null,
    'withinRadius', coalesce(
      z.zip is not null and h.delivery_radius_miles is not null
      and extensions.st_distance(
            extensions.st_setsrid(extensions.st_makepoint(z.lng, z.lat), 4326)::extensions.geography,
            extensions.st_setsrid(extensions.st_makepoint(
              coalesce(a.lng, l.approx_lng)::double precision,
              coalesce(a.lat, l.approx_lat)::double precision), 4326)::extensions.geography)
          <= h.delivery_radius_miles * 1609.344, false))
  from public.listings l
  join public.listing_handoff h on h.listing_id = l.id
  left join public.listing_private_address a on a.listing_id = l.id
  left join public.zip_centroids z on z.zip = listing_delivery_zip_check.zip
  where l.id = target;
$$;

-- ---------------------------------------------------------------------------------------------
-- Quote inputs gain extras facts, the delivery ZIP check and the new config values.
-- ---------------------------------------------------------------------------------------------
drop function public.get_quote_inputs(uuid, date, date);

create function public.get_quote_inputs(target uuid, start_date date, end_date date,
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
      'taxRateBps', cfg.tax_rate_bps,
      'taxBase', cfg.tax_base,
      'taxIncludesProtection', cfg.tax_includes_protection,
      'taxIncludesInstallation', cfg.tax_includes_installation,
      'holdAmountCents', cfg.hold_amount_cents,
      'maxRentalDays', cfg.max_rental_days,
      'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
      'protectionRateBps', cfg.protection_rate_bps,
      'protectionCoverageCents', cfg.protection_coverage_cents,
      'bookingHoldMinutes', cfg.booking_hold_minutes)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;

-- Delivery windows on the pickup date (drop-off) and return date (return pickup), with a
-- `full` flag. Capacity counts reservations of holding bookings only; no counts are exposed.
create function public.get_delivery_slots(target uuid, start_date date, end_date date)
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
                     where r.slot_id = s.id
                       and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now())))
                   >= s.capacity)
         order by s.slot_date, s.window_start), '[]'::jsonb)
  from public.delivery_slots s
  join public.listings l on l.id = s.listing_id and l.status = 'published'
  where s.listing_id = target and s.slot_date in (start_date, end_date);
$$;

-- True when the caller owns the listing (used to show the own-listing state; the real block is
-- in create_booking and the bookings check constraint).
create function public.viewer_owns_listing(target uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.listings l where l.id = target and l.owner_id = (select auth.uid()));
$$;

-- ---------------------------------------------------------------------------------------------
-- Expiry
-- ---------------------------------------------------------------------------------------------
create function public.expire_stale_bookings(target uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  update public.bookings
     set status = 'expired'
   where status = 'pending_payment' and expires_at <= now()
     and (target is null or listing_id = target);
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- create_booking: service role only. The API route prices the request with the quote engine and
-- passes the amounts; this function re-checks every business rule under a row lock and writes
-- the booking as pending_payment. Errors use SQLSTATE P0001 with a stable code as the message.
-- ---------------------------------------------------------------------------------------------
create function public.create_booking(
  renter uuid,
  target uuid,
  start_date date,
  end_date date,
  quantity integer,
  handoff text,
  amounts jsonb,
  quote jsonb,
  protection boolean default false,
  installation boolean default false,
  delivery_type public.delivery_type default null,
  delivery_street text default null,
  delivery_unit text default null,
  delivery_postal_code text default null,
  drop_off_slot uuid default null,
  return_slot uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  pr public.listing_pricing;
  h public.listing_handoff;
  cfg public.platform_config;
  zip_check jsonb;
  free_units integer;
  new_id uuid;
  expiry timestamptz;
  slot_ids uuid[] := array[]::uuid[];
  slot_legs public.delivery_leg[] := array[]::public.delivery_leg[];
  slot_dates date[] := array[]::date[];
  s public.delivery_slots;
  i integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Serialise bookings per listing: concurrent callers wait here, then re-count.
  select * into pr from public.listing_pricing p where p.listing_id = target for update;
  select * into l from public.listings x where x.id = target;
  if pr.listing_id is null or l.id is null or l.status <> 'published' then
    raise exception 'listing_not_found' using errcode = 'P0001';
  end if;
  if l.owner_id = renter then
    raise exception 'own_listing' using errcode = 'P0001';
  end if;
  select * into h from public.listing_handoff x where x.listing_id = target;
  select * into cfg from public.platform_config;

  -- Dates and quantity
  if end_date < start_date or start_date < current_date - 1
     or greatest(end_date - start_date, 1) > cfg.max_rental_days then
    raise exception 'invalid_dates' using errcode = 'P0001';
  end if;
  if quantity < 1 or quantity > pr.quantity then
    raise exception 'insufficient_quantity' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.listing_availability a
              where a.listing_id = target and a.kind = 'blocked'
                and a.starts_on <= public.rental_last_day(start_date, end_date)
                and a.ends_on >= start_date) then
    raise exception 'dates_unavailable' using errcode = 'P0001';
  end if;

  perform public.expire_stale_bookings(target);
  free_units := public.listing_units_available(target, start_date, end_date);
  if quantity > free_units then
    raise exception 'insufficient_quantity' using errcode = 'P0001',
      detail = json_build_object('unitsAvailable', free_units)::text;
  end if;

  -- Handoff and extras
  if handoff not in ('pickup', 'delivery') then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if handoff = 'pickup' and (delivery_type is not null or installation) then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if handoff = 'delivery' then
    if h.listing_id is null or not h.delivery_enabled or h.trip_fee_cents is null then
      raise exception 'delivery_unavailable' using errcode = 'P0001';
    end if;
    if h.trip_fee_cents > cfg.max_delivery_fee_cents then
      raise exception 'trip_fee_over_max' using errcode = 'P0001';
    end if;
    if delivery_type is null or nullif(btrim(delivery_street), '') is null or delivery_postal_code is null then
      raise exception 'address_required' using errcode = 'P0001';
    end if;
    zip_check := public.listing_delivery_zip_check(target, delivery_postal_code);
    if not (zip_check ->> 'known')::boolean then
      raise exception 'unknown_zip' using errcode = 'P0001';
    end if;
    if not (zip_check ->> 'withinRadius')::boolean then
      raise exception 'outside_delivery_area' using errcode = 'P0001';
    end if;
    if delivery_type in ('drop_off', 'both_ways') then
      if drop_off_slot is null then raise exception 'slot_required' using errcode = 'P0001'; end if;
      slot_ids := slot_ids || drop_off_slot;
      slot_legs := slot_legs || 'drop_off'::public.delivery_leg;
      slot_dates := slot_dates || start_date;
    elsif drop_off_slot is not null then
      raise exception 'invalid_request' using errcode = 'P0001';
    end if;
    if delivery_type in ('return_pickup', 'both_ways') then
      if return_slot is null then raise exception 'slot_required' using errcode = 'P0001'; end if;
      slot_ids := slot_ids || return_slot;
      slot_legs := slot_legs || 'return_pickup'::public.delivery_leg;
      slot_dates := slot_dates || end_date;
    elsif return_slot is not null then
      raise exception 'invalid_request' using errcode = 'P0001';
    end if;
  elsif drop_off_slot is not null or return_slot is not null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if installation and (not coalesce(h.installation_offered, false) or h.installation_fee_cents is null
                       or coalesce(delivery_type::text, '') not in ('drop_off', 'both_ways')) then
    raise exception 'installation_unavailable' using errcode = 'P0001';
  end if;

  -- Delivery windows: lock, then check the listing, date and capacity.
  for i in 1 .. coalesce(array_length(slot_ids, 1), 0) loop
    select * into s from public.delivery_slots x where x.id = slot_ids[i] for update;
    if s.id is null or s.listing_id <> target or s.slot_date <> slot_dates[i] then
      raise exception 'slot_invalid' using errcode = 'P0001';
    end if;
    if (select count(*) from public.delivery_slot_reservations r
          join public.bookings b on b.id = r.booking_id
         where r.slot_id = s.id
           and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now())))
       >= s.capacity then
      raise exception 'slot_full' using errcode = 'P0001';
    end if;
  end loop;

  expiry := now() + make_interval(mins => cfg.booking_hold_minutes);
  insert into public.bookings (
    renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff, status,
    rental_cents, discount_cents, service_fee_cents, delivery_cents, installation_cents,
    protection_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
  values (
    renter, target, l.owner_id, start_date, end_date, quantity, handoff, 'pending_payment',
    (amounts ->> 'rentalCents')::integer, (amounts ->> 'discountCents')::integer,
    (amounts ->> 'serviceFeeCents')::integer, (amounts ->> 'deliveryCents')::integer,
    (amounts ->> 'installationCents')::integer, (amounts ->> 'protectionCents')::integer,
    (amounts ->> 'taxCents')::integer, (amounts ->> 'totalCents')::integer,
    (amounts ->> 'holdCents')::integer, quote, expiry)
  returning id into new_id;

  insert into public.booking_extras (booking_id, protection, delivery_type, installation,
                                     delivery_street, delivery_unit, delivery_postal_code)
  values (new_id, coalesce(protection, false), delivery_type, coalesce(installation, false),
          nullif(btrim(delivery_street), ''), nullif(btrim(delivery_unit), ''), delivery_postal_code);

  for i in 1 .. coalesce(array_length(slot_ids, 1), 0) loop
    insert into public.delivery_slot_reservations (slot_id, booking_id, leg)
    values (slot_ids[i], new_id, slot_legs[i]);
  end loop;

  return jsonb_build_object('id', new_id, 'status', 'pending_payment', 'expiresAt', expiry);
end;
$$;

-- Renter cancels their own unpaid booking (releases the hold immediately).
create function public.cancel_booking(target uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bookings
     set status = 'cancelled'
   where id = target and renter_id = (select auth.uid())
     and (status = 'draft' or (status = 'pending_payment' and expires_at > now()));
  return found;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------------------------
alter table public.bookings enable row level security;
alter table public.booking_extras enable row level security;
alter table public.delivery_slots enable row level security;
alter table public.delivery_slot_reservations enable row level security;

revoke all on public.bookings, public.booking_extras, public.delivery_slots,
  public.delivery_slot_reservations from anon, authenticated;

create policy "bookings: renter or owner read" on public.bookings
  for select to authenticated
  using (renter_id = (select auth.uid()) or owner_id = (select auth.uid()));
grant select on public.bookings to authenticated;

create policy "booking_extras: renter or owner read" on public.booking_extras
  for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                   and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));
grant select on public.booking_extras to authenticated;

create policy "delivery_slot_reservations: renter or owner read" on public.delivery_slot_reservations
  for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                   and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));
grant select on public.delivery_slot_reservations to authenticated;

create policy "delivery_slots: public read published" on public.delivery_slots
  for select to anon, authenticated using (
    exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'));
create policy "delivery_slots: owner all" on public.delivery_slots
  for all to authenticated
  using (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select on public.delivery_slots to anon, authenticated;
grant insert, update, delete on public.delivery_slots to authenticated;
revoke update (listing_id) on public.delivery_slots from authenticated;

-- Function access
revoke execute on function public.bookings_before_write() from public, anon, authenticated;
revoke execute on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
  boolean, boolean, public.delivery_type, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
  boolean, boolean, public.delivery_type, text, text, text, uuid, uuid) to service_role;
revoke execute on function public.expire_stale_bookings(uuid) from public, anon, authenticated;
grant execute on function public.expire_stale_bookings(uuid) to service_role;
revoke execute on function public.cancel_booking(uuid) from public, anon;
grant execute on function public.cancel_booking(uuid) to authenticated;
revoke execute on function public.listing_delivery_zip_check(uuid, text) from public;
grant execute on function public.listing_delivery_zip_check(uuid, text) to anon, authenticated, service_role;
revoke execute on function public.listing_units_available(uuid, date, date) from public;
grant execute on function public.listing_units_available(uuid, date, date) to anon, authenticated, service_role;
revoke execute on function public.get_delivery_slots(uuid, date, date) from public;
grant execute on function public.get_delivery_slots(uuid, date, date) to anon, authenticated, service_role;
revoke execute on function public.viewer_owns_listing(uuid) from public, anon;
grant execute on function public.viewer_owns_listing(uuid) to authenticated;
