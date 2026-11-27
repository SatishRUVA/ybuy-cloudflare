-- =============================================================================================
-- Discovery data model: categories, listings (+ photos, pricing, discount tiers, availability,
-- handoff) and the owner-only exact pickup address. Money is integer cents; fees are basis points.
-- Public reads see published listings only, and only an approximate (rounded) location.
-- =============================================================================================

create type public.listing_status as enum ('draft', 'pending_review', 'published', 'paused', 'archived');

-- True for server-side callers: the service role, or a direct database session with no JWT
-- (migrations, SQL console). Clients (anon / authenticated) always carry a role claim.
create function public.is_privileged_caller()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role')
    = 'service_role';
$$;

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- categories (reference data; rows are managed by the server, readable by everyone)
-- ---------------------------------------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  icon text,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- listings
-- ---------------------------------------------------------------------------------------------
create table public.listings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  category_id uuid references public.categories (id),
  title text not null check (char_length(btrim(title)) between 3 and 100),
  description text not null default '' check (char_length(description) <= 4000),
  -- Owner-declared replacement value; picks the row in listing_value_tiers.
  item_value_cents integer not null default 0 check (item_value_cents >= 0),
  status public.listing_status not null default 'draft',
  bidding_enabled boolean not null default false,
  -- Public, approximate location. The area label is typed by the owner (e.g. "Dundee"); the
  -- coordinates are derived from the private address, rounded to 2 decimals (about 1 km).
  approx_area text check (char_length(btrim(approx_area)) between 2 and 80),
  approx_lat numeric(6, 2),
  approx_lng numeric(7, 2),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index listings_owner_idx on public.listings (owner_id);
create index listings_published_category_idx on public.listings (category_id) where status = 'published';
create index listings_published_geo_idx on public.listings (approx_lat, approx_lng) where status = 'published';

