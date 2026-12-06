-- US geographic numbering pattern from libphonenumber-js metadata.max (see phone.ts).
-- Prefix is checked separately to keep GoTrue's digits-only storage canonical.
alter table public.profiles
  add column if not exists phone text check (phone is null or phone ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$');

create function public.canonical_us_phone(p_phone text)
returns text language sql immutable set search_path = '' as $$
  select case when p_phone ~ '^\+?1[2-9][0-9]{2}[2-9][0-9]{6}$'
    and substring(regexp_replace(p_phone, '^\+', '') from 5 for 3) !~ '^[2-9]11$'
    and substring(regexp_replace(p_phone, '^\+', '') from 2) ~
    '^(983[2-57-9][0-9]{6}|(2(0[1-35-9]|1[02-9]|2[03-57-9]|3[1459]|4[08]|5[1-46]|6[0279]|7[02469]|8[13])|3(0[1-57-9]|1[02-9]|2[013-79]|3[0-24679]|4[167]|5[0-3]|6[01349]|8[056])|4(0[124-9]|1[02-579]|2[3-5]|3[0245]|4[023578]|58|6[349]|7[02589]|8[04])|5(0[1-57-9]|1[0235-8]|20|3[0149]|4[01]|5[179]|6[1-47]|7[0-5]|8[0256])|6(0[1-35-9]|1[024-9]|2[03689]|3[016]|4[0156]|5[01679]|6[0-279]|78|8[0-269])|7(0[1-46-8]|1[2-9]|2[04-8]|3[0-2478]|4[0378]|5[47]|6[02359]|7[0-59]|8[156])|8(0[1-68]|1[02-8]|2[0168]|3[0-2589]|4[03578]|5[046-9]|6[02-5]|7[028])|9(0[1346-9]|1[02-9]|2[0589]|3[0146-8]|4[01357-9]|5[12469]|7[0-3589]|8[04-69]))[2-9][0-9]{6})$'
    then '+' || regexp_replace(p_phone, '^\+', '') else null end;
$$;
revoke all on function public.canonical_us_phone(text) from public, anon, authenticated;
create unique index auth_one_verified_us_phone on auth.users(public.canonical_us_phone(phone))
  where phone_confirmed_at is not null and public.canonical_us_phone(phone) is not null;

create table public.reward_phone_claims (
  phone_hash bytea primary key,
  user_id uuid not null unique,
  claimed_at timestamptz not null default now(),
  granted_at timestamptz
);
alter table public.reward_phone_claims enable row level security;
revoke all on public.reward_phone_claims from public, anon, authenticated, service_role;
create unique index reward_signup_verified_once on public.reward_ledger(user_id)
  where reason = 'signup_verified';

create function public.grant_verified_signup(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  phone text; secret text; hashed bytea; claim public.reward_phone_claims;
  award integer; balance integer;
begin
  select public.canonical_us_phone(u.phone) into phone from auth.users u
    join public.profiles p on p.id = u.id
    where u.id = p_user and u.phone_confirmed_at is not null
      and u.email_confirmed_at is not null and nullif(u.email, '') is not null
      and p.deleted_at is null;
  if phone is null then return; end if;
  select s.decrypted_secret into secret from vault.decrypted_secrets s where s.name = 'reward_phone_hmac_key';
  if secret is null or length(secret) < 32 then raise exception 'reward_phone_hmac_key is missing or too short'; end if;
  hashed := extensions.hmac(phone, secret, 'sha256');
  insert into public.reward_phone_claims(phone_hash, user_id) values (hashed, p_user)
    on conflict do nothing;
  select * into claim from public.reward_phone_claims
    where phone_hash = hashed and user_id = p_user for update;
  if claim.user_id is null or claim.granted_at is not null then return; end if;
  if not public.flag_enabled('rewards_enabled', p_user) then return; end if;
  select reward_signup_points into award from public.platform_config limit 1;
  insert into public.reward_balances(user_id) values(p_user) on conflict do nothing;
  update public.reward_balances set points = points + award, lifetime_points = lifetime_points + award,
    last_activity = now(), updated_at = now() where user_id = p_user returning points into balance;
  insert into public.reward_ledger(user_id, kind, points, balance_after, cost_cents, reason)
    values(p_user, 'signup', award, balance, public.reward_cost_cents(award), 'signup_verified');
  update public.reward_phone_claims set granted_at = now() where user_id = p_user;
end $$;
revoke all on function public.grant_verified_signup(uuid) from public, anon, authenticated, service_role;

create function public.guard_verified_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
declare candidate text;
begin
  candidate := nullif(new.phone_change, '');
  if candidate is null and new.phone_confirmed_at is not null then candidate := nullif(new.phone, ''); end if;
  if candidate is null then return new; end if;
  candidate := public.canonical_us_phone(candidate);
  if candidate is null then raise exception 'Enter a valid US phone number.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('verified-phone:' || candidate, 0));
  if exists(select 1 from auth.users u join public.profiles p on p.id = u.id
    where u.id <> new.id and p.deleted_at is null and u.phone_confirmed_at is not null
      and public.canonical_us_phone(u.phone) = candidate) then
    raise exception 'This number is already on another account';
  end if;
  return new;
end $$;
create trigger auth_guard_verified_phone before insert or update of phone, phone_change, phone_confirmed_at
  on auth.users for each row execute function public.guard_verified_phone();

create function public.sync_verified_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set phone = case when new.phone_confirmed_at is not null
    then public.canonical_us_phone(new.phone) else null end where id = new.id and deleted_at is null;
  perform public.grant_verified_signup(new.id);
  return new;
end $$;
create trigger auth_sync_verified_phone after update of phone, phone_confirmed_at, email_confirmed_at
  on auth.users for each row execute function public.sync_verified_phone();
create trigger z_auth_sync_verified_phone after insert on auth.users
  for each row execute function public.sync_verified_phone();

revoke update(phone) on public.profiles from authenticated;
create function public.guard_profile_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.phone is not null and not exists(select 1 from auth.users u where u.id = new.id
    and u.phone_confirmed_at is not null and public.canonical_us_phone(u.phone) = new.phone) then
    raise exception 'Add and verify your phone to request a call back';
  end if;
  return new;
end $$;
create trigger profiles_guard_verified_phone before insert or update of phone on public.profiles
  for each row execute function public.guard_profile_phone();

create function public.release_deleted_auth_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    update auth.users set phone = null, phone_change = '', phone_confirmed_at = null where id = new.id;
  end if;
  return new;
end $$;
create trigger profiles_release_deleted_auth_phone after update of deleted_at on public.profiles
  for each row execute function public.release_deleted_auth_phone();

update public.profiles p set phone = case when u.phone_confirmed_at is not null
  then public.canonical_us_phone(u.phone) else null end from auth.users u where u.id = p.id;

create function public.process_pending_signup_rewards()
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid;
begin
  for me in select user_id from public.reward_phone_claims where granted_at is null loop
    perform public.grant_verified_signup(me);
  end loop;
end $$;
revoke all on function public.process_pending_signup_rewards() from public, anon, authenticated, service_role;

create function public.signup_rewards_config_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.process_pending_signup_rewards();
  return new;
end $$;
create trigger feature_flags_signup_rewards after update on public.feature_flags
  for each statement execute function public.signup_rewards_config_changed();
create trigger platform_config_signup_rewards after update of environment on public.platform_config
  for each statement execute function public.signup_rewards_config_changed();

-- Cascading account deletion may remove its ledger; independent phone claims never cascade.
create or replace function public.reward_ledger_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists(select 1 from public.profiles where id = old.user_id) then return old; end if;
  raise exception 'reward_ledger is append-only';
end $$;

do $$
declare src text; updated text; me uuid;
begin
  src := pg_get_functiondef('public.get_app_config()'::regprocedure);
  updated := replace(src, '''environment'', c.environment,',
    '''environment'', c.environment, ''rewards'', jsonb_build_object(''enabled'', public.flag_enabled(''rewards_enabled'', auth.uid()), ''signupPoints'', c.reward_signup_points, ''valueOf100PointsCents'', c.value_of_100_points_cents),');
  if src = updated then raise exception 'get_app_config: rewards patch not applied'; end if;
  execute updated;
  for me in select id from auth.users where phone_confirmed_at is not null loop
    perform public.grant_verified_signup(me);
  end loop;
end $$;
