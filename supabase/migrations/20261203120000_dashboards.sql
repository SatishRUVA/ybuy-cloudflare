-- =============================================================================================
-- Phase 7: renter (/activity) and owner (/owner) dashboards.
--
-- Read-only server functions. Every one is SECURITY DEFINER (it joins profiles, photos and the
-- private address, which clients cannot read) and filters on auth.uid() itself, so a caller only
-- ever gets their own rows. Anonymous callers are refused. Nothing here writes.
--
-- Dates use the database day (current_date, UTC). "Active" = out today (start_date..last_day).
-- The exact pickup address is returned only for a confirmed booking whose payment is paid.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (no client access)
-- ---------------------------------------------------------------------------------------------
-- A pending booking whose hold has run out reads as expired, even before the sweep job flips it.
create function public.dashboard_booking_status(b public.bookings)
returns text
language sql
stable
set search_path = ''
as $$
  select case when b.status = 'pending_payment' and b.expires_at <= now() then 'expired'
              else b.status::text end;
$$;

-- renter tab: upcoming | active | past (null = not shown, e.g. drafts)
create function public.dashboard_booking_tab(b public.bookings)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when b.status = 'draft' then null
    when b.status = 'pending_payment' and b.expires_at > now() then 'upcoming'
    when b.status = 'confirmed' and current_date < b.start_date then 'upcoming'
    when b.status = 'confirmed' and current_date <= b.last_day then 'active'
    else 'past' end;
$$;

create function public.dashboard_person_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(btrim(pr.first_name), ''), 'Member')
         || case when nullif(btrim(pr.last_name), '') is null then ''
                 else ' ' || upper(left(btrim(pr.last_name), 1)) || '.' end
    from public.profiles pr where pr.id = p_user;
$$;

create function public.dashboard_booking_windows(p_booking uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'leg', r.leg, 'date', s.slot_date,
           'start', to_char(s.window_start, 'HH24:MI'), 'end', to_char(s.window_end, 'HH24:MI'))
         order by s.slot_date, s.window_start), '[]'::jsonb)
    from public.delivery_slot_reservations r
    join public.delivery_slots s on s.id = r.slot_id
   where r.booking_id = p_booking;
$$;

