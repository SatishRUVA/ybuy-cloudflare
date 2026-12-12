-- Internal prerequisite for extension quotes and requests. Callers must retain the transaction
-- until their reservation is recorded so other booking operations see the same listing lock.
-- Pending extension reservations must also be counted before this helper is used.
create function public.lock_rental_extension(p_booking uuid, p_new_end date)
returns public.bookings language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  l public.listings;
  cfg public.platform_config;
  available integer;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = p_booking;
  if b.id is null or b.renter_id <> me then perform public.raise_code('booking_not_found'); end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = p_booking for update;
  if b.status not in ('confirmed', 'ready', 'in_progress')
     or public.listing_today(b.listing_id) >= b.end_date then
    perform public.raise_code('not_allowed');
  end if;
  select * into l from public.listings where id = b.listing_id;
  select * into strict cfg from public.platform_config;
  if p_new_end is null or p_new_end <= b.end_date
     or greatest(p_new_end - b.start_date, 1) > cfg.max_rental_days then
    perform public.raise_code('invalid_dates');
  end if;
  if l.opens_on is not null and p_new_end > l.closes_on + 1 then
    perform public.raise_code('outside_window');
  end if;
  if exists (
    select 1 from public.listing_availability a
     where a.listing_id = b.listing_id and a.kind = 'blocked'
       and a.starts_on <= public.rental_last_day(b.start_date, p_new_end)
       and a.ends_on >= b.end_date
  ) then
    perform public.raise_code('dates_unavailable');
  end if;
  select p.quantity - coalesce(max(used.units), 0)::integer into available
    from public.listing_pricing p
    left join lateral (
      select sum(x.units) as units
        from generate_series(b.end_date,
               public.rental_last_day(b.start_date, p_new_end) + l.turnaround_days, interval '1 day') d(day)
        join (
          select ob.start_date, coalesce(ob.stock_last_day, ob.last_day) + l.turnaround_days as last_day,
                 ob.quantity as units
            from public.bookings ob
           where ob.listing_id = b.listing_id and ob.id <> b.id
             and public.booking_holds_stock(ob.status, ob.expires_at)
          union all
          select a.start_date, a.last_day + l.turnaround_days, a.quantity
            from public.auctions a
           where a.listing_id = b.listing_id
             and (a.status = 'open' or (a.status = 'offered' and exists (
               select 1 from public.auction_offers o
                 join public.bookings ob on ob.id = o.booking_id
                where o.auction_id = a.id and o.status = 'pending'
                  and not public.booking_holds_stock(ob.status, ob.expires_at))))
        ) x on x.start_date <= d.day::date and x.last_day >= d.day::date
       group by d.day
    ) used on true
   where p.listing_id = b.listing_id
   group by p.quantity;
  if available is null or available < b.quantity then perform public.raise_code('dates_unavailable'); end if;
  return b;
end $$;
revoke all on function public.lock_rental_extension(uuid, date)
  from public, anon, authenticated, service_role;
