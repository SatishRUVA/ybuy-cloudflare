-- =============================================================================================
-- Phase 6a: owner listing wizard (server side) + Stripe Connect payout accounts.
--
-- * Config for the wizard limits (platform_config).
-- * listings: pickup_only, wizard_step, paused_reason, review_note. listing_handoff: pickup ZIP and
--   owner delivery hours. delivery_slots.generated. New owner_payout_accounts and
--   listing_auction_drafts. notification_emails can address an owner without a booking.
-- * Owner RPCs (SECURITY DEFINER, caller must own the listing): listing_draft_create,
--   listing_save_basics / _photos_commit / _pricing / _availability / _handoff / _bidding,
--   listing_publish, listing_set_paused, listing_edit_locks, listing_delete_draft, listing_archive.
--   Every save takes the listing's last updated_at and refuses a stale write with `stale`.
-- * Service-role RPCs: owner_payouts_changed, apply_connect_account_update, payout_account_for,
--   record_payout_account, listing_generate_delivery_slots, approve_listing, reject_listing.
-- * Permission narrowing: owners write listing tables directly only while the listing is a draft
--   (and never its status or bidding flag); everything else goes through the RPCs.
-- Errors use SQLSTATE P0001 with a stable code as the message (as in bookings and auctions).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column max_discount_tiers integer not null default 3 check (max_discount_tiers between 0 and 10),
  add column max_discount_bps integer not null default 5000 check (max_discount_bps between 1 and 9000),
  add column max_blocked_ranges integer not null default 50 check (max_blocked_ranges between 0 and 500),
  add column default_delivery_radius_miles numeric(5, 1) not null default 10 check (default_delivery_radius_miles > 0),
  add column max_delivery_radius_miles numeric(5, 1) not null default 25 check (max_delivery_radius_miles > 0),
  add column delivery_slot_minutes integer not null default 180 check (delivery_slot_minutes between 15 and 720),
  add column default_slot_capacity integer not null default 2 check (default_slot_capacity between 1 and 50),
  add column max_slot_capacity integer not null default 10 check (max_slot_capacity between 1 and 50),
  add column delivery_horizon_days integer not null default 60 check (delivery_horizon_days between 1 and 365),
  add column max_installation_fee_cents integer not null default 10000 check (max_installation_fee_cents >= 0),
  add column auction_min_duration_minutes integer not null default 60 check (auction_min_duration_minutes >= 1),
  add column auction_max_duration_minutes integer not null default 10080 check (auction_max_duration_minutes >= 1),
  add constraint platform_config_radius_default_le_max
    check (default_delivery_radius_miles <= max_delivery_radius_miles),
  add constraint platform_config_capacity_default_le_max check (default_slot_capacity <= max_slot_capacity),
  add constraint platform_config_auction_duration_range
    check (auction_min_duration_minutes <= auction_max_duration_minutes);

update public.platform_config set max_photo_bytes = 3145728, updated_at = now() where id;

-- ---------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------
alter table public.listings
  add column pickup_only boolean not null default false,
  add column wizard_step smallint not null default 1 check (wizard_step between 1 and 7),
  add column paused_reason text check (paused_reason in ('owner', 'payouts_disabled')),
  -- Why the platform sent a pending_review listing back to draft (shown to the owner).
  add column review_note text check (char_length(review_note) <= 1000);

update public.listings set pickup_only = true where bidding_enabled;
update public.listings set paused_reason = 'owner' where status = 'paused';

alter table public.listings
  add constraint listings_bidding_pickup_only check (not bidding_enabled or pickup_only),
  add constraint listings_paused_reason_status check ((status = 'paused') = (paused_reason is not null));

-- Drafts start without a title; anything else needs a real one.
alter table public.listings alter column title set default '';
alter table public.listings drop constraint listings_title_check;
alter table public.listings add constraint listings_title_check
  check (char_length(btrim(title)) between 3 and 100 or (status = 'draft' and title = ''));