create function public.dashboard_first_photo(p_listing uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.storage_path from public.listing_photos p
   where p.listing_id = p_listing order by p.position limit 1;
$$;

-- Next step for the renter, as a code the UI maps to words.
create function public.dashboard_next_action(b public.bookings)
returns text
language sql
stable
set search_path = ''
as $$
  select case public.dashboard_booking_tab(b)
    when 'upcoming' then case when b.status = 'pending_payment' then 'continue_payment'
                              else 'prepare_handoff' end
    when 'active' then 'return_item'
    else 'none' end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Renter
-- ---------------------------------------------------------------------------------------------
create function public.dashboard_renter_bookings(p_tab text, p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_tab is null or p_tab not in ('upcoming', 'active', 'past') then
    raise exception 'invalid_tab' using errcode = 'P0001';
  end if;
  with mine as (
    select b.* from public.bookings b
     where b.renter_id = me and public.dashboard_booking_tab(b) = p_tab
  ), page as (
    select * from mine
     order by case when p_tab = 'past' then null else start_date end asc nulls last,
              start_date desc, created_at desc
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'listingId', b.listing_id, 'listingTitle', l.title,
        'photoPath', public.dashboard_first_photo(b.listing_id),
        'status', public.dashboard_booking_status(b),
        'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
        'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id),
        'totalCents', b.total_cents, 'expiresAt', b.expires_at,
        'paymentStatus', coalesce(p.status, 'unpaid'),
        'isAuction', b.quote ? 'auction',
        'nextAction', public.dashboard_next_action(b))
        order by case when p_tab = 'past' then null else b.start_date end asc nulls last,
                 b.start_date desc, b.created_at desc)
        from page b
        join public.listings l on l.id = b.listing_id
        left join public.booking_payments p on p.booking_id = b.id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create function public.dashboard_renter_bids(p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (
    select a.id, a.listing_id, a.status, a.ends_at, a.starts_at,
           (select max(b.amount_cents) from public.bids b
             where b.auction_id = a.id and b.bidder_id = me and b.eligible) as my_best,
           (select b.bidder_id from public.bids b where b.auction_id = a.id and b.eligible
             order by b.amount_cents desc, b.placed_at, b.seq limit 1) as top_bidder,
           (select max(b.amount_cents) from public.bids b where b.auction_id = a.id and b.eligible) as highest,
           (select o.status from public.auction_offers o
             where o.auction_id = a.id and o.bidder_id = me) as offer_status,
           (select o.expires_at from public.auction_offers o
             where o.auction_id = a.id and o.bidder_id = me and o.status = 'pending') as offer_expires
      from public.auctions a
     where exists (select 1 from public.bids b where b.auction_id = a.id and b.bidder_id = me)
  ), shaped as (
    select m.*,
           case
             when m.offer_status in ('paid', 'pending') then 'won'
             when m.status = 'open' and m.top_bidder = me then 'leading'
             when m.status in ('open', 'offered') then 'outbid'
             else 'lost' end as bid_state
      from mine m
  ), page as (
    select * from shaped
     order by (status in ('open', 'offered')) desc,
              case when status in ('open', 'offered') then ends_at end asc,
              ends_at desc
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'auctionId', s.id, 'listingId', s.listing_id, 'listingTitle', l.title,
        'photoPath', public.dashboard_first_photo(s.listing_id),
        'state', s.bid_state, 'paymentDue', s.offer_status = 'pending',
        'offerExpiresAt', s.offer_expires,
        'myBestCents', s.my_best, 'highestCents', s.highest, 'endsAt', s.ends_at)
        order by (s.status in ('open', 'offered')) desc,
                 case when s.status in ('open', 'offered') then s.ends_at end asc, s.ends_at desc)
        from page s join public.listings l on l.id = s.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create function public.dashboard_renter_saved(p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (
    select s.listing_id, s.created_at from public.saved_listings s
      join public.listings l on l.id = s.listing_id and l.status = 'published'
     where s.user_id = me
  ), page as (select * from mine order by created_at desc limit lim offset off)
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'listingId', l.id, 'title', l.title, 'area', l.approx_area,
        'photoPath', public.dashboard_first_photo(l.id),
        'dailyRateCents', pr.daily_rate_cents, 'savedAt', pg.created_at)
        order by pg.created_at desc)
        from page pg
        join public.listings l on l.id = pg.listing_id
        left join public.listing_pricing pr on pr.listing_id = l.id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create function public.dashboard_renter_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'upcoming', (select count(*) from public.bookings b
                  where b.renter_id = me and public.dashboard_booking_tab(b) = 'upcoming'),
    'active', (select count(*) from public.bookings b
                where b.renter_id = me and public.dashboard_booking_tab(b) = 'active'),
    'past', (select count(*) from public.bookings b
              where b.renter_id = me and public.dashboard_booking_tab(b) = 'past'),
    'saved', (select count(*) from public.saved_listings s
                join public.listings l on l.id = s.listing_id and l.status = 'published'
               where s.user_id = me),
    'bids', (select count(distinct b.auction_id) from public.bids b where b.bidder_id = me));
end;
$$;

