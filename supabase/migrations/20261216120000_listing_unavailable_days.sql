-- =============================================================================================
-- Calendar availability: one function, the same rules as booking.
-- A day is unavailable for a quantity when the owner blocked it, or when fewer than `quantity`
-- units are free. Units in use come from confirmed bookings, unexpired payment holds and open
-- (or offered, still holding) auction reservations: the same sources as listing_units_available.
-- The quantity is capped at the listing's total units so an oversized request doesn't grey out
-- every day (the quote answers insufficient_quantity). The window is capped at 400 days.
-- create_booking still rechecks; this only drives the calendar.
-- =============================================================================================
create function public.listing_unavailable_days(target uuid, p_quantity integer, p_from date, p_to date)
returns date[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(d.day::date order by d.day), '{}'::date[])
  from public.listing_pricing p
  join public.listings l on l.id = p.listing_id and l.status = 'published'
  cross join generate_series(
    p_from,
    least(p_to, p_from + 400),
    interval '1 day'
  ) as d(day)
  where p.listing_id = target
    and (
      exists (
        select 1 from public.listing_availability a
         where a.listing_id = target and a.kind = 'blocked'
           and a.starts_on <= d.day::date and a.ends_on >= d.day::date
      )
      or p.quantity - coalesce((
        select sum(x.units)
        from (
          select b.start_date, b.last_day, b.quantity as units
            from public.bookings b
           where b.listing_id = target
             and (b.status = 'confirmed' or (b.status = 'pending_payment' and b.expires_at > now()))
          union all
          select a.start_date, a.last_day, a.quantity
            from public.auctions a
           where a.listing_id = target
             and (a.status = 'open'
                  or (a.status = 'offered' and exists (
                        select 1 from public.auction_offers o
                          join public.bookings ob on ob.id = o.booking_id
                         where o.auction_id = a.id and o.status = 'pending'
                           and not (ob.status = 'confirmed'
                                    or (ob.status = 'pending_payment' and ob.expires_at > now())))))
        ) x
        where x.start_date <= d.day::date and x.last_day >= d.day::date
      ), 0) < least(greatest(coalesce(p_quantity, 1), 1), p.quantity)
    );
$$;

revoke execute on function public.listing_unavailable_days(uuid, integer, date, date) from public;
grant execute on function public.listing_unavailable_days(uuid, integer, date, date)
  to anon, authenticated, service_role;
