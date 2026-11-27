-- =============================================================================================
-- Phase 5a: auctions, bids, offers and the auction audit log.
--
-- An auction sells one owner-set rental (dates + quantity) of a listing with bidding on. Bids are
-- a daily rate in cents. Every rule is checked here with database time (now()):
--   * place_bid locks the auction row, checks the bidder (signed in, onboarded, not the owner),
--     the window (starts_at <= now() < ends_at), the per-bidder limit, floor/cap (config flags),
--     the minimum increment, and applies the anti-sniping extension in the same transaction.
--   * Bids after ends_at are rejected whether or not the close job has run.
--   * Closing (pg_cron every minute + lazy close on read) picks the highest eligible bid (tie:
--     earlier bid) and offers that bidder a pending_payment booking held for
--     auction_payment_minutes (capped at the pickup cutoff). An unpaid offer lapses and, if
--     auction_offer_next_bidder is on, moves to the next bidder until the cutoff; otherwise the
--     auction ends unsold. A bid never charges anything; the booking is confirmed only by the
--     Phase 4 payment flow (a trigger then marks the auction sold).
--
-- Stock: from creation until it is sold or unsold the auction reserves its units on its dates
-- (listing_units_available counts it). While an offer's booking holds, the booking counts instead.
--
-- Clients read auctions, public bid amounts (anonymised as "Bidder n") and their own bids and
-- offers. Nobody writes auctions, bids, offers or events directly; only the functions below do.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config (placeholders; confirm before launch)
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column auction_max_bids_per_bidder integer not null default 3
    check (auction_max_bids_per_bidder between 1 and 100),
  add column auction_min_increment_cents integer not null default 100
    check (auction_min_increment_cents >= 0),
  add column auction_floor_enabled boolean not null default false,
  add column auction_floor_bps integer not null default 3000 check (auction_floor_bps between 0 and 10000),
  add column auction_cap_enabled boolean not null default false,
  add column auction_cap_bps integer not null default 13000 check (auction_cap_bps between 10000 and 100000),
  add column auction_extension_window_seconds integer not null default 120
    check (auction_extension_window_seconds between 0 and 3600),
  add column auction_extension_seconds integer not null default 120
    check (auction_extension_seconds between 0 and 3600),
  add column auction_max_extension_seconds integer not null default 600
    check (auction_max_extension_seconds between 0 and 86400),
  add column auction_payment_minutes integer not null default 60
    check (auction_payment_minutes between 30 and 1440),
  add column auction_offer_next_bidder boolean not null default true;
-- The winner's hold must outlast a Checkout Session (Stripe minimum 30 minutes).
alter table public.platform_config add constraint platform_config_auction_payment_outlasts_checkout
  check (auction_payment_minutes >= checkout_session_minutes + 2);

comment on column public.platform_config.auction_floor_bps is
  'Lowest allowed bid, bps of the listing daily rate; applies only when auction_floor_enabled.';
comment on column public.platform_config.auction_cap_bps is
  'Highest allowed bid, bps of the listing daily rate; applies only when auction_cap_enabled.';

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
-- open: scheduled or live (by time) or ended awaiting close; offered: a payment offer is out.
create type public.auction_status as enum ('open', 'offered', 'sold', 'unsold', 'cancelled');