-- Booking detail for the renter. The exact pickup address is returned only once the booking is
-- confirmed and its payment is paid; before that only the public approximate area.
create function public.get_renter_booking_detail(target uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  l public.listings;
  pay public.booking_payments;
  ex public.booking_extras;
  h public.listing_handoff;
  addr public.listing_private_address;
  paid boolean;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select * into b from public.bookings x where x.id = target and x.renter_id = me and x.status <> 'draft';
  if b.id is null then return null; end if;
  select * into l from public.listings x where x.id = b.listing_id;
  select * into pay from public.booking_payments x where x.booking_id = b.id;
  select * into ex from public.booking_extras x where x.booking_id = b.id;
  select * into h from public.listing_handoff x where x.listing_id = b.listing_id;
  paid := b.status = 'confirmed' and pay.status = 'paid';
  if paid and b.handoff = 'pickup' then
    select * into addr from public.listing_private_address x where x.listing_id = b.listing_id;
  end if;
  return jsonb_build_object(
    'id', b.id, 'listingId', b.listing_id, 'listingTitle', l.title,
    'photoPath', public.dashboard_first_photo(b.listing_id),
    'ownerName', public.dashboard_person_name(b.owner_id),
    'status', public.dashboard_booking_status(b),
    'paymentStatus', coalesce(pay.status, 'unpaid'),
    'expiresAt', b.expires_at, 'confirmedAt', b.confirmed_at,
    'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
    'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id),
    'isAuction', b.quote ? 'auction',
    'nextAction', public.dashboard_next_action(b),
    'breakdown', jsonb_build_object(
      'rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
      'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents,
      'installationCents', b.installation_cents, 'protectionCents', b.protection_cents,
      'taxCents', b.tax_cents, 'totalCents', b.total_cents),
    'holdCents', b.hold_cents,
    'extras', jsonb_build_object(
      'protection', coalesce(ex.protection, false), 'installation', coalesce(ex.installation, false),
      'deliveryType', ex.delivery_type),
    'pickup', case when b.handoff = 'pickup' then jsonb_build_object(
      'area', h.pickup_area,
      'addressVisible', paid,
      'address', case when paid and addr.listing_id is not null then jsonb_build_object(
        'street', addr.street_address, 'unit', addr.unit, 'city', addr.city,
        'region', addr.region, 'postalCode', addr.postal_code) end) end,
    'deliveryAddress', case when ex.delivery_street is not null then jsonb_build_object(
      'street', ex.delivery_street, 'unit', ex.delivery_unit, 'postalCode', ex.delivery_postal_code) end);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner
-- ---------------------------------------------------------------------------------------------
create function public.dashboard_owner_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'upcomingBookings', (select count(*) from public.bookings b
       where b.owner_id = me and b.status = 'confirmed' and b.last_day >= current_date
         and public.booking_visible_to_owner(b.quote, b.renter_id)),
    'listingsByStatus', jsonb_build_object(
      'draft', (select count(*) from public.listings l where l.owner_id = me and l.status = 'draft'),
      'pending_review', (select count(*) from public.listings l where l.owner_id = me and l.status = 'pending_review'),
      'published', (select count(*) from public.listings l where l.owner_id = me and l.status = 'published'),
      'paused', (select count(*) from public.listings l where l.owner_id = me and l.status = 'paused'),
      'archived', (select count(*) from public.listings l where l.owner_id = me and l.status = 'archived')),
    'auctionsRunning', (select count(*) from public.auctions a
       where a.owner_id = me and a.status = 'open' and a.starts_at <= now() and a.ends_at > now()),
    'pendingEarningsCents', coalesce((select sum(p.owner_share_cents) from public.booking_payments p
       join public.bookings b on b.id = p.booking_id
      where b.owner_id = me and p.status = 'paid' and p.transfer_status <> 'transferred'), 0));
end;
$$;

create function public.dashboard_owner_listings(p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (select l.* from public.listings l where l.owner_id = me),
  page as (
    select * from mine order by (status = 'archived'), updated_at desc, id limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'title', l.title, 'status', l.status,
        'photoPath', public.dashboard_first_photo(l.id),
        'pausedReason', l.paused_reason, 'reviewNote', l.review_note,
        'biddingEnabled', l.bidding_enabled, 'updatedAt', l.updated_at)
        order by (l.status = 'archived'), l.updated_at desc, l.id)
        from page l), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- Bookings on the caller's listings. The renter is "First L."; unpaid auction bookings stay hidden