alter table public.listing_handoff
  add column pickup_zip text check (pickup_zip ~ '^[0-9]{5}$'),
  -- Days of the week the owner delivers (0 = Sunday ... 6 = Saturday) and their hours.
  add column delivery_days smallint[] check (delivery_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  add column delivery_start time,
  add column delivery_end time,
  add column slot_capacity smallint check (slot_capacity between 1 and 50),
  add constraint listing_handoff_delivery_hours
    check (delivery_start is null or delivery_end is null or delivery_end > delivery_start);

-- Generated windows come from the owner's hours; regeneration never removes reserved ones.
alter table public.delivery_slots add column generated boolean not null default false;

-- ---------------------------------------------------------------------------------------------
-- Owner payout accounts (Stripe Connect Express). Owner reads own row; service role writes.
-- ---------------------------------------------------------------------------------------------
create table public.owner_payout_accounts (
  owner_id uuid primary key references public.profiles (id) on delete cascade,
  stripe_account_id text not null unique check (stripe_account_id ~ '^acct_'),
  details_submitted boolean not null default false,
  payouts_enabled boolean not null default false,
  charges_enabled boolean not null default false,
  requirements_due jsonb not null default '[]'::jsonb,
  -- Time of the Stripe state last applied; older webhook deliveries are ignored.
  stripe_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger owner_payout_accounts_touch before update on public.owner_payout_accounts
  for each row execute function public.touch_updated_at();

-- Auction terms saved by the wizard; listing_publish turns them into an auction.
create table public.listing_auction_drafts (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  start_date date not null,
  end_date date not null,
  quantity integer not null check (quantity between 1 and 999),
  starting_price_cents integer not null check (starting_price_cents > 0),
  -- Null: the auction starts when the listing goes live.
  starts_at timestamptz,
  ends_at timestamptz not null,
  pickup_cutoff timestamptz not null,
  auction_id uuid references public.auctions (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create trigger listing_auction_drafts_touch before update on public.listing_auction_drafts
  for each row execute function public.touch_updated_at();

-- Audit trail of platform review decisions (no client access).
create table public.listing_review_events (
  id bigint generated always as identity primary key,
  listing_id uuid not null references public.listings (id) on delete cascade,
  action text not null check (action in ('approved', 'rejected')),
  reason text,
  actor text not null default current_user,
  created_at timestamptz not null default now()
);

-- Owner account emails (no booking): e.g. payouts disabled.
alter table public.notification_emails
  alter column booking_id drop not null,
  add column recipient_id uuid references public.profiles (id) on delete cascade,
  add constraint notification_emails_subject check (booking_id is not null or recipient_id is not null),
  drop constraint notification_emails_kind_check,
  add constraint notification_emails_kind_check
    check (kind in ('booking_confirmed', 'payment_refunded', 'payouts_disabled'));

-- ---------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------
-- Bidding forces pickup-only; the pause reason exists only while paused (default: owner).
create function public.listings_normalize()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.bidding_enabled then
    new.pickup_only := true;
  end if;
  if new.status = 'paused' then
    new.paused_reason := coalesce(new.paused_reason, 'owner');
  else
    new.paused_reason := null;
  end if;
  return new;
end;
$$;
create trigger listings_normalize before insert or update on public.listings
  for each row execute function public.listings_normalize();

-- Handoff caps from platform_config (applies to direct draft writes and the RPCs alike).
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
  if new.trip_fee_cents > cfg.max_delivery_fee_cents then
    raise exception 'trip fee cannot exceed % cents', cfg.max_delivery_fee_cents using errcode = 'check_violation';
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
-- Internal helpers (not callable by clients)
-- ---------------------------------------------------------------------------------------------
create function public.raise_code(code text, detail jsonb default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if detail is null then
    raise exception '%', code using errcode = 'P0001';
  end if;
  raise exception '%', code using errcode = 'P0001', detail = detail::text;
end;
$$;

-- Locks the listing for an owner write. Lock order matches create_booking (pricing first), and
-- the listing row takes NO KEY UPDATE so booking inserts (FK KEY SHARE) don't conflict with it.
create function public.owner_listing_for_write(target uuid, expected timestamptz)
returns public.listings
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
begin
  perform 1 from public.listing_pricing p where p.listing_id = target for update;
  select * into l from public.listings x where x.id = target for no key update;
  if l.id is null or l.owner_id is distinct from (select auth.uid()) then
    perform public.raise_code('listing_not_found');
  end if;
  if l.status = 'archived' then
    perform public.raise_code('listing_archived');
  end if;
  if expected is not null and l.updated_at <> expected then
    perform public.raise_code('stale', jsonb_build_object('updatedAt', l.updated_at));
  end if;
  return l;
end;
$$;

-- Marks progress and bumps updated_at (the stale-write token). Returns the new token.
create function public.listing_touch(target uuid, next_step integer)
returns timestamptz
language sql
security definer
set search_path = ''
as $$
  update public.listings
     set wizard_step = greatest(wizard_step, least(next_step, 7)), updated_at = now()
   where id = target
  returning updated_at;
$$;

-- What upcoming bookings and auctions lock on a listing.
create function public.listing_lock_facts(target uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with holding as (
    select b.* from public.bookings b
     where b.listing_id = target and b.last_day >= current_date
       and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now()))
  ), live_auctions as (
    select a.* from public.auctions a where a.listing_id = target and a.status in ('open', 'offered')
  ), units as (
    select coalesce(max(u.n), 0)::integer as booked from (
      select sum(h.quantity) as n
        from holding h, generate_series(greatest(h.start_date, current_date), h.last_day, interval '1 day') d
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
        from (select h.start_date as s, h.last_day as e from holding h
              union all
              select a.start_date, a.last_day from live_auctions a) r), '[]'::jsonb),
    'archiveBlockedBy', case when f.upcoming > 0 then 'has_upcoming_bookings'
                             when f.auction_open then 'auction_open' end)
  from facts f;
$$;

-- Validates auction terms against config, the listing's quantity and its blocked dates.
create function public.validate_auction_terms(
  target uuid, p_start_date date, p_end_date date, p_quantity integer,
  p_starting_price_cents integer, p_starts_at timestamptz, p_ends_at timestamptz,
  p_pickup_cutoff timestamptz)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  pr public.listing_pricing;
  minutes numeric;
begin
  select * into cfg from public.platform_config;
  select * into pr from public.listing_pricing p where p.listing_id = target;
  if pr.listing_id is null then
    perform public.raise_code('pricing_required');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > pr.quantity then
    perform public.raise_code('insufficient_quantity');
  end if;
  if p_starting_price_cents is null or p_starting_price_cents <= 0 then
    perform public.raise_code('invalid_price');
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date
     or p_start_date < current_date or greatest(p_end_date - p_start_date, 1) > cfg.max_rental_days then
    perform public.raise_code('invalid_dates');
  end if;
  if p_ends_at is null or p_pickup_cutoff is null or p_ends_at <= now()
     or (p_starts_at is not null and p_starts_at >= p_ends_at) then
    perform public.raise_code('invalid_duration');
  end if;
  minutes := extract(epoch from (p_ends_at - greatest(coalesce(p_starts_at, now()), now()))) / 60;
  if minutes < cfg.auction_min_duration_minutes or minutes > cfg.auction_max_duration_minutes then
    perform public.raise_code('invalid_duration', jsonb_build_object(
      'minMinutes', cfg.auction_min_duration_minutes, 'maxMinutes', cfg.auction_max_duration_minutes));
  end if;
  if p_pickup_cutoff < p_ends_at + make_interval(mins => cfg.auction_min_end_before_cutoff_minutes) then
    perform public.raise_code('cutoff_too_close', jsonb_build_object(
      'minMinutes', cfg.auction_min_end_before_cutoff_minutes));
  end if;
  if exists (select 1 from public.listing_availability a
              where a.listing_id = target and a.kind = 'blocked'
                and a.starts_on <= public.rental_last_day(p_start_date, p_end_date)
                and a.ends_on >= p_start_date) then
    perform public.raise_code('dates_unavailable');
  end if;
end;
$$;

-- Starts the auction saved in listing_auction_drafts (listing must be published). create_auction
-- checks the caller owns the listing, so a platform caller (approve_listing) acts as the owner
-- for this one call.
create function public.start_listing_auction(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.listing_auction_drafts;
  owner uuid;
  saved text := current_setting('request.jwt.claims', true);
  state jsonb;
begin
  select * into d from public.listing_auction_drafts x where x.listing_id = target for update;
  if d.listing_id is null then
    return null;
  end if;
  if d.auction_id is not null and exists (select 1 from public.auctions a
                                           where a.id = d.auction_id and a.status in ('open', 'offered')) then
    return public.auction_state_json(d.auction_id);
  end if;
  perform public.validate_auction_terms(target, d.start_date, d.end_date, d.quantity,
    d.starting_price_cents, d.starts_at, d.ends_at, d.pickup_cutoff);
  select l.owner_id into owner from public.listings l where l.id = target;
  if (select auth.uid()) is distinct from owner then
    perform set_config('request.jwt.claims', jsonb_build_object(
      'role', coalesce(nullif(saved, '')::jsonb ->> 'role', 'service_role'), 'sub', owner)::text, true);
  end if;
  state := public.create_auction(target, d.start_date, d.end_date, d.quantity, d.starting_price_cents,
    greatest(coalesce(d.starts_at, now()), now()), d.ends_at, d.pickup_cutoff);
  perform set_config('request.jwt.claims', coalesce(saved, ''), true);
  update public.listing_auction_drafts set auction_id = (state ->> 'id')::uuid where listing_id = target;
  return state;
end;
$$;

-- 3-hour (config) windows from the owner's delivery days and hours, today .. horizon,
-- skipping blocked dates.
create function public.listing_delivery_windows(target uuid)
returns table (slot_date date, window_start time, window_end time)
language sql
stable
security definer
set search_path = ''
as $$
  select d::date,
         (h.delivery_start + make_interval(mins => n * c.delivery_slot_minutes))::time,
         (h.delivery_start + make_interval(mins => (n + 1) * c.delivery_slot_minutes))::time
    from public.listing_handoff h
   cross join public.platform_config c
   cross join generate_series(current_date, current_date + c.delivery_horizon_days, interval '1 day') d
   cross join generate_series(0, (floor(extract(epoch from (h.delivery_end - h.delivery_start)) / 60
                                        / c.delivery_slot_minutes))::integer - 1) n
   where h.listing_id = target and h.delivery_enabled
     and h.delivery_start is not null and h.delivery_end is not null
     and extract(dow from d)::smallint = any (h.delivery_days)
     and not exists (select 1 from public.listing_availability a
                      where a.listing_id = target and a.kind = 'blocked'
                        and d::date between a.starts_on and a.ends_on);
$$;

-- Idempotent: upserts the wanted windows and removes generated windows that are no longer
-- wanted, unless they have reservations. Returns the number of generated upcoming windows.
create function public.listing_generate_delivery_slots(target uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  cap integer;
  n integer;
begin
  select coalesce(h.slot_capacity, c.default_slot_capacity) into cap
    from public.listing_handoff h cross join public.platform_config c where h.listing_id = target;

  delete from public.delivery_slots s
   where s.listing_id = target and s.generated
     and not exists (select 1 from public.delivery_slot_reservations r where r.slot_id = s.id)
     and (s.slot_date, s.window_start, s.window_end) not in (
       select w.slot_date, w.window_start, w.window_end from public.listing_delivery_windows(target) w);

  insert into public.delivery_slots (listing_id, slot_date, window_start, window_end, capacity, generated)
  select target, w.slot_date, w.window_start, w.window_end, cap, true
    from public.listing_delivery_windows(target) w
  on conflict (listing_id, slot_date, window_start) do update
    set window_end = excluded.window_end, capacity = excluded.capacity, generated = true;

  select count(*) into n from public.delivery_slots s
   where s.listing_id = target and s.generated and s.slot_date >= current_date;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner RPCs
-- ---------------------------------------------------------------------------------------------
create function public.listing_draft_create()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  l public.listings;
begin
  if caller is null then
    perform public.raise_code('unauthorized');
  end if;
  insert into public.listings (owner_id, status) values (caller, 'draft') returning * into l;
  return jsonb_build_object('id', l.id, 'status', l.status, 'wizardStep', l.wizard_step,
                            'updatedAt', l.updated_at);
end;
$$;

create function public.listing_edit_locks(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.listings l where l.id = target and l.owner_id = (select auth.uid())) then
    perform public.raise_code('listing_not_found');
  end if;
  return public.listing_lock_facts(target);
end;
$$;

create function public.listing_save_basics(
  target uuid, p_title text, p_description text, p_category_id uuid, p_item_value_cents integer,
  p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  t public.listing_value_tiers;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  if p_title is null or char_length(btrim(p_title)) not between 3 and 100 then
    perform public.raise_code('invalid_title');
  end if;
  if char_length(coalesce(p_description, '')) > 4000 then
    perform public.raise_code('invalid_description');
  end if;
  if p_category_id is null
     or not exists (select 1 from public.categories c where c.id = p_category_id and c.is_active) then
    perform public.raise_code('invalid_category');
  end if;
  if p_item_value_cents is null or p_item_value_cents < 100 then
    perform public.raise_code('invalid_value');
  end if;
  select * into t from public.listing_value_tiers x
   where p_item_value_cents >= x.min_value_cents
     and (x.max_value_cents is null or p_item_value_cents < x.max_value_cents);
  if t.outcome = 'reject' then
    perform public.raise_code('value_too_high');
  end if;
  if p_item_value_cents <> l.item_value_cents
     and (public.listing_lock_facts(target) ->> 'itemValueLocked')::boolean then
    perform public.raise_code('locked_item_value');
  end if;

  -- On a published listing a value change re-tiers (listings_before_write): up-tier -> review.
  update public.listings
     set title = btrim(p_title), description = coalesce(p_description, ''),
         category_id = p_category_id, item_value_cents = p_item_value_cents
   where id = target;
  token := public.listing_touch(target, 2);
  return jsonb_build_object('status', (select x.status from public.listings x where x.id = target),
                            'outcome', t.outcome, 'tierLabel', t.label, 'updatedAt', token);
end;
$$;

create function public.listing_photos_commit(
  target uuid, p_paths text[], p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  paths text[] := coalesce(p_paths, array[]::text[]);
  n integer := coalesce(array_length(p_paths, 1), 0);
  prefix text;
  p text;
  orphans jsonb;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  if n > cfg.max_listing_photos then
    perform public.raise_code('too_many_photos', jsonb_build_object('max', cfg.max_listing_photos));
  end if;
  if l.status <> 'draft' and n < cfg.min_listing_photos then
    perform public.raise_code('photos_required', jsonb_build_object('min', cfg.min_listing_photos));
  end if;
  if (select count(distinct x) from unnest(paths) x) <> n then
    perform public.raise_code('invalid_photo_path');
  end if;
  -- Keys are <owner_id>/<listing_id>/<photo uuid>; the variants live under each key.
  prefix := l.owner_id::text || '/' || l.id::text || '/';
  foreach p in array paths loop
    if p !~ ('^' || prefix || '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      perform public.raise_code('invalid_photo_path');
    end if;
    if not exists (select 1 from storage.objects o
                    where o.bucket_id = 'listing-photos' and o.name like p || '/%') then
      perform public.raise_code('photo_missing', jsonb_build_object('path', p));
    end if;
  end loop;

  delete from public.listing_photos where listing_id = target;
  insert into public.listing_photos (listing_id, storage_path, position)
  select target, u.x, (u.ord - 1)::smallint from unnest(paths) with ordinality as u(x, ord);

  -- Uploads in the listing's folder that weren't committed; the route deletes them from Storage.
  select coalesce(jsonb_agg(o.name order by o.name), '[]'::jsonb) into orphans
    from storage.objects o
   where o.bucket_id = 'listing-photos' and o.name like prefix || '%'
     and not (array_to_string((storage.foldername(o.name))[1:3], '/') = any (paths));

  token := public.listing_touch(target, 3);
  return jsonb_build_object('photos', to_jsonb(paths), 'orphans', orphans, 'updatedAt', token);
end;
$$;

create function public.listing_save_pricing(
  target uuid, p_daily_rate_cents integer, p_quantity integer, p_tiers jsonb default '[]'::jsonb,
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
  tiers jsonb := coalesce(p_tiers, '[]'::jsonb);
  t record;
  prev_days integer := 0;
  prev_bps integer := 0;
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
  if jsonb_typeof(tiers) <> 'array' then
    perform public.raise_code('invalid_discount');
  end if;
  if jsonb_array_length(tiers) > cfg.max_discount_tiers then
    perform public.raise_code('too_many_tiers', jsonb_build_object('max', cfg.max_discount_tiers));
  end if;
  for t in select (e ->> 'minDays')::integer as days, (e ->> 'percentOffBps')::integer as bps
             from jsonb_array_elements(tiers) e order by (e ->> 'minDays')::integer loop
    if t.days is null or t.days < 2 or t.days > cfg.max_rental_days or t.days = prev_days then
      perform public.raise_code('invalid_discount_days', jsonb_build_object('maxDays', cfg.max_rental_days));
    end if;
    if t.bps is null or t.bps < 1 or t.bps > cfg.max_discount_bps then
      perform public.raise_code('discount_over_max', jsonb_build_object('maxBps', cfg.max_discount_bps));
    end if;
    if t.bps <= prev_bps then
      perform public.raise_code('discount_not_rising');
    end if;
    prev_days := t.days;
    prev_bps := t.bps;
  end loop;

  select * into pr from public.listing_pricing p where p.listing_id = target;
  if pr.listing_id is not null and p_quantity <> pr.quantity then
    facts := public.listing_lock_facts(target);
    if (facts ->> 'quantityLocked')::boolean or p_quantity < (facts ->> 'minQuantity')::integer then
      perform public.raise_code('locked_quantity', jsonb_build_object('minQuantity', facts -> 'minQuantity'));
    end if;
  end if;

  -- New quotes use the new price; existing bookings keep their stored snapshot.
  insert into public.listing_pricing (listing_id, daily_rate_cents, quantity)
  values (target, p_daily_rate_cents, p_quantity)
  on conflict (listing_id) do update
    set daily_rate_cents = excluded.daily_rate_cents, quantity = excluded.quantity;
  delete from public.listing_discount_tiers where listing_id = target;
  insert into public.listing_discount_tiers (listing_id, min_days, percent_off_bps)
  select target, (e ->> 'minDays')::smallint, (e ->> 'percentOffBps')::integer
    from jsonb_array_elements(tiers) e;

  token := public.listing_touch(target, 4);
  return jsonb_build_object('updatedAt', token);
end;
$$;

-- Replaces the blocked ranges. Overlapping and adjacent ranges are merged; past days are dropped.
create function public.listing_save_availability(
  target uuid, p_ranges jsonb, p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  cfg public.platform_config;
  ranges jsonb := coalesce(p_ranges, '[]'::jsonb);
  merged jsonb;
  r record;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  select * into cfg from public.platform_config;
  if jsonb_typeof(ranges) <> 'array' then
    perform public.raise_code('invalid_range');
  end if;
  for r in select (e ->> 'startsOn')::date as s, (e ->> 'endsOn')::date as e
             from jsonb_array_elements(ranges) e loop
    if r.s is null or r.e is null or r.e < r.s then
      perform public.raise_code('invalid_range');
    end if;
    if r.e < current_date then
      perform public.raise_code('range_in_past');
    end if;
  end loop;

  with x as (
    select greatest((e ->> 'startsOn')::date, current_date) as s, (e ->> 'endsOn')::date as e
      from jsonb_array_elements(ranges) e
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
  if exists (select 1 from public.listing_handoff h where h.listing_id = target) then
    perform public.listing_generate_delivery_slots(target);
  end if;

  token := public.listing_touch(target, 5);
  return jsonb_build_object('ranges', merged, 'updatedAt', token);
end;
$$;

-- Pickup area + ZIP (approximate point = ZIP centroid, rounded) and optional delivery.
create function public.listing_save_handoff(
  target uuid, p_area text, p_pickup_area text, p_zip text,
  p_delivery_enabled boolean default false, p_trip_fee_cents integer default null,
  p_round_trip_discount_bps integer default null, p_delivery_radius_miles numeric default null,
  p_delivery_days smallint[] default null, p_delivery_start time default null,
  p_delivery_end time default null, p_slot_capacity integer default null,
  p_installation_offered boolean default false, p_installation_fee_cents integer default null,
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
  if l.bidding_enabled and (delivery or install) then
    perform public.raise_code('pickup_only');
  end if;
  if install and not delivery then
    perform public.raise_code('installation_requires_delivery');
  end if;

  if delivery then
    if p_trip_fee_cents is null or p_trip_fee_cents < 0 then
      perform public.raise_code('invalid_fee');
    end if;
    if p_trip_fee_cents > cfg.max_delivery_fee_cents then
      perform public.raise_code('fee_over_max', jsonb_build_object('maxCents', cfg.max_delivery_fee_cents));
    end if;
    if coalesce(p_round_trip_discount_bps, 0) not between 0 and 10000 then
      perform public.raise_code('invalid_discount');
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
    trip_fee_cents, round_trip_discount_bps, delivery_radius_miles, delivery_days, delivery_start,
    delivery_end, slot_capacity, installation_offered, installation_fee_cents)
  values (target, btrim(p_pickup_area), p_zip, delivery,
    case when delivery then p_trip_fee_cents end,
    case when delivery then nullif(p_round_trip_discount_bps, 0) end,
    case when delivery then radius end, case when delivery then days end,
    case when delivery then p_delivery_start end, case when delivery then p_delivery_end end,
    case when delivery then capacity end, install, case when install then p_installation_fee_cents end)
  on conflict (listing_id) do update set
    pickup_area = excluded.pickup_area, pickup_zip = excluded.pickup_zip,
    delivery_enabled = excluded.delivery_enabled, trip_fee_cents = excluded.trip_fee_cents,
    round_trip_discount_bps = excluded.round_trip_discount_bps,
    delivery_radius_miles = excluded.delivery_radius_miles, delivery_days = excluded.delivery_days,
    delivery_start = excluded.delivery_start, delivery_end = excluded.delivery_end,
    slot_capacity = excluded.slot_capacity, installation_offered = excluded.installation_offered,
    installation_fee_cents = excluded.installation_fee_cents;

  update public.listings
     set approx_area = btrim(p_area),
         approx_lat = round(z.lat::numeric, 2), approx_lng = round(z.lng::numeric, 2)
   where id = target;
  slots := public.listing_generate_delivery_slots(target);
  token := public.listing_touch(target, 6);
  return jsonb_build_object('deliverySlots', slots, 'updatedAt', token);
end;
$$;

-- Auction terms (pickup-only). On a published listing the auction starts right away; on a
-- draft it starts when listing_publish publishes it.
create function public.listing_save_bidding(
  target uuid, p_enabled boolean, p_start_date date default null, p_end_date date default null,
  p_quantity integer default null, p_starting_price_cents integer default null,
  p_starts_at timestamptz default null, p_ends_at timestamptz default null,
  p_pickup_cutoff timestamptz default null, p_expected_updated_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  facts jsonb;
  auction jsonb;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  facts := public.listing_lock_facts(target);
  if (facts ->> 'auctionLocked')::boolean then
    perform public.raise_code('locked_auction');
  end if;

  if not coalesce(p_enabled, false) then
    delete from public.listing_auction_drafts where listing_id = target;
    update public.listings set bidding_enabled = false, pickup_only = false where id = target;
    token := public.listing_touch(target, 7);
    return jsonb_build_object('biddingEnabled', false, 'auction', null, 'updatedAt', token);
  end if;

  perform public.validate_auction_terms(target, p_start_date, p_end_date, p_quantity,
    p_starting_price_cents, p_starts_at, p_ends_at, p_pickup_cutoff);

  -- Auctions are pickup-only: switch delivery off unless bookings depend on it.
  if exists (select 1 from public.listing_handoff h
              where h.listing_id = target and (h.delivery_enabled or h.installation_offered)) then
    if (facts ->> 'deliveryLocked')::boolean then
      perform public.raise_code('locked_delivery');
    end if;
    if (facts ->> 'installationLocked')::boolean then
      perform public.raise_code('locked_installation');
    end if;
    update public.listing_handoff
       set delivery_enabled = false, installation_offered = false, installation_fee_cents = null
     where listing_id = target;
    perform public.listing_generate_delivery_slots(target);
  end if;

  insert into public.listing_auction_drafts (listing_id, start_date, end_date, quantity,
    starting_price_cents, starts_at, ends_at, pickup_cutoff)
  values (target, p_start_date, p_end_date, p_quantity, p_starting_price_cents, p_starts_at,
          p_ends_at, p_pickup_cutoff)
  on conflict (listing_id) do update set
    start_date = excluded.start_date, end_date = excluded.end_date, quantity = excluded.quantity,
    starting_price_cents = excluded.starting_price_cents, starts_at = excluded.starts_at,
    ends_at = excluded.ends_at, pickup_cutoff = excluded.pickup_cutoff, auction_id = null;
  update public.listings set bidding_enabled = true where id = target;
  if l.status = 'published' then
    auction := public.start_listing_auction(target);
  end if;
  token := public.listing_touch(target, 7);
  return jsonb_build_object('biddingEnabled', true, 'pickupOnly', true, 'auction', auction,
                            'updatedAt', token);
end;
$$;

-- draft -> published | pending_review (value tier), or connect_required / incomplete /
-- value_too_high. Already published or in review: returns the current status.
create function public.listing_publish(target uuid)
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
  auction jsonb;
begin
  l := public.owner_listing_for_write(target, null);
  if l.status in ('published', 'pending_review') then
    return jsonb_build_object('status', l.status);
  end if;
  if l.status = 'paused' then
    perform public.raise_code('listing_paused');
  end if;
  if not exists (select 1 from public.owner_payout_accounts a
                  where a.owner_id = l.owner_id and a.details_submitted and a.payouts_enabled) then
    perform public.raise_code('connect_required');
  end if;

  select * into cfg from public.platform_config;
  if char_length(btrim(l.title)) < 3 or l.category_id is null or l.item_value_cents < 100 then
    missing := missing || 'basics'::text;
  end if;
  if (select count(*) from public.listing_photos p where p.listing_id = target) < cfg.min_listing_photos then
    missing := missing || 'photos'::text;
  end if;
  if not exists (select 1 from public.listing_pricing p where p.listing_id = target) then
    missing := missing || 'pricing'::text;
  end if;
  if not exists (select 1 from public.listing_handoff h where h.listing_id = target)
     or l.approx_lat is null or l.approx_area is null then
    missing := missing || 'handoff'::text;
  end if;
  if l.bidding_enabled and not exists (select 1 from public.listing_auction_drafts d where d.listing_id = target) then
    missing := missing || 'bidding'::text;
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

  -- listings_before_write sends review-tier values to pending_review.
  update public.listings set status = 'published', review_note = null where id = target
  returning status into new_status;
  if new_status = 'published' and l.bidding_enabled then
    auction := public.start_listing_auction(target);
  end if;
  return jsonb_build_object('status', new_status, 'outcome', t.outcome, 'tierLabel', t.label,
                            'auction', auction);
end;
$$;

-- Owner pause / resume. Resuming needs payouts; payout pauses are lifted by the platform.
create function public.listing_set_paused(target uuid, p_paused boolean)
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

-- Drafts only. Returns the Storage object names for the route to delete.
create function public.listing_delete_draft(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  objects jsonb;
begin
  l := public.owner_listing_for_write(target, null);
  if l.status <> 'draft' then
    perform public.raise_code('not_draft');
  end if;
  select coalesce(jsonb_agg(o.name order by o.name), '[]'::jsonb) into objects
    from storage.objects o
   where o.bucket_id = 'listing-photos'
     and (o.name like l.owner_id::text || '/' || l.id::text || '/%' or o.name like l.id::text || '/%');
  delete from public.listings where id = target;
  return jsonb_build_object('deleted', true, 'objects', objects);
end;
$$;

create function public.listing_archive(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  blocked text;
begin
  l := public.owner_listing_for_write(target, null);
  blocked := public.listing_lock_facts(target) ->> 'archiveBlockedBy';
  if blocked is not null then
    perform public.raise_code(blocked);
  end if;
  update public.listings set status = 'archived' where id = target;
  delete from public.listing_auction_drafts where listing_id = target;
  return jsonb_build_object('status', 'archived');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Platform review (service role / SQL editor). See docs/api-gaps.md#listing-review.
-- ---------------------------------------------------------------------------------------------
create function public.approve_listing(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  payouts boolean;
  auction jsonb;
  auction_error text;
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
  payouts := exists (select 1 from public.owner_payout_accounts a
                      where a.owner_id = l.owner_id and a.details_submitted and a.payouts_enabled);
  -- Approved while payouts are off: it waits, paused, and resumes with payouts.
  update public.listings
     set status = case when payouts then 'published' else 'paused' end::public.listing_status,
         paused_reason = case when payouts then null else 'payouts_disabled' end,
         review_note = null
   where id = target;
  insert into public.listing_review_events (listing_id, action) values (target, 'approved');
  if payouts and l.bidding_enabled then
    begin
      auction := public.start_listing_auction(target);
    exception when sqlstate 'P0001' then
      auction_error := sqlerrm;
    end;
  end if;
  return jsonb_build_object('status', case when payouts then 'published' else 'paused' end,
                            'auction', auction, 'auctionError', auction_error);
end;
$$;

create function public.reject_listing(target uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if reason is null or char_length(btrim(reason)) not between 1 and 1000 then
    perform public.raise_code('reason_required');
  end if;
  select * into l from public.listings x where x.id = target for update;
  if l.id is null then
    perform public.raise_code('listing_not_found');
  end if;
  if l.status <> 'pending_review' then
    perform public.raise_code('not_pending_review');
  end if;
  update public.listings set status = 'draft', review_note = btrim(reason) where id = target;
  insert into public.listing_review_events (listing_id, action, reason)
  values (target, 'rejected', btrim(reason));
  return jsonb_build_object('status', 'draft', 'reviewNote', btrim(reason));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Connect (service role)
-- ---------------------------------------------------------------------------------------------
-- Payouts lost: published listings pause (payouts_disabled) and the owner gets one email.
-- Payouts back: only those listings return; owner pauses stay. Existing bookings are untouched.
create function public.owner_payouts_changed(p_owner uuid, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
  queued boolean := false;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_enabled then
    update public.listings set status = 'published', paused_reason = null
     where owner_id = p_owner and status = 'paused' and paused_reason = 'payouts_disabled';
    get diagnostics n = row_count;
    return jsonb_build_object('paused', 0, 'resumed', n, 'emailQueued', false);
  end if;

  update public.listings set status = 'paused', paused_reason = 'payouts_disabled'
   where owner_id = p_owner and status = 'published';
  get diagnostics n = row_count;
  if n > 0 and not exists (select 1 from public.notification_emails e
                            where e.recipient_id = p_owner and e.kind = 'payouts_disabled'
                              and e.status in ('pending', 'sending')) then
    insert into public.notification_emails (recipient_id, kind, recipient_role)
    values (p_owner, 'payouts_disabled', 'owner');
    queued := true;
  end if;
  return jsonb_build_object('paused', n, 'resumed', 0, 'emailQueued', queued);
end;
$$;

create function public.payout_account_for(p_owner uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a public.owner_payout_accounts;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into a from public.owner_payout_accounts x where x.owner_id = p_owner;
  if a.owner_id is null then
    return null;
  end if;
  return jsonb_build_object('accountId', a.stripe_account_id, 'detailsSubmitted', a.details_submitted,
    'payoutsEnabled', a.payouts_enabled, 'chargesEnabled', a.charges_enabled,
    'requirementsDue', a.requirements_due);
end;
$$;

-- First account wins (idempotent); returns the stored account.
create function public.record_payout_account(p_owner uuid, p_account_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.owner_payout_accounts (owner_id, stripe_account_id)
  values (p_owner, p_account_id)
  on conflict (owner_id) do nothing;
  return public.payout_account_for(p_owner);
end;
$$;

-- Applies an account's Stripe state (account.updated webhook, or the onboarding return page).
-- Webhook events are deduplicated through stripe_events; older states than the last applied
-- one are ignored. A change in "can be paid out" calls owner_payouts_changed in the same
-- transaction.
create function public.apply_connect_account_update(
  p_account_id text, p_details_submitted boolean, p_payouts_enabled boolean,
  p_charges_enabled boolean, p_requirements_due jsonb default '[]'::jsonb,
  p_observed_at timestamptz default now(), p_event_id text default null,
  p_event_type text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.owner_payout_accounts;
  was boolean;
  now_enabled boolean := coalesce(p_details_submitted, false) and coalesce(p_payouts_enabled, false);
  changes jsonb;
  result jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_event_id is not null then
    insert into public.stripe_events (id, type, stripe_created_at)
    values (p_event_id, coalesce(p_event_type, 'account.updated'), p_observed_at)
    on conflict (id) do nothing;
    if not found then
      return jsonb_build_object('outcome', 'duplicate');
    end if;
  end if;

  select * into a from public.owner_payout_accounts x where x.stripe_account_id = p_account_id for update;
  if a.owner_id is null then
    result := jsonb_build_object('outcome', 'unknown_account');
  elsif a.stripe_synced_at is not null and p_observed_at < a.stripe_synced_at then
    result := jsonb_build_object('outcome', 'stale', 'ownerId', a.owner_id);
  else
    was := a.details_submitted and a.payouts_enabled;
    update public.owner_payout_accounts
       set details_submitted = coalesce(p_details_submitted, false),
           payouts_enabled = coalesce(p_payouts_enabled, false),
           charges_enabled = coalesce(p_charges_enabled, false),
           requirements_due = coalesce(p_requirements_due, '[]'::jsonb),
           stripe_synced_at = p_observed_at
     where owner_id = a.owner_id;
    if was is distinct from now_enabled then
      changes := public.owner_payouts_changed(a.owner_id, now_enabled);
    end if;
    result := jsonb_build_object('outcome', 'updated', 'ownerId', a.owner_id,
      'payoutsEnabled', now_enabled, 'changed', was is distinct from now_enabled,
      'paused', coalesce((changes ->> 'paused')::integer, 0),
      'resumed', coalesce((changes ->> 'resumed')::integer, 0),
      'emailQueued', coalesce((changes ->> 'emailQueued')::boolean, false));
  end if;
  if p_event_id is not null then
    update public.stripe_events set outcome = result ->> 'outcome' where id = p_event_id;
  end if;
  return result;
end;
$$;

-- Email queue: booking emails as before, plus owner account emails (no booking).
create or replace function public.claim_notification_emails(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  allowance integer;
  claimed jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;
  allowance := greatest(0, least(
    p_limit,
    cfg.email_daily_limit - (select count(*) from public.notification_emails e
                              where e.status in ('sending', 'sent')
                                and coalesce(e.sent_at, e.claimed_at) >= date_trunc('day', now()))::integer,
    cfg.email_monthly_limit - (select count(*) from public.notification_emails e
                                where e.status in ('sending', 'sent')
                                  and coalesce(e.sent_at, e.claimed_at) >= date_trunc('month', now()))::integer));
  if allowance = 0 then
    return '[]'::jsonb;
  end if;

  with picked as (
    select e.id from public.notification_emails e
     where e.status = 'pending'
        or (e.status = 'failed' and e.attempts < 5)
        or (e.status = 'sending' and e.claimed_at < now() - interval '10 minutes')
     order by e.created_at
     limit allowance
     for update skip locked
  ), upd as (
    update public.notification_emails e
       set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
      from picked where e.id = picked.id
    returning e.*
  )
  select coalesce(jsonb_agg(case
           when u.booking_id is null then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'pausedListings', (select count(*) from public.listings x
                                 where x.owner_id = u.recipient_id and x.status = 'paused'
                                   and x.paused_reason = 'payouts_disabled'))
           else jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date,
             'endDate', b.end_date, 'quantity', b.quantity, 'handoff', b.handoff,
             'totalCents', b.total_cents, 'ownerShareCents', public.booking_owner_share_cents(b),
             'refundCents', (select r.amount_cents from public.payment_refunds r
                              where r.booking_id = b.id order by r.created_at desc limit 1)) end
         order by u.created_at), '[]'::jsonb)
    into claimed
    from upd u
    left join public.bookings b on b.id = u.booking_id
    left join public.listings l on l.id = b.listing_id
    join public.profiles p on p.id = coalesce(u.recipient_id,
      case when u.recipient_role = 'renter' then b.renter_id else b.owner_id end)
    join auth.users au on au.id = p.id;
  return claimed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-level security and permission narrowing
-- ---------------------------------------------------------------------------------------------
alter table public.owner_payout_accounts enable row level security;
alter table public.listing_auction_drafts enable row level security;
alter table public.listing_review_events enable row level security;
revoke all on public.owner_payout_accounts, public.listing_auction_drafts,
  public.listing_review_events from anon, authenticated;

create policy "owner_payout_accounts: owner read" on public.owner_payout_accounts
  for select to authenticated using (owner_id = (select auth.uid()));
grant select on public.owner_payout_accounts to authenticated;

create policy "listing_auction_drafts: owner read" on public.listing_auction_drafts
  for select to authenticated using (
    exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select on public.listing_auction_drafts to authenticated;

-- listings: owners insert and edit drafts only; status and bidding change through the RPCs.
drop policy "listings: owner insert" on public.listings;
drop policy "listings: owner update" on public.listings;
create policy "listings: owner insert draft" on public.listings
  for insert to authenticated with check (owner_id = (select auth.uid()) and status = 'draft');
create policy "listings: owner update draft" on public.listings
  for update to authenticated
  using (owner_id = (select auth.uid()) and status = 'draft')
  with check (owner_id = (select auth.uid()) and status = 'draft');
revoke update (status, bidding_enabled) on public.listings from authenticated;
revoke insert (bidding_enabled) on public.listings from authenticated;

-- Child tables: owners read their rows in any state, write them only while the listing is a draft.
do $$
declare
  t text;
begin
  foreach t in array array['listing_photos', 'listing_pricing', 'listing_availability',
                           'listing_handoff', 'listing_discount_tiers', 'delivery_slots']
  loop
    execute format('drop policy %I on public.%I', t || ': owner all', t);
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))',
      t || ': owner read', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (exists (select 1 from public.listings l where l.id = listing_id
                          and l.owner_id = (select auth.uid()) and l.status = ''draft''))
         with check (exists (select 1 from public.listings l where l.id = listing_id
                               and l.owner_id = (select auth.uid()) and l.status = ''draft''))',
      t || ': owner write draft', t);
  end loop;
end $$;

-- listing-photos objects in the wizard layout `<owner_id>/<listing_id>/<photo id>/w<width>.webp`.
create function public.owns_owner_listing_folder(object_name text)
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select (storage.foldername(object_name))[1] = (select auth.uid())::text
     and exists (select 1 from public.listings l
                  where l.id::text = (storage.foldername(object_name))[2]
                    and l.owner_id = (select auth.uid()));
$$;
grant execute on function public.owns_owner_listing_folder(text) to authenticated;

create policy "listing-photos: read published (owner layout)"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'listing-photos'
    and exists (select 1 from public.listings l
                 where l.id::text = (storage.foldername(name))[2] and l.status = 'published'
                   and l.owner_id::text = (storage.foldername(name))[1]));
create policy "listing-photos: owner reads own (owner layout)"
  on storage.objects for select to authenticated
  using (bucket_id = 'listing-photos' and public.owns_owner_listing_folder(name));
create policy "listing-photos: owner uploads (owner layout)"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-photos' and public.owns_owner_listing_folder(name));
create policy "listing-photos: owner replaces (owner layout)"
  on storage.objects for update to authenticated
  using (bucket_id = 'listing-photos' and public.owns_owner_listing_folder(name))
  with check (bucket_id = 'listing-photos' and public.owns_owner_listing_folder(name));
create policy "listing-photos: owner deletes (owner layout)"
  on storage.objects for delete to authenticated
  using (bucket_id = 'listing-photos' and public.owns_owner_listing_folder(name));

-- ---------------------------------------------------------------------------------------------
-- Function access
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.listings_normalize() from public, anon, authenticated;
revoke execute on function public.raise_code(text, jsonb) from public, anon, authenticated;
revoke execute on function public.owner_listing_for_write(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.listing_touch(uuid, integer) from public, anon, authenticated;
revoke execute on function public.listing_lock_facts(uuid) from public, anon, authenticated;
revoke execute on function public.validate_auction_terms(uuid, date, date, integer, integer,
  timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public.start_listing_auction(uuid) from public, anon, authenticated;
revoke execute on function public.listing_delivery_windows(uuid) from public, anon, authenticated;

-- Owner RPCs: signed-in users (each checks ownership).
revoke execute on function public.listing_draft_create() from public, anon;
revoke execute on function public.listing_edit_locks(uuid) from public, anon;
revoke execute on function public.listing_save_basics(uuid, text, text, uuid, integer, timestamptz) from public, anon;
revoke execute on function public.listing_photos_commit(uuid, text[], timestamptz) from public, anon;
revoke execute on function public.listing_save_pricing(uuid, integer, integer, jsonb, timestamptz) from public, anon;
revoke execute on function public.listing_save_availability(uuid, jsonb, timestamptz) from public, anon;
revoke execute on function public.listing_save_handoff(uuid, text, text, text, boolean, integer, integer,
  numeric, smallint[], time, time, integer, boolean, integer, timestamptz) from public, anon;
revoke execute on function public.listing_save_bidding(uuid, boolean, date, date, integer, integer,
  timestamptz, timestamptz, timestamptz, timestamptz) from public, anon;
revoke execute on function public.listing_publish(uuid) from public, anon;
revoke execute on function public.listing_set_paused(uuid, boolean) from public, anon;
revoke execute on function public.listing_delete_draft(uuid) from public, anon;
revoke execute on function public.listing_archive(uuid) from public, anon;
grant execute on function public.listing_draft_create() to authenticated;
grant execute on function public.listing_edit_locks(uuid) to authenticated;
grant execute on function public.listing_save_basics(uuid, text, text, uuid, integer, timestamptz) to authenticated;
grant execute on function public.listing_photos_commit(uuid, text[], timestamptz) to authenticated;
grant execute on function public.listing_save_pricing(uuid, integer, integer, jsonb, timestamptz) to authenticated;
grant execute on function public.listing_save_availability(uuid, jsonb, timestamptz) to authenticated;
grant execute on function public.listing_save_handoff(uuid, text, text, text, boolean, integer, integer,
  numeric, smallint[], time, time, integer, boolean, integer, timestamptz) to authenticated;
grant execute on function public.listing_save_bidding(uuid, boolean, date, date, integer, integer,
  timestamptz, timestamptz, timestamptz, timestamptz) to authenticated;
grant execute on function public.listing_publish(uuid) to authenticated;
grant execute on function public.listing_set_paused(uuid, boolean) to authenticated;
grant execute on function public.listing_delete_draft(uuid) to authenticated;
grant execute on function public.listing_archive(uuid) to authenticated;

-- Service role only.
revoke execute on function public.listing_generate_delivery_slots(uuid) from public, anon, authenticated;
revoke execute on function public.approve_listing(uuid) from public, anon, authenticated;
revoke execute on function public.reject_listing(uuid, text) from public, anon, authenticated;
revoke execute on function public.owner_payouts_changed(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.payout_account_for(uuid) from public, anon, authenticated;
revoke execute on function public.record_payout_account(uuid, text) from public, anon, authenticated;
revoke execute on function public.apply_connect_account_update(text, boolean, boolean, boolean, jsonb,
  timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.listing_generate_delivery_slots(uuid) to service_role;
grant execute on function public.approve_listing(uuid) to service_role;
grant execute on function public.reject_listing(uuid, text) to service_role;
grant execute on function public.owner_payouts_changed(uuid, boolean) to service_role;
grant execute on function public.payout_account_for(uuid) to service_role;
grant execute on function public.record_payout_account(uuid, text) to service_role;
grant execute on function public.apply_connect_account_update(text, boolean, boolean, boolean, jsonb,
  timestamptz, text, text) to service_role;
