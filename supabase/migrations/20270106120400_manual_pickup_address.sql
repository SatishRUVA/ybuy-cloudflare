alter table public.listing_private_address
  alter column city drop not null,
  alter column region drop not null;

create or replace function public.listing_save_pickup_address(
  target uuid, p_street text, p_unit text, p_city text, p_region text, p_zip text,
  p_place_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  city_value text := nullif(btrim(p_city), '');
  region_value text := nullif(btrim(p_region), '');
begin
  l := public.owner_listing_for_write(target, null);
  if p_street is null or char_length(btrim(p_street)) not between 3 and 200 then
    perform public.raise_code('invalid_address');
  end if;
  if city_value is not null and char_length(city_value) not between 2 and 60
     or region_value is not null and region_value !~ '^[A-Z]{2}$' then
    perform public.raise_code('invalid_address');
  end if;
  if p_zip is null or not exists (select 1 from public.zip_centroids c where c.zip = p_zip) then
    perform public.raise_code('unknown_zip');
  end if;
  insert into public.listing_private_address (listing_id, street_address, unit, city, region,
                                              postal_code, google_place_id, lat, lng)
  values (target, btrim(p_street), nullif(btrim(p_unit), ''), city_value, region_value, p_zip,
          nullif(btrim(p_place_id), ''), null, null)
  on conflict (listing_id) do update set
    street_address = excluded.street_address, unit = excluded.unit, city = excluded.city,
    region = excluded.region, postal_code = excluded.postal_code,
    google_place_id = excluded.google_place_id, lat = null, lng = null, updated_at = now();
end;
$$;