-- (booking_visible_to_owner), as in the bookings policy.
create function public.dashboard_owner_bookings(p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (
    select b.* from public.bookings b
     where b.owner_id = me and public.booking_visible_to_owner(b.quote, b.renter_id)
       and public.dashboard_booking_status(b) in ('pending_payment', 'confirmed', 'cancelled')
  ), page as (
    select * from mine
     order by (last_day < current_date),
              case when last_day >= current_date then start_date end asc,
              start_date desc, id
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'listingId', b.listing_id, 'listingTitle', l.title,
        'renterName', public.dashboard_person_name(b.renter_id),
        'status', public.dashboard_booking_status(b),
        'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
        'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id))
        order by (b.last_day < current_date),
                 case when b.last_day >= current_date then b.start_date end asc,
                 b.start_date desc, b.id)
        from page b join public.listings l on l.id = b.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create function public.dashboard_owner_auctions(p_limit integer default 10, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (select a.* from public.auctions a where a.owner_id = me),
  page as (
    select * from mine
     order by (status in ('open', 'offered')) desc,
              case when status in ('open', 'offered') then ends_at end asc, ends_at desc, id
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'auctionId', a.id, 'listingId', a.listing_id, 'listingTitle', l.title,
        'phase', case when a.status <> 'open' then a.status::text
                      when now() < a.starts_at then 'scheduled'
                      when now() < a.ends_at then 'live' else 'ended' end,
        'startingPriceCents', a.starting_price_cents,
        'currentBidCents', (select max(x.amount_cents) from public.bids x
                             where x.auction_id = a.id and x.eligible),
        'bidCount', (select count(*) from public.bids x where x.auction_id = a.id and x.eligible),
        'startsAt', a.starts_at, 'endsAt', a.ends_at)
        order by (a.status in ('open', 'offered')) desc,
                 case when a.status in ('open', 'offered') then a.ends_at end asc, a.ends_at desc, a.id)
        from page a join public.listings l on l.id = a.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Renting / Owning switch badges
-- ---------------------------------------------------------------------------------------------
create function public.dashboard_badges()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'renting', (select count(*) from public.bookings b
                 where b.renter_id = me and b.status = 'confirmed' and current_date < b.start_date),
    'owning', (select count(*) from public.bookings b
                where b.owner_id = me and b.status = 'confirmed'
                  and b.start_date between current_date and current_date + 7
                  and public.booking_visible_to_owner(b.quote, b.renter_id)));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Function access
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.dashboard_booking_status(public.bookings) from public, anon, authenticated;
revoke execute on function public.dashboard_booking_tab(public.bookings) from public, anon, authenticated;
revoke execute on function public.dashboard_next_action(public.bookings) from public, anon, authenticated;
revoke execute on function public.dashboard_person_name(uuid) from public, anon, authenticated;
revoke execute on function public.dashboard_booking_windows(uuid) from public, anon, authenticated;
revoke execute on function public.dashboard_first_photo(uuid) from public, anon, authenticated;

revoke execute on function public.dashboard_renter_bookings(text, integer, integer) from public, anon;
revoke execute on function public.dashboard_renter_bids(integer, integer) from public, anon;
revoke execute on function public.dashboard_renter_saved(integer, integer) from public, anon;
revoke execute on function public.dashboard_renter_counts() from public, anon;
revoke execute on function public.get_renter_booking_detail(uuid) from public, anon;
revoke execute on function public.dashboard_owner_summary() from public, anon;
revoke execute on function public.dashboard_owner_listings(integer, integer) from public, anon;
revoke execute on function public.dashboard_owner_bookings(integer, integer) from public, anon;
revoke execute on function public.dashboard_owner_auctions(integer, integer) from public, anon;
revoke execute on function public.dashboard_badges() from public, anon;

grant execute on function public.dashboard_renter_bookings(text, integer, integer) to authenticated;
grant execute on function public.dashboard_renter_bids(integer, integer) to authenticated;
grant execute on function public.dashboard_renter_saved(integer, integer) to authenticated;
grant execute on function public.dashboard_renter_counts() to authenticated;
grant execute on function public.get_renter_booking_detail(uuid) to authenticated;
grant execute on function public.dashboard_owner_summary() to authenticated;
grant execute on function public.dashboard_owner_listings(integer, integer) to authenticated;
grant execute on function public.dashboard_owner_bookings(integer, integer) to authenticated;
grant execute on function public.dashboard_owner_auctions(integer, integer) to authenticated;
grant execute on function public.dashboard_badges() to authenticated;