create table public.auctions (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete restrict,
  owner_id uuid not null references public.profiles (id) on delete restrict,
  start_date date not null,
  end_date date not null,
  last_day date generated always as (greatest(end_date - 1, start_date)) stored,
  quantity integer not null check (quantity between 1 and 999),
  starting_price_cents integer not null check (starting_price_cents > 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  original_ends_at timestamptz not null,
  pickup_cutoff timestamptz not null,
  status public.auction_status not null default 'open',
  winning_bid_id uuid,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (starts_at < original_ends_at),
  check (ends_at >= original_ends_at),
  check (ends_at <= pickup_cutoff)
);
create index auctions_listing_idx on public.auctions (listing_id, start_date, last_day)
  where status in ('open', 'offered');
create index auctions_open_ends_idx on public.auctions (ends_at) where status = 'open';

create table public.bids (
  id uuid primary key default gen_random_uuid(),
  -- Tie-breaker after placed_at (two bids can share a timestamp).
  seq bigint generated always as identity unique,
  auction_id uuid not null references public.auctions (id) on delete cascade,
  bidder_id uuid not null references public.profiles (id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  -- The server can void a bid (e.g. a suspended account); voided bids never win.
  eligible boolean not null default true,
  placed_at timestamptz not null default now()
);
create index bids_ranking_idx on public.bids (auction_id, amount_cents desc, placed_at, seq) where eligible;
create index bids_bidder_idx on public.bids (auction_id, bidder_id);

create table public.auction_offers (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions (id) on delete cascade,
  bid_id uuid not null references public.bids (id) on delete cascade,
  bidder_id uuid not null references public.profiles (id) on delete restrict,
  -- 1 = winner, 2 = first runner-up, ...
  rank integer not null check (rank >= 1),
  daily_rate_cents integer not null check (daily_rate_cents > 0),
  booking_id uuid unique references public.bookings (id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'paid', 'lapsed')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (auction_id, bidder_id),
  unique (auction_id, rank)
);
create unique index auction_offers_one_pending_idx on public.auction_offers (auction_id)
  where status = 'pending';

-- Append-only audit log (no client access; written only by the functions below).
create table public.auction_events (
  id bigint generated always as identity primary key,
  auction_id uuid not null references public.auctions (id) on delete cascade,
  kind text not null check (kind in ('created', 'bid_placed', 'extended', 'closed', 'offer_created',
                                     'offer_lapsed', 'offer_paid', 'sold', 'unsold')),
  actor_id uuid,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index auction_events_auction_idx on public.auction_events (auction_id, id);

create function public.log_auction_event(p_auction uuid, p_kind text, p_actor uuid, p_data jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.auction_events (auction_id, kind, actor_id, data)
  values (p_auction, p_kind, p_actor, coalesce(p_data, '{}'::jsonb));
$$;

create trigger auctions_touch_updated_at
  before update on public.auctions
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Availability now also counts auction reservations (see header).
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
        select b.start_date, b.last_day, b.quantity as units
          from public.bookings b
         where b.listing_id = target
           and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now()))
        union all
        select a.start_date, a.last_day, a.quantity
          from public.auctions a
         where a.listing_id = target
           and (a.status = 'open'
                -- Offer out, but its booking no longer holds (lapse not processed yet).
                or (a.status = 'offered' and exists (
                      select 1 from public.auction_offers o
                        join public.bookings ob on ob.id = o.booking_id
                       where o.auction_id = a.id and o.status = 'pending'
                         and not (ob.status = 'confirmed'
                                  or (ob.status = 'pending_payment' and ob.expires_at > now())))))
      ) x on x.start_date <= d.day::date and x.last_day >= d.day::date
      group by d.day
    ) used), 0))::integer
  from public.listing_pricing p
  where p.listing_id = target;
$$;

-- ---------------------------------------------------------------------------------------------
-- Pricing helpers
-- ---------------------------------------------------------------------------------------------
-- amount × bps / 10 000, half up (matches applyBps in src/lib/quote/engine.ts).
create function public.apply_bps(amount bigint, bps integer)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select (amount * bps + 5000) / 10000;
$$;

-- Quote snapshot for a pickup booking at the winning daily rate, no extras, no multi-day
-- discount (the bid is the rate). Same rules as the quote engine: fee on the rental, tax on the
-- base chosen by platform_config.tax_base (delivery is 0 for pickup).
create function public.auction_booking_quote(a public.auctions, p_rate integer)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  cfg public.platform_config;
  days integer := greatest(a.end_date - a.start_date, 1);
  rental bigint;
  fee bigint;
  taxable bigint;
  tax bigint;
