-- =============================================================================================
-- Location popup: the default market place (used when there is no saved place and no IP guess)
-- and the last places a signed-in person chose. City + ZIP only, never coordinates.
-- =============================================================================================

alter table public.platform_config
  add column search_default_zip text not null default '68102'
    constraint platform_config_search_default_zip_check check (search_default_zip ~ '^[0-9]{5}$'),
  add column search_default_city text not null default 'Omaha'
    constraint platform_config_search_default_city_check check (char_length(btrim(search_default_city)) between 2 and 60),
  add column recent_places_max integer not null default 3
    constraint platform_config_recent_places_max_check check (recent_places_max between 1 and 10);

-- Newest first, at most platform_config.recent_places_max entries (enforced by the functions below;
-- the check is only a hard upper bound). Written through the functions only, never by clients.
alter table public.profiles
  add column recent_places jsonb not null default '[]'::jsonb
    constraint profiles_recent_places_check
      check (jsonb_typeof(recent_places) = 'array' and jsonb_array_length(recent_places) <= 10);

-- Normalises a list of {city, zip}: valid 5-digit ZIPs only, deduped by ZIP (first wins), capped.
create function public.normalize_recent_places(p_places jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with items as (
    select e.ord,
           e.value ->> 'zip' as zip,
           nullif(left(btrim(coalesce(e.value ->> 'city', '')), 60), '') as city
    from jsonb_array_elements(
           case when jsonb_typeof(p_places) = 'array' then p_places else '[]'::jsonb end
         ) with ordinality as e(value, ord)
    where jsonb_typeof(e.value) = 'object'
  ),
  firsts as (
    select distinct on (zip) zip, city, ord
    from items
    where zip ~ '^[0-9]{5}$'
    order by zip, ord
  )
  select coalesce(jsonb_agg(jsonb_build_object('city', city, 'zip', zip) order by ord), '[]'::jsonb)
  from (
    select * from firsts order by ord
    limit (select cfg.recent_places_max from public.platform_config cfg limit 1)
  ) kept;
$$;

-- The person chose a place: it becomes their search area on the profile and, unless it is only a
-- confirmation of the automatic guess, the newest recent place. Returns the recent list.
create function public.remember_place(p_city text, p_zip text, p_add_recent boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  v_city text := nullif(left(btrim(coalesce(p_city, '')), 60), '');
  v_list jsonb;
begin
  if me is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_zip is null or p_zip !~ '^[0-9]{5}$'
     or not exists (select 1 from public.zip_centroids z where z.zip = p_zip) then
    raise exception 'unknown zip' using errcode = '22023';
  end if;
  if char_length(coalesce(v_city, '')) < 2 then
    v_city := null;
  end if;

  update public.profiles p
     set postal_code = p_zip,
         city = coalesce(v_city, p.city),
         recent_places = case when p_add_recent
           then public.normalize_recent_places(
                  jsonb_build_array(jsonb_build_object('city', v_city, 'zip', p_zip)) || p.recent_places)
           else p.recent_places end
   where p.id = me
  returning p.recent_places into v_list;
  return coalesce(v_list, '[]'::jsonb);
end;
$$;

-- Sign-in: places chosen while signed out (cookie, newest first) go in front of the saved ones.
create function public.merge_recent_places(p_places jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  v_list jsonb;
begin
  if me is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.profiles p
     set recent_places = public.normalize_recent_places(
           (case when jsonb_typeof(p_places) = 'array' then p_places else '[]'::jsonb end) || p.recent_places)
   where p.id = me
  returning p.recent_places into v_list;
  return coalesce(v_list, '[]'::jsonb);
end;
$$;

create function public.clear_recent_places()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.profiles set recent_places = '[]'::jsonb where id = auth.uid();
  return '[]'::jsonb;
end;
$$;

revoke execute on function public.normalize_recent_places(jsonb) from public, anon, authenticated;
revoke execute on function public.remember_place(text, text, boolean) from public, anon;
revoke execute on function public.merge_recent_places(jsonb) from public, anon;
revoke execute on function public.clear_recent_places() from public, anon;
grant execute on function public.remember_place(text, text, boolean) to authenticated;
grant execute on function public.merge_recent_places(jsonb) to authenticated;
grant execute on function public.clear_recent_places() to authenticated;

-- Same as 20261126140100_search.sql plus the default place and the recent-places cap.
create or replace function public.search_filter_options()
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
    'defaultPlace', jsonb_build_object('city', cfg.search_default_city, 'zip', cfg.search_default_zip),
    'recentPlacesMax', cfg.recent_places_max,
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
