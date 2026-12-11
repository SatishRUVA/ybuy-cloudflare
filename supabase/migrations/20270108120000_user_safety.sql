-- Phase 14d: customer blocks and safety reports. All writes and visibility checks use RPCs.
create table public.user_blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index user_blocks_blocked_idx on public.user_blocks (blocked_id, blocker_id);

create table public.user_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  target_type text not null check (target_type in ('person', 'listing', 'message')),
  target_id text not null,
  reason text not null check (reason in (
    'scam_fraud', 'unsafe_or_banned_item', 'harassment', 'not_as_described', 'uses_my_photos', 'other'
  )),
  details text,
  support_request_id uuid references public.support_requests (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (reporter_id, target_type, target_id)
);
create index user_reports_created_idx on public.user_reports (created_at desc);

alter table public.user_blocks enable row level security;
alter table public.user_reports enable row level security;
revoke all on public.user_blocks, public.user_reports from public, anon, authenticated, service_role;

create function public.user_pair_is_blocked(p_first uuid, p_second uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_first is not null and p_second is not null and exists (
    select 1 from public.user_blocks b
     where (b.blocker_id = p_first and b.blocked_id = p_second)
        or (b.blocker_id = p_second and b.blocked_id = p_first)
  );
$$;
revoke all on function public.user_pair_is_blocked(uuid, uuid) from public, anon, authenticated, service_role;

-- Only reports whether the signed-in viewer has blocked a given account; no block-list data leaks.
create function public.viewer_has_blocked(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null and exists (
    select 1 from public.user_blocks b
     where b.blocker_id = (select auth.uid()) and b.blocked_id = p_user
  );
$$;
revoke all on function public.viewer_has_blocked(uuid) from public, anon, authenticated, service_role;
grant execute on function public.viewer_has_blocked(uuid) to anon, authenticated;

create function public.block_user(p_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  if p_user is null or p_user = me then perform public.raise_code('invalid_request'); end if;
  if not exists (select 1 from public.profiles p where p.id = p_user) then
    perform public.raise_code('profile_not_found');
  end if;
  insert into public.user_blocks (blocker_id, blocked_id)
  values (me, p_user) on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

create function public.unblock_user(p_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  delete from public.user_blocks where blocker_id = me and blocked_id = p_user;
  return jsonb_build_object('ok', true);
end $$;

create function public.my_blocked_users()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'firstName', p.first_name, 'lastInitial', left(p.last_name, 1),
      'avatarPath', p.avatar_path) order by b.created_at desc, p.id)
      from public.user_blocks b join public.profiles p on p.id = b.blocked_id
     where b.blocker_id = me
  ), '[]'::jsonb);
end $$;

revoke all on function public.block_user(uuid), public.unblock_user(uuid), public.my_blocked_users()
  from public, anon, service_role;
grant execute on function public.block_user(uuid), public.unblock_user(uuid), public.my_blocked_users()
  to authenticated;

create function public.reject_blocked_booking()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.user_pair_is_blocked(new.renter_id, new.owner_id) then
    perform public.raise_code('blocked_pair');
  end if;
  return new;
end $$;
revoke all on function public.reject_blocked_booking() from public, anon, authenticated, service_role;
create trigger reject_blocked_booking
  before insert on public.bookings for each row execute function public.reject_blocked_booking();

create function public.reject_blocked_message()
returns trigger language plpgsql security definer set search_path = '' as $$
declare renter uuid; owner uuid;
begin
  select b.renter_id, b.owner_id into renter, owner
    from public.message_threads t join public.bookings b on b.id = t.booking_id
   where t.id = new.thread_id;
  if public.user_pair_is_blocked(renter, owner) then
    perform public.raise_code('blocked_pair');
  end if;
  return new;
end $$;
revoke all on function public.reject_blocked_message() from public, anon, authenticated, service_role;
create trigger reject_blocked_message
  before insert on public.messages for each row execute function public.reject_blocked_message();

create function public.reject_blocked_request_reply()
returns trigger language plpgsql security definer set search_path = '' as $$
declare requester uuid;
begin
  select r.requester_id into requester from public.item_requests r where r.id = new.request_id;
  if public.user_pair_is_blocked(requester, new.owner_id) then
    perform public.raise_code('blocked_pair');
  end if;
  return new;
end $$;
revoke all on function public.reject_blocked_request_reply() from public, anon, authenticated, service_role;
create trigger reject_blocked_request_reply
  before insert on public.item_request_replies for each row execute function public.reject_blocked_request_reply();

