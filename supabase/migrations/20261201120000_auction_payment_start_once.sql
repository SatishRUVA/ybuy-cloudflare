-- =============================================================================================
-- Phase 5b: starting payment extends an auction offer (and its booking hold) at most once.
--
--   The first auction_start_payment sets the deadline (session end + 2 min grace, capped at
--   pickup_cutoff - margin). Any later start for the same offer, e.g. a retry after Stripe
--   failed or after a session was closed, reuses that deadline and never extends again. A new
--   session that would outlast it is rejected with hold_ending.
-- =============================================================================================

create or replace function public.auction_start_payment(target uuid, renter uuid, p_session_expires_at timestamptz)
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

  -- Retry: the deadline was set by the first start. Never extend again.
  if o.payment_started_at is not null then
    if p_session_expires_at > b.expires_at then
      raise exception 'hold_ending' using errcode = 'P0001';
    end if;
    return jsonb_build_object('expiresAt', b.expires_at, 'paymentStartedAt', o.payment_started_at);
  end if;

  new_hold := p_session_expires_at + interval '2 minutes';
  if new_hold > a.pickup_cutoff - make_interval(mins => cfg.auction_pickup_margin_minutes) then
    raise exception 'hold_ending' using errcode = 'P0001';
  end if;
  new_hold := greatest(new_hold, b.expires_at);

  update public.bookings set expires_at = new_hold where id = b.id;
  update public.auction_offers
     set expires_at = new_hold, payment_started_at = now()
   where id = o.id
  returning * into o;
  perform public.log_auction_event(a.id, 'payment_started', renter,
    jsonb_build_object('bookingId', b.id, 'sessionExpiresAt', p_session_expires_at, 'holdUntil', new_hold));
  return jsonb_build_object('expiresAt', new_hold, 'paymentStartedAt', o.payment_started_at);
end;
$$;

revoke execute on function public.auction_start_payment(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.auction_start_payment(uuid, uuid, timestamptz) to service_role;
