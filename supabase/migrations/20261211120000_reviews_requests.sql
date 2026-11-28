-- =============================================================================================
-- Phase 10a: reviews per role, ratings, Popular ranking, wishlist cards, item requests.
-- Reviews are written only through submit_review() and stay hidden until both sides have
-- written one or the window closes; the cron then reveals the rest. Item requests are posted by
-- renters, answered by owners with a listing, and expire.
-- =============================================================================================

alter table public.platform_config
  add column review_window_days integer not null default 14 check (review_window_days between 1 and 60),
  add column review_max_chars integer not null default 1000 check (review_max_chars between 50 and 5000),
  add column popular_window_days integer not null default 90 check (popular_window_days between 7 and 365),
  add column popular_weight_bookings integer not null default 3 check (popular_weight_bookings >= 0),
  add column popular_weight_saves integer not null default 1 check (popular_weight_saves >= 0),
  add column popular_weight_rating integer not null default 2 check (popular_weight_rating >= 0),
  add column request_expiry_days integer not null default 14 check (request_expiry_days between 1 and 90),
  add column request_radius_miles integer not null default 25 check (request_radius_miles between 1 and 200),
  add column request_max_open integer not null default 5 check (request_max_open between 1 and 50),
  add column request_max_replies integer not null default 10 check (request_max_replies between 1 and 100),
  add column request_reply_max_chars integer not null default 300 check (request_reply_max_chars between 20 and 2000),
  add column request_rate_limit_per_hour integer not null default 5 check (request_rate_limit_per_hour between 1 and 100);

-- ---------------------------------------------------------------------------------------------
-- Reviews
-- ---------------------------------------------------------------------------------------------
create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid not null references public.profiles (id) on delete cascade,
  -- The role being rated: a renter rates the owner (and the listing), an owner rates the renter.
  subject_role text not null check (subject_role in ('owner', 'renter')),
  rating smallint not null check (rating between 1 and 5),
  body text check (body is null or char_length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  revealed_at timestamptz,
  unique (booking_id, subject_role),
  check (author_id <> subject_id)
);
create index reviews_subject_idx on public.reviews (subject_id, subject_role, created_at desc) where revealed_at is not null;
create index reviews_listing_idx on public.reviews (listing_id, created_at desc) where revealed_at is not null;
create index reviews_unrevealed_idx on public.reviews (booking_id) where revealed_at is null;

create table public.rating_stats (
  subject_kind text not null check (subject_kind in ('listing', 'owner', 'renter')),
  subject_id uuid not null,
  avg_rating numeric(3, 2) not null,
  review_count integer not null check (review_count > 0),
  primary key (subject_kind, subject_id)
);

alter table public.reviews enable row level security;
alter table public.rating_stats enable row level security;
revoke all on public.reviews, public.rating_stats from anon, authenticated;
-- A review is public only once revealed; its author can always read their own.
create policy "reviews: read revealed or own" on public.reviews for select to anon, authenticated
  using (revealed_at is not null or author_id = (select auth.uid()));
create policy "rating_stats: public read" on public.rating_stats for select to anon, authenticated using (true);
grant select on public.reviews, public.rating_stats to anon, authenticated;

