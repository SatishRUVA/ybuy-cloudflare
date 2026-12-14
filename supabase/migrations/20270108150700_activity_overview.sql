-- Share the earnings page's transferred, net-of-reversals calculation with period summaries.
create function public.owner_paid_out_cents(p_from timestamptz default null, p_until timestamptz default null)
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  result bigint;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select coalesce(sum(o.amount_cents - o.reversed_cents), 0) into result
    from public.owner_transfers o
   where o.owner_id = me and o.status = 'transferred'
     and (p_from is null or o.transferred_at >= p_from)
     and (p_until is null or o.transferred_at < p_until);
  return result;
end;
$$;
revoke all on function public.owner_paid_out_cents(timestamptz, timestamptz) from public, anon, authenticated;

-- Preserve other changes to the existing summary and fail if either expected expression changed.
do $$
declare
  src text := replace(pg_get_functiondef('public.owner_earnings_summary()'::regprocedure), E'\r\n', E'\n');
  fixed text;
  old_paid text := 'coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = ''transferred''), 0)';
  old_recent text := 'coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
       where o.owner_id = me and o.status = ''transferred'' and o.transferred_at > now() - interval ''30 days''), 0)';
begin
  if strpos(src, old_paid) = 0 or strpos(src, old_recent) = 0 then
    raise exception 'owner_earnings_summary: paid-out expressions not found';
  end if;
  fixed := replace(src, old_paid, 'public.owner_paid_out_cents()');
  -- The old last-30-days comparison is exclusive at its lower bound.
  fixed := replace(fixed, old_recent, 'public.owner_paid_out_cents(now() - interval ''30 days'' + interval ''1 microsecond'')');
  execute fixed;
end;
$$;

create function public.activity_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  tz text;
  today date;
  month_start date;
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select coalesce(p.time_zone, 'UTC') into tz from public.profiles p where p.id = me;
  if tz is null then raise exception 'profile not found' using errcode = '42501'; end if;
  today := (now() at time zone tz)::date;
  month_start := date_trunc('month', today::timestamp)::date;

  with my_bookings as (
    select b.* from public.bookings b
     where b.renter_id = me
        or (b.owner_id = me and public.booking_visible_to_owner(b.quote, b.renter_id))
  ), action_rows as (
    select 'pickup'::text as kind, b.id as booking_id, null::uuid as auction_id,
           case when b.owner_id = me then 'Hand over ' else 'Pick up ' end || l.title as title,
           'Pickup today'::text as detail,
           coalesce((select min(leg.window_start) from public.booking_legs leg
                      where leg.booking_id = b.id and leg.leg = 'pickup'),
                    b.start_date::timestamp at time zone tz) as due_at
      from my_bookings b join public.listings l on l.id = b.listing_id
     where b.handoff = 'pickup' and b.status in ('confirmed', 'ready') and b.start_date = today
    union all
    select 'extension', b.id, null::uuid, 'Extension request: ' || l.title,
           'Review the requested extension', e.expires_at
      from my_bookings b join public.booking_extensions e on e.booking_id = b.id
      join public.listings l on l.id = b.listing_id
     where b.owner_id = me and e.status = 'pending' and e.approval_required
       and e.approved_at is null and e.expires_at > now()
    union all
    select 'return', b.id, null::uuid, 'Check the returned ' || l.title,
           'Confirm the condition of the item', coalesce(b.review_ends_at, b.updated_at)
      from my_bookings b join public.listings l on l.id = b.listing_id
     where b.owner_id = me and b.status = 'owner_review'
    union all
    select 'balance', (item ->> 'bookingId')::uuid, null::uuid, 'Unpaid balance',
           item ->> 'listingTitle', (item ->> 'createdAt')::timestamptz
      from jsonb_array_elements(public.my_balances() -> 'items') item
    union all
    select 'auction', null::uuid, a.id, 'You won ' || l.title,
           'Pay to confirm your booking', o.expires_at
      from public.auction_offers o join public.auctions a on a.id = o.auction_id
      join public.listings l on l.id = a.listing_id
     where o.bidder_id = me and o.status = 'pending' and o.expires_at > now()
    union all
    select 'claim', b.id, null::uuid, 'Respond to damage claim: ' || l.title,
           'Review the claim and respond', c.respond_by
      from public.damage_claims c join my_bookings b on b.id = c.booking_id
      join public.listings l on l.id = b.listing_id
     where c.renter_id = me and c.status = 'open' and c.respond_by > now()
  ), next_bookings as (
    select b.* from my_bookings b
     where b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review')
        or (b.renter_id = me and b.status = 'pending_payment' and b.expires_at > now())
     order by b.start_date, b.id limit 5
  )
  select jsonb_build_object(
    'rentingNow', (select count(*) from my_bookings b where b.renter_id = me
                   and b.status in ('in_progress', 'return_due', 'overdue')),
    'lendingNow', (select count(*) from my_bookings b where b.owner_id = me
                   and b.status in ('in_progress', 'return_due', 'overdue')),
    'paidOutThisMonthCents', public.owner_paid_out_cents(month_start::timestamp at time zone tz,
                                  (month_start + interval '1 month')::timestamp at time zone tz),
    'monthStart', month_start,
    'timeZone', tz,
    'actions', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'kind', x.kind, 'bookingId', x.booking_id, 'auctionId', x.auction_id,
        'listingId', (select a.listing_id from public.auctions a where a.id = x.auction_id),
        'title', x.title, 'detail', x.detail, 'dueAt', x.due_at)) order by x.due_at, x.kind, x.booking_id, x.auction_id)
      from (select * from action_rows order by due_at, kind, booking_id, auction_id limit 10) x), '[]'::jsonb),
    'comingUp', coalesce((select jsonb_agg(jsonb_build_object(
        'bookingId', b.id, 'role', case when b.renter_id = me then 'renter' else 'owner' end,
        'title', l.title, 'photoPath', public.dashboard_first_photo(b.listing_id),
        'status', public.dashboard_booking_status(b), 'startDate', b.start_date, 'endDate', b.end_date,
        'amountCents', case when b.renter_id = me then b.total_cents else public.booking_owner_net_cents(b) end)
        order by b.start_date, b.id) from next_bookings b join public.listings l on l.id = b.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;
revoke all on function public.activity_overview() from public, anon, authenticated;
grant execute on function public.activity_overview() to authenticated;
