-- =============================================================================================
-- ZIP search: US Census ZCTA centroids (Gazetteer file) loaded by scripts/zip/load-zip-centroids.mjs.
-- No external geocoding API is called at runtime. Public read; only the service role writes.
-- =============================================================================================
create table public.zip_centroids (
  zip text primary key check (zip ~ '^[0-9]{5}$'),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180)
);
comment on table public.zip_centroids is 'ZCTA internal-point centroids from the Census Gazetteer. Loaded by script, never by migration.';

alter table public.zip_centroids enable row level security;
create policy "zip_centroids: public read" on public.zip_centroids
  for select to anon, authenticated using (true);
revoke all on public.zip_centroids from anon, authenticated;
grant select on public.zip_centroids to anon, authenticated;

-- search_listings gains `zip_code`: the search centre becomes that ZIP's centroid. An explicit
-- centre (browser location) wins over a ZIP. An unknown ZIP matches nothing.
drop function public.search_listings(
  text, double precision, double precision, double precision, date, date, integer, integer,
  text, boolean, boolean, text, integer, integer);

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
      case when a.tsq is null then 0 else ts_rank(l.search_vector, a.tsq) end as rank
    from public.listings l
    join public.listing_pricing p on p.listing_id = l.id
    join public.listing_handoff h on h.listing_id = l.id
    left join public.categories c on c.id = l.category_id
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
          and av.starts_on <= end_date and av.ends_on >= start_date))
  )
  select
    hits.id, hits.title, hits.category_slug_out, hits.category_name, hits.daily_rate_cents,
    hits.approx_area, hits.approx_lat, hits.approx_lng, hits.distance_meters,
    hits.delivery_enabled, hits.trip_fee_cents, hits.bidding_enabled, hits.photo_path,
    hits.created_at, count(*) over () as total_count
  from hits
  order by
    case when sort_by = 'price_asc' then hits.daily_rate_cents end asc,
    case when sort_by = 'price_desc' then hits.daily_rate_cents end desc,
    case when sort_by = 'newest' then hits.created_at end desc,
    case when coalesce(sort_by, 'relevance') = 'relevance' then hits.rank end desc,
    hits.distance_meters asc,
    hits.id
  limit (select size from args)
  offset (select (page - 1) * size from args)
$$;

revoke execute on function public.search_listings from public;
grant execute on function public.search_listings to anon, authenticated;