create function public.refresh_rating_stats(p_kind text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a numeric; n integer;
begin
  select round(avg(r.rating), 2), count(*) into a, n from public.reviews r
   where r.revealed_at is not null and case p_kind
     when 'listing' then r.listing_id = p_id and r.subject_role = 'owner'
     when 'owner' then r.subject_id = p_id and r.subject_role = 'owner'
     else r.subject_id = p_id and r.subject_role = 'renter' end;
  if n = 0 then
    delete from public.rating_stats where subject_kind = p_kind and subject_id = p_id;
  else
    insert into public.rating_stats (subject_kind, subject_id, avg_rating, review_count) values (p_kind, p_id, a, n)
    on conflict (subject_kind, subject_id) do update set avg_rating = excluded.avg_rating, review_count = excluded.review_count;
  end if;
end;
$$;

insert into public.notification_types (type, label, description, critical) values
  ('review_revealed', 'New reviews', 'A review about you was published.', false),
  ('request_reply', 'Replies to your requests', 'An owner answered your item request.', false);

-- Both reviews (or the window closing) publish a booking's reviews together.
create function public.reveal_booking_reviews(p_booking uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare r public.reviews; n integer := 0;
begin
  for r in update public.reviews set revealed_at = now()
            where booking_id = p_booking and revealed_at is null returning * loop
    n := n + 1;
    perform public.refresh_rating_stats(case r.subject_role when 'owner' then 'owner' else 'renter' end, r.subject_id);
    if r.subject_role = 'owner' then perform public.refresh_rating_stats('listing', r.listing_id); end if;
    if coalesce((select p.in_app from public.notification_preferences p
                  where p.user_id = r.subject_id and p.type = 'review_revealed'), true) then
      insert into public.notifications (user_id, type, booking_id, payload)
      values (r.subject_id, 'review_revealed', r.booking_id, jsonb_build_object(
        'title', 'You have a new review', 'body', 'A review about you is now public.',
        'listingTitle', (select l.title from public.listings l where l.id = r.listing_id)));
    end if;
  end loop;
  return n;
end;
$$;

create function public.get_booking_review(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings; cfg public.platform_config; mine public.reviews; theirs public.reviews;
  ends timestamptz; role text;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = target;
  if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  select * into cfg from public.platform_config;
  role := case when me = b.renter_id then 'renter' else 'owner' end;
  select * into mine from public.reviews where booking_id = target and author_id = me;
  select * into theirs from public.reviews where booking_id = target and author_id <> me;
  ends := b.completed_at + make_interval(days => cfg.review_window_days);
  return jsonb_build_object(
    'viewerRole', role,
    'subjectRole', case when role = 'renter' then 'owner' else 'renter' end,
    'open', b.status = 'completed' and now() < ends,
    'windowEndsAt', ends,
    'mine', case when mine.id is null then null else jsonb_build_object(
      'rating', mine.rating, 'body', mine.body, 'createdAt', mine.created_at) end,
    'otherSubmitted', theirs.id is not null,
    'theirs', case when theirs.revealed_at is null then null else jsonb_build_object(
      'rating', theirs.rating, 'body', theirs.body, 'createdAt', theirs.created_at) end,
    'maxChars', cfg.review_max_chars);
end;
$$;

create function public.submit_review(target uuid, p_rating integer, p_body text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings; cfg public.platform_config; clean text; counterpart_in boolean;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = target for update;
  if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  select * into cfg from public.platform_config;
  if b.status <> 'completed' or b.completed_at is null then perform public.raise_code('review_not_open'); end if;
  if now() >= b.completed_at + make_interval(days => cfg.review_window_days) then
    perform public.raise_code('review_window_closed');
  end if;
  clean := nullif(btrim(coalesce(p_body, '')), '');
  if p_rating is null or p_rating not between 1 and 5 or char_length(coalesce(clean, '')) > cfg.review_max_chars then
    perform public.raise_code('invalid_review', jsonb_build_object('max', cfg.review_max_chars));
  end if;
  if exists (select 1 from public.reviews r where r.booking_id = target and r.author_id = me) then
    perform public.raise_code('review_exists');
  end if;
  insert into public.reviews (booking_id, listing_id, author_id, subject_id, subject_role, rating, body)
  values (target, b.listing_id, me,
          case when me = b.renter_id then b.owner_id else b.renter_id end,
          case when me = b.renter_id then 'owner' else 'renter' end, p_rating, clean);
  select exists (select 1 from public.reviews r where r.booking_id = target and r.author_id <> me) into counterpart_in;
  if counterpart_in then perform public.reveal_booking_reviews(target); end if;
  return public.get_booking_review(target);
end;
$$;

-- Cron: reveal reviews whose window has closed without a reply from the other side.
create function public.reveal_due_reviews(p_limit integer default 100)
returns integer language plpgsql security definer set search_path = '' as $$
declare bid uuid; n integer := 0;
begin
  for bid in
    select distinct r.booking_id from public.reviews r
      join public.bookings b on b.id = r.booking_id
      cross join public.platform_config cfg
     where r.revealed_at is null
       and now() >= b.completed_at + make_interval(days => cfg.review_window_days)
     limit greatest(coalesce(p_limit, 100), 1)
  loop
    n := n + public.reveal_booking_reviews(bid);
  end loop;
  return n;
end;
$$;

-- Public reads: revealed reviews of a listing, an owner or a renter.
create function public.list_reviews(p_kind text, p_id uuid, p_limit integer default 20, p_before timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare stats public.rating_stats; items jsonb; owner_id uuid;
begin
  if p_kind not in ('listing', 'owner', 'renter') then perform public.raise_code('invalid_request'); end if;
  select * into stats from public.rating_stats where subject_kind = p_kind and subject_id = p_id;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', q.id, 'rating', q.rating, 'body', q.body, 'createdAt', q.created_at,
      'authorName', coalesce(nullif(concat_ws(' ', p.first_name, case when p.last_name is not null then left(p.last_name, 1) || '.' end), ''), 'Member'),
      'role', case q.subject_role when 'owner' then 'renter' else 'owner' end,
      'listingTitle', case when p_kind = 'listing' then null else l.title end) order by q.created_at desc, q.id), '[]'::jsonb)
    into items
    from (select r.* from public.reviews r
           where r.revealed_at is not null and (p_before is null or r.created_at < p_before)
             and case p_kind
               when 'listing' then r.listing_id = p_id and r.subject_role = 'owner'
               when 'owner' then r.subject_id = p_id and r.subject_role = 'owner'
               else r.subject_id = p_id and r.subject_role = 'renter' end
           order by r.created_at desc, r.id limit least(greatest(coalesce(p_limit, 20), 1), 50)) q
    join public.profiles p on p.id = q.author_id
    join public.listings l on l.id = q.listing_id;
  if p_kind = 'listing' then
    select l.owner_id into owner_id from public.listings l where l.id = p_id and l.status = 'published';
  end if;
  return jsonb_build_object('average', stats.avg_rating, 'count', coalesce(stats.review_count, 0),
    'items', items, 'ownerId', owner_id,
    'owner', case when owner_id is null then null else (
      select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
        from public.rating_stats s where s.subject_kind = 'owner' and s.subject_id = owner_id) end);
end;
$$;

create function public.public_profile(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'firstName', p.first_name, 'lastInitial', left(p.last_name, 1),
    'avatarPath', p.avatar_path, 'city', p.city, 'memberSince', p.created_at,
    'owner', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                from public.rating_stats s where s.subject_kind = 'owner' and s.subject_id = p.id),
    'renter', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                from public.rating_stats s where s.subject_kind = 'renter' and s.subject_id = p.id))
    from public.profiles p where p.id = p_id and p.onboarding_completed_at is not null;
