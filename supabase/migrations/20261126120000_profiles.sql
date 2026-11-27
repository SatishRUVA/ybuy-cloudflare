-- =============================================================================================
-- Profiles: one row per auth user. A single account has renter AND owner capabilities; the
-- Renting/Owning switch is `active_mode`. Owners connect Stripe later (not part of onboarding).
-- =============================================================================================

create type public.account_mode as enum ('renting', 'owning');
create type public.intended_use as enum ('renting', 'owning', 'both');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text check (char_length(btrim(first_name)) between 1 and 50),
  last_name text check (char_length(btrim(last_name)) between 1 and 50),
  -- Storage key inside the `avatars` bucket; must live in the user's own folder.
  avatar_path text check (avatar_path is null or split_part(avatar_path, '/', 1) = id::text),
  city text check (char_length(btrim(city)) between 2 and 60),
  postal_code text check (postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
  intended_use public.intended_use,
  active_mode public.account_mode not null default 'renting',
  -- Set by trigger the first time the user switches to Owning.
  owner_enabled_at timestamptz,
  -- The client writes the version it showed; the server stamps the time.
  accepted_terms_version text check (char_length(accepted_terms_version) between 1 and 40),
  terms_accepted_at timestamptz,
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is 'One profile per auth user; renter + owner capabilities on one account.';

-- ---------------------------------------------------------------------------------------------
-- Row-level security: a user can read and update only their own row. No insert/delete from
-- clients: rows are created by the auth trigger below and removed by the auth.users cascade.
-- ---------------------------------------------------------------------------------------------
alter table public.profiles enable row level security;

create policy "profiles: read own"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()));

create policy "profiles: update own"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Column-level privileges: server-managed columns (timestamps, owner flag) are not writable.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (first_name, last_name, avatar_path, city, postal_code, intended_use, active_mode,
  accepted_terms_version) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Server-managed fields
-- ---------------------------------------------------------------------------------------------
create function public.profiles_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  email_confirmed boolean;
begin
  new.updated_at := now();
  new.created_at := old.created_at;

  -- Terms: client sends the version; the time is stamped here and can't be withdrawn.
  if new.accepted_terms_version is null and old.accepted_terms_version is not null then
    raise exception 'terms acceptance cannot be withdrawn' using errcode = 'check_violation';
  end if;
  if new.accepted_terms_version is distinct from old.accepted_terms_version then
    new.terms_accepted_at := now();
  else
    new.terms_accepted_at := old.terms_accepted_at;
  end if;

  -- Owner capability is switched on the first time the user enters Owning mode.
  new.owner_enabled_at := coalesce(old.owner_enabled_at,
    case when new.active_mode = 'owning' then now() end);

  -- Onboarding completes once: verified email + name + location + terms. Photo is encouraged,
  -- not required (docs/phase-2-review.md).
  select u.email_confirmed_at is not null into email_confirmed from auth.users u where u.id = new.id;
  if old.onboarding_completed_at is not null then
    new.onboarding_completed_at := old.onboarding_completed_at;
  elsif coalesce(email_confirmed, false)
    and new.first_name is not null and new.last_name is not null
    and new.city is not null and new.postal_code is not null
    and new.terms_accepted_at is not null then
    new.onboarding_completed_at := now();
  else
    new.onboarding_completed_at := null;
  end if;

  return new;
end;
$$;

create trigger profiles_before_update
  before update on public.profiles
  for each row execute function public.profiles_before_update();

-- Create the profile when an auth user is created, pre-filling the name from the provider.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  full_name text := nullif(btrim(coalesce(meta ->> 'full_name', meta ->> 'name', '')), '');
begin
  insert into public.profiles (id, first_name, last_name)
  values (
    new.id,
    left(nullif(btrim(coalesce(meta ->> 'given_name', split_part(full_name, ' ', 1))), ''), 50),
    left(nullif(btrim(coalesce(meta ->> 'family_name',
      nullif(substr(full_name, length(split_part(full_name, ' ', 1)) + 2), ''))), ''), 50)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Account linking guard (docs/auth-setup.md#account-linking).
-- Supabase links identities with the same *verified* email automatically. If a provider returns
-- an unverified email that already belongs to another account, Supabase creates a separate user.
-- The OAuth callback calls this right after sign-in; on true it deletes the new duplicate user and
-- asks the person to sign in with their original method.
-- ---------------------------------------------------------------------------------------------
create function public.account_email_conflict()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select lower(u.email) as email from auth.users u where u.id = auth.uid()
  )
  select coalesce((
    select exists (select 1 from auth.users u, me where u.id <> auth.uid() and lower(u.email) = me.email)
        or exists (select 1 from auth.identities i, me
                   where i.user_id <> auth.uid() and lower(i.email) = me.email)
    from me where me.email is not null
  ), false);
$$;

revoke execute on function public.account_email_conflict() from public, anon;
grant execute on function public.account_email_conflict() to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.profiles_before_update() from public, anon, authenticated;