-- Exact pickup address. Private to the owner (and the server); never joined into public reads.
create table public.listing_private_address (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  street_address text not null check (char_length(btrim(street_address)) between 3 and 200),
  unit text check (char_length(unit) <= 40),
  city text not null check (char_length(btrim(city)) between 2 and 60),
  region text not null check (region ~ '^[A-Z]{2}$'),
  postal_code text not null check (postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
  lat numeric(9, 6) check (lat between -90 and 90),
  lng numeric(9, 6) check (lng between -180 and 180),
  updated_at timestamptz not null default now()
);

create table public.listing_photos (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  -- Storage key. Bucket and folder-ownership policies arrive with the owner wizard (Phase 6).
  storage_path text not null check (char_length(storage_path) between 1 and 300),
  position smallint not null default 0 check (position >= 0),
  alt_text text check (char_length(alt_text) <= 200),
  created_at timestamptz not null default now(),
  unique (listing_id, position)
);

create table public.listing_pricing (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  daily_rate_cents integer not null check (daily_rate_cents > 0),
  -- How many identical units the owner can rent out at once.
  quantity integer not null default 1 check (quantity between 1 and 999),
  updated_at timestamptz not null default now()
);

-- Multi-day discounts: renting for at least `min_days` takes `percent_off_bps` off the daily rate.
create table public.listing_discount_tiers (
  listing_id uuid not null references public.listing_pricing (listing_id) on delete cascade,
  min_days smallint not null check (min_days between 2 and 365),
  percent_off_bps integer not null check (percent_off_bps between 1 and 9000),
  primary key (listing_id, min_days)
);

-- Date ranges the owner has opened or blocked. Bookings (Phase 4) are tracked separately.
create table public.listing_availability (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings (id) on delete cascade,
  starts_on date not null,
  ends_on date not null,
  kind text not null default 'blocked' check (kind in ('available', 'blocked')),
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index listing_availability_listing_idx on public.listing_availability (listing_id, starts_on);

create table public.listing_handoff (
  listing_id uuid primary key references public.listings (id) on delete cascade,
  -- Public, approximate pickup description ("Near Memorial Park"). Never the exact address.
  pickup_area text not null check (char_length(btrim(pickup_area)) between 2 and 120),
  delivery_enabled boolean not null default false,
  trip_fee_cents integer check (trip_fee_cents >= 0),
  -- Discount on the trip fee when the owner also collects the item (round trip).
  round_trip_discount_bps integer check (round_trip_discount_bps between 0 and 10000),
  delivery_radius_miles numeric(5, 1) check (delivery_radius_miles > 0),
  installation_offered boolean not null default false,
  installation_fee_cents integer check (installation_fee_cents >= 0),
  updated_at timestamptz not null default now(),
  check (not delivery_enabled or (trip_fee_cents is not null and delivery_radius_miles is not null)),
  check (not installation_offered or installation_fee_cents is not null)
);

create table public.saved_listings (
  user_id uuid not null references public.profiles (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);
create index saved_listings_listing_idx on public.saved_listings (listing_id);

-- ---------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------
create trigger listings_touch before update on public.listings
  for each row execute function public.touch_updated_at();
create trigger listing_private_address_touch before update on public.listing_private_address
  for each row execute function public.touch_updated_at();
create trigger listing_pricing_touch before update on public.listing_pricing
  for each row execute function public.touch_updated_at();
create trigger listing_handoff_touch before update on public.listing_handoff
  for each row execute function public.touch_updated_at();

-- Publishing rules: complete listing, allowed value tier, review for mid-value items.
create function public.listings_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  tier_outcome public.listing_value_outcome;
  photo_count integer;
  privileged boolean := public.is_privileged_caller();
begin
  if tg_op = 'UPDATE' and new.owner_id <> old.owner_id then
    raise exception 'listing owner cannot change' using errcode = 'check_violation';
  end if;

  -- Only the server moves a listing into review or approves it.
  if new.status = 'pending_review' and not privileged
     and (tg_op = 'INSERT' or old.status <> 'pending_review') then
    raise exception 'status pending_review is set by the platform' using errcode = 'check_violation';
  end if;

  if new.status = 'published' and not privileged
     and (tg_op = 'INSERT' or old.status <> 'published' or old.item_value_cents <> new.item_value_cents) then
    select * into cfg from public.platform_config;
    select t.outcome into tier_outcome from public.listing_value_tiers t
      where new.item_value_cents >= t.min_value_cents
        and (t.max_value_cents is null or new.item_value_cents < t.max_value_cents);

    if tier_outcome = 'reject' then
      raise exception 'item value is above the allowed maximum' using errcode = 'check_violation';
    end if;
    if tg_op = 'INSERT' then
      raise exception 'create the listing as a draft, then publish it' using errcode = 'check_violation';
    end if;
    if new.approx_lat is null or new.approx_lng is null or new.approx_area is null then
      raise exception 'a pickup address and area are required to publish' using errcode = 'check_violation';
    end if;
    if not exists (select 1 from public.listing_pricing p where p.listing_id = new.id)
       or not exists (select 1 from public.listing_handoff h where h.listing_id = new.id) then
      raise exception 'pricing and handoff details are required to publish' using errcode = 'check_violation';
    end if;
    select count(*) into photo_count from public.listing_photos ph where ph.listing_id = new.id;
    if photo_count < cfg.min_listing_photos then
      raise exception 'at least % photo(s) required to publish', cfg.min_listing_photos
        using errcode = 'check_violation';
    end if;

    if tier_outcome = 'review' then
      new.status := 'pending_review';
    end if;
  end if;

  if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') then
    new.published_at := now();
  elsif tg_op = 'UPDATE' then
    new.published_at := old.published_at;
  end if;
  return new;
end;
$$;

create trigger listings_before_write
  before insert or update on public.listings
  for each row execute function public.listings_before_write();

-- Keep the public rounded location in step with the private exact one.
create function public.sync_listing_approx_location()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.listings
     set approx_lat = case when new.lat is null then null else round(new.lat, 2) end,
         approx_lng = case when new.lng is null then null else round(new.lng, 2) end
   where id = new.listing_id;
  return new;
end;
$$;

create trigger listing_private_address_sync
  after insert or update of lat, lng on public.listing_private_address
  for each row execute function public.sync_listing_approx_location();

-- Photo cap comes from platform_config, never from the client.
create function public.listing_photos_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_photos integer;
begin
  select c.max_listing_photos into max_photos from public.platform_config c;
  if (select count(*) from public.listing_photos p where p.listing_id = new.listing_id) >= max_photos then
    raise exception 'a listing can have at most % photos', max_photos using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger listing_photos_before_insert
  before insert on public.listing_photos
  for each row execute function public.listing_photos_before_insert();

-- Delivery fee cap comes from platform_config.
create function public.listing_handoff_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_fee integer;
begin
  select c.max_delivery_fee_cents into max_fee from public.platform_config c;
  if new.trip_fee_cents > max_fee then
    raise exception 'trip fee cannot exceed % cents', max_fee using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger listing_handoff_before_write
  before insert or update on public.listing_handoff
  for each row execute function public.listing_handoff_before_write();

-- ---------------------------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------------------------
alter table public.categories enable row level security;
alter table public.listings enable row level security;
alter table public.listing_private_address enable row level security;
alter table public.listing_photos enable row level security;
alter table public.listing_pricing enable row level security;
alter table public.listing_discount_tiers enable row level security;
alter table public.listing_availability enable row level security;
alter table public.listing_handoff enable row level security;
alter table public.saved_listings enable row level security;

revoke all on public.categories, public.listings, public.listing_private_address,
  public.listing_photos, public.listing_pricing, public.listing_discount_tiers,
  public.listing_availability, public.listing_handoff, public.saved_listings from anon, authenticated;

create policy "categories: public read active" on public.categories
  for select to anon, authenticated using (is_active);
grant select on public.categories to anon, authenticated;

-- listings: anyone reads published; owners read/manage their own.
create policy "listings: public read published" on public.listings
  for select to anon, authenticated using (status = 'published');
create policy "listings: owner read" on public.listings
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "listings: owner insert" on public.listings
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "listings: owner update" on public.listings
  for update to authenticated using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy "listings: owner delete" on public.listings
  for delete to authenticated using (owner_id = (select auth.uid()) and status in ('draft', 'archived'));

grant select on public.listings to anon, authenticated;
grant insert (owner_id, category_id, title, description, item_value_cents, status, bidding_enabled, approx_area)
  on public.listings to authenticated;
grant update (category_id, title, description, item_value_cents, status, bidding_enabled, approx_area)
  on public.listings to authenticated;
grant delete on public.listings to authenticated;

-- Exact address: the owner only. There is deliberately no public policy and no anon grant.
create policy "listing_private_address: owner all" on public.listing_private_address
  for all to authenticated
  using (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select, insert, delete on public.listing_private_address to authenticated;
grant update (street_address, unit, city, region, postal_code, lat, lng)
  on public.listing_private_address to authenticated;

-- Child tables share one shape: public read when the listing is published (the listings policy
-- already limits what a caller can see), owner full control of their own listing's rows.
do $$
declare
  t text;
begin
  foreach t in array array['listing_photos', 'listing_pricing', 'listing_availability', 'listing_handoff']
  loop
    execute format(
      'create policy %I on public.%I for select to anon, authenticated using (
         exists (select 1 from public.listings l where l.id = listing_id and l.status = ''published''))',
      t || ': public read published', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))
         with check (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))',
      t || ': owner all', t);
    execute format('grant select on public.%I to anon, authenticated', t);
    execute format('grant insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

create policy "listing_discount_tiers: public read published" on public.listing_discount_tiers
  for select to anon, authenticated using (
    exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'));
create policy "listing_discount_tiers: owner all" on public.listing_discount_tiers
  for all to authenticated
  using (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.listings l where l.id = listing_id and l.owner_id = (select auth.uid())));
grant select on public.listing_discount_tiers to anon, authenticated;
grant insert, update, delete on public.listing_discount_tiers to authenticated;

-- Children can't be re-pointed at another listing.
revoke update (listing_id) on public.listing_photos, public.listing_pricing,
  public.listing_availability, public.listing_handoff from authenticated;

-- saved_listings: strictly the caller's own rows; only published listings can be newly saved.
create policy "saved_listings: read own" on public.saved_listings
  for select to authenticated using (user_id = (select auth.uid()));
create policy "saved_listings: save published" on public.saved_listings
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.listings l where l.id = listing_id and l.status = 'published'));
create policy "saved_listings: delete own" on public.saved_listings
  for delete to authenticated using (user_id = (select auth.uid()));
grant select, insert, delete on public.saved_listings to authenticated;

revoke execute on function public.listings_before_write() from public, anon, authenticated;
revoke execute on function public.sync_listing_approx_location() from public, anon, authenticated;
revoke execute on function public.listing_photos_before_insert() from public, anon, authenticated;
revoke execute on function public.listing_handoff_before_write() from public, anon, authenticated;
