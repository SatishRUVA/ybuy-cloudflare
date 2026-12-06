-- Minimal stand-in for the parts of a Supabase database the migrations rely on, so RLS can be
-- tested in-process with PGlite (no Docker). Mirrors Supabase's definitions of auth.uid(),
-- storage.foldername() and the anon/authenticated/service_role roles.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role supabase_auth_admin nologin;

create schema auth;
create schema storage;
grant usage on schema public, auth, storage to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb,
  raw_app_meta_data jsonb default '{}'::jsonb,
  phone text,
  phone_change text default '',
  phone_confirmed_at timestamptz,
  encrypted_password text,
  banned_until timestamptz,
  updated_at timestamptz default now()
);
create table auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  email text
);

create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;

create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid default auth.uid(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.objects to anon;

create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
grant execute on function storage.foldername(text) to anon, authenticated;

-- Stand-in for the PostGIS pieces used by the search migration (PGlite has no PostGIS). Points are
-- (lng, lat) pairs and distances use the haversine formula, so ordering and radius filters behave
-- like geography on a sphere (PostGIS uses a spheroid: differences are well under 1%).
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create type extensions.geometry as (x double precision, y double precision);
create type extensions.geography as (x double precision, y double precision);

create function extensions.st_makepoint(x double precision, y double precision)
  returns extensions.geometry language sql immutable as $$ select row(x, y)::extensions.geometry $$;
create function extensions.st_setsrid(g extensions.geometry, srid integer)
  returns extensions.geometry language sql immutable as $$ select g $$;
create function extensions.geometry_to_geography(g extensions.geometry)
  returns extensions.geography language sql immutable as $$ select row(g.x, g.y)::extensions.geography $$;
create cast (extensions.geometry as extensions.geography)
  with function extensions.geometry_to_geography(extensions.geometry);

create function extensions.st_distance(a extensions.geography, b extensions.geography)
  returns double precision language sql immutable as $$
  select case when a.x is null or b.x is null then null else
    2 * 6371008.8 * asin(sqrt(
      power(sin(radians(b.y - a.y) / 2), 2)
      + cos(radians(a.y)) * cos(radians(b.y)) * power(sin(radians(b.x - a.x) / 2), 2))) end
$$;
create function extensions.st_dwithin(a extensions.geography, b extensions.geography, metres double precision)
  returns boolean language sql immutable as $$ select extensions.st_distance(a, b) <= metres $$;
grant execute on all functions in schema extensions to anon, authenticated, service_role;

-- Stand-ins for Supabase Vault and pgcrypto's hmac() (Phase 8a handoff PINs). HMAC-SHA256 is
-- built from the core sha256(), so it matches pgcrypto's output byte for byte.
create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
insert into vault.decrypted_secrets values ('handoff_pin_key', 'test-handoff-pin-key-0123456789');
insert into vault.decrypted_secrets values ('reward_phone_hmac_key', 'test-reward-phone-key-0123456789abcdef');

create function extensions.hmac(data text, key text, type text) returns bytea
language plpgsql immutable as $$
declare
  k bytea := convert_to(key, 'UTF8');
  ipad bytea;
  opad bytea;
  i integer;
begin
  if type <> 'sha256' then raise exception 'shim hmac supports sha256 only'; end if;
  if length(k) > 64 then k := sha256(k); end if;
  k := k || decode(repeat('00', 64 - length(k)), 'hex');
  ipad := k;
  opad := k;
  for i in 0..63 loop
    ipad := set_byte(ipad, i, get_byte(k, i) # 54);
    opad := set_byte(opad, i, get_byte(k, i) # 92);
  end loop;
  return sha256(opad || sha256(ipad || convert_to(data, 'UTF8')));
end;
$$;