begin
  select * into cfg from public.platform_config;
  rental := p_rate::bigint * a.quantity * days;
  fee := public.apply_bps(rental, cfg.service_fee_bps);
  taxable := rental + case when cfg.tax_base = 'rental' then 0 else fee end;
  tax := public.apply_bps(taxable, cfg.tax_rate_bps);
  return jsonb_build_object(
    'listingId', a.listing_id, 'startDate', a.start_date, 'endDate', a.end_date, 'days', days,
    'quantity', a.quantity, 'handoff', 'pickup', 'currency', 'usd',
    'auction', jsonb_build_object('id', a.id, 'dailyRateCents', p_rate),
    'lines', jsonb_build_array(
      jsonb_build_object('kind', 'rental', 'label', 'Rental (winning bid)', 'amountCents', rental,
                         'detail', 'Winning daily rate', 'isFromPrice', false),
      jsonb_build_object('kind', 'service_fee', 'label', 'Service fee', 'amountCents', fee,
                         'isFromPrice', false),
      jsonb_build_object('kind', 'tax', 'label', 'Estimated tax', 'amountCents', tax,
                         'isFromPrice', false)),
    'total', jsonb_build_object('label', 'Total', 'amountCents', rental + fee + tax),
    'hold', jsonb_build_object('label', 'Refundable hold', 'amountCents', cfg.hold_amount_cents),
    'extras', jsonb_build_object('deliveryType', null, 'installation', false, 'protection', false),
    'amounts', jsonb_build_object(
      'rentalCents', rental, 'discountCents', 0, 'serviceFeeCents', fee, 'deliveryCents', 0,
      'installationCents', 0, 'protectionCents', 0, 'taxCents', tax,
      'totalCents', rental + fee + tax, 'holdCents', cfg.hold_amount_cents));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Public state
