-- Listings published before listing rules v2 have no window. Give each live or paused one the
-- longest window starting today, so renters can keep booking them (12a left them open-ended).
-- The window triggers only check config limits, which these values satisfy.
update public.listings l
   set opens_on = current_date,
       closes_on = current_date + c.listing_max_open_days - 1
  from public.platform_config c
 where l.status in ('published', 'paused')
   and l.opens_on is null;
