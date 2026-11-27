-- Minimal stand-in for the parts of a Supabase database the migrations rely on, so RLS can be
-- tested in-process with PGlite (no Docker). Mirrors Supabase's definitions of auth.uid(),
-- storage.foldername() and the anon/authenticated/service_role roles.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create schema storage;
grant usage on schema public, auth, storage to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb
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
