-- Phase 12d: renters can see photos of closed listings; search cards show "Available from".
-- Closed listings stay reachable by link (get_listing_detail), so their photos must load too.

-- Anonymous visitors can't read closed listings through RLS (listings are public only while
-- published), so the policies ask a security-definer check instead of reading `listings` directly.
create function public.listing_photos_are_public(p_listing text, p_owner text default null)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.listings l
     where l.id::text = p_listing
       and l.status in ('published', 'closed')
       and (p_owner is null or l.owner_id::text = p_owner));
$$;
revoke execute on function public.listing_photos_are_public(text, text) from public;
grant execute on function public.listing_photos_are_public(text, text) to anon, authenticated;

drop policy "listing-photos: read published" on storage.objects;
create policy "listing-photos: read published"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'listing-photos'
    and public.listing_photos_are_public((storage.foldername(name))[1]));

drop policy "listing-photos: read published (owner layout)" on storage.objects;
create policy "listing-photos: read published (owner layout)"
  on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'listing-photos'
    and public.listing_photos_are_public((storage.foldername(name))[2], (storage.foldername(name))[1]));

-- search_listings gains `available_from`: the opening date when the listing opens later.
drop function public.search_listings(
  text, double precision, double precision, double precision, date, date, integer, integer,
  text, boolean, boolean, text, integer, integer, text);

create function public.search_listings(
  q text default null,
  center_lat double precision default null,
  center_lng double precision default null,
  radius_miles double precision default null,
  start_date date default null,
  end_date date default null,
  min_price_cents integer default null,
  max_price_cents integer default null,
  category_slug text default null,
  delivery_only boolean default false,
  bidding_only boolean default false,
  sort_by text default 'relevance',
  page_size integer default null,
  page_number integer default 1,
  zip_code text default null
)
returns table (
  id uuid,
  title text,
  category_slug_out text,
  category_name text,
  daily_rate_cents integer,
  approx_area text,
  approx_lat double precision,
  approx_lng double precision,
  distance_meters double precision,
  delivery_enabled boolean,
  trip_fee_cents integer,
  bidding_enabled boolean,
  photo_path text,
  created_at timestamptz,
  rating_avg numeric,
  rating_count integer,
  available_from date,
  total_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with cfg as (select * from public.platform_config),
  zc as (select z.lat, z.lng from public.zip_centroids z where z.zip = search_listings.zip_code),
  args as (
    select
      case when center_lat is not null and center_lng is not null then center_lat
           else coalesce((select zc.lat from zc), cfg.search_default_lat) end as lat,
      case when center_lat is not null and center_lng is not null then center_lng
           else coalesce((select zc.lng from zc), cfg.search_default_lng) end as lng,
      (zip_code is not null and center_lat is null and not exists (select 1 from zc)) as unknown_zip,
      least(greatest(coalesce(radius_miles, cfg.search_default_radius_miles), 0.1),
            cfg.search_max_radius_miles) * 1609.344 as radius_m,
      least(greatest(coalesce(page_size, cfg.search_page_size), 1), cfg.search_max_page_size) as size,
      greatest(coalesce(page_number, 1), 1) as page,
      case when nullif(btrim(q), '') is null then null
           else websearch_to_tsquery('english', btrim(q)) end as tsq
    from cfg
  ),
  center as (
    select extensions.st_setsrid(extensions.st_makepoint(a.lng, a.lat), 4326)::extensions.geography as pt
    from args a
  ),
  hits as (
    select
      l.id, l.title, c.slug as category_slug_out, c.name as category_name,
      p.daily_rate_cents, l.approx_area,
      l.approx_lat::double precision as approx_lat, l.approx_lng::double precision as approx_lng,
      extensions.st_distance(l.approx_geog, ctr.pt) as distance_meters,
      h.delivery_enabled, h.trip_fee_cents, l.bidding_enabled,
      (select ph.storage_path from public.listing_photos ph
        where ph.listing_id = l.id order by ph.position limit 1) as photo_path,
      l.created_at,
      case when l.opens_on > current_date then l.opens_on end as available_from,
      rs.avg_rating as rating_avg, coalesce(rs.review_count, 0) as rating_count,
      public.listing_popularity(l.id) as popularity,
      case when a.tsq is null then 0 else ts_rank(l.search_vector, a.tsq) end as rank
    from public.listings l
    join public.listing_pricing p on p.listing_id = l.id
    join public.listing_handoff h on h.listing_id = l.id
    left join public.categories c on c.id = l.category_id
    left join public.rating_stats rs on rs.subject_kind = 'listing' and rs.subject_id = l.id
    cross join args a
    cross join center ctr
    where l.status = 'published'
      and not a.unknown_zip
      and extensions.st_dwithin(l.approx_geog, ctr.pt, a.radius_m)
      and (a.tsq is null or l.search_vector @@ a.tsq)
      and (min_price_cents is null or p.daily_rate_cents >= min_price_cents)
      and (max_price_cents is null or p.daily_rate_cents <= max_price_cents)
      and (search_listings.category_slug is null or c.slug = search_listings.category_slug)
      and (not coalesce(delivery_only, false) or h.delivery_enabled)
      and (not coalesce(bidding_only, false) or l.bidding_enabled)
      and (start_date is null or end_date is null or not exists (
        select 1 from public.listing_availability av
        where av.listing_id = l.id and av.kind = 'blocked'
          and av.starts_on <= public.rental_last_day(start_date, end_date)
          and av.ends_on >= start_date))
  )
  select
    hits.id, hits.title, hits.category_slug_out, hits.category_name, hits.daily_rate_cents,
    hits.approx_area, hits.approx_lat, hits.approx_lng, hits.distance_meters,
    hits.delivery_enabled, hits.trip_fee_cents, hits.bidding_enabled, hits.photo_path,
    hits.created_at, hits.rating_avg, hits.rating_count::integer, hits.available_from, count(*) over () as total_count
  from hits
  order by
    case when sort_by = 'price_asc' then hits.daily_rate_cents end asc,
    case when sort_by = 'price_desc' then hits.daily_rate_cents end desc,
    case when sort_by = 'newest' then hits.created_at end desc,
    case when sort_by = 'popular' then hits.popularity end desc,
    case when coalesce(sort_by, 'relevance') = 'relevance' then hits.rank end desc,
    hits.distance_meters asc,
    hits.id
  limit (select size from args)
  offset (select (page - 1) * size from args)
$$;

revoke execute on function public.search_listings from public;
grant execute on function public.search_listings to anon, authenticated;
