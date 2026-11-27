-- =============================================================================================
-- Search (screen 02): full-text + PostGIS distance over published listings.
-- Runs as the caller (security invoker), so RLS still applies; it also filters on `published`
-- explicitly so a signed-in owner's drafts never appear in public search.
-- Distances use the rounded public location, never the exact address.
-- =============================================================================================

-- Search defaults and limits live in config, not in code.
alter table public.platform_config
  add column search_default_lat double precision not null default 41.2565 check (search_default_lat between -90 and 90),
  add column search_default_lng double precision not null default -95.9345 check (search_default_lng between -180 and 180),
  add column search_default_label text not null default 'Omaha, NE',
  add column search_default_radius_miles integer not null default 25 check (search_default_radius_miles > 0),
  add column search_max_radius_miles integer not null default 100 check (search_max_radius_miles > 0),
  add column search_page_size integer not null default 12 check (search_page_size between 1 and 100),
  add column search_max_page_size integer not null default 48 check (search_max_page_size between 1 and 100);

-- Full-text document: title weighs more than description.
alter table public.listings
  add column search_vector tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A')
    || setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) stored,
  add column approx_geog extensions.geography generated always as (
    case when approx_lat is not null and approx_lng is not null
      then extensions.st_setsrid(extensions.st_makepoint(approx_lng::float8, approx_lat::float8), 4326)::extensions.geography
    end
  ) stored;

create index listings_search_vector_idx on public.listings using gin (search_vector);

-- Spatial index (skipped by the PGlite harness, whose stand-in geography type has no GiST support).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'postgis') then
    create index listings_approx_geog_idx on public.listings using gist (approx_geog)
      where status = 'published';
  end if;
end $$;

create index listing_availability_range_idx on public.listing_availability (listing_id, starts_on, ends_on)
  where kind = 'blocked';

-- ---------------------------------------------------------------------------------------------
-- search_listings(): one page of results plus the total count (same value on every row).
-- sort_by: relevance (text rank, else nearest) | price_asc | price_desc | distance | newest
-- A date range excludes listings with a blocked range that overlaps it (bookings join in Phase 4).
-- ---------------------------------------------------------------------------------------------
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
  page_number integer default 1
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
  args as (
    select
      coalesce(center_lat, cfg.search_default_lat) as lat,
      coalesce(center_lng, cfg.search_default_lng) as lng,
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

-- Everything the filter UI needs, from config and live data (nothing hard-coded in components).
create function public.search_filter_options()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('slug', c.slug, 'name', c.name) order by c.sort_order, c.name), '[]'::jsonb)
      from public.categories c where c.is_active),
    'defaultCenter', jsonb_build_object('lat', cfg.search_default_lat, 'lng', cfg.search_default_lng,
                                         'label', cfg.search_default_label),
    'defaultRadiusMiles', cfg.search_default_radius_miles,
    'maxRadiusMiles', cfg.search_max_radius_miles,
    'pageSize', cfg.search_page_size,
    'maxDailyRateCents', (
      select coalesce(max(p.daily_rate_cents), 0)
      from public.listing_pricing p join public.listings l on l.id = p.listing_id
      where l.status = 'published')
  )
  from public.platform_config cfg
$$;

revoke execute on function public.search_listings from public;
revoke execute on function public.search_filter_options from public;
grant execute on function public.search_listings to anon, authenticated;
grant execute on function public.search_filter_options to anon, authenticated;