create or replace function public.search_listings(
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
language sql stable security invoker set search_path = '' as $$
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
      and not public.viewer_has_blocked(l.owner_id)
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
    case when sort_by = 'rating' then hits.rating_avg end desc nulls last,
    case when sort_by = 'rating' then hits.rating_count end desc,
    case when coalesce(sort_by, 'relevance') = 'relevance' then hits.rank end desc,
    hits.distance_meters asc,
    hits.id
  limit (select size from args)
  offset (select (page - 1) * size from args)
$$;

create or replace function public.list_item_requests(p_scope text default 'nearby', p_zip text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config; v_zip text; plat double precision; plng double precision; items jsonb;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  if p_scope = 'mine' then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'title', r.title, 'description', r.description, 'category', c.name,
        'neededFrom', r.needed_from, 'neededTo', r.needed_to, 'status',
        case when r.status = 'open' and r.expires_at <= now() then 'expired' else r.status end,
        'createdAt', r.created_at, 'expiresAt', r.expires_at, 'zip', r.postal_code,
        'replies', (select coalesce(jsonb_agg(jsonb_build_object(
            'id', y.id, 'listingId', y.listing_id, 'listingTitle', l.title, 'message', y.message,
            'ownerName', coalesce(p.first_name, 'Owner'), 'createdAt', y.created_at) order by y.created_at), '[]'::jsonb)
          from public.item_request_replies y
          join public.listings l on l.id = y.listing_id
          join public.profiles p on p.id = y.owner_id where y.request_id = r.id)) order by r.created_at desc), '[]'::jsonb)
      into items
      from public.item_requests r left join public.categories c on c.id = r.category_id
     where r.requester_id = me;
    return jsonb_build_object('items', items);
  elsif p_scope <> 'nearby' then
    perform public.raise_code('invalid_request');
  end if;
  v_zip := coalesce(nullif(btrim(p_zip), ''), (select left(p.postal_code, 5) from public.profiles p where p.id = me));
  select z.lat, z.lng into plat, plng from public.zip_centroids z where z.zip = v_zip;
  if plat is null then plat := cfg.search_default_lat; plng := cfg.search_default_lng; end if;
  select coalesce(jsonb_agg(x.j order by x.d), '[]'::jsonb) into items from (
    select jsonb_build_object(
        'id', r.id, 'title', r.title, 'description', r.description, 'category', c.name,
        'neededFrom', r.needed_from, 'neededTo', r.needed_to, 'createdAt', r.created_at, 'expiresAt', r.expires_at,
        'requesterName', coalesce(p.first_name, 'Neighbour'),
        'miles', round((extensions.st_distance(ctr.pt, rz.g) / 1609.344)::numeric, 1),
        'replied', exists (select 1 from public.item_request_replies y where y.request_id = r.id and y.owner_id = me),
        'replyCount', (select count(*) from public.item_request_replies y where y.request_id = r.id)) as j,
      extensions.st_distance(ctr.pt, rz.g) as d
      from public.item_requests r
      cross join (select extensions.st_setsrid(extensions.st_makepoint(plng, plat), 4326)::extensions.geography as pt) ctr
      join public.profiles p on p.id = r.requester_id
      left join public.categories c on c.id = r.category_id
      join lateral (select extensions.st_setsrid(extensions.st_makepoint(z.lng, z.lat), 4326)::extensions.geography as g
                      from public.zip_centroids z where z.zip = r.postal_code) rz on true
     where r.status = 'open' and r.expires_at > now() and r.requester_id <> me
       and not public.viewer_has_blocked(r.requester_id)
       and extensions.st_dwithin(ctr.pt, rz.g, cfg.request_radius_miles * 1609.344)
     limit 50) x;
  return jsonb_build_object('items', items, 'radiusMiles', cfg.request_radius_miles);
end;
$$;

create or replace function public.public_profile(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'firstName', p.first_name, 'lastInitial', left(p.last_name, 1),
    'avatarPath', p.avatar_path, 'city', p.city, 'memberSince', p.created_at,
    'emailVerified', exists (
      select 1 from auth.users u where u.id = p.id and u.email_confirmed_at is not null
    ),
    'owner', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                from public.rating_stats s where s.subject_kind = 'owner' and s.subject_id = p.id),
    'renter', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                 from public.rating_stats s where s.subject_kind = 'renter' and s.subject_id = p.id),
    'liveListings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'title', l.title, 'dailyRateCents', pr.daily_rate_cents,
        'area', l.approx_area,
        'photoPath', (select ph.storage_path from public.listing_photos ph
                       where ph.listing_id = l.id order by ph.position limit 1)
      ) order by l.created_at desc, l.id)
      from public.listings l
      join public.listing_pricing pr on pr.listing_id = l.id
      where l.owner_id = p.id and l.status = 'published'
        and not public.viewer_has_blocked(p.id)
    ), '[]'::jsonb)
  )
  from public.profiles p where p.id = p_id and p.onboarding_completed_at is not null;
$$;

alter function public.list_messages(uuid, bigint, integer) rename to list_messages_unchecked;
revoke all on function public.list_messages_unchecked(uuid, bigint, integer)
  from public, anon, authenticated, service_role;
create function public.list_messages(target uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); t record;
begin
  select * into t from public.message_thread_open(target);
  if public.user_pair_is_blocked(
    me,
    case when me = (t.booking).renter_id then (t.booking).owner_id else (t.booking).renter_id end
  ) then
    perform public.raise_code('blocked_pair');
  end if;
  return public.list_messages_unchecked(target, p_before, p_limit);
