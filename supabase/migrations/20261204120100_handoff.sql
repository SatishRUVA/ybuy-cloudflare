-- =============================================================================================
-- Phase 8a: pickup windows, handoff legs and PINs, deposit holds, no-shows, reschedules, early
-- returns and the owner review. See docs/phase-8-plan.md.
--
-- Every timing and limit is a platform_config column. Rules run in SECURITY DEFINER functions
-- that use now() and auth.uid() only; client clocks are never trusted. Times are UTC
-- (timestamptz); local dates and windows use the listing's timezone.
--
-- Lock order (matches create_booking): listing_pricing -> bookings -> booking_legs -> holds.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column pickup_window_minutes integer not null default 60 check (pickup_window_minutes between 15 and 240),
  add column default_listing_timezone text not null default 'America/Chicago',
  add column window_autoassign_hours integer not null default 24 check (window_autoassign_hours between 1 and 168),
  add column early_return_refund_enabled boolean not null default false,
  add column hold_lead_hours integer not null default 24 check (hold_lead_hours between 1 and 144),
  add column hold_action_deadline_hours integer not null default 2 check (hold_action_deadline_hours between 1 and 48),
  add column hold_reminder_hours integer[] not null default '{24,6}',
  add column hold_renew_margin_hours integer not null default 24 check (hold_renew_margin_hours between 1 and 96),
  add column hold_missed_outcome text not null default 'renter_no_show' check (hold_missed_outcome in ('renter_no_show')),
  add column hold_auth_validity_hours integer not null default 144 check (hold_auth_validity_hours between 24 and 720),
  add column hold_max_attempts integer not null default 3 check (hold_max_attempts between 1 and 10),
  add column handoff_grace_minutes integer not null default 15 check (handoff_grace_minutes between 0 and 120),
  add column pin_attempt_limit integer not null default 5 check (pin_attempt_limit between 1 and 20),
  add column pin_expiry_grace_minutes integer not null default 30 check (pin_expiry_grace_minutes between 0 and 240),
  add column condition_flag_minutes integer not null default 15 check (condition_flag_minutes between 1 and 240),
  add column owner_review_hours integer not null default 24 check (owner_review_hours between 1 and 168),
  add column reschedule_response_hours integer not null default 12 check (reschedule_response_hours between 1 and 72),
  add column overdue_reminder_hours integer not null default 6 check (overdue_reminder_hours between 1 and 48),
  add column handoff_photo_min integer not null default 1 check (handoff_photo_min between 0 and 10),
  add column handoff_photo_max integer not null default 6 check (handoff_photo_max between 1 and 20);
alter table public.platform_config add constraint platform_config_handoff_photos_range
  check (handoff_photo_min <= handoff_photo_max);
alter table public.platform_config add constraint platform_config_renew_inside_validity
  check (hold_renew_margin_hours < hold_auth_validity_hours);

comment on column public.platform_config.hold_action_deadline_hours is
  'A hold the bank wants confirmed must be confirmed this many hours before the pickup window (or, if placed late, within this many hours, never after the window starts).';
comment on column public.platform_config.hold_auth_validity_hours is
  'Assumed card authorization lifetime when Stripe returns no capture_before.';

-- ---------------------------------------------------------------------------------------------
-- Listings: timezone and weekly pickup hours
-- ---------------------------------------------------------------------------------------------
alter table public.listings add column timezone text check (timezone is null or char_length(timezone) between 1 and 64);
comment on column public.listings.timezone is 'IANA zone for windows; null = platform_config.default_listing_timezone.';

create table public.listing_pickup_hours (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday (extract(dow))
  open_time time not null,
  close_time time not null,
  capacity integer not null default 1 check (capacity between 1 and 50),
  check (close_time > open_time),
  unique (listing_id, weekday, open_time)
);

-- ---------------------------------------------------------------------------------------------
-- Bookings: new columns
-- ---------------------------------------------------------------------------------------------
alter table public.bookings
  add column needs_windows_at timestamptz,
  add column damage_reported_at timestamptz,
  add column no_show_party text check (no_show_party in ('renter', 'owner')),
  add column no_show_at timestamptz,
  add column completed_at timestamptz,
  add column review_ends_at timestamptz,
  add column hold_deadline_at timestamptz,
  add column hold_renewal_failed_at timestamptz,
  -- Last day the units stay out when it differs from last_day (early return, owner-missed return).
  add column stock_last_day date,
  add constraint bookings_no_show_party check ((status = 'no_show') = (no_show_party is not null));

create index bookings_listing_live_idx on public.bookings (listing_id, start_date)
  where status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review');

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.pickup_slot_reservations (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  slot_start timestamptz not null,
  booking_id uuid not null references public.bookings (id) on delete cascade,
  leg public.handoff_leg not null,
  created_at timestamptz not null default now(),
  unique (booking_id, leg)
);
create index pickup_slot_reservations_slot_idx on public.pickup_slot_reservations (listing_id, slot_start);

create table public.booking_legs (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  leg public.handoff_leg not null,
  mode text not null check (mode in ('self', 'delivery')),
  giver_id uuid not null references public.profiles (id),
  receiver_id uuid not null references public.profiles (id),
  traveler_id uuid not null references public.profiles (id),
  window_start timestamptz,
  window_end timestamptz,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'en_route', 'arrived', 'completed', 'missed')),
  on_my_way_at timestamptz,
  owner_arrived_at timestamptz,
  renter_arrived_at timestamptz,
  fallback_giver_at timestamptz,
  fallback_receiver_at timestamptz,
  completed_at timestamptz,
  completed_via text check (completed_via in ('pin', 'fallback')),
  owner_missed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (booking_id, leg),
  check ((window_start is null) = (window_end is null)),
  check (window_end is null or window_end > window_start),
  check ((status = 'completed') = (completed_at is not null))
);

