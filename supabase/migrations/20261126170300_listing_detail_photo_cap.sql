-- =============================================================================================
-- The listing gallery shows at most platform_config.max_listing_photos (4) photos. The cap is read
-- from config instead of a fixed number, so the gallery always matches the upload limit.
-- =============================================================================================
create or replace function public.get_listing_detail(target uuid)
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
                                order by x.position limit cfg.max_listing_photos) ph), '[]'::jsonb),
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