end $$;
revoke all on function public.list_messages(uuid, bigint, integer) from public, anon, service_role;
grant execute on function public.list_messages(uuid, bigint, integer) to authenticated;

create or replace function public.report_user(
  p_target_type text, p_target_id text, p_reason text, p_details text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  target_key text := btrim(coalesce(p_target_id, ''));
  target_uuid uuid;
  target_name text;
  target_owner uuid;
  target_message public.messages;
  booking uuid;
  report_id uuid;
  ticket_id uuid;
  report_text text;
  detail_text text := nullif(btrim(coalesce(p_details, '')), '');
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  if p_target_type not in ('person', 'listing', 'message')
     or p_reason not in ('scam_fraud', 'unsafe_or_banned_item', 'harassment',
                         'not_as_described', 'uses_my_photos', 'other')
     or target_key = '' then
    perform public.raise_code('invalid_request');
  end if;
  select * into cfg from public.platform_config;
  if char_length(coalesce(detail_text, '')) > cfg.support_message_max_chars then
    perform public.raise_code('invalid_request', jsonb_build_object('max', cfg.support_message_max_chars));
  end if;

  if p_target_type in ('person', 'listing') then
    begin
      target_uuid := target_key::uuid;
    exception when invalid_text_representation then
      perform public.raise_code('invalid_request');
    end;
    if p_target_type = 'person' then
      if target_uuid = me then perform public.raise_code('invalid_request'); end if;
      select coalesce(nullif(p.first_name, ''), 'Member') into target_name
        from public.profiles p where p.id = target_uuid;
      if target_name is null then perform public.raise_code('profile_not_found'); end if;
    else
      select l.owner_id, l.title into target_owner, target_name
        from public.listings l where l.id = target_uuid and l.status = 'published';
      if target_owner is null or target_owner = me then perform public.raise_code('listing_not_found'); end if;
    end if;
    target_key := target_uuid::text;
  else
    if target_key !~ '^[1-9][0-9]{0,17}$' then perform public.raise_code('invalid_request'); end if;
    select * into target_message from public.messages m where m.id = target_key::bigint;
    if target_message.id is null or not public.message_thread_party(target_message.thread_id) then
      perform public.raise_code('message_not_found');
    end if;
    if target_message.sender_id = me then perform public.raise_code('own_message'); end if;
    select b.id into booking from public.message_threads t
      join public.bookings b on b.id = t.booking_id where t.id = target_message.thread_id;
  end if;

  if exists (
    select 1 from public.user_reports r
     where r.reporter_id = me and r.target_type = p_target_type and r.target_id = target_key
  ) then
    return jsonb_build_object('ok', true, 'alreadyReported', true);
  end if;
  if (select count(*) from public.user_reports r
       where r.reporter_id = me and r.created_at > now() - interval '1 hour') >= cfg.support_rate_limit_per_hour then
    perform public.raise_code('rate_limited');
  end if;

  insert into public.user_reports (reporter_id, target_type, target_id, reason, details)
  values (me, p_target_type, target_key, p_reason, detail_text)
  on conflict (reporter_id, target_type, target_id) do nothing
  returning id into report_id;
  if report_id is null then return jsonb_build_object('ok', true, 'alreadyReported', true); end if;

  report_text := 'Customer safety report'
    || E'\nTarget type: ' || p_target_type
    || E'\nTarget ID: ' || target_key
    || E'\nReason: ' || p_reason
    || case when target_name is null then '' else E'\nTarget: ' || target_name end
    || case when detail_text is null then '' else E'\nDetails: ' || detail_text end;
  insert into public.support_requests (user_id, kind, topic, message, booking_id, tags)
  values (me, 'problem', 'Safety report', report_text, booking, array['Safety'])
  returning id into ticket_id;
  update public.user_reports set support_request_id = ticket_id where id = report_id;
  if p_target_type = 'message' then
    insert into public.message_reports (message_id, reporter_id, reason)
    values (target_message.id, me, p_reason)
    on conflict (message_id, reporter_id) do nothing;
  end if;
  return jsonb_build_object('ok', true, 'id', report_id);
end $$;

create or replace function public.report_message(p_message bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  m public.messages;
  reason text := btrim(coalesce(p_reason, ''));
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into m from public.messages x where x.id = p_message;
  if m.id is null or not public.message_thread_party(m.thread_id) then perform public.raise_code('message_not_found'); end if;
  if m.sender_id = me then perform public.raise_code('own_message'); end if;
  if reason = '' or char_length(reason) > 1000 then perform public.raise_code('invalid_request'); end if;
  perform public.report_user('message', m.id::text, 'other', reason);
end $$;

revoke all on function public.report_user(text, text, text, text) from public, anon, service_role;
grant execute on function public.report_user(text, text, text, text) to authenticated;