-- ---------------------------------------------------------------------------------------------
-- Bid amounts with anonymised bidders ("Bidder n" = order of each bidder's first bid). Runs
-- with the owner's rights, so it can number bidders without exposing bidder_id.
create view public.auction_bids_public with (security_barrier) as
  with firsts as (
    select b.auction_id, b.bidder_id, min(b.seq) as first_seq
      from public.bids b group by b.auction_id, b.bidder_id
  ), numbered as (
    select f.auction_id, f.bidder_id,
           row_number() over (partition by f.auction_id order by f.first_seq) as bidder_number
      from firsts f
  )
  select b.id, b.auction_id, b.amount_cents, b.placed_at, b.eligible, b.seq,
         'Bidder ' || n.bidder_number as bidder_label,
         (b.bidder_id = (select auth.uid())) as is_mine
    from public.bids b
    join numbered n on n.auction_id = b.auction_id and n.bidder_id = b.bidder_id
    join public.auctions a on a.id = b.auction_id
    join public.listings l on l.id = a.listing_id
   where l.status = 'published' or l.owner_id = (select auth.uid());

-- Highest eligible bid (tie: earlier bid) from a bidder who has not had an offer yet.
create function public.auction_next_candidate(p_auction uuid)
returns public.bids
language sql
stable
set search_path = ''
as $$
  select b.* from public.bids b
   where b.auction_id = p_auction and b.eligible
     and not exists (select 1 from public.auction_offers o
                      where o.auction_id = p_auction and o.bidder_id = b.bidder_id)
   order by b.amount_cents desc, b.placed_at asc, b.seq asc
   limit 1;
$$;

create function public.auction_state_json(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a public.auctions;
  cfg public.platform_config;
  rate integer;
  viewer uuid := (select auth.uid());
  highest integer;
  phase text;
  my_bids integer := 0;
  my_offer public.auction_offers;
  leader uuid;
begin
  select * into a from public.auctions x where x.id = target;
  if a.id is null then return null; end if;
  select * into cfg from public.platform_config;
  select p.daily_rate_cents into rate from public.listing_pricing p where p.listing_id = a.listing_id;
  select max(b.amount_cents) into highest from public.bids b where b.auction_id = a.id and b.eligible;
  phase := case
    when a.status <> 'open' then a.status::text
    when now() < a.starts_at then 'scheduled'
    when now() < a.ends_at then 'live'
    else 'ended' end;
  if viewer is not null then
    select count(*) into my_bids from public.bids b where b.auction_id = a.id and b.bidder_id = viewer;
    select * into my_offer from public.auction_offers o
     where o.auction_id = a.id and o.bidder_id = viewer
     order by o.created_at desc limit 1;
    select b.bidder_id into leader from public.bids b where b.auction_id = a.id and b.eligible
     order by b.amount_cents desc, b.placed_at asc, b.seq asc limit 1;
  end if;

  return jsonb_build_object(
    'id', a.id, 'listingId', a.listing_id,
    'listingTitle', (select l.title from public.listings l where l.id = a.listing_id),
    'status', a.status, 'phase', phase,
    'startDate', a.start_date, 'endDate', a.end_date, 'quantity', a.quantity,
    'startingPriceCents', a.starting_price_cents,
    'startsAt', a.starts_at, 'endsAt', a.ends_at, 'originalEndsAt', a.original_ends_at,
    'latestEndsAt', least(a.original_ends_at + make_interval(secs => cfg.auction_max_extension_seconds),
                          a.pickup_cutoff),
    'pickupCutoff', a.pickup_cutoff, 'serverNow', now(),
    'highestBidCents', highest,
    'minNextBidCents', case when phase in ('scheduled', 'live') then
      greatest(coalesce(highest + cfg.auction_min_increment_cents, a.starting_price_cents),
               case when cfg.auction_floor_enabled then public.apply_bps(rate, cfg.auction_floor_bps)::integer
                    else 1 end) end,
    'maxBidCents', case when cfg.auction_cap_enabled then public.apply_bps(rate, cfg.auction_cap_bps)::integer end,
    'bidCount', (select count(*) from public.bids b where b.auction_id = a.id and b.eligible),
    'rules', jsonb_build_object(
      'maxBidsPerBidder', cfg.auction_max_bids_per_bidder,
      'minIncrementCents', cfg.auction_min_increment_cents,
      'extensionWindowSeconds', cfg.auction_extension_window_seconds,
      'extensionSeconds', cfg.auction_extension_seconds,
      'paymentMinutes', cfg.auction_payment_minutes),
    'bids', coalesce((select jsonb_agg(jsonb_build_object(
                        'id', v.id, 'label', v.bidder_label, 'amountCents', v.amount_cents,
                        'placedAt', v.placed_at, 'mine', coalesce(v.is_mine, false))
                      order by v.amount_cents desc, v.placed_at asc, v.seq asc)
                      from public.auction_bids_public v where v.auction_id = a.id and v.eligible), '[]'::jsonb),
    'viewer', case when viewer is null then null else jsonb_build_object(
      'isOwner', a.owner_id = viewer,
      'bidsPlaced', my_bids,
      'bidsRemaining', greatest(cfg.auction_max_bids_per_bidder - my_bids, 0),
      'leading', leader is not distinct from viewer and leader is not null,
      'offer', case when my_offer.id is null then null else jsonb_build_object(
        'status', my_offer.status, 'expiresAt', my_offer.expires_at,
        'bookingId', my_offer.booking_id, 'dailyRateCents', my_offer.daily_rate_cents) end) end);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner creates an auction (signed in, owns the published listing, bidding on).
-- ---------------------------------------------------------------------------------------------
create function public.create_auction(
  target uuid, p_start_date date, p_end_date date, p_quantity integer,
  p_starting_price_cents integer, p_starts_at timestamptz, p_ends_at timestamptz,
  p_pickup_cutoff timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  l public.listings;
  pr public.listing_pricing;
  cfg public.platform_config;
  new_id uuid;
begin
  select * into pr from public.listing_pricing p where p.listing_id = target for update;
  select * into l from public.listings x where x.id = target;
  if caller is null or l.id is null or l.owner_id <> caller then
    raise exception 'listing_not_found' using errcode = 'P0001';
  end if;
  if l.status <> 'published' or not l.bidding_enabled then
    raise exception 'bidding_disabled' using errcode = 'P0001';
  end if;
  select * into cfg from public.platform_config;
  if p_end_date < p_start_date or p_start_date < current_date
     or greatest(p_end_date - p_start_date, 1) > cfg.max_rental_days then
    raise exception 'invalid_dates' using errcode = 'P0001';
  end if;
  if p_starts_at is null or p_ends_at is null or p_pickup_cutoff is null
     or p_ends_at <= greatest(p_starts_at, now()) or p_pickup_cutoff < p_ends_at then
    raise exception 'invalid_times' using errcode = 'P0001';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > pr.quantity then
    raise exception 'insufficient_quantity' using errcode = 'P0001';
  end if;
  if cfg.auction_floor_enabled and p_starting_price_cents < public.apply_bps(pr.daily_rate_cents, cfg.auction_floor_bps) then
    raise exception 'below_floor' using errcode = 'P0001';
  end if;
  if cfg.auction_cap_enabled and p_starting_price_cents > public.apply_bps(pr.daily_rate_cents, cfg.auction_cap_bps) then
    raise exception 'above_cap' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.listing_availability a
              where a.listing_id = target and a.kind = 'blocked'
                and a.starts_on <= public.rental_last_day(p_start_date, p_end_date)
                and a.ends_on >= p_start_date) then
    raise exception 'dates_unavailable' using errcode = 'P0001';
  end if;
  perform public.expire_stale_bookings(target);
  if p_quantity > public.listing_units_available(target, p_start_date, p_end_date) then
    raise exception 'insufficient_quantity' using errcode = 'P0001';
  end if;

  insert into public.auctions (listing_id, owner_id, start_date, end_date, quantity,
                               starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
  values (target, caller, p_start_date, p_end_date, p_quantity, p_starting_price_cents,
          p_starts_at, p_ends_at, p_ends_at, p_pickup_cutoff)
  returning id into new_id;
  perform public.log_auction_event(new_id, 'created', caller,
    jsonb_build_object('startingPriceCents', p_starting_price_cents, 'endsAt', p_ends_at));
  return public.auction_state_json(new_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- place_bid: one transaction, auction row locked, database time. Errors are SQLSTATE P0001 with
-- a stable code: not_eligible, auction_not_found, not_started, ended, own_auction, max_bids,
-- below_floor, above_cap, too_low. Placing a bid never charges anything.
-- ---------------------------------------------------------------------------------------------
create function public.place_bid(target uuid, p_amount_cents integer)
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
  select p.daily_rate_cents into rate from public.listing_pricing p where p.listing_id = a.listing_id;
  if cfg.auction_floor_enabled and p_amount_cents < public.apply_bps(rate, cfg.auction_floor_bps) then
    raise exception 'below_floor' using errcode = 'P0001';
  end if;
  if cfg.auction_cap_enabled and p_amount_cents > public.apply_bps(rate, cfg.auction_cap_bps) then
    raise exception 'above_cap' using errcode = 'P0001';
  end if;
  select max(b.amount_cents) into highest from public.bids b where b.auction_id = a.id and b.eligible;
  min_bid := coalesce(highest + cfg.auction_min_increment_cents, a.starting_price_cents);
  if p_amount_cents < min_bid then
    raise exception 'too_low' using errcode = 'P0001',
      detail = json_build_object('minBidCents', min_bid)::text;
  end if;

  insert into public.bids (auction_id, bidder_id, amount_cents)
  values (a.id, bidder, p_amount_cents)
  returning * into new_bid;
  perform public.log_auction_event(a.id, 'bid_placed', bidder,
    jsonb_build_object('bidId', new_bid.id, 'amountCents', p_amount_cents));

  -- Anti-sniping: a bid in the final window extends the end, up to the cap and never past the
  -- pickup cutoff.
  if a.ends_at - now() <= make_interval(secs => cfg.auction_extension_window_seconds) then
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
    || jsonb_build_object('bid', jsonb_build_object('id', new_bid.id, 'amountCents', new_bid.amount_cents,
                                                     'placedAt', new_bid.placed_at));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Offers and closing (internal; callers hold the auction row lock)
-- ---------------------------------------------------------------------------------------------
-- Offers the next candidate a pending_payment booking, or ends the auction unsold when there is
-- no candidate or too little time before the pickup cutoff to pay.
create function public.auction_offer_next(a public.auctions, p_rank integer)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  cand public.bids;
  hold_until timestamptz;
  q jsonb;
  booking uuid;
begin
  select * into cfg from public.platform_config;
  cand := public.auction_next_candidate(a.id);
  hold_until := least(now() + make_interval(mins => cfg.auction_payment_minutes), a.pickup_cutoff);
  if cand.id is null or hold_until < now() + make_interval(mins => cfg.checkout_session_minutes + 2) then
    update public.auctions set status = 'unsold', closed_at = coalesce(closed_at, now()) where id = a.id;
    perform public.log_auction_event(a.id, 'unsold', null,
      jsonb_build_object('reason', case when cand.id is null then 'no_eligible_bidder' else 'pickup_cutoff' end));
    return 'unsold';
  end if;

  q := public.auction_booking_quote(a, cand.amount_cents);
  insert into public.bookings (
    renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff, status,
    rental_cents, discount_cents, service_fee_cents, delivery_cents, installation_cents,
    protection_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
  values (
    cand.bidder_id, a.listing_id, a.owner_id, a.start_date, a.end_date, a.quantity, 'pickup',
    'pending_payment',
    (q #>> '{amounts,rentalCents}')::integer, 0, (q #>> '{amounts,serviceFeeCents}')::integer, 0, 0, 0,
    (q #>> '{amounts,taxCents}')::integer, (q #>> '{amounts,totalCents}')::integer,
    (q #>> '{amounts,holdCents}')::integer, q - 'amounts', hold_until)
  returning id into booking;
  insert into public.booking_extras (booking_id) values (booking);

  insert into public.auction_offers (auction_id, bid_id, bidder_id, rank, daily_rate_cents, booking_id, expires_at)
  values (a.id, cand.id, cand.bidder_id, p_rank, cand.amount_cents, booking, hold_until);
  update public.auctions
     set status = 'offered', winning_bid_id = cand.id, closed_at = coalesce(closed_at, now())
   where id = a.id;
  perform public.log_auction_event(a.id, 'offer_created', null,
    jsonb_build_object('bidId', cand.id, 'rank', p_rank, 'bookingId', booking,
                       'dailyRateCents', cand.amount_cents, 'expiresAt', hold_until));
  return 'offered';
end;
$$;

-- Closes one auction if it is due, or advances a lapsed offer. Idempotent; safe to call often.
create function public.auction_advance(target uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.auctions;
  cfg public.platform_config;
  o public.auction_offers;
  b public.bookings;
begin
  select * into a from public.auctions x where x.id = target for update;
  if a.id is null then return 'not_found'; end if;

  if a.status = 'open' then
    if now() < a.ends_at then return 'open'; end if;
    perform public.log_auction_event(a.id, 'closed', null, jsonb_build_object('endsAt', a.ends_at));
    return public.auction_offer_next(a, 1);
  end if;

  if a.status <> 'offered' then return a.status::text; end if;
  select * into o from public.auction_offers x where x.auction_id = a.id and x.status = 'pending' for update;
  if o.id is null then return 'offered'; end if;
  select * into b from public.bookings x where x.id = o.booking_id for update;
  if b.status = 'confirmed' then
    -- Normally done by the booking trigger; kept here so a missed trigger still settles.
    update public.auction_offers set status = 'paid', resolved_at = now() where id = o.id;
    update public.auctions set status = 'sold' where id = a.id;
    return 'sold';
  end if;
  if b.status = 'pending_payment' and b.expires_at > now() then return 'offered'; end if;

  if b.status = 'pending_payment' then
    update public.bookings set status = 'expired' where id = b.id;
  end if;
  update public.auction_offers set status = 'lapsed', resolved_at = now() where id = o.id;
  perform public.log_auction_event(a.id, 'offer_lapsed', null,
    jsonb_build_object('bidId', o.bid_id, 'rank', o.rank, 'bookingStatus',
                       case when b.status = 'pending_payment' then 'expired' else b.status::text end));
  select * into cfg from public.platform_config;
  if not cfg.auction_offer_next_bidder then
    update public.auctions set status = 'unsold' where id = a.id;
    perform public.log_auction_event(a.id, 'unsold', null, jsonb_build_object('reason', 'winner_did_not_pay'));
    return 'unsold';
  end if;
  return public.auction_offer_next(a, o.rank + 1);
end;
$$;

-- Job 1 (pg_cron, every minute): close auctions past ends_at.
create function public.close_due_auctions(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  aid uuid;
  n integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for aid in select a.id from public.auctions a
             where a.status = 'open' and a.ends_at <= now()
             order by a.ends_at limit p_limit for update skip locked loop
    perform public.auction_advance(aid);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Job 2 (pg_cron, every minute): unpaid offers lapse and move to the next bidder.
create function public.process_auction_offers(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  aid uuid;
  n integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  for aid in select a.id from public.auctions a
              join public.auction_offers o on o.auction_id = a.id and o.status = 'pending'
              join public.bookings b on b.id = o.booking_id
             where a.status = 'offered'
               and not (b.status = 'pending_payment' and b.expires_at > now())
             order by o.expires_at limit p_limit for update of a skip locked loop
    perform public.auction_advance(aid);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Public read with lazy close: correctness never waits for the jobs.
create function public.get_auction_state(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.auctions;
begin
  select * into a from public.auctions x where x.id = target;
  if a.id is null or not exists (select 1 from public.listings l where l.id = a.listing_id
                                  and (l.status = 'published' or l.owner_id = (select auth.uid()))) then
    return null;
  end if;
  if (a.status = 'open' and a.ends_at <= now()) or a.status = 'offered' then
    perform public.auction_advance(target);
  end if;
  return public.auction_state_json(target);
end;
$$;

-- A paid offer booking settles the auction (fires from the Phase 4 payment flow).
create function public.bookings_settle_auction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.auction_offers;
begin
  update public.auction_offers set status = 'paid', resolved_at = now()
   where booking_id = new.id and status = 'pending'
  returning * into o;
  if o.id is not null then
    update public.auctions set status = 'sold' where id = o.auction_id and status = 'offered';
    perform public.log_auction_event(o.auction_id, 'offer_paid', new.renter_id,
      jsonb_build_object('bookingId', new.id, 'bidId', o.bid_id));
    perform public.log_auction_event(o.auction_id, 'sold', null,
      jsonb_build_object('bookingId', new.id, 'dailyRateCents', o.daily_rate_cents));
  end if;
  return null;
end;
$$;

create trigger bookings_settle_auction
  after update of status on public.bookings
  for each row when (new.status = 'confirmed' and old.status is distinct from 'confirmed')
  execute function public.bookings_settle_auction();

-- ---------------------------------------------------------------------------------------------
-- Winner's payment (service role, used by POST /api/auctions/:id/pay)
-- ---------------------------------------------------------------------------------------------
create function public.auction_offer_context(target uuid, renter uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.auctions;
  o public.auction_offers;
  b public.bookings;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public.auction_advance(target);
  select * into a from public.auctions x where x.id = target;
  if a.id is null then
    raise exception 'auction_not_found' using errcode = 'P0001';
  end if;
  select * into o from public.auction_offers x
   where x.auction_id = target and x.bidder_id = renter
   order by x.created_at desc limit 1;
  if o.id is null then
    raise exception 'no_offer' using errcode = 'P0001';
  end if;
  select * into b from public.bookings x where x.id = o.booking_id;
  return jsonb_build_object(
    'auctionId', a.id, 'listingId', a.listing_id, 'startDate', a.start_date,
    'endDate', a.end_date, 'quantity', a.quantity,
    'offer', jsonb_build_object('status', o.status, 'expiresAt', o.expires_at,
                                'dailyRateCents', o.daily_rate_cents, 'bookingId', o.booking_id),
    'bookingStatus', b.status,
    'sessionStarted', exists (select 1 from public.checkout_sessions s where s.booking_id = o.booking_id));
end;
$$;

-- Replaces the offer's pickup booking with one that has the extras the winner chose. Amounts
-- are priced by the server quote engine at the winning daily rate; create_booking re-checks
-- delivery, slots and stock. The hold keeps the offer's expiry. Allowed only before payment
-- has started (no Checkout Session yet).
create function public.auction_rebook(
  target uuid, renter uuid, amounts jsonb, quote jsonb,
  protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null,
  delivery_unit text default null, delivery_postal_code text default null,
  drop_off_slot uuid default null, return_slot uuid default null, handoff text default 'pickup')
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
  -- The rental line must be the winning rate; no multi-day discount on a bid.
  rental := o.daily_rate_cents * a.quantity * greatest(a.end_date - a.start_date, 1);
  if (amounts ->> 'rentalCents')::integer <> rental or coalesce((amounts ->> 'discountCents')::integer, 0) <> 0 then
    raise exception 'amount_mismatch' using errcode = 'P0001';
  end if;

  update public.bookings set status = 'cancelled' where id = b.id;
  -- Detach first so the auction's reservation is not counted against its own new booking.
  update public.auction_offers set booking_id = null where id = o.id;
  created := public.create_booking(
    renter => renter, target => a.listing_id, start_date => a.start_date, end_date => a.end_date,
    quantity => a.quantity, handoff => handoff, amounts => amounts,
    quote => quote || jsonb_build_object('auction', jsonb_build_object('id', a.id,
                                                                     'dailyRateCents', o.daily_rate_cents)),
    protection => protection, installation => installation, delivery_type => delivery_type,
    delivery_street => delivery_street, delivery_unit => delivery_unit,
    delivery_postal_code => delivery_postal_code, drop_off_slot => drop_off_slot,
    return_slot => return_slot);
  new_id := (created ->> 'id')::uuid;
  update public.bookings set expires_at = b.expires_at where id = new_id;
  update public.auction_offers set booking_id = new_id where id = o.id;
  return jsonb_build_object('id', new_id, 'status', 'pending_payment', 'expiresAt', b.expires_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-level security and privileges
-- ---------------------------------------------------------------------------------------------
alter table public.auctions enable row level security;
alter table public.bids enable row level security;
alter table public.auction_offers enable row level security;
alter table public.auction_events enable row level security;

revoke all on public.auctions, public.bids, public.auction_offers, public.auction_events
  from public, anon, authenticated, service_role;

create policy "auctions: public read" on public.auctions
  for select to anon, authenticated using (
    exists (select 1 from public.listings l where l.id = listing_id
              and (l.status = 'published' or l.owner_id = (select auth.uid()))));
grant select on public.auctions to anon, authenticated, service_role;

create policy "bids: bidder reads own" on public.bids
  for select to authenticated using (bidder_id = (select auth.uid()));
grant select on public.bids to authenticated, service_role;

create policy "auction_offers: bidder reads own" on public.auction_offers
  for select to authenticated using (bidder_id = (select auth.uid()));
grant select on public.auction_offers to authenticated, service_role;

grant select on public.auction_events to service_role;

revoke all on public.auction_bids_public from public, anon, authenticated, service_role;
grant select on public.auction_bids_public to anon, authenticated, service_role;

revoke execute on function public.log_auction_event(uuid, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.apply_bps(bigint, integer) from public, anon, authenticated;
revoke execute on function public.auction_booking_quote(public.auctions, integer) from public, anon, authenticated, service_role;
revoke execute on function public.auction_next_candidate(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.auction_state_json(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.auction_offer_next(public.auctions, integer) from public, anon, authenticated, service_role;
revoke execute on function public.auction_advance(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.bookings_settle_auction() from public, anon, authenticated, service_role;

revoke execute on function public.create_auction(uuid, date, date, integer, integer, timestamptz,
  timestamptz, timestamptz) from public, anon;
grant execute on function public.create_auction(uuid, date, date, integer, integer, timestamptz,
  timestamptz, timestamptz) to authenticated;
revoke execute on function public.place_bid(uuid, integer) from public;
grant execute on function public.place_bid(uuid, integer) to anon, authenticated;
revoke execute on function public.get_auction_state(uuid) from public;
grant execute on function public.get_auction_state(uuid) to anon, authenticated, service_role;
revoke execute on function public.close_due_auctions(integer) from public, anon, authenticated;
grant execute on function public.close_due_auctions(integer) to service_role;
revoke execute on function public.process_auction_offers(integer) from public, anon, authenticated;
grant execute on function public.process_auction_offers(integer) to service_role;
revoke execute on function public.auction_offer_context(uuid, uuid) from public, anon, authenticated;
grant execute on function public.auction_offer_context(uuid, uuid) to service_role;
revoke execute on function public.auction_rebook(uuid, uuid, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.auction_rebook(uuid, uuid, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, text) to service_role;
