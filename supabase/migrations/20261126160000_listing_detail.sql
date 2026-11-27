-- =============================================================================================
-- Listing detail (screen 03) and quotes.
-- * platform_config gains the taxable base and the longest rental a quote accepts.
-- * `listing-photos` bucket (public read of pre-sized WebP variants; owner uploads arrive in Phase 6).
-- * public_owner_profiles: the only public window onto profiles (first name, last initial, avatar,
--   city, member since) and only for owners with at least one published listing.
-- * get_listing_detail / get_quote_inputs: security invoker, so RLS still limits callers to
--   published listings. The quote *math* happens on the server in src/lib/quote/engine.ts.
-- =============================================================================================

-- What the estimated tax is charged on. Placeholder default; confirm per jurisdiction before launch.
create type public.tax_base as enum ('rental', 'rental_and_service_fee', 'rental_service_fee_and_delivery');

alter table public.platform_config
  add column tax_base public.tax_base not null default 'rental_service_fee_and_delivery',
  add column max_rental_days integer not null default 30 check (max_rental_days between 1 and 365);

-- ---------------------------------------------------------------------------------------------
-- Storage: listing photos. Objects live at `<listing id>/<photo id>/w<width>.webp`.
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', true, 1048576, array['image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------------------------
-- Public owner view. Runs with the view owner's rights (profiles RLS only allows reading your
-- own row), so the column list below IS the access control: never add contact or address fields.
-- ---------------------------------------------------------------------------------------------
create view public.public_owner_profiles
with (security_invoker = false) as
  select
    p.id,
    p.first_name,
    left(p.last_name, 1) as last_initial,
    p.avatar_path,
    p.city,
    p.created_at as member_since
  from public.profiles p
  where exists (select 1 from public.listings l where l.owner_id = p.id and l.status = 'published');

comment on view public.public_owner_profiles is
  'Public owner card data; only owners with a published listing. No contact details.';

revoke all on public.public_owner_profiles from public, anon, authenticated;
grant select on public.public_owner_profiles to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Units free for a date range. Bookings arrive in Phase 4 and will be subtracted here; until then
-- every unit the owner lists is free on any open date.
-- ---------------------------------------------------------------------------------------------
create function public.listing_units_available(target uuid, start_date date, end_date date)
returns integer
language sql
stable
set search_path = ''
as $$
  select p.quantity from public.listing_pricing p where p.listing_id = target;
$$;

-- ---------------------------------------------------------------------------------------------
-- Everything the listing page needs in one round trip. Null when the listing isn't visible.
-- ---------------------------------------------------------------------------------------------
create function public.get_listing_detail(target uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id,
    'title', l.title,
    'description', l.description,
    'biddingEnabled', l.bidding_enabled,
    'area', l.approx_area,
    'lat', l.approx_lat,
    'lng', l.approx_lng,
    'publishedAt', l.published_at,
    'updatedAt', l.updated_at,
    'category', (select jsonb_build_object('slug', c.slug, 'name', c.name)
                   from public.categories c where c.id = l.category_id),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('path', ph.storage_path, 'alt', ph.alt_text)
                                         order by ph.position)
                          from (select * from public.listing_photos x where x.listing_id = l.id
                                order by x.position limit 6) ph), '[]'::jsonb),
    'dailyRateCents', pr.daily_rate_cents,
    'totalUnits', pr.quantity,
    'discountTiers', coalesce((select jsonb_agg(jsonb_build_object('minDays', d.min_days,
                                                                    'percentOffBps', d.percent_off_bps)
                                                order by d.min_days)
                                 from public.listing_discount_tiers d where d.listing_id = l.id), '[]'::jsonb),
    'handoff', jsonb_build_object(
      'pickupArea', h.pickup_area,
      'deliveryEnabled', h.delivery_enabled,
      'tripFeeCents', h.trip_fee_cents,
      'deliveryRadiusMiles', h.delivery_radius_miles,
      'installationOffered', h.installation_offered,
      'installationFeeCents', h.installation_fee_cents),
    'blockedRanges', coalesce((select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                order by a.starts_on)
                                 from public.listing_availability a
                                where a.listing_id = l.id and a.kind = 'blocked' and a.ends_on >= current_date),
                              '[]'::jsonb),
    'owner', (select jsonb_build_object('firstName', o.first_name, 'lastInitial', o.last_initial,
                                        'avatarPath', o.avatar_path, 'city', o.city,
                                        'memberSince', o.member_since)
                from public.public_owner_profiles o where o.id = l.owner_id),
    'holdAmountCents', cfg.hold_amount_cents,
    'maxRentalDays', cfg.max_rental_days,
    'similar', coalesce((select jsonb_agg(s.item order by s.published_at desc)
                           from (select l2.published_at,
                                        jsonb_build_object(
                                          'id', l2.id, 'title', l2.title, 'area', l2.approx_area,
                                          'dailyRateCents', p2.daily_rate_cents,
                                          'photoPath', (select ph2.storage_path from public.listing_photos ph2
                                                         where ph2.listing_id = l2.id order by ph2.position limit 1)) as item
                                   from public.listings l2
                                   join public.listing_pricing p2 on p2.listing_id = l2.id
                                  where l2.status = 'published' and l2.id <> l.id
                                    and l2.category_id is not distinct from l.category_id
                                  order by l2.published_at desc nulls last
                                  limit 4) s), '[]'::jsonb)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;

-- ---------------------------------------------------------------------------------------------
-- Facts a quote is computed from: rates, tiers, delivery fee, config, conflicts and free units.
-- ---------------------------------------------------------------------------------------------
create function public.get_quote_inputs(target uuid, start_date date, end_date date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'listingId', l.id,
    'dailyRateCents', pr.daily_rate_cents,
    'totalUnits', pr.quantity,
    'unitsAvailable', public.listing_units_available(l.id, start_date, end_date),
    'discountTiers', coalesce((select jsonb_agg(jsonb_build_object('minDays', d.min_days,
                                                                    'percentOffBps', d.percent_off_bps)
                                                order by d.min_days)
                                 from public.listing_discount_tiers d where d.listing_id = l.id), '[]'::jsonb),
    'deliveryEnabled', h.delivery_enabled,
    'tripFeeCents', h.trip_fee_cents,
    'blockedRanges', coalesce((select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                order by a.starts_on)
                                 from public.listing_availability a
                                where a.listing_id = l.id and a.kind = 'blocked'
                                  and a.starts_on <= end_date and a.ends_on >= start_date), '[]'::jsonb),
    'config', jsonb_build_object(
      'serviceFeeBps', cfg.service_fee_bps,
      'taxRateBps', cfg.tax_rate_bps,
      'taxBase', cfg.tax_base,
      'holdAmountCents', cfg.hold_amount_cents,
      'maxRentalDays', cfg.max_rental_days)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;

revoke execute on function public.listing_units_available(uuid, date, date) from public;
revoke execute on function public.get_listing_detail(uuid) from public;
revoke execute on function public.get_quote_inputs(uuid, date, date) from public;
grant execute on function public.listing_units_available(uuid, date, date) to anon, authenticated;
grant execute on function public.get_listing_detail(uuid) to anon, authenticated;
grant execute on function public.get_quote_inputs(uuid, date, date) to anon, authenticated;