create table public.handoff_pins (
  id uuid primary key default gen_random_uuid(),
  leg_id uuid not null references public.booking_legs (id) on delete cascade,
  pin_hash bytea not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  used_at timestamptz,
  voided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index handoff_pins_live_idx on public.handoff_pins (leg_id) where used_at is null and voided_at is null;

create table public.booking_holds (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete restrict,
  seq integer not null check (seq >= 1),
  payment_intent_id text unique,
  amount_cents integer not null check (amount_cents >= 0),
  status text not null default 'pending'
    check (status in ('pending', 'requires_action', 'authorized', 'released', 'failed', 'replaced')),
  extended boolean not null default false,
  capture_before timestamptz,
  action_deadline timestamptz,
  replaces_id uuid references public.booking_holds (id),
  claimed_at timestamptz not null default now(),
  authorized_at timestamptz,
  -- Set when the Stripe PaymentIntent must be cancelled; cancelled_at once it is.
  cancel_due boolean not null default false,
  cancelled_at timestamptz,
  release_attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (booking_id, seq)
);
-- One live hold per booking; a renewal may be in flight (pending) next to it.
create unique index booking_holds_live_idx on public.booking_holds (booking_id)
  where status in ('requires_action', 'authorized');
create unique index booking_holds_pending_idx on public.booking_holds (booking_id) where status = 'pending';
create index booking_holds_cancel_idx on public.booking_holds (updated_at) where cancel_due and cancelled_at is null;

create table public.condition_reports (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  leg_id uuid references public.booking_legs (id) on delete cascade,
  kind text not null check (kind in ('pickup_condition', 'renter_accept', 'renter_flag', 'return_review',
                                     'damage', 'fallback', 'overdue')),
  author_id uuid not null references public.profiles (id),
  note text check (char_length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index condition_reports_booking_idx on public.condition_reports (booking_id, created_at);

create table public.condition_photos (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.condition_reports (id) on delete cascade,
  path text not null unique,
  created_at timestamptz not null default now()
);

create table public.reschedule_proposals (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  leg_id uuid not null references public.booking_legs (id) on delete cascade,
  proposed_by uuid not null references public.profiles (id),
  slot_start timestamptz,
  delivery_slot_id uuid references public.delivery_slots (id),
  window_start timestamptz not null,
  window_end timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired')),
  respond_by timestamptz not null,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  check ((slot_start is null) <> (delivery_slot_id is null))
);
create unique index reschedule_proposals_pending_idx on public.reschedule_proposals (leg_id) where status = 'pending';

create table public.early_returns (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings (id) on delete cascade,
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  proposal_id uuid references public.reschedule_proposals (id),
  returned_at timestamptz,
  freed_from_date date
);

-- Append-only timeline (8b turns these into notifications).
create table public.booking_events (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.bookings (id) on delete cascade,
  kind text not null check (kind ~ '^[a-z_:]{3,60}$'),
  actor_id uuid,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index booking_events_booking_idx on public.booking_events (booking_id, id);
create index booking_events_kind_idx on public.booking_events (kind, created_at);

create function public.booking_events_append_only()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'booking_events is append-only' using errcode = 'check_violation';
end;
$$;
-- Updates are refused; rows go only when their booking is deleted (cascade). Clients can't write.
create trigger booking_events_append_only before update on public.booking_events
  for each row execute function public.booking_events_append_only();

-- Private bucket for handoff photos: <booking id>/<file>; only the two parties can read or add.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('handoff-photos', 'handoff-photos', false, 3145728, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create function public.booking_is_live(s public.booking_status)
returns boolean language sql immutable set search_path = '' as $$
  select s in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review');
$$;

create function public.booking_holds_stock(s public.booking_status, expires timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select public.booking_is_live(s) or (s = 'pending_payment' and expires > now());
$$;

create function public.listing_tz(target uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select l.timezone from public.listings l where l.id = target),
                  (select c.default_listing_timezone from public.platform_config c));
$$;

create function public.log_booking_event(p_booking uuid, p_kind text, p_actor uuid default null,
                                         p_data jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.booking_events (booking_id, kind, actor_id, data)
  values (p_booking, p_kind, p_actor, coalesce(p_data, '{}'::jsonb));
$$;

-- Booking locked for a party's action; raises booking_not_found for anyone else.
create function public.booking_for_party(target uuid)
returns public.bookings language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  perform 1 from public.listing_pricing p
   where p.listing_id = (select x.listing_id from public.bookings x where x.id = target) for update;
  select * into b from public.bookings x where x.id = target for update;
  if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  return b;
end;
$$;

create function public.booking_has_authorized_hold(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.booking_holds h where h.booking_id = target and h.status = 'authorized');
$$;

-- When a hold the bank wants confirmed is due (see the config comment).
create function public.hold_deadline_for(p_window_start timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select greatest(p_window_start - make_interval(hours => c.hold_action_deadline_hours),
                  least(p_window_start, now() + make_interval(hours => c.hold_action_deadline_hours)))
    from public.platform_config c;
$$;

create function public.validate_photo_paths(target uuid, p_paths text[], p_required boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  n integer := coalesce(array_length(p_paths, 1), 0);
  p text;
begin
  select * into cfg from public.platform_config;
  if n > cfg.handoff_photo_max or (p_required and n < cfg.handoff_photo_min) then
    perform public.raise_code('photo_count', jsonb_build_object('min', cfg.handoff_photo_min, 'max', cfg.handoff_photo_max));
  end if;
  foreach p in array coalesce(p_paths, array[]::text[]) loop
    if split_part(p, '/', 1) <> target::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'handoff-photos' and o.name = p)
       or exists (select 1 from public.condition_photos x where x.path = p) then
      perform public.raise_code('photo_invalid');
    end if;
  end loop;
end;
$$;

create function public.add_condition_report(b public.bookings, p_leg uuid, p_kind text, p_note text, p_paths text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rid uuid;
begin
  insert into public.condition_reports (booking_id, leg_id, kind, author_id, note)
  values (b.id, p_leg, p_kind, (select auth.uid()), nullif(btrim(p_note), ''))
  returning id into rid;
  insert into public.condition_photos (report_id, path) select rid, x from unnest(coalesce(p_paths, array[]::text[])) x;
  perform public.log_booking_event(b.id, 'condition:' || p_kind, (select auth.uid()), jsonb_build_object('reportId', rid));
  return rid;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Pickup windows
-- ---------------------------------------------------------------------------------------------
create function public.listing_pickup_grid(target uuid, p_date date)
returns table (slot_start timestamptz, slot_end timestamptz, capacity integer)
language sql stable security definer set search_path = '' as $$
  select (p_date + h.open_time + make_interval(mins => k * c.pickup_window_minutes)) at time zone public.listing_tz(target),
         (p_date + h.open_time + make_interval(mins => (k + 1) * c.pickup_window_minutes)) at time zone public.listing_tz(target),
         h.capacity
    from public.listing_pickup_hours h
    cross join public.platform_config c
    cross join lateral generate_series(0, (floor(extract(epoch from (h.close_time - h.open_time)) / 60
                                                 / c.pickup_window_minutes))::integer - 1) k
   where h.listing_id = target and h.weekday = extract(dow from p_date)::integer;
$$;

create function public.pickup_slot_used(target uuid, p_start timestamptz, p_exclude uuid default null)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.pickup_slot_reservations r
    join public.bookings b on b.id = r.booking_id
   where r.listing_id = target and r.slot_start = p_start
     and public.booking_holds_stock(b.status, b.expires_at)
     and r.booking_id is distinct from p_exclude;
$$;

-- Checks a window start for a listing (open, in the future, not full); returns its end.
-- p_date null = any date. Callers hold the listing_pricing lock.
create function public.pickup_slot_check(target uuid, p_start timestamptz, p_date date, p_exclude uuid default null)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare
  g record;
  d date := (p_start at time zone public.listing_tz(target))::date;
begin
  if p_start is null or p_start <= now() or (p_date is not null and d <> p_date) then
    perform public.raise_code('pickup_slot_invalid');
  end if;
  select * into g from public.listing_pickup_grid(target, d) x where x.slot_start = p_start;
  if g.slot_start is null then perform public.raise_code('pickup_slot_invalid'); end if;
  if public.pickup_slot_used(target, p_start, p_exclude) >= g.capacity then
    perform public.raise_code('pickup_slot_full');
  end if;
  return g.slot_end;
end;
$$;

-- Public: a published listing's pickup windows on a local date, with a `full` flag (no counts).
create function public.pickup_slots(target uuid, p_date date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'start', g.slot_start, 'end', g.slot_end,
           'full', public.pickup_slot_used(target, g.slot_start) >= g.capacity) order by g.slot_start), '[]'::jsonb)
    from public.listing_pickup_grid(target, p_date) g
   where g.slot_start > now()
     and exists (select 1 from public.listings l where l.id = target and l.status = 'published');
$$;

-- Owner (wizard handoff step): timezone and weekly hours, replaced as a whole.
create function public.listing_save_pickup_hours(target uuid, p_timezone text, p_hours jsonb,
                                                 p_expected_updated_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.listings;
  cfg public.platform_config;
  h jsonb;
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
  if jsonb_typeof(coalesce(p_hours, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_hours, '[]'::jsonb)) > 21 then
    perform public.raise_code('invalid_hours');
  end if;
  delete from public.listing_pickup_hours where listing_id = target;
  for h in select * from jsonb_array_elements(coalesce(p_hours, '[]'::jsonb)) loop
    begin
      if ((h ->> 'close')::time - (h ->> 'open')::time) < make_interval(mins => cfg.pickup_window_minutes) then
        perform public.raise_code('invalid_hours');
      end if;
      insert into public.listing_pickup_hours (listing_id, weekday, open_time, close_time, capacity)
      values (target, (h ->> 'weekday')::smallint, (h ->> 'open')::time, (h ->> 'close')::time,
              coalesce((h ->> 'capacity')::integer, 1));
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

-- ---------------------------------------------------------------------------------------------
-- Availability, delivery windows and edit locks count every live state; early and late returns
-- move the last day out (stock_last_day).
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
      select sum(x.units) as units
      from generate_series(
             listing_units_available.start_date,
             least(public.rental_last_day(listing_units_available.start_date,
                                          listing_units_available.end_date),
                   listing_units_available.start_date + 400),
             interval '1 day') as d(day)
      join (
        select b.start_date, coalesce(b.stock_last_day, b.last_day) as last_day, b.quantity as units
          from public.bookings b
         where b.listing_id = target
           and public.booking_holds_stock(b.status, b.expires_at)
        union all
        select a.start_date, a.last_day, a.quantity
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
  where p.listing_id = target;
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
  where s.listing_id = target and s.slot_date in (start_date, end_date);
$$;

create or replace function public.listing_lock_facts(target uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with holding as (
    select b.* from public.bookings b
     where b.listing_id = target and coalesce(b.stock_last_day, b.last_day) >= current_date
       and public.booking_holds_stock(b.status, b.expires_at)
  ), live_auctions as (
    select a.* from public.auctions a where a.listing_id = target and a.status in ('open', 'offered')
  ), units as (
    select coalesce(max(u.n), 0)::integer as booked from (
      select sum(h.quantity) as n
        from holding h, generate_series(greatest(h.start_date, current_date),
                                        coalesce(h.stock_last_day, h.last_day), interval '1 day') d
       group by d) u
  ), facts as (
    select (select count(*) from holding)::integer as upcoming,
           (select booked from units) as booked,
           exists (select 1 from holding h where h.handoff = 'delivery') as delivery,
           exists (select 1 from holding h join public.booking_extras e on e.booking_id = h.id
                    where e.installation) as installation,
           exists (select 1 from live_auctions) as auction_open,
           exists (select 1 from live_auctions a join public.bids x on x.auction_id = a.id) as auction_bids
  )
  select jsonb_build_object(
    'upcomingBookings', f.upcoming,
    'minQuantity', greatest(f.booked, 1),
    'quantityLocked', f.auction_bids,
    'itemValueLocked', f.upcoming > 0,
    'deliveryLocked', f.delivery,
    'installationLocked', f.installation,
    'auctionLocked', f.auction_open,
    'lockedRanges', coalesce((
      select jsonb_agg(jsonb_build_object('startsOn', r.s, 'endsOn', r.e) order by r.s)
        from (select h.start_date as s, coalesce(h.stock_last_day, h.last_day) as e from holding h
              union all
              select a.start_date, a.last_day from live_auctions a) r), '[]'::jsonb),
    'archiveBlockedBy', case when f.upcoming > 0 then 'has_upcoming_bookings'
                             when f.auction_open then 'auction_open' end)
  from facts f;
$$;

-- ---------------------------------------------------------------------------------------------
-- Booking status transitions (replaces the Phase 4a trigger function)
-- ---------------------------------------------------------------------------------------------
create or replace function public.bookings_before_write()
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
    or (old.status = 'confirmed' and new.status in ('ready', 'no_show', 'cancelled'))
    -- ready -> confirmed: the authorized hold was lost before pickup and must be placed again.
    or (old.status = 'ready' and new.status in ('in_progress', 'confirmed', 'no_show', 'cancelled'))
    or (old.status = 'in_progress' and new.status = 'return_due')
    or (old.status = 'return_due' and new.status in ('overdue', 'owner_review'))
    -- overdue -> return_due: the owner missed the return pickup (never late for the renter).
    or (old.status = 'overdue' and new.status in ('owner_review', 'return_due'))
    or (old.status = 'owner_review' and new.status = 'completed')) then
    raise exception 'invalid booking status change % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  if new.status = 'confirmed' and old.status = 'pending_payment' then
    new.confirmed_at := coalesce(new.confirmed_at, now());
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    new.cancelled_at := coalesce(new.cancelled_at, now());
  end if;
  if new.status = 'no_show' and old.status <> 'no_show' then
    new.no_show_at := coalesce(new.no_show_at, now());
  end if;
  if new.status = 'completed' and old.status <> 'completed' then
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Legs are created when a booking is confirmed, from its delivery and pickup reservations.
create function public.booking_create_legs(b public.bookings)
returns void language plpgsql security definer set search_path = '' as $$
declare
  ex public.booking_extras;
  cfg public.platform_config;
  tz text := public.listing_tz(b.listing_id);
  lg public.handoff_leg;
  lmode text;
  ws timestamptz;
  we timestamptz;
begin
  select * into ex from public.booking_extras x where x.booking_id = b.id;
  select * into cfg from public.platform_config;
  foreach lg in array array['pickup', 'return']::public.handoff_leg[] loop
    lmode := case when b.handoff = 'delivery' and (
                   (lg = 'pickup' and ex.delivery_type in ('drop_off', 'both_ways'))
                or (lg = 'return' and ex.delivery_type in ('return_pickup', 'both_ways')))
                 then 'delivery' else 'self' end;
    ws := null; we := null;
    if lmode = 'delivery' then
      select (s.slot_date + s.window_start) at time zone tz, (s.slot_date + s.window_end) at time zone tz
        into ws, we
        from public.delivery_slot_reservations r join public.delivery_slots s on s.id = r.slot_id
       where r.booking_id = b.id and r.leg = case when lg = 'pickup' then 'drop_off' else 'return_pickup' end::public.delivery_leg;
    else
      select r.slot_start, r.slot_start + make_interval(mins => cfg.pickup_window_minutes) into ws, we
        from public.pickup_slot_reservations r where r.booking_id = b.id and r.leg = lg;
    end if;
    insert into public.booking_legs (booking_id, leg, mode, giver_id, receiver_id, traveler_id, window_start, window_end)
    values (b.id, lg, lmode,
            case when lg = 'pickup' then b.owner_id else b.renter_id end,
            case when lg = 'pickup' then b.renter_id else b.owner_id end,
            case when lmode = 'delivery' then b.owner_id else b.renter_id end,
            ws, we)
    on conflict (booking_id, leg) do nothing;
  end loop;
  if exists (select 1 from public.booking_legs l where l.booking_id = b.id and l.window_start is null) then
    update public.bookings set needs_windows_at = coalesce(needs_windows_at, now()) where id = b.id;
  end if;
end;
$$;

create function public.bookings_after_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.log_booking_event(new.id, 'status:' || new.status::text, (select auth.uid()),
                                   jsonb_build_object('from', old.status));
  if new.status = 'confirmed' and old.status = 'pending_payment' then
    perform public.booking_create_legs(new);
  end if;
  if new.status in ('completed', 'cancelled', 'no_show', 'expired') then
    update public.booking_holds
       set status = 'released', cancel_due = payment_intent_id is not null or status = 'pending', updated_at = now()
     where booking_id = new.id and status in ('pending', 'requires_action', 'authorized');
    update public.handoff_pins p set voided_at = now()
      from public.booking_legs l
     where l.id = p.leg_id and l.booking_id = new.id and p.used_at is null and p.voided_at is null;
    update public.reschedule_proposals set status = 'expired', responded_at = now()
     where booking_id = new.id and status = 'pending';
  end if;
  return null;
end;
$$;
create trigger bookings_after_status after update on public.bookings
  for each row when (new.status is distinct from old.status)
  execute function public.bookings_after_status();

-- Existing confirmed bookings: legs, and the "needs windows" prompt where a window is missing.
do $$
declare b public.bookings;
begin
  for b in select * from public.bookings where status = 'confirmed' loop
    perform public.booking_create_legs(b);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- create_booking / auction_rebook gain pickup_window and return_window (UTC window starts) for
-- the legs the renter handles themselves.
-- ---------------------------------------------------------------------------------------------
drop function public.auction_rebook(uuid, uuid, jsonb, jsonb, boolean, boolean, public.delivery_type,
  text, text, text, uuid, uuid, text);
drop function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
  boolean, boolean, public.delivery_type, text, text, text, uuid, uuid);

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
  return_slot uuid default null,
  pickup_window timestamptz default null,
  return_window timestamptz default null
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
  self_pickup boolean;
  self_return boolean;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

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

  for i in 1 .. coalesce(array_length(slot_ids, 1), 0) loop
    select * into s from public.delivery_slots x where x.id = slot_ids[i] for update;
    if s.id is null or s.listing_id <> target or s.slot_date <> slot_dates[i] then
      raise exception 'slot_invalid' using errcode = 'P0001';
    end if;
    if (select count(*) from public.delivery_slot_reservations r
          join public.bookings b on b.id = r.booking_id
         where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))
       >= s.capacity then
      raise exception 'slot_full' using errcode = 'P0001';
    end if;
  end loop;

  -- Pickup windows for the legs the renter handles. Required once the owner has set pickup hours;
  -- listings without hours book without a window and get the "needs windows" prompt.
  self_pickup := handoff = 'pickup' or delivery_type = 'return_pickup';
  self_return := handoff = 'pickup' or delivery_type = 'drop_off';
  if (not self_pickup and pickup_window is not null) or (not self_return and return_window is not null) then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.listing_pickup_hours x where x.listing_id = target)
     and ((self_pickup and pickup_window is null) or (self_return and return_window is null)) then
    raise exception 'pickup_slot_required' using errcode = 'P0001';
  end if;
  if pickup_window is not null then perform public.pickup_slot_check(target, pickup_window, start_date); end if;
  if return_window is not null then perform public.pickup_slot_check(target, return_window, end_date); end if;
  if pickup_window is not null and return_window is not null and return_window <= pickup_window then
    raise exception 'pickup_slot_invalid' using errcode = 'P0001';
  end if;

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
  if pickup_window is not null then
    insert into public.pickup_slot_reservations (listing_id, slot_start, booking_id, leg)
    values (target, pickup_window, new_id, 'pickup');
  end if;
  if return_window is not null then
    insert into public.pickup_slot_reservations (listing_id, slot_start, booking_id, leg)
    values (target, return_window, new_id, 'return');
  end if;

  return jsonb_build_object('id', new_id, 'status', 'pending_payment', 'expiresAt', expiry);
end;
$$;

create function public.auction_rebook(
  target uuid, renter uuid, amounts jsonb, quote jsonb,
  protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null,
  delivery_unit text default null, delivery_postal_code text default null,
  drop_off_slot uuid default null, return_slot uuid default null, handoff text default 'pickup',
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.auctions;
  o public.auction_offers;
  b public.bookings;
  created jsonb;
  new_id uuid;
  rental integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into a from public.auctions x where x.id = target for update;
  select * into o from public.auction_offers x
   where x.auction_id = target and x.bidder_id = renter and x.status = 'pending' for update;
  if a.id is null or o.id is null then
    raise exception 'no_offer' using errcode = 'P0001';
  end if;
  select * into b from public.bookings x where x.id = o.booking_id for update;
  if not (b.status = 'pending_payment' and b.expires_at > now()) then
    raise exception 'offer_expired' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.checkout_sessions s where s.booking_id = b.id) then
    raise exception 'extras_locked' using errcode = 'P0001';
  end if;
  rental := o.daily_rate_cents * a.quantity * greatest(a.end_date - a.start_date, 1);
  if (amounts ->> 'rentalCents')::integer <> rental or coalesce((amounts ->> 'discountCents')::integer, 0) <> 0 then
    raise exception 'amount_mismatch' using errcode = 'P0001';
  end if;

  update public.bookings set status = 'cancelled' where id = b.id;
  update public.auction_offers set booking_id = null where id = o.id;
  created := public.create_booking(
    renter => renter, target => a.listing_id, start_date => a.start_date, end_date => a.end_date,
    quantity => a.quantity, handoff => handoff, amounts => amounts,
    quote => quote || jsonb_build_object('auction', jsonb_build_object('id', a.id,
                                                                     'dailyRateCents', o.daily_rate_cents)),
    protection => protection, installation => installation, delivery_type => delivery_type,
    delivery_street => delivery_street, delivery_unit => delivery_unit,
    delivery_postal_code => delivery_postal_code, drop_off_slot => drop_off_slot,
    return_slot => return_slot, pickup_window => pickup_window, return_window => return_window);
  new_id := (created ->> 'id')::uuid;
  update public.bookings set expires_at = b.expires_at where id = new_id;
  update public.auction_offers set booking_id = new_id where id = o.id;
  return jsonb_build_object('id', new_id, 'status', 'pending_payment', 'expiresAt', b.expires_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Windows for bookings without them (backfill prompt, owner-missed return)
-- ---------------------------------------------------------------------------------------------
create function public.booking_set_window(b public.bookings, p_leg public.handoff_leg, p_start timestamptz,
                                          p_date date)
returns void language plpgsql security definer set search_path = '' as $$
declare
  we timestamptz := public.pickup_slot_check(b.listing_id, p_start, p_date, b.id);
begin
  delete from public.pickup_slot_reservations where booking_id = b.id and leg = p_leg;
  insert into public.pickup_slot_reservations (listing_id, slot_start, booking_id, leg)
  values (b.listing_id, p_start, b.id, p_leg);
  update public.booking_legs
     set window_start = p_start, window_end = we, status = 'scheduled', on_my_way_at = null,
         owner_arrived_at = null, renter_arrived_at = null, fallback_giver_at = null,
         fallback_receiver_at = null, updated_at = now()
   where booking_id = b.id and leg = p_leg;
  update public.handoff_pins p set voided_at = now()
    from public.booking_legs l
   where l.id = p.leg_id and l.booking_id = b.id and l.leg = p_leg and p.used_at is null and p.voided_at is null;
end;
$$;

create function public.booking_refresh_needs_windows(target uuid)
returns void language sql security definer set search_path = '' as $$
  update public.bookings set needs_windows_at = case
      when exists (select 1 from public.booking_legs l where l.booking_id = target and l.window_start is null)
      then coalesce(needs_windows_at, now()) end
   where id = target;
$$;

-- Renter: pick windows for a confirmed booking that has none, or a new return window after the
-- owner missed the return pickup (then any later date is allowed; those days are never charged).
create function public.choose_booking_windows(target uuid, p_pickup timestamptz default null,
                                              p_return timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  pl public.booking_legs;
  rl public.booking_legs;
  tz text;
begin
  if b.renter_id <> (select auth.uid()) then perform public.raise_code('forbidden'); end if;
  select * into pl from public.booking_legs x where x.booking_id = b.id and x.leg = 'pickup' for update;
  select * into rl from public.booking_legs x where x.booking_id = b.id and x.leg = 'return' for update;
  tz := public.listing_tz(b.listing_id);
  if p_pickup is not null then
    if not (b.status in ('confirmed', 'ready') and pl.mode = 'self' and pl.window_start is null) then
      perform public.raise_code('windows_not_needed');
    end if;
    perform public.booking_set_window(b, 'pickup', p_pickup, b.start_date);
  end if;
  if p_return is not null then
    if rl.mode = 'self' and rl.owner_missed_at is not null and rl.status = 'missed'
       and b.status in ('in_progress', 'return_due', 'overdue') then
      perform public.booking_set_window(b, 'return', p_return, null);
      update public.bookings
         set stock_last_day = greatest(last_day, (p_return at time zone tz)::date)
       where id = b.id;
    elsif rl.mode = 'self' and rl.window_start is null and b.status in ('confirmed', 'ready') then
      if p_pickup is not null and p_return <= p_pickup then perform public.raise_code('pickup_slot_invalid'); end if;
      perform public.booking_set_window(b, 'return', p_return, b.end_date);
    else
      perform public.raise_code('windows_not_needed');
    end if;
  end if;
  if p_pickup is null and p_return is null then perform public.raise_code('invalid_request'); end if;
  perform public.booking_refresh_needs_windows(b.id);
  perform public.log_booking_event(b.id, 'windows_chosen', (select auth.uid()),
                                   jsonb_build_object('pickup', p_pickup, 'return', p_return));
  return public.get_handoff_state(b.id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Refunds (existing refund path: payment_refunds, sent by reconciliation / cron routes).
-- One refund per payment: each booking has at most one of no-show (renter or owner) or
-- owner-missed return.
-- ---------------------------------------------------------------------------------------------
create function public.booking_queue_refund(b public.bookings, p_amount integer, p_reason text, p_full boolean)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  pay public.booking_payments;
begin
  select * into pay from public.booking_payments p where p.booking_id = b.id for update;
  if pay.payment_intent_id is null or pay.status <> 'paid' or coalesce(p_amount, 0) <= 0 then
    return 0;
  end if;
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason)
  values (pay.payment_intent_id, b.id, least(p_amount, pay.amount_cents), p_reason)
  on conflict do nothing;
  if not found then return 0; end if;
  if p_full then
    update public.booking_payments
       set status = 'refund_pending', transfer_status = 'not_due', updated_at = now()
     where booking_id = b.id;
  end if;
  insert into public.notification_emails (booking_id, kind, recipient_role)
  values (b.id, 'payment_refunded', 'renter') on conflict do nothing;
  return least(p_amount, pay.amount_cents);
end;
$$;

-- Return-leg delivery fee: all of it for return_pickup, half (rounded down) of a round trip.
create function public.booking_return_leg_fee_cents(b public.bookings)
returns integer language sql stable security definer set search_path = '' as $$
  select case e.delivery_type when 'return_pickup' then b.delivery_cents
                              when 'both_ways' then b.delivery_cents / 2 else 0 end
    from public.booking_extras e where e.booking_id = b.id;
$$;

-- Tax on refunded items, with today's tax rules (see api-gaps tax-review), capped at the tax paid.
create function public.booking_refund_tax_cents(b public.bookings, p_protection integer, p_installation integer,
                                                p_delivery integer)
returns integer language sql stable security definer set search_path = '' as $$
  select least(b.tax_cents, public.apply_bps(
           (case when c.tax_includes_protection then p_protection else 0 end)
         + (case when c.tax_includes_installation then p_installation else 0 end)
         + (case when c.tax_base = 'rental_service_fee_and_delivery' then p_delivery else 0 end),
         c.tax_rate_bps)::integer)
    from public.platform_config c;
$$;

-- Renter no-show: rental, service fee and the attempted drop-off are kept; protection,
-- installation, the unused return leg and their tax are refunded.
create function public.renter_no_show_refund(b public.bookings)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  ret integer := coalesce(public.booking_return_leg_fee_cents(b), 0);
  tax integer := public.booking_refund_tax_cents(b, b.protection_cents, b.installation_cents, ret);
begin
  return jsonb_build_object('protectionCents', b.protection_cents, 'installationCents', b.installation_cents,
    'returnDeliveryCents', ret, 'taxCents', tax,
    'totalCents', b.protection_cents + b.installation_cents + ret + tax);
end;
$$;

create function public.booking_mark_no_show(b public.bookings, p_party text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  refund jsonb;
  queued integer;
begin
  update public.bookings set status = 'no_show', no_show_party = p_party where id = b.id;
  update public.booking_legs set status = 'missed', updated_at = now()
   where booking_id = b.id and status <> 'completed';
  if p_party = 'owner' then
    refund := jsonb_build_object('totalCents', b.total_cents);
    queued := public.booking_queue_refund(b, b.total_cents, 'owner_no_show', true);
  else
    refund := public.renter_no_show_refund(b);
    queued := public.booking_queue_refund(b, (refund ->> 'totalCents')::integer, 'renter_no_show', false);
  end if;
  perform public.log_booking_event(b.id, 'no_show', p_actor,
                                   jsonb_build_object('party', p_party, 'refund', refund, 'queuedCents', queued));
  return jsonb_build_object('status', 'no_show', 'party', p_party, 'refundCents', queued);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Handoff: state and actions
-- ---------------------------------------------------------------------------------------------
create function public.leg_window_open(l public.booking_legs, p_now timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select l.window_start is not null
     and p_now between l.window_start - make_interval(mins => c.handoff_grace_minutes)
                   and l.window_end + make_interval(mins => c.handoff_grace_minutes)
    from public.platform_config c;
$$;

create function public.leg_booking_state_ok(b public.bookings, l public.booking_legs)
returns boolean language sql immutable set search_path = '' as $$
  select (l.leg = 'pickup' and b.status = 'ready')
      or (l.leg = 'return' and b.status in ('in_progress', 'return_due', 'overdue'));
$$;

-- Actions the viewer may take on a leg right now (the UI only shows these).
create function public.leg_actions(b public.bookings, l public.booking_legs, me uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  acts text[] := array[]::text[];
  win_open boolean := public.leg_window_open(l, now());
  live boolean := public.leg_booking_state_ok(b, l) and l.status not in ('completed', 'missed');
  held boolean := public.booking_has_authorized_hold(b.id);
  mine timestamptz := case when me = b.owner_id then l.owner_arrived_at else l.renter_arrived_at end;
  theirs timestamptz := case when me = b.owner_id then l.renter_arrived_at else l.owner_arrived_at end;
  past_grace boolean;
begin
  select * into cfg from public.platform_config;
  past_grace := l.window_end is not null and now() > l.window_end + make_interval(mins => cfg.handoff_grace_minutes);
  if live and l.window_start is not null then
    if me = l.traveler_id and l.status = 'scheduled' and not past_grace then acts := array_append(acts, 'on_my_way'); end if;
    if win_open and mine is null then acts := array_append(acts, 'arrived'); end if;
    if win_open and held and me = l.receiver_id then acts := array_append(acts, 'issue_pin'); end if;
    if win_open and held and me = l.giver_id then acts := array_append(acts, 'verify_pin'); end if;
    if win_open and held then acts := array_append(acts, 'fallback'); end if;
    if past_grace and mine is not null and theirs is null
       and (l.leg = 'pickup' or me = b.renter_id) then acts := array_append(acts, 'report_no_show'); end if;
  end if;
  if ((l.leg = 'pickup' and b.status in ('confirmed', 'ready'))
      or (l.leg = 'return' and b.status in ('in_progress', 'return_due', 'overdue') and l.owner_missed_at is null))
     and l.status <> 'completed'
     and not exists (select 1 from public.reschedule_proposals r where r.leg_id = l.id and r.status = 'pending') then
    acts := array_append(acts, 'propose_reschedule');
  end if;
  if l.leg = 'return' and l.status = 'missed' and l.owner_missed_at is not null and me = b.renter_id
     and b.status in ('in_progress', 'return_due', 'overdue') then
    acts := array_append(acts, 'choose_return_window');
  end if;
  return to_jsonb(acts);
end;
$$;

create function public.get_handoff_state(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  cfg public.platform_config;
  hold public.booking_holds;
  pickup public.booking_legs;
  acts text[] := array[]::text[];
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings x where x.id = target and me in (x.renter_id, x.owner_id);
  if b.id is null then perform public.raise_code('booking_not_found'); end if;
  select * into cfg from public.platform_config;
  select * into hold from public.booking_holds h where h.booking_id = b.id order by h.seq desc limit 1;
  select * into pickup from public.booking_legs x where x.booking_id = b.id and x.leg = 'pickup';

  if me = b.renter_id and b.needs_windows_at is not null and b.status in ('confirmed', 'ready') then
    acts := array_append(acts, 'choose_windows');
  end if;
  if me = b.renter_id and b.status = 'ready' and pickup.status = 'completed'
     and exists (select 1 from public.booking_extras e where e.booking_id = b.id and e.installation) then
    acts := array_append(acts, 'confirm_installation');
  end if;
  if me = b.renter_id and pickup.status = 'completed'
     and now() < pickup.completed_at + make_interval(mins => cfg.condition_flag_minutes)
     and not exists (select 1 from public.condition_reports r where r.booking_id = b.id
                      and r.kind in ('renter_accept', 'renter_flag')) then
    acts := array_append(acts, 'respond_condition');
  end if;
  if me = b.owner_id and b.status in ('confirmed', 'ready') and pickup.status <> 'completed' then
    acts := array_append(acts, 'pickup_condition');
  end if;
  if me = b.owner_id and b.status = 'owner_review' and now() < b.review_ends_at and b.damage_reported_at is null then
    acts := acts || array['complete_review', 'report_damage', 'return_review']::text[];
  end if;
  if me = b.owner_id and b.status = 'overdue' then acts := array_append(acts, 'report_overdue'); end if;
  if b.status in ('in_progress', 'return_due')
     and not exists (select 1 from public.early_returns e where e.booking_id = b.id) then
    acts := array_append(acts, 'request_early_return');
  end if;
  if me = b.renter_id and b.status = 'confirmed' and hold.status = 'requires_action' then
    acts := array_append(acts, 'confirm_hold');
  end if;

  return jsonb_build_object(
    'bookingId', b.id,
    'status', b.status,
    'role', case when me = b.renter_id then 'renter' else 'owner' end,
    'timezone', public.listing_tz(b.listing_id),
    'needsWindows', b.needs_windows_at is not null,
    'noShowParty', b.no_show_party,
    'reviewEndsAt', b.review_ends_at,
    'damageReportedAt', b.damage_reported_at,
    'conditionFlagEndsAt', case when pickup.completed_at is not null
                                then pickup.completed_at + make_interval(mins => cfg.condition_flag_minutes) end,
    'hold', case when hold.id is null then null else jsonb_build_object(
              'status', hold.status, 'amountCents', hold.amount_cents,
              'actionDeadline', coalesce(hold.action_deadline, b.hold_deadline_at),
              'renewalFailedAt', b.hold_renewal_failed_at) end,
    'actions', to_jsonb(acts),
    'legs', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', l.id, 'leg', l.leg, 'mode', l.mode, 'status', l.status,
               'windowStart', l.window_start, 'windowEnd', l.window_end,
               'youGive', l.giver_id = me, 'youReceive', l.receiver_id = me, 'youTravel', l.traveler_id = me,
               'onMyWayAt', l.on_my_way_at,
               'youArrivedAt', case when me = b.owner_id then l.owner_arrived_at else l.renter_arrived_at end,
               'otherArrivedAt', case when me = b.owner_id then l.renter_arrived_at else l.owner_arrived_at end,
               'completedAt', l.completed_at, 'completedVia', l.completed_via,
               'ownerMissedAt', l.owner_missed_at,
               'pin', (select jsonb_build_object('expiresAt', p.expires_at,
                                                 'attemptsLeft', greatest(0, cfg.pin_attempt_limit - p.attempts))
                         from public.handoff_pins p where p.leg_id = l.id and p.used_at is null and p.voided_at is null),
               'reschedule', (select jsonb_build_object('id', r.id, 'windowStart', r.window_start,
                                'windowEnd', r.window_end, 'respondBy', r.respond_by,
                                'proposedByYou', r.proposed_by = me)
                                from public.reschedule_proposals r where r.leg_id = l.id and r.status = 'pending'),
               'actions', public.leg_actions(b, l, me)) order by l.leg), '[]'::jsonb)
             from public.booking_legs l where l.booking_id = b.id));
end;
$$;

create function public.mark_on_my_way(p_leg uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings; l public.booking_legs;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if not (public.leg_actions(b, l, (select auth.uid())) ? 'on_my_way') then perform public.raise_code('not_allowed'); end if;
  update public.booking_legs set status = 'en_route', on_my_way_at = now(), updated_at = now() where id = p_leg;
  perform public.log_booking_event(b.id, 'on_my_way', (select auth.uid()), jsonb_build_object('leg', l.leg));
  return public.get_handoff_state(b.id);
end;
$$;

create function public.mark_arrived(p_leg uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings; l public.booking_legs; me uuid := (select auth.uid());
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if not (public.leg_actions(b, l, me) ? 'arrived') then perform public.raise_code('not_allowed'); end if;
  update public.booking_legs
     set status = 'arrived', updated_at = now(),
         owner_arrived_at = case when me = b.owner_id then now() else owner_arrived_at end,
         renter_arrived_at = case when me = b.renter_id then now() else renter_arrived_at end
   where id = p_leg;
  perform public.log_booking_event(b.id, 'arrived', me, jsonb_build_object('leg', l.leg));
  return public.get_handoff_state(b.id);
end;
$$;

-- HMAC-SHA256 keyed by the Vault secret `handoff_pin_key` and bound to the leg id.
create function public.handoff_pin_hash(p_leg uuid, p_pin text)
returns bytea language plpgsql stable security definer set search_path = '' as $$
declare k text;
begin
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'handoff_pin_key';
  if k is null or char_length(k) < 16 then perform public.raise_code('pin_key_missing'); end if;
  return extensions.hmac(p_leg::text || ':' || p_pin, k, 'sha256');
end;
$$;

-- Receiver only, while a hold is authorized and the window is open. Voids any earlier PIN.
create function public.issue_handoff_pin(p_leg uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  l public.booking_legs;
  cfg public.platform_config;
  pin text;
  exp timestamptz;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if l.receiver_id <> (select auth.uid()) then perform public.raise_code('not_receiver'); end if;
  if not public.booking_has_authorized_hold(b.id) then perform public.raise_code('hold_required'); end if;
  if not (public.leg_actions(b, l, (select auth.uid())) ? 'issue_pin') then perform public.raise_code('not_allowed'); end if;
  select * into cfg from public.platform_config;
  update public.handoff_pins set voided_at = now() where leg_id = p_leg and used_at is null and voided_at is null;
  -- 48 random bits from gen_random_uuid (CSPRNG) -> 6 digits.
  pin := lpad((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint % 1000000)::text, 6, '0');
  exp := l.window_end + make_interval(mins => cfg.pin_expiry_grace_minutes);
  insert into public.handoff_pins (leg_id, pin_hash, expires_at) values (p_leg, public.handoff_pin_hash(p_leg, pin), exp);
  perform public.log_booking_event(b.id, 'pin_issued', (select auth.uid()), jsonb_build_object('leg', l.leg));
  return jsonb_build_object('pin', pin, 'expiresAt', exp, 'attemptsLeft', cfg.pin_attempt_limit);
end;
$$;

create function public.record_early_return(target uuid, p_returned_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  freed date;
begin
  select * into b from public.bookings x where x.id = target;
  freed := (p_returned_at at time zone public.listing_tz(b.listing_id))::date + 1;
  if freed > b.last_day then return; end if;
  insert into public.early_returns (booking_id, requested_by, returned_at, freed_from_date)
  values (b.id, coalesce((select auth.uid()), b.renter_id), p_returned_at, freed)
  on conflict (booking_id) do update set returned_at = excluded.returned_at, freed_from_date = excluded.freed_from_date;
  update public.bookings set stock_last_day = greatest(freed - 1, start_date) where id = b.id;
  -- early_return_refund_enabled is off: no refund for unused days (refund logic is Phase 9).
  perform public.log_booking_event(b.id, 'early_return', null, jsonb_build_object('freedFromDate', freed));
end;
$$;

create function public.handoff_complete_leg(b public.bookings, l public.booking_legs, p_via text)
returns void language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config;
begin
  select * into cfg from public.platform_config;
  update public.booking_legs set status = 'completed', completed_at = now(), completed_via = p_via, updated_at = now()
   where id = l.id;
  update public.handoff_pins set voided_at = now() where leg_id = l.id and used_at is null and voided_at is null;
  update public.reschedule_proposals set status = 'expired', responded_at = now() where leg_id = l.id and status = 'pending';
  perform public.log_booking_event(b.id, 'leg_completed', (select auth.uid()), jsonb_build_object('leg', l.leg, 'via', p_via));
  if l.leg = 'pickup' then
    if not exists (select 1 from public.booking_extras e where e.booking_id = b.id and e.installation) then
      update public.bookings set status = 'in_progress' where id = b.id;
    end if;
  else
    if b.status = 'in_progress' then
      update public.bookings set status = 'return_due' where id = b.id;
    end if;
    update public.bookings set status = 'owner_review', review_ends_at = now() + make_interval(hours => cfg.owner_review_hours)
     where id = b.id;
    if (now() at time zone public.listing_tz(b.listing_id))::date < b.end_date then
      perform public.record_early_return(b.id, now());
    end if;
  end if;
end;
$$;

-- Giver enters the receiver's PIN. A wrong PIN counts an attempt and returns (does not raise,
-- so the count is kept). The leg row lock serialises simultaneous attempts.
create function public.verify_handoff_pin(p_leg uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  l public.booking_legs;
  cfg public.platform_config;
  p public.handoff_pins;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if l.giver_id <> (select auth.uid()) then perform public.raise_code('not_giver'); end if;
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' then perform public.raise_code('invalid_pin'); end if;
  select * into cfg from public.platform_config;
  if l.status = 'completed' then perform public.raise_code('pin_used'); end if;
  if not public.booking_has_authorized_hold(b.id) then perform public.raise_code('hold_required'); end if;
  if not (public.leg_actions(b, l, (select auth.uid())) ? 'verify_pin') then perform public.raise_code('not_allowed'); end if;
  select * into p from public.handoff_pins x where x.leg_id = p_leg and x.used_at is null and x.voided_at is null for update;
  if p.id is null then perform public.raise_code('no_pin'); end if;
  if p.expires_at <= now() then perform public.raise_code('pin_expired'); end if;
  if p.attempts >= cfg.pin_attempt_limit then perform public.raise_code('pin_locked'); end if;
  if p.pin_hash <> public.handoff_pin_hash(p_leg, p_pin) then
    update public.handoff_pins set attempts = attempts + 1 where id = p.id;
    perform public.log_booking_event(b.id, 'pin_wrong', (select auth.uid()), jsonb_build_object('leg', l.leg));
    return jsonb_build_object('ok', false, 'error', case when p.attempts + 1 >= cfg.pin_attempt_limit
                                                         then 'pin_locked' else 'wrong_pin' end,
                              'attemptsLeft', greatest(0, cfg.pin_attempt_limit - p.attempts - 1));
  end if;
  update public.handoff_pins set used_at = now() where id = p.id;
  perform public.handoff_complete_leg(b, l, 'pin');
  return jsonb_build_object('ok', true, 'state', public.get_handoff_state(b.id));
end;
$$;

-- Both parties confirm in the app when the PIN can't be used. The second confirmation completes.
create function public.confirm_handoff_fallback(p_leg uuid, p_note text default null, p_photos text[] default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  l public.booking_legs;
  me uuid := (select auth.uid());
  l2 public.booking_legs;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if not (public.leg_actions(b, l, me) ? 'fallback') then perform public.raise_code('not_allowed'); end if;
  if (me = l.giver_id and l.fallback_giver_at is not null)
     or (me = l.receiver_id and l.fallback_receiver_at is not null) then
    perform public.raise_code('already_confirmed');
  end if;
  perform public.validate_photo_paths(b.id, p_photos, false);
  perform public.add_condition_report(b, p_leg, 'fallback', p_note, p_photos);
  update public.booking_legs
     set fallback_giver_at = case when me = giver_id then now() else fallback_giver_at end,
         fallback_receiver_at = case when me = receiver_id then now() else fallback_receiver_at end,
         updated_at = now()
   where id = p_leg returning * into l2;
  if l2.fallback_giver_at is not null and l2.fallback_receiver_at is not null then
    perform public.handoff_complete_leg(b, l2, 'fallback');
  end if;
  return public.get_handoff_state(b.id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Condition, installation, review, damage, overdue
-- ---------------------------------------------------------------------------------------------
create function public.submit_condition_report(target uuid, p_kind text, p_note text default null,
                                               p_photos text[] default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  acts jsonb := public.get_handoff_state(target) -> 'actions';
  leg_ref uuid;
begin
  if not ((p_kind = 'pickup_condition' and acts ? 'pickup_condition')
       or (p_kind = 'return_review' and acts ? 'return_review')) then
    perform public.raise_code('not_allowed');
  end if;
  perform public.validate_photo_paths(b.id, p_photos, true);
  select id into leg_ref from public.booking_legs where booking_id = b.id
     and leg = case when p_kind = 'pickup_condition' then 'pickup' else 'return' end::public.handoff_leg;
  return jsonb_build_object('reportId', public.add_condition_report(b, leg_ref, p_kind, p_note, p_photos));
end;
$$;

-- Renter accepts the item's condition or flags a problem within condition_flag_minutes of pickup.
create function public.respond_condition(target uuid, p_accept boolean, p_note text default null,
                                         p_photos text[] default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  leg_ref uuid;
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'respond_condition') then perform public.raise_code('not_allowed'); end if;
  perform public.validate_photo_paths(b.id, p_photos, not p_accept);
  select id into leg_ref from public.booking_legs where booking_id = b.id and leg = 'pickup';
  perform public.add_condition_report(b, leg_ref, case when p_accept then 'renter_accept' else 'renter_flag' end, p_note, p_photos);
  return public.get_handoff_state(b.id);
end;
$$;

create function public.confirm_installation(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings := public.booking_for_party(target);
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'confirm_installation') then perform public.raise_code('not_allowed'); end if;
  update public.bookings set status = 'in_progress' where id = b.id;
  perform public.log_booking_event(b.id, 'installation_confirmed', (select auth.uid()));
  return public.get_handoff_state(b.id);
end;
$$;

create function public.complete_owner_review(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings := public.booking_for_party(target);
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'complete_review') then perform public.raise_code('not_allowed'); end if;
  update public.bookings set status = 'completed' where id = b.id;
  return public.get_handoff_state(b.id);
end;
$$;

-- Keeps the booking in owner_review and the hold live (capture is Phase 9).
create function public.report_damage(target uuid, p_note text, p_photos text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  leg_ref uuid;
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'report_damage') then perform public.raise_code('not_allowed'); end if;
  if nullif(btrim(p_note), '') is null then perform public.raise_code('note_required'); end if;
  perform public.validate_photo_paths(b.id, p_photos, true);
  select id into leg_ref from public.booking_legs where booking_id = b.id and leg = 'return';
  perform public.add_condition_report(b, leg_ref, 'damage', p_note, p_photos);
  update public.bookings set damage_reported_at = now() where id = b.id;
  return public.get_handoff_state(b.id);
end;
$$;

create function public.report_overdue(target uuid, p_note text default null, p_photos text[] default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  leg_ref uuid;
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'report_overdue') then perform public.raise_code('not_allowed'); end if;
  perform public.validate_photo_paths(b.id, p_photos, false);
  select id into leg_ref from public.booking_legs where booking_id = b.id and leg = 'return';
  perform public.add_condition_report(b, leg_ref, 'overdue', p_note, p_photos);
  return public.get_handoff_state(b.id);
end;
$$;

-- A party who tapped "I've arrived" during the window reports the other side missing, after
-- window end + grace. Pickup: the absent party is the no-show. Return: only the renter reports
-- (owner missed the pickup); a missing renter is handled as overdue.
create function public.report_no_show(p_leg uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  l public.booking_legs;
  me uuid := (select auth.uid());
  cfg public.platform_config;
  mine timestamptz;
  ret integer;
  queued integer;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  select * into cfg from public.platform_config;
  if l.status in ('completed', 'missed') or not public.leg_booking_state_ok(b, l)
     and not (l.leg = 'pickup' and b.status = 'confirmed') then
    perform public.raise_code('not_allowed');
  end if;
  if l.window_end is null or now() <= l.window_end + make_interval(mins => cfg.handoff_grace_minutes) then
    perform public.raise_code('too_early');
  end if;
  mine := case when me = b.owner_id then l.owner_arrived_at else l.renter_arrived_at end;
  if mine is null then perform public.raise_code('not_arrived'); end if;
  if (case when me = b.owner_id then l.renter_arrived_at else l.owner_arrived_at end) is not null then
    perform public.raise_code('both_arrived');
  end if;

  if l.leg = 'pickup' then
    return public.booking_mark_no_show(b, case when me = b.owner_id then 'renter' else 'owner' end, me);
  end if;
  if me <> b.renter_id then perform public.raise_code('use_report_overdue'); end if;
  update public.booking_legs set status = 'missed', owner_missed_at = now(), updated_at = now() where id = p_leg;
  if b.status = 'overdue' then
    update public.bookings set status = 'return_due' where id = b.id;
  end if;
  ret := case when l.mode = 'delivery' then coalesce(public.booking_return_leg_fee_cents(b), 0) else 0 end;
  ret := ret + public.booking_refund_tax_cents(b, 0, 0, ret);
  queued := public.booking_queue_refund(b, ret, 'owner_missed_return', false);
  perform public.log_booking_event(b.id, 'owner_missed_return', me, jsonb_build_object('refundCents', queued));
  return jsonb_build_object('status', 'owner_missed_return', 'refundCents', queued,
                            'state', public.get_handoff_state(b.id));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reschedule and early return
-- ---------------------------------------------------------------------------------------------
create function public.propose_reschedule(p_leg uuid, p_slot_start timestamptz default null,
                                          p_delivery_slot uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  l public.booking_legs;
  me uuid := (select auth.uid());
  cfg public.platform_config;
  tz text;
  ws timestamptz;
  we timestamptz;
  s public.delivery_slots;
  other public.booking_legs;
  pid uuid;
begin
  b := public.booking_for_party((select x.booking_id from public.booking_legs x where x.id = p_leg));
  select * into l from public.booking_legs x where x.id = p_leg for update;
  if not (public.leg_actions(b, l, me) ? 'propose_reschedule') then perform public.raise_code('not_allowed'); end if;
  select * into cfg from public.platform_config;
  tz := public.listing_tz(b.listing_id);
  if l.mode = 'self' then
    if p_slot_start is null or p_delivery_slot is not null then perform public.raise_code('invalid_request'); end if;
    we := public.pickup_slot_check(b.listing_id, p_slot_start, null, b.id);
    ws := p_slot_start;
  else
    if p_delivery_slot is null or p_slot_start is not null then perform public.raise_code('invalid_request'); end if;
    select * into s from public.delivery_slots x where x.id = p_delivery_slot and x.listing_id = b.listing_id;
    if s.id is null then perform public.raise_code('slot_invalid'); end if;
    ws := (s.slot_date + s.window_start) at time zone tz;
    we := (s.slot_date + s.window_end) at time zone tz;
    if ws <= now() then perform public.raise_code('slot_invalid'); end if;
  end if;
  select * into other from public.booking_legs x where x.booking_id = b.id and x.leg <> l.leg;
  -- Pickup stays within the rental and before the return; return stays within the rental.
  if (ws at time zone tz)::date < b.start_date
     or (l.leg = 'pickup' and ((ws at time zone tz)::date > b.last_day
                                 or (other.window_start is not null and ws >= other.window_start)))
     or (l.leg = 'return' and ((ws at time zone tz)::date > b.end_date
                                 or (other.window_end is not null and ws < other.window_end))) then
    perform public.raise_code('slot_outside_rental');
  end if;
  insert into public.reschedule_proposals (booking_id, leg_id, proposed_by, slot_start, delivery_slot_id,
                                           window_start, window_end, respond_by)
  values (b.id, p_leg, me, p_slot_start, p_delivery_slot, ws, we,
          case when l.window_start > now()
               then least(now() + make_interval(hours => cfg.reschedule_response_hours), l.window_start)
               else now() + make_interval(hours => cfg.reschedule_response_hours) end)
  returning id into pid;
  perform public.log_booking_event(b.id, 'reschedule_proposed', me,
                                   jsonb_build_object('proposalId', pid, 'leg', l.leg, 'windowStart', ws));
  return jsonb_build_object('proposalId', pid, 'state', public.get_handoff_state(b.id));
end;
$$;

create function public.respond_reschedule(p_proposal uuid, p_accept boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  p public.reschedule_proposals;
  b public.bookings;
  l public.booking_legs;
  s public.delivery_slots;
  tz text;
  pickup_start timestamptz;
begin
  b := public.booking_for_party((select x.booking_id from public.reschedule_proposals x where x.id = p_proposal));
  select * into p from public.reschedule_proposals x where x.id = p_proposal for update;
  select * into l from public.booking_legs x where x.id = p.leg_id for update;
  if p.status <> 'pending' or p.respond_by <= now() then perform public.raise_code('proposal_closed'); end if;
  if p.proposed_by = me then perform public.raise_code('own_proposal'); end if;
  if not p_accept then
    update public.reschedule_proposals set status = 'declined', responded_at = now() where id = p.id;
    perform public.log_booking_event(b.id, 'reschedule_declined', me, jsonb_build_object('proposalId', p.id));
    return public.get_handoff_state(b.id);
  end if;
  if l.status = 'completed' then perform public.raise_code('proposal_closed'); end if;
  if p.slot_start is not null then
    perform public.booking_set_window(b, l.leg, p.slot_start, null);
  else
    select * into s from public.delivery_slots x where x.id = p.delivery_slot_id for update;
    if (select count(*) from public.delivery_slot_reservations r join public.bookings x on x.id = r.booking_id
         where r.slot_id = s.id and r.booking_id <> b.id and public.booking_holds_stock(x.status, x.expires_at))
       >= s.capacity then
      perform public.raise_code('slot_full');
    end if;
    update public.delivery_slot_reservations set slot_id = s.id
     where booking_id = b.id and leg = case when l.leg = 'pickup' then 'drop_off' else 'return_pickup' end::public.delivery_leg;
    update public.booking_legs
       set window_start = p.window_start, window_end = p.window_end, status = 'scheduled', on_my_way_at = null,
           owner_arrived_at = null, renter_arrived_at = null, fallback_giver_at = null,
           fallback_receiver_at = null, updated_at = now()
     where id = l.id;
    update public.handoff_pins set voided_at = now() where leg_id = l.id and used_at is null and voided_at is null;
  end if;
  update public.reschedule_proposals set status = 'accepted', responded_at = now() where id = p.id;
  -- The hold follows the new pickup time (the hold cron reads the leg's window).
  if l.leg = 'pickup' then
    select window_start into pickup_start from public.booking_legs where id = l.id;
    update public.bookings set hold_deadline_at = public.hold_deadline_for(pickup_start)
     where id = b.id and hold_deadline_at is not null;
    update public.booking_holds set action_deadline = public.hold_deadline_for(pickup_start), updated_at = now()
     where booking_id = b.id and status = 'requires_action';
  end if;
  tz := public.listing_tz(b.listing_id);
  if l.leg = 'return' and exists (select 1 from public.early_returns e where e.proposal_id = p.id) then
    perform public.log_booking_event(b.id, 'early_return_accepted', me);
  end if;
  perform public.log_booking_event(b.id, 'reschedule_accepted', me, jsonb_build_object('proposalId', p.id, 'leg', l.leg));
  return public.get_handoff_state(b.id);
end;
$$;

-- Either party asks to end early by proposing an earlier return window (the other accepts).
create function public.request_early_return(target uuid, p_slot_start timestamptz default null,
                                            p_delivery_slot uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := public.booking_for_party(target);
  rl public.booking_legs;
  res jsonb;
begin
  if not (public.get_handoff_state(target) -> 'actions' ? 'request_early_return') then perform public.raise_code('not_allowed'); end if;
  select * into rl from public.booking_legs x where x.booking_id = b.id and x.leg = 'return';
  res := public.propose_reschedule(rl.id, p_slot_start, p_delivery_slot);
  if rl.window_start is not null and (select window_start from public.reschedule_proposals
                                       where id = (res ->> 'proposalId')::uuid) >= rl.window_start then
    perform public.raise_code('not_earlier');
  end if;
  insert into public.early_returns (booking_id, requested_by, proposal_id)
  values (b.id, (select auth.uid()), (res ->> 'proposalId')::uuid);
  perform public.log_booking_event(b.id, 'early_return_requested', (select auth.uid()));
  return public.get_handoff_state(b.id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Deposit holds (service role). Cron places, renews and releases; Stripe results come back
-- through record_hold_result or the webhook (apply_stripe_event -> apply_hold_event).
-- ---------------------------------------------------------------------------------------------
create function public.hold_claim(b public.bookings, p_replaces uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
begin
  select * into h from public.booking_holds x where x.booking_id = b.id and x.status = 'pending' for update;
  if h.id is null then
    insert into public.booking_holds (booking_id, seq, amount_cents, replaces_id)
    values (b.id, coalesce((select max(seq) from public.booking_holds where booking_id = b.id), 0) + 1,
            b.hold_cents, p_replaces)
    returning * into h;
  else
    update public.booking_holds set claimed_at = now(), updated_at = now() where id = h.id returning * into h;
  end if;
  return jsonb_build_object(
    'holdId', h.id, 'bookingId', b.id, 'kind', p_kind, 'amountCents', h.amount_cents,
    'idempotencyKey', 'hold:' || b.id || ':' || h.seq,
    'customerId', (select c.stripe_customer_id from public.payment_customers c where c.user_id = b.renter_id),
    'checkoutPaymentIntentId', (select p.payment_intent_id from public.booking_payments p where p.booking_id = b.id));
end;
$$;

create function public.hold_candidates(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  b public.bookings;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  for b in
    select x.* from public.bookings x
      join public.booking_legs l on l.booking_id = x.id and l.leg = 'pickup'
     where ((x.status = 'confirmed' and l.window_start is not null
             and l.window_start <= now() + make_interval(hours => cfg.hold_lead_hours))
            or (x.status in ('in_progress', 'return_due', 'overdue')
                or (x.status = 'owner_review' and (x.damage_reported_at is not null or x.review_ends_at > now()))))
       and not exists (select 1 from public.booking_holds h where h.booking_id = x.id
                        and (h.status in ('requires_action', 'authorized')
                             or (h.status = 'pending' and h.claimed_at > now() - interval '10 minutes')))
       and (select count(*) from public.booking_holds h where h.booking_id = x.id and h.status = 'failed')
           < cfg.hold_max_attempts
     order by l.window_start nulls last
     limit p_limit
     for update of x skip locked
  loop
    if b.hold_cents = 0 then
      -- Nothing to hold: record a zero hold so the booking can go ahead.
      insert into public.booking_holds (booking_id, seq, amount_cents, status, authorized_at)
      values (b.id, coalesce((select max(seq) from public.booking_holds where booking_id = b.id), 0) + 1, 0,
              'authorized', now());
      update public.bookings set status = 'ready' where id = b.id and status = 'confirmed';
    else
      res := res || public.hold_claim(b, null, 'initial');
    end if;
  end loop;
  return res;
end;
$$;

create function public.hold_renewal_candidates(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  rr record;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  for rr in
    select x as b, h.id as hold_id from public.booking_holds h
      join public.bookings x on x.id = h.booking_id
     where h.status = 'authorized' and h.amount_cents > 0 and h.capture_before is not null
       and h.capture_before - make_interval(hours => cfg.hold_renew_margin_hours) <= now()
       and public.booking_is_live(x.status)
       and not (x.status = 'owner_review' and x.damage_reported_at is null and x.review_ends_at < h.capture_before)
       and not exists (select 1 from public.booking_holds p where p.booking_id = x.id and p.status = 'pending'
                        and p.claimed_at > now() - interval '10 minutes')
       and x.hold_renewal_failed_at is null
     order by h.capture_before
     limit p_limit
     for update of x skip locked
  loop
    res := res || public.hold_claim(rr.b, rr.hold_id, 'renewal');
  end loop;
  return res;
end;
$$;

-- p_status: authorized | requires_action | failed. Returns what the caller must do next
-- (cancelPaymentIntentId: cancel that PaymentIntent at Stripe).
create function public.record_hold_result(p_hold uuid, p_payment_intent text, p_status text,
                                          p_capture_before timestamptz default null,
                                          p_extended boolean default false, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  h public.booking_holds;
  prev public.booking_holds;
  b public.bookings;
  ws timestamptz;
  deadline timestamptz;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('authorized', 'requires_action', 'failed') then perform public.raise_code('invalid_request'); end if;
  select * into cfg from public.platform_config;
  select * into b from public.bookings x where x.id = (select booking_id from public.booking_holds where id = p_hold) for update;
  select * into h from public.booking_holds x where x.id = p_hold for update;
  if h.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if p_payment_intent is not null and h.payment_intent_id is null then
    update public.booking_holds set payment_intent_id = p_payment_intent where id = h.id;
    h.payment_intent_id := p_payment_intent;
  end if;

  if h.status = 'authorized' and p_status = 'authorized' then
    return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id);
  end if;
  -- Released meanwhile (cancelled, no-show, completed) or no longer needed: cancel at Stripe.
  if h.status not in ('pending', 'requires_action') or not public.booking_is_live(b.status) then
    update public.booking_holds
       set status = case when status in ('pending', 'requires_action', 'authorized') then 'released' else status end,
           cancel_due = h.payment_intent_id is not null and p_status <> 'failed', updated_at = now()
     where id = h.id;
    return jsonb_build_object('outcome', 'release_required', 'bookingId', b.id,
      'cancelPaymentIntentId', case when p_status <> 'failed' then h.payment_intent_id end);
  end if;

  if p_status = 'authorized' then
    if h.replaces_id is not null then
      update public.booking_holds set status = 'replaced', cancel_due = payment_intent_id is not null, updated_at = now()
       where id = h.replaces_id and status = 'authorized' returning * into prev;
    end if;
    update public.booking_holds
       set status = 'authorized', authorized_at = now(), extended = coalesce(p_extended, false),
           capture_before = coalesce(p_capture_before, now() + make_interval(hours => cfg.hold_auth_validity_hours)),
           action_deadline = null, last_error = null, updated_at = now()
     where id = h.id;
    update public.bookings set status = 'ready', hold_deadline_at = null where id = b.id and status = 'confirmed';
    update public.bookings set hold_renewal_failed_at = null where id = b.id;
    perform public.log_booking_event(b.id, 'hold_authorized', null, jsonb_build_object('seq', h.seq));
    return jsonb_build_object('outcome', 'authorized', 'bookingId', b.id, 'cancelPaymentIntentId', prev.payment_intent_id);
  end if;

  if h.replaces_id is not null then
    -- Off-session renewal declined or needs the renter: the current hold stays until it lapses.
    update public.booking_holds set status = 'failed', cancel_due = payment_intent_id is not null,
           last_error = left(p_error, 500), updated_at = now()
     where id = h.id;
    update public.bookings set hold_renewal_failed_at = now() where id = b.id;
    perform public.log_booking_event(b.id, 'hold_renewal_failed', null, jsonb_build_object('error', left(p_error, 200)));
    return jsonb_build_object('outcome', 'renewal_failed', 'bookingId', b.id, 'cancelPaymentIntentId', h.payment_intent_id);
  end if;

  select l.window_start into ws from public.booking_legs l where l.booking_id = b.id and l.leg = 'pickup';
  deadline := coalesce(b.hold_deadline_at, public.hold_deadline_for(coalesce(ws, now())));
  update public.bookings set hold_deadline_at = deadline where id = b.id;
  if p_status = 'requires_action' then
    update public.booking_holds set status = 'requires_action', action_deadline = deadline, updated_at = now() where id = h.id;
    perform public.log_booking_event(b.id, 'hold_requires_action', null, jsonb_build_object('deadline', deadline));
    return jsonb_build_object('outcome', 'requires_action', 'bookingId', b.id, 'actionDeadline', deadline);
  end if;
  update public.booking_holds set status = 'failed', last_error = left(p_error, 500), updated_at = now() where id = h.id;
  perform public.log_booking_event(b.id, 'hold_failed', null, jsonb_build_object('deadline', deadline));
  return jsonb_build_object('outcome', 'failed', 'bookingId', b.id, 'actionDeadline', deadline);
end;
$$;

-- Stripe payment_intent.* events for holds. Checkout PaymentIntents have no hold row: ignored.
create function public.apply_hold_event(p_type text, p_payment_intent text, p_amount_capturable integer,
                                        p_capture_before timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h public.booking_holds;
  b public.bookings;
begin
  select * into h from public.booking_holds x where x.payment_intent_id = p_payment_intent;
  if h.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if p_type = 'payment_intent.amount_capturable_updated' and coalesce(p_amount_capturable, 0) > 0 then
    return public.record_hold_result(h.id, p_payment_intent, 'authorized', p_capture_before, false, null);
  end if;
  if p_type = 'payment_intent.requires_action' then
    if h.status = 'pending' then
      return public.record_hold_result(h.id, p_payment_intent, 'requires_action', null, false, null);
    end if;
    return jsonb_build_object('outcome', 'ignored', 'bookingId', h.booking_id);
  end if;
  if p_type = 'payment_intent.payment_failed' then
    perform public.log_booking_event(h.booking_id, 'hold_payment_failed');
    return jsonb_build_object('outcome', 'hold_payment_failed', 'bookingId', h.booking_id);
  end if;
  if p_type = 'payment_intent.canceled' then
    select * into b from public.bookings x where x.id = h.booking_id for update;
    select * into h from public.booking_holds x where x.id = h.id for update;
    update public.booking_holds
       set status = case when status in ('pending', 'requires_action', 'authorized') then 'released' else status end,
           cancelled_at = coalesce(cancelled_at, now()), updated_at = now()
     where id = h.id;
    if h.status = 'authorized' and public.booking_is_live(b.status) then
      -- Lost outside our flow (e.g. the authorization lapsed): place a new one.
      update public.bookings set status = 'confirmed' where id = b.id and status = 'ready';
      perform public.log_booking_event(b.id, 'hold_lost');
      return jsonb_build_object('outcome', 'hold_lost', 'bookingId', b.id);
    end if;
    return jsonb_build_object('outcome', 'hold_cancelled', 'bookingId', b.id);
  end if;
  return jsonb_build_object('outcome', 'ignored', 'bookingId', h.booking_id);
end;
$$;

create function public.hold_release_candidates(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('holdId', x.id, 'bookingId', x.booking_id,
                                                       'paymentIntentId', x.payment_intent_id))
                     from (select h.* from public.booking_holds h
                            where h.cancel_due and h.cancelled_at is null and h.payment_intent_id is not null
                              and h.status in ('released', 'replaced', 'failed') and h.release_attempts < 5
                            order by h.updated_at limit p_limit) x), '[]'::jsonb);
end;
$$;

create function public.record_hold_released(p_hold uuid, p_ok boolean, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.booking_holds
     set cancelled_at = case when p_ok then now() else cancelled_at end,
         release_attempts = release_attempts + case when p_ok then 0 else 1 end,
         last_error = case when p_ok then last_error else left(p_error, 500) end, updated_at = now()
   where id = p_hold;
end;
$$;

-- Logs a reminder event for each passed threshold (8b sends them); only the nearest is "send".
create function public.hold_reminder_candidates()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  b public.bookings;
  hrs integer;
  nearest integer;
  res jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  for b in select x.* from public.bookings x
            where x.status = 'confirmed' and x.hold_deadline_at > now()
              and not public.booking_has_authorized_hold(x.id) loop
    nearest := (select min(t) from unnest(cfg.hold_reminder_hours) t
                 where now() >= b.hold_deadline_at - make_interval(hours => t)
                   and not exists (select 1 from public.booking_events e where e.booking_id = b.id
                                    and e.kind = 'hold_reminder' and (e.data ->> 'hours')::integer = t));
    if nearest is null then continue; end if;
    foreach hrs in array cfg.hold_reminder_hours loop
      if now() >= b.hold_deadline_at - make_interval(hours => hrs)
         and not exists (select 1 from public.booking_events e where e.booking_id = b.id
                          and e.kind = 'hold_reminder' and (e.data ->> 'hours')::integer = hrs) then
        perform public.log_booking_event(b.id, 'hold_reminder', null,
                                         jsonb_build_object('hours', hrs, 'suppressed', hrs <> nearest));
      end if;
    end loop;
    res := res || jsonb_build_object('bookingId', b.id, 'hours', nearest);
  end loop;
  return res;
end;
$$;

-- Renter's hold page: the PaymentIntent the route fetches a client secret for (service role).
create function public.hold_action_context(target uuid, renter uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('bookingId', b.id, 'bookingStatus', b.status, 'holdStatus', h.status,
                            'amountCents', h.amount_cents, 'actionDeadline', h.action_deadline,
                            'paymentIntentId', case when h.status = 'requires_action' then h.payment_intent_id end)
    from public.bookings b
    left join lateral (select * from public.booking_holds x where x.booking_id = b.id order by x.seq desc limit 1) h on true
   where b.id = target and b.renter_id = renter and public.is_privileged_caller();
$$;

-- ---------------------------------------------------------------------------------------------
-- Scheduled jobs (service role, every minute via the cron routes)
-- ---------------------------------------------------------------------------------------------
create function public.advance_booking_states(p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  grace interval;
  b public.bookings;
  l public.booking_legs;
  n jsonb := jsonb_build_object('ready', 0, 'holdMissed', 0, 'inProgress', 0, 'returnDue', 0,
                                'overdue', 0, 'completed', 0, 'legsMissed', 0, 'overdueReminders', 0);
  tz text;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  grace := make_interval(mins => cfg.handoff_grace_minutes);

  -- Hold deadline missed: renter no-show (hold_missed_outcome).
  for b in select x.* from public.bookings x
            where x.status = 'confirmed' and x.hold_deadline_at <= now()
              and not public.booking_has_authorized_hold(x.id)
            limit p_limit for update skip locked loop
    perform public.booking_mark_no_show(b, 'renter', null);
    perform public.log_booking_event(b.id, 'hold_deadline_missed');
    n := jsonb_set(n, '{holdMissed}', to_jsonb((n ->> 'holdMissed')::integer + 1));
  end loop;

  -- Installation: the renter's flag window lapsed without a flag.
  for b in select x.* from public.bookings x
             join public.booking_legs pl on pl.booking_id = x.id and pl.leg = 'pickup' and pl.status = 'completed'
            where x.status = 'ready'
              and pl.completed_at + make_interval(mins => cfg.condition_flag_minutes) <= now()
              and not exists (select 1 from public.condition_reports r where r.booking_id = x.id and r.kind = 'renter_flag')
            limit p_limit for update of x skip locked loop
    update public.bookings set status = 'in_progress' where id = b.id;
    n := jsonb_set(n, '{inProgress}', to_jsonb((n ->> 'inProgress')::integer + 1));
  end loop;

  -- Return window opens (no window: the return date, local midnight).
  for b in select x.* from public.bookings x
             join public.booking_legs rl on rl.booking_id = x.id and rl.leg = 'return'
            where x.status = 'in_progress'
              and coalesce(rl.window_start, x.end_date::timestamp at time zone public.listing_tz(x.listing_id)) <= now()
            limit p_limit for update of x skip locked loop
    update public.bookings set status = 'return_due' where id = b.id;
    n := jsonb_set(n, '{returnDue}', to_jsonb((n ->> 'returnDue')::integer + 1));
  end loop;

  -- Overdue at window end + grace, unless the renter showed up or the owner missed the pickup.
  for b in select x.* from public.bookings x
             join public.booking_legs rl on rl.booking_id = x.id and rl.leg = 'return'
            where x.status = 'return_due' and rl.status <> 'completed'
              and rl.owner_missed_at is null and rl.renter_arrived_at is null
              and coalesce(rl.window_end, (x.end_date + 1)::timestamp at time zone public.listing_tz(x.listing_id)) + grace <= now()
            limit p_limit for update of x skip locked loop
    update public.bookings set status = 'overdue' where id = b.id;
    n := jsonb_set(n, '{overdue}', to_jsonb((n ->> 'overdue')::integer + 1));
  end loop;

  -- Review window over with no damage report.
  for b in select x.* from public.bookings x
            where x.status = 'owner_review' and x.review_ends_at <= now() and x.damage_reported_at is null
            limit p_limit for update skip locked loop
    update public.bookings set status = 'completed' where id = b.id;
    n := jsonb_set(n, '{completed}', to_jsonb((n ->> 'completed')::integer + 1));
  end loop;

  -- Neither side arrived: the leg is missed and both get a reschedule prompt.
  for l in select x.* from public.booking_legs x join public.bookings y on y.id = x.booking_id
            where x.status in ('scheduled', 'en_route') and x.window_end + grace <= now()
              and x.owner_arrived_at is null and x.renter_arrived_at is null
              and public.booking_is_live(y.status)
            limit p_limit for update of x skip locked loop
    update public.booking_legs set status = 'missed', updated_at = now() where id = l.id;
    perform public.log_booking_event(l.booking_id, 'leg_missed', null, jsonb_build_object('leg', l.leg));
    n := jsonb_set(n, '{legsMissed}', to_jsonb((n ->> 'legsMissed')::integer + 1));
  end loop;

  -- Overdue reminders every overdue_reminder_hours.
  for b in select x.* from public.bookings x
            where x.status = 'overdue'
              and not exists (select 1 from public.booking_events e where e.booking_id = x.id
                               and e.kind = 'overdue_reminder'
                               and e.created_at > now() - make_interval(hours => cfg.overdue_reminder_hours))
            limit p_limit loop
    perform public.log_booking_event(b.id, 'overdue_reminder');
    n := jsonb_set(n, '{overdueReminders}', to_jsonb((n ->> 'overdueReminders')::integer + 1));
  end loop;
  return n;
end;
$$;

-- A missed leg reopens when a reschedule is accepted (booking_set_window resets its status).
create function public.expire_reschedules()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.reschedule_proposals set status = 'expired', responded_at = now()
   where status = 'pending' and respond_by <= now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Confirmed bookings still without windows window_autoassign_hours before the start get the
-- first open windows; if none exist both parties are told and the booking stays flagged.
create function public.autoassign_windows(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  b public.bookings;
  l public.booking_legs;
  tz text;
  d date;
  pick timestamptz;
  not_before timestamptz;
  assigned integer := 0;
  stuck integer := 0;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  for b in select x.* from public.bookings x
            where x.status in ('confirmed', 'ready') and x.needs_windows_at is not null
              and x.start_date::timestamp at time zone public.listing_tz(x.listing_id)
                  - make_interval(hours => cfg.window_autoassign_hours) <= now()
            order by x.start_date limit p_limit loop
    perform 1 from public.listing_pricing p where p.listing_id = b.listing_id for update;
    tz := public.listing_tz(b.listing_id);
    not_before := now();
    for l in select * from public.booking_legs x where x.booking_id = b.id order by x.leg loop
      if l.window_start is not null then
        not_before := greatest(not_before, l.window_end);
        continue;
      end if;
      d := case when l.leg = 'pickup' then b.start_date else b.end_date end;
      select g.slot_start into pick from public.listing_pickup_grid(b.listing_id, d) g
       where g.slot_start > not_before and public.pickup_slot_used(b.listing_id, g.slot_start, b.id) < g.capacity
       order by g.slot_start limit 1;
      if pick is not null then
        perform public.booking_set_window(b, l.leg, pick, d);
        not_before := pick;
      end if;
    end loop;
    perform public.booking_refresh_needs_windows(b.id);
    if exists (select 1 from public.booking_legs x where x.booking_id = b.id and x.window_start is null) then
      stuck := stuck + 1;
      if not exists (select 1 from public.booking_events e where e.booking_id = b.id and e.kind = 'windows_unassignable') then
        perform public.log_booking_event(b.id, 'windows_unassignable');
      end if;
    else
      assigned := assigned + 1;
      perform public.log_booking_event(b.id, 'windows_autoassigned');
    end if;
  end loop;
  return jsonb_build_object('assigned', assigned, 'unassignable', stuck);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Webhook: payment_intent.* events reach the holds (replaces the Phase 4b entry point).
-- ---------------------------------------------------------------------------------------------
drop function public.apply_stripe_event(text, text, timestamptz, text, uuid, text, integer, text);
create function public.apply_stripe_event(
  p_event_id text, p_type text, p_created timestamptz, p_session_id text, p_booking uuid,
  p_payment_intent text, p_amount_cents integer, p_payment_status text,
  p_capture_before timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.stripe_events (id, type, stripe_created_at, booking_id)
  values (p_event_id, p_type, p_created, p_booking)
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  result := case
    when p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
      case when p_payment_status in ('paid', 'no_payment_required')
           then public.payment_session_completed(p_session_id, p_booking, p_payment_intent, p_amount_cents)
           else jsonb_build_object('outcome', 'awaiting_payment') end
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

-- ---------------------------------------------------------------------------------------------
-- Dashboards: the new live states (tab and the pickup address after payment)
-- ---------------------------------------------------------------------------------------------
create or replace function public.dashboard_booking_tab(b public.bookings)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when b.status = 'draft' then null
    when b.status = 'pending_payment' and b.expires_at > now() then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date < b.start_date then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date <= b.last_day then 'active'
    when b.status in ('in_progress', 'return_due', 'overdue', 'owner_review') then 'active'
    else 'past' end;
$$;

do $$
declare
  src text := pg_get_functiondef('public.get_renter_booking_detail(uuid)'::regprocedure);
  fixed text;
begin
  -- Same body as Phase 7, with "paid" true in every live state.
  fixed := replace(src, 'paid := b.status = ''confirmed'' and pay.status = ''paid'';',
                        'paid := public.booking_is_live(b.status) and pay.status = ''paid'';');
  if fixed = src then raise exception 'get_renter_booking_detail: paid line not found'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------------------------
create function public.is_booking_party(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.bookings b where b.id = target
                   and (select auth.uid()) in (b.renter_id, b.owner_id));
$$;

create function public.handoff_photo_folder_party(object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select split_part(object_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and public.is_booking_party(split_part(object_name, '/', 1)::uuid);
$$;

alter table public.listing_pickup_hours enable row level security;
alter table public.pickup_slot_reservations enable row level security;
alter table public.booking_legs enable row level security;
alter table public.handoff_pins enable row level security;
alter table public.booking_holds enable row level security;
alter table public.condition_reports enable row level security;
alter table public.condition_photos enable row level security;
alter table public.reschedule_proposals enable row level security;
alter table public.early_returns enable row level security;
alter table public.booking_events enable row level security;
revoke all on public.listing_pickup_hours, public.pickup_slot_reservations, public.booking_legs,
  public.handoff_pins, public.booking_holds, public.condition_reports, public.condition_photos,
  public.reschedule_proposals, public.early_returns, public.booking_events from anon, authenticated;

create policy "listing_pickup_hours: public read published" on public.listing_pickup_hours
  for select to anon, authenticated using (
    exists (select 1 from public.listings l where l.id = listing_id
              and (l.status = 'published' or l.owner_id = (select auth.uid()))));
grant select on public.listing_pickup_hours to anon, authenticated;

create policy "pickup_slot_reservations: parties read" on public.pickup_slot_reservations
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "booking_legs: parties read" on public.booking_legs
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "condition_reports: parties read" on public.condition_reports
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "condition_photos: parties read" on public.condition_photos
  for select to authenticated using (exists (select 1 from public.condition_reports r
                                               where r.id = report_id and public.is_booking_party(r.booking_id)));
create policy "reschedule_proposals: parties read" on public.reschedule_proposals
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "early_returns: parties read" on public.early_returns
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "booking_events: parties read" on public.booking_events
  for select to authenticated using (public.is_booking_party(booking_id));
grant select on public.pickup_slot_reservations, public.booking_legs, public.condition_reports,
  public.condition_photos, public.reschedule_proposals, public.early_returns, public.booking_events to authenticated;
-- handoff_pins and booking_holds: no client access (state comes from get_handoff_state).

create policy "handoff-photos: parties read" on storage.objects
  for select to authenticated using (bucket_id = 'handoff-photos' and public.handoff_photo_folder_party(name));
create policy "handoff-photos: parties upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'handoff-photos' and public.handoff_photo_folder_party(name));

-- ---------------------------------------------------------------------------------------------
-- Function access
-- ---------------------------------------------------------------------------------------------
do $$
declare
  f text;
  internal text[] := array[
    'booking_events_append_only()', 'log_booking_event(uuid,text,uuid,jsonb)', 'booking_for_party(uuid)',
    'hold_deadline_for(timestamptz)', 'validate_photo_paths(uuid,text[],boolean)',
    'add_condition_report(public.bookings,uuid,text,text,text[])', 'pickup_slot_check(uuid,timestamptz,date,uuid)',
    'booking_create_legs(public.bookings)', 'bookings_after_status()',
    'booking_set_window(public.bookings,public.handoff_leg,timestamptz,date)', 'booking_refresh_needs_windows(uuid)',
    'booking_queue_refund(public.bookings,integer,text,boolean)', 'booking_return_leg_fee_cents(public.bookings)',
    'booking_refund_tax_cents(public.bookings,integer,integer,integer)', 'renter_no_show_refund(public.bookings)',
    'booking_mark_no_show(public.bookings,text,uuid)', 'leg_actions(public.bookings,public.booking_legs,uuid)',
    'handoff_pin_hash(uuid,text)', 'record_early_return(uuid,timestamptz)',
    'handoff_complete_leg(public.bookings,public.booking_legs,text)', 'hold_claim(public.bookings,uuid,text)',
    'apply_hold_event(text,text,integer,timestamptz)', 'booking_has_authorized_hold(uuid)',
    'listing_pickup_grid(uuid,date)', 'pickup_slot_used(uuid,timestamptz,uuid)'];
  service text[] := array[
    'create_booking(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)',
    'auction_rebook(uuid,uuid,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,text,timestamptz,timestamptz)',
    'apply_stripe_event(text,text,timestamptz,text,uuid,text,integer,text,timestamptz)',
    'hold_candidates(integer)', 'hold_renewal_candidates(integer)',
    'record_hold_result(uuid,text,text,timestamptz,boolean,text)', 'hold_release_candidates(integer)',
    'record_hold_released(uuid,boolean,text)', 'hold_reminder_candidates()', 'hold_action_context(uuid,uuid)',
    'advance_booking_states(integer)', 'expire_reschedules()', 'autoassign_windows(integer)'];
  client text[] := array[
    'listing_save_pickup_hours(uuid,text,jsonb,timestamptz)', 'choose_booking_windows(uuid,timestamptz,timestamptz)',
    'get_handoff_state(uuid)', 'mark_on_my_way(uuid)', 'mark_arrived(uuid)', 'issue_handoff_pin(uuid)',
    'verify_handoff_pin(uuid,text)', 'confirm_handoff_fallback(uuid,text,text[])',
    'submit_condition_report(uuid,text,text,text[])', 'respond_condition(uuid,boolean,text,text[])',
    'confirm_installation(uuid)', 'complete_owner_review(uuid)', 'report_damage(uuid,text,text[])',
    'report_overdue(uuid,text,text[])', 'report_no_show(uuid)',
    'propose_reschedule(uuid,timestamptz,uuid)', 'respond_reschedule(uuid,boolean)',
    'request_early_return(uuid,timestamptz,uuid)'];
begin
  foreach f in array internal || service || client loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array service loop
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array client loop
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$$;
revoke execute on function public.pickup_slots(uuid, date) from public;
grant execute on function public.pickup_slots(uuid, date) to anon, authenticated, service_role;
revoke execute on function public.is_booking_party(uuid) from public, anon;
grant execute on function public.is_booking_party(uuid) to authenticated;
revoke execute on function public.handoff_photo_folder_party(text) from public, anon;
grant execute on function public.handoff_photo_folder_party(text) to authenticated;
