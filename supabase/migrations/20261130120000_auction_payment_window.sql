-- =============================================================================================
-- Phase 5a follow-up: auction payment window.
--
--   * An offer (winner or next bidder) lasts auction_payment_minutes, capped so that payment
--     started at its last moment still fits a full Checkout Session before
--     pickup_cutoff - auction_pickup_margin_minutes. Too little time left: no offer (unsold).
--   * The offeree may START payment any time before the offer expires. The first Checkout
--     Session gets the normal lifetime (checkout_session_minutes, 30) from now, and
--     auction_start_payment extends the offer and its booking hold to the session end plus a
--     2-minute grace for the webhook, never past the cutoff minus the margin.
--   * An offer that expires with no session started lapses to the next bidder, as before. An
--     expired session releases the booking (payment_session_closed), which also lapses the offer.
--   * Owners see bidders only as "Bidder n" until the offer is paid. Unpaid auction bookings are
--     hidden from the owner (they would reveal the bidder's id); once paid the owner sees the
--     booking and the winner's first name and last initial, like any booking.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config (placeholders; confirm before launch)
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column auction_pickup_margin_minutes integer not null default 15
    check (auction_pickup_margin_minutes between 0 and 1440),
  add column auction_min_offer_minutes integer not null default 10
    check (auction_min_offer_minutes between 1 and 1440),
  add column auction_min_end_before_cutoff_minutes integer not null default 90
    check (auction_min_end_before_cutoff_minutes between 0 and 10080);

-- The offer window no longer has to outlast a Checkout Session: starting payment extends it.
alter table public.platform_config drop constraint platform_config_auction_payment_outlasts_checkout;
alter table public.platform_config add constraint platform_config_auction_min_offer_within_window
  check (auction_min_offer_minutes <= auction_payment_minutes);
-- Every auction leaves room for: the longest anti-sniping extension, a minimum offer, a full
-- Checkout Session (+2 skew/rounding, +2 grace) and the pickup margin.
alter table public.platform_config add constraint platform_config_auction_end_leaves_payment_time
  check (auction_min_end_before_cutoff_minutes >=
         (auction_max_extension_seconds + 59) / 60 + auction_min_offer_minutes
         + checkout_session_minutes + 4 + auction_pickup_margin_minutes);

comment on column public.platform_config.auction_pickup_margin_minutes is
  'No auction offer or payment hold runs later than pickup_cutoff minus this margin.';
comment on column public.platform_config.auction_min_offer_minutes is
  'Shortest offer worth making; with less time left before the cap the auction ends unsold.';
comment on column public.platform_config.auction_min_end_before_cutoff_minutes is
  'An auction must end at least this long before its pickup cutoff (create_auction, wizard).';

alter table public.auction_offers add column payment_started_at timestamptz;

alter table public.auction_events drop constraint auction_events_kind_check;
alter table public.auction_events add constraint auction_events_kind_check
  check (kind in ('created', 'bid_placed', 'extended', 'closed', 'offer_created', 'offer_lapsed',
                  'payment_started', 'offer_paid', 'sold', 'unsold'));

-- ---------------------------------------------------------------------------------------------
-- Owner visibility: an auction booking is revealed to the owner only once its offer is paid.
-- ---------------------------------------------------------------------------------------------
create function public.booking_visible_to_owner(p_quote jsonb, p_renter uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not coalesce(p_quote ? 'auction', false)
      or exists (select 1 from public.auction_offers o
                  where o.auction_id = (p_quote #>> '{auction,id}')::uuid
                    and o.bidder_id = p_renter and o.status = 'paid');
$$;

drop policy "bookings: renter or owner read" on public.bookings;
create policy "bookings: renter or owner read" on public.bookings
  for select to authenticated
  using (renter_id = (select auth.uid())
         or (owner_id = (select auth.uid()) and public.booking_visible_to_owner(quote, renter_id)));

-- ---------------------------------------------------------------------------------------------
-- Offers: capped so a payment started at the last moment still fits before the cap.
-- ---------------------------------------------------------------------------------------------
create or replace function public.auction_offer_next(a public.auctions, p_rank integer)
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
  -- Latest start = cap - (session + 2 skew/rounding + 2 grace).
  hold_until := least(
    now() + make_interval(mins => cfg.auction_payment_minutes),
    a.pickup_cutoff - make_interval(mins => cfg.auction_pickup_margin_minutes
                                            + cfg.checkout_session_minutes + 4));
  if cand.id is null or hold_until < now() + make_interval(mins => cfg.auction_min_offer_minutes) then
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

-- ---------------------------------------------------------------------------------------------
-- Starting payment (service role, called by startCheckout before a session is created).
-- Errors: no_offer, offer_expired, hold_ending, invalid_request.
-- ---------------------------------------------------------------------------------------------
create function public.auction_start_payment(target uuid, renter uuid, p_session_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  aid uuid;
  a public.auctions;
  o public.auction_offers;
  b public.bookings;
  new_hold timestamptz;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select x.auction_id into aid from public.auction_offers x where x.booking_id = target and x.bidder_id = renter;
  if aid is null then
    raise exception 'no_offer' using errcode = 'P0001';
  end if;
  -- Same lock order as auction_advance: auction, offer, booking.
  select * into a from public.auctions x where x.id = aid for update;
  select * into o from public.auction_offers x where x.booking_id = target and x.bidder_id = renter for update;
  select * into b from public.bookings x where x.id = target for update;
  if o.status <> 'pending' or b.status <> 'pending_payment' or b.expires_at <= now() then
    raise exception 'offer_expired' using errcode = 'P0001';
  end if;
  -- An open session already has its time; reuse it, no further extension.
  if exists (select 1 from public.checkout_sessions s where s.booking_id = b.id and s.status = 'open') then
    return jsonb_build_object('expiresAt', b.expires_at, 'paymentStartedAt', o.payment_started_at);
  end if;

  select * into cfg from public.platform_config;
  if p_session_expires_at is null
     or p_session_expires_at < now() + make_interval(mins => cfg.checkout_session_minutes)
     or p_session_expires_at > now() + make_interval(mins => cfg.checkout_session_minutes + 2) then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  new_hold := p_session_expires_at + interval '2 minutes';
  if new_hold > a.pickup_cutoff - make_interval(mins => cfg.auction_pickup_margin_minutes) then
    raise exception 'hold_ending' using errcode = 'P0001';
  end if;
  new_hold := greatest(new_hold, b.expires_at);

  update public.bookings set expires_at = new_hold where id = b.id;
  update public.auction_offers
     set expires_at = new_hold, payment_started_at = coalesce(payment_started_at, now())
   where id = o.id
  returning * into o;
  perform public.log_auction_event(a.id, 'payment_started', renter,
    jsonb_build_object('bookingId', b.id, 'sessionExpiresAt', p_session_expires_at, 'holdUntil', new_hold));
  return jsonb_build_object('expiresAt', new_hold, 'paymentStartedAt', o.payment_started_at);
end;
$$;

revoke execute on function public.auction_start_payment(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.auction_start_payment(uuid, uuid, timestamptz) to service_role;
revoke execute on function public.booking_visible_to_owner(jsonb, uuid) from public, anon;
grant execute on function public.booking_visible_to_owner(jsonb, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- checkout_context: tells startCheckout the booking belongs to an auction offer.
-- ---------------------------------------------------------------------------------------------
create or replace function public.checkout_context(target uuid, renter uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings;
  s public.checkout_sessions;
  cfg public.platform_config;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.bookings x set status = 'expired'
   where x.id = target and x.status = 'pending_payment' and x.expires_at <= now();
  select * into b from public.bookings x where x.id = target and x.renter_id = renter;
  if b.id is null then
    raise exception 'booking_not_found' using errcode = 'P0001';
  end if;
  select * into cfg from public.platform_config;
  select * into s from public.checkout_sessions x where x.booking_id = target and x.status = 'open';
  return jsonb_build_object(
    'booking', jsonb_build_object(
      'id', b.id, 'status', b.status, 'expiresAt', b.expires_at, 'listingId', b.listing_id,
      'listingTitle', (select l.title from public.listings l where l.id = b.listing_id),
      'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
      'handoff', b.handoff, 'currency', b.currency,
      'amounts', jsonb_build_object(
        'rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
        'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents,
        'installationCents', b.installation_cents, 'protectionCents', b.protection_cents,
        'taxCents', b.tax_cents, 'totalCents', b.total_cents, 'holdCents', b.hold_cents)),
    'openSession', case when s.id is null then null
                        else jsonb_build_object('id', s.id, 'url', s.url, 'expiresAt', s.expires_at) end,
    'attempt', (select count(*) from public.checkout_sessions x where x.booking_id = target),
    'customerId', (select c.stripe_customer_id from public.payment_customers c where c.user_id = renter),
    'renterEmail', (select u.email from auth.users u where u.id = renter),
    'sessionMinutes', cfg.checkout_session_minutes,
    'auctionId', (select o.auction_id from public.auction_offers o where o.booking_id = b.id));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Renter booking status: for an auction booking, the "finish payment by" time once started.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_booking_payment_status(target uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'status', case when b.status = 'pending_payment' and b.expires_at <= now() then 'expired'
                   else b.status::text end,
    'expiresAt', b.expires_at,
    'paymentStatus', coalesce(p.status, 'unpaid'),
    'sessionOpen', exists (select 1 from public.checkout_sessions cs
                            where cs.booking_id = b.id and cs.status = 'open'
                              and cs.expires_at > now()),
    'listingId', b.listing_id,
    'listingTitle', l.title,
    'startDate', b.start_date,
    'endDate', b.end_date,
    'quantity', b.quantity,
    'handoff', b.handoff,
    'totalCents', b.total_cents,
    'auction', (select jsonb_build_object(
                  'id', o.auction_id,
                  'finishPaymentBy', (select max(cs.expires_at) from public.checkout_sessions cs
                                       where cs.booking_id = b.id and cs.status = 'open'
                                         and o.payment_started_at is not null))
                  from public.auction_offers o where o.booking_id = b.id))
  from public.bookings b
  join public.listings l on l.id = b.listing_id
  left join public.booking_payments p on p.booking_id = b.id
  where b.id = target and b.renter_id = (select auth.uid());
$$;

-- ---------------------------------------------------------------------------------------------
-- create_auction: the auction must end auction_min_end_before_cutoff_minutes before pickup.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_auction(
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
     or p_ends_at <= greatest(p_starts_at, now())
     or p_pickup_cutoff < p_ends_at + make_interval(mins => cfg.auction_min_end_before_cutoff_minutes) then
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
-- Public state: offer payment times for the offeree; the winner for the owner (label until paid).
-- ---------------------------------------------------------------------------------------------
create or replace function public.auction_state_json(target uuid)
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
  current_offer public.auction_offers;
  winner jsonb;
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
  if viewer is not null and a.owner_id = viewer and a.status in ('offered', 'sold') then
    select * into current_offer from public.auction_offers o
     where o.auction_id = a.id and o.status in ('pending', 'paid')
     order by o.rank desc limit 1;
    if current_offer.id is not null then
      select jsonb_build_object(
               'label', (select v.bidder_label from public.auction_bids_public v where v.id = current_offer.bid_id),
               'offerStatus', current_offer.status,
               'firstName', case when current_offer.status = 'paid' then p.first_name end,
               'lastInitial', case when current_offer.status = 'paid' then left(p.last_name, 1) end)
        into winner
        from public.profiles p where p.id = current_offer.bidder_id;
    end if;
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
    'winner', winner,
    'viewer', case when viewer is null then null else jsonb_build_object(
      'isOwner', a.owner_id = viewer,
      'bidsPlaced', my_bids,
      'bidsRemaining', greatest(cfg.auction_max_bids_per_bidder - my_bids, 0),
      'leading', leader is not distinct from viewer and leader is not null,
      'offer', case when my_offer.id is null then null else jsonb_build_object(
        'status', my_offer.status, 'expiresAt', my_offer.expires_at,
        'bookingId', my_offer.booking_id, 'dailyRateCents', my_offer.daily_rate_cents,
        'paymentStartedAt', my_offer.payment_started_at,
        'finishPaymentBy', case when my_offer.payment_started_at is not null and my_offer.status = 'pending' then
          (select max(s.expires_at) from public.checkout_sessions s
            where s.booking_id = my_offer.booking_id and s.status = 'open') end) end) end);
end;
$$;
