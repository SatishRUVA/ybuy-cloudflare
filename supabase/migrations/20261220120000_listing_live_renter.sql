-- =============================================================================================
-- Phase 12c: renter and owner screens for listing rules v2.
--  * auction_state_json reports the per-auction floor / cap (Book now) and the $1 bid step.
--  * get_listing_detail also serves closed listings (shown as unavailable) and returns the window.
--    It becomes SECURITY DEFINER so closed rows need no wider RLS on listings and its child tables;
--    paused, draft, pending_review and archived listings stay hidden.
--  * dashboard_owner_summary counts closed listings.
--  * get_app_config.listing.bidding also returns the winner payment window.
-- =============================================================================================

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
    'minNextBidCents', case when phase not in ('scheduled', 'live') then null
      when a.cap_cents is not null then
        least(coalesce(highest + cfg.bid_increment_cents, a.starting_price_cents), a.cap_cents)
      else
      greatest(coalesce(highest + cfg.auction_min_increment_cents, a.starting_price_cents),
               case when cfg.auction_floor_enabled then public.apply_bps(rate, cfg.auction_floor_bps)::integer
                    else 1 end) end,
    'maxBidCents', case when a.cap_cents is not null then a.cap_cents
                        when cfg.auction_cap_enabled then public.apply_bps(rate, cfg.auction_cap_bps)::integer end,
    'floorCents', a.floor_cents, 'capCents', a.cap_cents,
    'bidCount', (select count(*) from public.bids b where b.auction_id = a.id and b.eligible),
    'rules', jsonb_build_object(
      'maxBidsPerBidder', cfg.auction_max_bids_per_bidder,
      'minIncrementCents', case when a.cap_cents is not null then cfg.bid_increment_cents
                                 else cfg.auction_min_increment_cents end,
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


-- get_listing_detail: closed listings, window, notice.
do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.get_listing_detail(uuid)'::regprocedure);
  fixed := replace(src, '''id'', l.id,',
    '''id'', l.id, ''status'', l.status, ''opensOn'', l.opens_on, ''closesOn'', l.closes_on, ''noticeDays'', l.notice_days,');
  fixed := replace(fixed, 'where l.id = target and l.status = ''published''',
    'where l.id = target and l.status in (''published'', ''closed'')');
  if position('''opensOn''' in fixed) = 0 or position('''closed''' in fixed) = 0 then
    raise exception 'get_listing_detail: patch not applied';
  end if;
  execute fixed;
end $$;
alter function public.get_listing_detail(uuid) security definer;

-- dashboard_owner_summary: closed count.
do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.dashboard_owner_summary()'::regprocedure);
  fixed := replace(src,
    '''archived'', (select count(*) from public.listings l where l.owner_id = me and l.status = ''archived'')',
    '''archived'', (select count(*) from public.listings l where l.owner_id = me and l.status = ''archived''), '
    || '''closed'', (select count(*) from public.listings l where l.owner_id = me and l.status = ''closed'')');
  if position('''closed''' in fixed) = 0 then
    raise exception 'dashboard_owner_summary: patch not applied';
  end if;
  execute fixed;
end $$;

-- get_app_config: winner payment window for the bidding screen.
do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.get_app_config()'::regprocedure);
  fixed := replace(src, '''antiSnipeMaxSeconds'', c.auction_max_extension_seconds)',
    '''antiSnipeMaxSeconds'', c.auction_max_extension_seconds, ''paymentMinutes'', c.auction_payment_minutes)');
  if position('paymentMinutes' in fixed) = 0 then
    raise exception 'get_app_config: patch not applied';
  end if;
  execute fixed;
end $$;
