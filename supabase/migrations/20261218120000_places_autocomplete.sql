-- Google address autocomplete (Places API New), server-side only.
--  * limits and country restriction live in platform_config
--  * per-user/IP rate limit counter (service role only)
--  * exact pickup address RPC (stores the confirmed address + Google place ID, never Google coordinates)
--  * delivery point check: Google coordinates are used transiently by the server, never stored
alter table public.platform_config
  add column places_country_codes text[] not null default array['us']
    check (cardinality(places_country_codes) between 1 and 15),
  add column places_min_chars integer not null default 3 check (places_min_chars between 2 and 10),
  add column places_debounce_ms integer not null default 250 check (places_debounce_ms between 100 and 2000),
  add column places_rate_limit_per_minute integer not null default 30
    check (places_rate_limit_per_minute between 5 and 600);

create table public.places_usage (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
alter table public.places_usage enable row level security;
revoke all on public.places_usage from public, anon, authenticated;

-- Counts one call for a key (user id or hashed IP) in the current minute. false = over the limit.
create function public.places_rate_hit(p_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  win timestamptz := date_trunc('minute', now());
  cap integer;
  used integer;
begin
  select places_rate_limit_per_minute into cap from public.platform_config limit 1;
  delete from public.places_usage where window_start < now() - interval '1 hour';
  insert into public.places_usage (key, window_start, hits) values (left(p_key, 80), win, 1)
  on conflict (key, window_start) do update set hits = public.places_usage.hits + 1
  returning hits into used;
  return used <= cap;
end;
$$;
revoke execute on function public.places_rate_hit(text) from public, anon, authenticated;
grant execute on function public.places_rate_hit(text) to service_role;

alter table public.listing_private_address add column google_place_id text
  check (char_length(google_place_id) <= 300);

-- Saves the owner's confirmed exact pickup address. Lat/lng stay null on purpose: Google
-- coordinates are not stored; search and radius checks use the ZIP centroid (zip_centroids).
create function public.listing_save_pickup_address(
  target uuid, p_street text, p_unit text, p_city text, p_region text, p_zip text,
  p_place_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
begin
  l := public.owner_listing_for_write(target, null);
  if p_street is null or char_length(btrim(p_street)) not between 3 and 200 then
    perform public.raise_code('invalid_address');
  end if;
  if p_city is null or char_length(btrim(p_city)) not between 2 and 60
     or p_region is null or p_region !~ '^[A-Z]{2}$' then
    perform public.raise_code('invalid_address');
  end if;
  if p_zip is null or not exists (select 1 from public.zip_centroids c where c.zip = p_zip) then
    perform public.raise_code('unknown_zip');
  end if;
  insert into public.listing_private_address (listing_id, street_address, unit, city, region,
                                              postal_code, google_place_id, lat, lng)
  values (target, btrim(p_street), nullif(btrim(p_unit), ''), btrim(p_city), p_region, p_zip,
          nullif(btrim(p_place_id), ''), null, null)
  on conflict (listing_id) do update set
    street_address = excluded.street_address, unit = excluded.unit, city = excluded.city,
    region = excluded.region, postal_code = excluded.postal_code,
    google_place_id = excluded.google_place_id, lat = null, lng = null, updated_at = now();
end;
$$;
revoke execute on function public.listing_save_pickup_address(uuid, text, text, text, text, text, text)
  from public, anon;
grant execute on function public.listing_save_pickup_address(uuid, text, text, text, text, text, text)
  to authenticated;

-- Advisory distance check for a delivery point against the listing's delivery radius. The server
-- passes Google's coordinates for this one call and returns only yes/no. Nothing is stored.
-- The binding check at booking stays the ZIP-centroid one (listing_delivery_zip_check).
create function public.listing_delivery_point_check(target uuid, p_lat double precision, p_lng double precision)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    h.delivery_radius_miles is not null
    and extensions.st_distance(
          extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography,
          extensions.st_setsrid(extensions.st_makepoint(
            coalesce(a.lng, l.approx_lng)::double precision,
            coalesce(a.lat, l.approx_lat)::double precision), 4326)::extensions.geography)
        <= h.delivery_radius_miles * 1609.344, false)
  from public.listings l
  join public.listing_handoff h on h.listing_id = l.id
  left join public.listing_private_address a on a.listing_id = l.id
  where l.id = target and l.status = 'published';
$$;
revoke execute on function public.listing_delivery_point_check(uuid, double precision, double precision)
  from public, anon, authenticated;
grant execute on function public.listing_delivery_point_check(uuid, double precision, double precision)
  to service_role;

-- City and neighborhood picks have no ZIP of their own. The server maps Google's point to the
-- nearest ZIP in our own zip_centroids (search stays ZIP-based) and drops the point.
create function public.nearest_zip(p_lat double precision, p_lng double precision)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select z.zip
  from public.zip_centroids z
  order by extensions.st_distance(
    extensions.st_setsrid(extensions.st_makepoint(z.lng, z.lat), 4326)::extensions.geography,
    extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography)
  limit 1;
$$;
revoke execute on function public.nearest_zip(double precision, double precision) from public, anon, authenticated;
grant execute on function public.nearest_zip(double precision, double precision) to service_role;

create or replace function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'auth', jsonb_build_object(
      'providers', jsonb_build_array(
        jsonb_build_object('id', 'google', 'enabled', c.auth_google_enabled),
        jsonb_build_object('id', 'facebook', 'enabled', c.auth_facebook_enabled),
        jsonb_build_object('id', 'email', 'enabled', c.auth_email_enabled),
        jsonb_build_object('id', 'apple', 'enabled', c.auth_apple_enabled)),
      'emailResendSeconds', c.email_resend_seconds),
    'legal', jsonb_build_object('termsVersion', c.terms_version, 'termsUrl', c.legal_terms_url,
                                'privacyUrl', c.legal_privacy_url),
    'features', jsonb_build_object('bidMaxCap', c.auction_cap_enabled,
                                   'bidStartFloor', c.auction_floor_enabled),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object('photos', jsonb_build_object(
      'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
      'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types))),
    'places', jsonb_build_object('minChars', c.places_min_chars, 'debounceMs', c.places_debounce_ms,
                                 'countries', to_jsonb(c.places_country_codes)))
  from public.platform_config c limit 1;
$$;