$$;

-- ---------------------------------------------------------------------------------------------
-- Popular: recent bookings, saves and rating, weighted from config.
-- ---------------------------------------------------------------------------------------------
create function public.listing_popularity(p_listing uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select cfg.popular_weight_bookings * (select count(*) from public.bookings b
            where b.listing_id = p_listing
              and b.status not in ('draft', 'pending_payment', 'expired', 'cancelled')
              and b.created_at > now() - make_interval(days => cfg.popular_window_days))
       + cfg.popular_weight_saves * (select count(*) from public.saved_listings s where s.listing_id = p_listing)
       + cfg.popular_weight_rating * coalesce((select rs.avg_rating * ln(1 + rs.review_count)
            from public.rating_stats rs where rs.subject_kind = 'listing' and rs.subject_id = p_listing), 0)
    from public.platform_config cfg;
$$;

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
    hits.created_at, hits.rating_avg, hits.rating_count::integer, count(*) over () as total_count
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

-- ---------------------------------------------------------------------------------------------
-- Wishlist: the caller's saved, still-published listings as cards.
-- ---------------------------------------------------------------------------------------------
create function public.saved_listing_cards()
returns table (
  id uuid, title text, category_slug_out text, category_name text, daily_rate_cents integer,
  approx_area text, delivery_enabled boolean, trip_fee_cents integer, bidding_enabled boolean,
  photo_path text, rating_avg numeric, rating_count integer, saved_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select l.id, l.title, c.slug, c.name, p.daily_rate_cents, l.approx_area, h.delivery_enabled, h.trip_fee_cents,
         l.bidding_enabled,
         (select ph.storage_path from public.listing_photos ph where ph.listing_id = l.id order by ph.position limit 1),
         rs.avg_rating, coalesce(rs.review_count, 0), s.created_at
    from public.saved_listings s
    join public.listings l on l.id = s.listing_id and l.status = 'published'
    join public.listing_pricing p on p.listing_id = l.id
    join public.listing_handoff h on h.listing_id = l.id
    left join public.categories c on c.id = l.category_id
    left join public.rating_stats rs on rs.subject_kind = 'listing' and rs.subject_id = l.id
   where s.user_id = (select auth.uid())
   order by s.created_at desc
   limit 200;
$$;

-- ---------------------------------------------------------------------------------------------
-- Item requests
-- ---------------------------------------------------------------------------------------------
create table public.item_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 3 and 80),
  description text check (description is null or char_length(description) <= 5000),
  category_id uuid references public.categories (id),
  postal_code text not null check (postal_code ~ '^[0-9]{5}$'),
  needed_from date,
  needed_to date,
  status text not null default 'open' check (status in ('open', 'closed', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (needed_to is null or needed_from is null or needed_to >= needed_from)
);
create index item_requests_open_idx on public.item_requests (postal_code, expires_at) where status = 'open';
create index item_requests_requester_idx on public.item_requests (requester_id, created_at desc);

create table public.item_request_replies (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.item_requests (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  message text check (message is null or char_length(message) <= 2000),
  created_at timestamptz not null default now(),
  unique (request_id, listing_id)
);
create index item_request_replies_owner_idx on public.item_request_replies (owner_id, created_at desc);

alter table public.item_requests enable row level security;
alter table public.item_request_replies enable row level security;
revoke all on public.item_requests, public.item_request_replies from anon, authenticated;
create policy "item_requests: read own" on public.item_requests for select to authenticated
  using (requester_id = (select auth.uid()));
create policy "item_request_replies: read own" on public.item_request_replies for select to authenticated
  using (owner_id = (select auth.uid())
         or exists (select 1 from public.item_requests r where r.id = request_id and r.requester_id = (select auth.uid())));
grant select on public.item_requests, public.item_request_replies to authenticated;

create function public.create_item_request(
  p_title text, p_description text default null, p_category text default null, p_zip text default null,
  p_from date default null, p_to date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config; v_zip text; cat uuid; r public.item_requests;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  if char_length(btrim(coalesce(p_title, ''))) not between 3 and 80
     or char_length(coalesce(p_description, '')) > 5000
     or (p_from is not null and p_to is not null and p_to < p_from) then
    perform public.raise_code('invalid_request');
  end if;
  v_zip := coalesce(nullif(btrim(p_zip), ''), (select left(p.postal_code, 5) from public.profiles p where p.id = me));
  if v_zip is null or not exists (select 1 from public.zip_centroids z where z.zip = v_zip) then
    perform public.raise_code('unknown_zip');
  end if;
  if p_category is not null then
    select c.id into cat from public.categories c where c.slug = p_category and c.is_active;
    if cat is null then perform public.raise_code('invalid_request'); end if;
  end if;
  if (select count(*) from public.item_requests x where x.requester_id = me and x.status = 'open' and x.expires_at > now())
       >= cfg.request_max_open then
    perform public.raise_code('too_many_requests', jsonb_build_object('max', cfg.request_max_open));
  end if;
  if (select count(*) from public.item_requests x where x.requester_id = me and x.created_at > now() - interval '1 hour')
       >= cfg.request_rate_limit_per_hour then
    perform public.raise_code('rate_limited');
  end if;
  insert into public.item_requests (requester_id, title, description, category_id, postal_code, needed_from, needed_to, expires_at)
  values (me, btrim(p_title), nullif(btrim(coalesce(public.redact_phone_numbers(p_description), '')), ''), cat, v_zip,
          p_from, p_to, now() + make_interval(days => cfg.request_expiry_days))
  returning * into r;
  return jsonb_build_object('id', r.id, 'expiresAt', r.expires_at);
end;
$$;

-- scope 'nearby': open requests around the viewer's ZIP (not their own). 'mine': own requests with replies.
create function public.list_item_requests(p_scope text default 'nearby', p_zip text default null)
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
       and extensions.st_dwithin(ctr.pt, rz.g, cfg.request_radius_miles * 1609.344)
     limit 50) x;
  return jsonb_build_object('items', items, 'radiusMiles', cfg.request_radius_miles);
end;
$$;

create function public.reply_to_item_request(p_request uuid, p_listing uuid, p_message text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config; r public.item_requests; l public.listings; msg text;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  select * into r from public.item_requests where id = p_request;
  if r.id is null or r.status <> 'open' or r.expires_at <= now() then perform public.raise_code('request_closed'); end if;
  if r.requester_id = me then perform public.raise_code('own_request'); end if;
  select * into l from public.listings where id = p_listing and owner_id = me and status = 'published';
  if l.id is null then perform public.raise_code('listing_not_found'); end if;
  msg := nullif(btrim(coalesce(public.redact_phone_numbers(p_message), '')), '');
  if char_length(coalesce(msg, '')) > cfg.request_reply_max_chars then perform public.raise_code('invalid_request'); end if;
  if (select count(*) from public.item_request_replies y where y.request_id = r.id) >= cfg.request_max_replies then
    perform public.raise_code('request_full');
  end if;
  if (select count(*) from public.item_request_replies y where y.owner_id = me and y.created_at > now() - interval '1 hour')
       >= cfg.request_rate_limit_per_hour * 4 then
    perform public.raise_code('rate_limited');
  end if;
  begin
    insert into public.item_request_replies (request_id, owner_id, listing_id, message) values (r.id, me, l.id, msg);
  exception when unique_violation then
    perform public.raise_code('already_replied');
  end;
  if coalesce((select np.in_app from public.notification_preferences np
                where np.user_id = r.requester_id and np.type = 'request_reply'), true) then
    insert into public.notifications (user_id, type, payload)
    values (r.requester_id, 'request_reply', jsonb_build_object(
      'title', 'An owner replied to your request', 'body', l.title || ' could work for "' || r.title || '".',
      'href', '/requests?tab=mine'));
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create function public.close_item_request(p_request uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); n integer;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  update public.item_requests set status = 'closed' where id = p_request and requester_id = me and status = 'open';
  get diagnostics n = row_count;
  if n = 0 then perform public.raise_code('request_closed'); end if;
  return jsonb_build_object('ok', true);
end;
$$;

create function public.expire_item_requests()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.item_requests set status = 'expired' where status = 'open' and expires_at <= now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Notifications can link somewhere other than a booking.
create or replace function public.list_notifications(p_limit integer default 30, p_before bigint default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
      'id', q.id, 'type', q.type, 'bookingId', q.booking_id, 'title', q.payload ->> 'title',
      'body', q.payload ->> 'body', 'listingTitle', q.payload ->> 'listingTitle', 'href', q.payload ->> 'href',
      'readAt', q.read_at, 'createdAt', q.created_at) order by q.id desc), '[]'::jsonb))
    from (select * from public.notifications n where n.user_id = (select auth.uid())
                 and (p_before is null or n.id < p_before)
                order by n.id desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) q;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants: signed-in callers use their own session; cron functions are service-role only.
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.refresh_rating_stats(text, uuid), public.reveal_booking_reviews(uuid),
  public.reveal_due_reviews(integer), public.expire_item_requests() from public, anon, authenticated;
grant execute on function public.reveal_due_reviews(integer), public.expire_item_requests() to service_role;
revoke execute on function public.get_booking_review(uuid), public.submit_review(uuid, integer, text),
  public.saved_listing_cards(), public.create_item_request(text, text, text, text, date, date),
  public.list_item_requests(text, text), public.reply_to_item_request(uuid, uuid, text),
  public.close_item_request(uuid), public.list_reviews(text, uuid, integer, timestamptz),
  public.public_profile(uuid), public.listing_popularity(uuid) from public, anon;
grant execute on function public.get_booking_review(uuid), public.submit_review(uuid, integer, text),
  public.saved_listing_cards(), public.create_item_request(text, text, text, text, date, date),
  public.list_item_requests(text, text), public.reply_to_item_request(uuid, uuid, text),
  public.close_item_request(uuid) to authenticated;
grant execute on function public.list_reviews(text, uuid, integer, timestamptz), public.public_profile(uuid),
  public.listing_popularity(uuid) to anon, authenticated;
