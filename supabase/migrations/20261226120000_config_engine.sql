-- =============================================================================================
-- Phase 13b: versioned configuration and feature flags.
--
-- platform_config stays the single row the app reads. Super Admin changes go through RPCs that
-- validate against a mirror of the table's constraints plus cross-field rules, write an audit row,
-- and either apply immediately or schedule a version for pg_cron. Reverting never edits history:
-- it creates a new version whose value is the old version's `previous`.
--
-- Feature flags are checked inside the RPCs that use them, not only by the UI. Emergency off needs
-- a reason but no fresh code; every other flag change needs a fresh TOTP (13a staff_assert).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config: an environment label for flags, and both sides of the service-fee range.
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column environment text not null default 'production'
    check (environment in ('development', 'staging', 'production')),
  add column service_fee_max_cents integer not null default 100000
    check (service_fee_max_cents between 0 and 1000000),
  add constraint platform_config_fee_range
    check (service_fee_min_cents <= service_fee_max_cents);

comment on column public.platform_config.service_fee_max_cents is
  'Ceiling for the service fee; 13j uses it in the fee slider. 13b only validates the range.';

-- Exact mirror of platform_config constraints. No grants: only validators and apply RPCs use it.
create table public.config_validation
  (like public.platform_config including defaults including constraints);
alter table public.config_validation enable row level security;

-- ---------------------------------------------------------------------------------------------
-- Version history. One active version per key; all changes are Super Admin RPCs.
-- ---------------------------------------------------------------------------------------------
create table public.config_versions (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  value jsonb not null,
  previous jsonb,
  effective_at timestamptz,
  applied_at timestamptz,
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  status text not null default 'active'
    check (status in ('scheduled', 'active', 'superseded', 'cancelled')),
  constraint config_versions_scheduled_or_cancelled
    check ((status in ('scheduled', 'cancelled')) = (effective_at is not null and applied_at is null)),
  constraint config_versions_applied
    check (status in ('active', 'superseded') = (applied_at is not null))
);
create unique index config_versions_one_active on public.config_versions (key) where status = 'active';
create index config_versions_due on public.config_versions (effective_at) where status = 'scheduled';
create index config_versions_history on public.config_versions (key, created_at desc);
alter table public.config_versions enable row level security;

-- ---------------------------------------------------------------------------------------------
-- Validation. Table constraints are enforced by inserting the merged row into the mirror; the
-- cross-field rules below cover relationships the table cannot express on one column.
-- ---------------------------------------------------------------------------------------------
create or replace function public.config_validate(p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  base jsonb;
  merged jsonb;
  k text;
  max_review_value integer;
begin
  lock table public.config_validation in exclusive mode;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    return jsonb_build_object('ok', false, 'code', 'validation_failed', 'message', 'No config keys supplied.');
  end if;
  select to_jsonb(c) into base from public.platform_config c limit 1;

  for k in select jsonb_object_keys(p_changes) as key loop
    if k in ('id', 'updated_at') or not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'platform_config' and column_name = k) then
      return jsonb_build_object('ok', false, 'code', 'validation_failed',
                                'message', format('Unknown config key: %s', k));
    end if;
  end loop;
  merged := base || p_changes;

  -- Bid floor must stay strictly below Book now (both families in use today).
  if (merged ->> 'bid_floor_bps')::integer >= (merged ->> 'bid_cap_bps')::integer
     or (merged ->> 'auction_floor_bps')::integer >= (merged ->> 'auction_cap_bps')::integer then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'The bid floor must be below Book now.');
  end if;
  -- New-owner review threshold sits inside the allowed item-value range.
  select max(t.max_value_cents) into max_review_value
    from public.listing_value_tiers t where t.outcome = 'review' and t.max_value_cents is not null;
  if max_review_value is not null
     and (merged ->> 'new_owner_review_value_cents')::integer >= max_review_value then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'The review value must be below the maximum item value.');
  end if;
  -- Min fee <= max fee and per-refund <= daily are table constraints, but check them here too so
  -- the RPC returns a stable code even if a future constraint is renamed.
  if (merged ->> 'service_fee_min_cents')::integer > (merged ->> 'service_fee_max_cents')::integer
     or (merged ->> 'default_admin_refund_limit_cents')::integer
        > (merged ->> 'default_admin_refund_daily_limit_cents')::integer then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'A minimum cannot exceed its maximum.');
  end if;

  begin
    delete from public.config_validation;
    insert into public.config_validation
      select (jsonb_populate_record(null::public.config_validation, merged)).*;
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'validation_failed', 'message', sqlerrm);
  end;
  return jsonb_build_object('ok', true, 'before', base, 'after', merged);
end $$;

-- Internal: writes one validated value using jsonb_populate_record so integers, booleans, arrays and
-- jsonb columns all keep their real types instead of being cast through text.
create or replace function public.config_set_column(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  execute format('update public.platform_config c set %I = '
                 || '(jsonb_populate_record(c, jsonb_build_object(%L, $1::jsonb))).%I, '
                 || 'updated_at = now() where c.id', p_key, p_key, p_key)
    using p_value;
end $$;

-- Internal: queue or apply a validated change. Assumes staff_assert already passed.
create or replace function public.config_change(
  p_key text, p_value jsonb, p_reason text, p_effective_at timestamptz,
  p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  checked jsonb;
  before_value jsonb;
  version_id uuid;
begin
  if nullif(btrim(coalesce(p_key, '')), '') is null
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  checked := public.config_validate(jsonb_build_object(p_key, p_value));
  if not (checked ->> 'ok')::boolean then
    perform public.write_admin_audit(p_actor, p_action, 'Configuration',
      p_entity_type => 'platform_config', p_entity_id => p_key, p_new => p_value,
      p_reason => p_reason, p_result => 'refused');
    return checked;
  end if;
  select to_jsonb(c) -> p_key into before_value from public.platform_config c limit 1;

  if p_effective_at is not null then
    insert into public.config_versions (key, value, previous, effective_at, reason, created_by, status)
    values (p_key, p_value, before_value, p_effective_at, p_reason, p_actor, 'scheduled')
    returning id into version_id;
    perform public.write_admin_audit(p_actor, p_action, 'Configuration', 'platform_config', p_key,
      jsonb_build_object('value', before_value), jsonb_build_object('value', p_value, 'effectiveAt', p_effective_at),
      p_reason);
    return jsonb_build_object('ok', true, 'versionId', version_id, 'status', 'scheduled');
  end if;

  -- Supersede first: config_versions allows only one active row per key.
  update public.config_versions set status = 'superseded'
   where key = p_key and status = 'active';
  insert into public.config_versions (key, value, previous, reason, created_by, status, applied_at)
  values (p_key, p_value, before_value, p_reason, p_actor, 'active', now())
  returning id into version_id;
  perform public.config_set_column(p_key, p_value);
  perform public.write_admin_audit(p_actor, p_action, 'Configuration', 'platform_config', p_key,
    jsonb_build_object('value', before_value), jsonb_build_object('value', p_value), p_reason);
  return jsonb_build_object('ok', true, 'versionId', version_id, 'status', 'active');
end $$;

-- Internal: apply one due version. The audit row records the value actually replaced, which may
-- differ from `previous` if another change happened after this version was scheduled.
create or replace function public.config_apply_version(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.config_versions;
  checked jsonb;
  before_value jsonb;
begin
  select * into v from public.config_versions where id = p_id for update;
  if v.id is null or v.status <> 'scheduled' or v.effective_at > now() then
    return jsonb_build_object('ok', false, 'code', 'version_not_pending');
  end if;
  checked := public.config_validate(jsonb_build_object(v.key, v.value));
  if not (checked ->> 'ok')::boolean then
    perform public.write_admin_audit(v.created_by, 'config_apply_failed', 'Configuration',
      'config_version', p_id::text, null, v.value, v.reason, 'failed');
    return checked;
  end if;
  before_value := checked -> 'before' -> v.key;
  begin
    perform public.config_set_column(v.key, v.value);
  exception when others then
    perform public.write_admin_audit(v.created_by, 'config_apply_failed', 'Configuration',
      'config_version', p_id::text, null, v.value, v.reason, 'failed');
    return jsonb_build_object('ok', false, 'code', 'validation_failed', 'message', sqlerrm);
  end;
  update public.config_versions set status = 'superseded'
   where key = v.key and status = 'active';
  update public.config_versions set previous = before_value, status = 'active', applied_at = now()
   where id = p_id;
  perform public.write_admin_audit(v.created_by, 'config_applied', 'Configuration',
    'config_version', p_id::text, jsonb_build_object('value', before_value), v.value, v.reason);
  return jsonb_build_object('ok', true, 'versionId', p_id, 'status', 'active');
end $$;

-- pg_cron calls this every minute (see the _extension_ migration). Tests call it directly.
create or replace function public.config_apply_due_versions()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v record;
  applied integer := 0;
begin
  for v in select id from public.config_versions
            where status = 'scheduled' and effective_at <= now()
            order by effective_at, created_at
  loop
    if (public.config_apply_version(v.id) ->> 'ok')::boolean then applied := applied + 1; end if;
  end loop;
  return applied;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Super Admin config RPCs. All use 13a's signed AAL2 + fresh TOTP check.
-- ---------------------------------------------------------------------------------------------
create or replace function public.config_set(
  p_key text, p_value jsonb, p_reason text, p_effective_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'config_changed', 'Configuration');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or nullif(btrim(coalesce(p_key, '')), '') is null
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or p_effective_at is not null and p_effective_at <= now() then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'config_changed', 'Configuration',
      p_entity_type => 'platform_config', p_entity_id => p_key, p_reason => p_reason,
      p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  return public.config_change(p_key, p_value, btrim(p_reason), p_effective_at,
    (authz ->> 'staff')::uuid, 'config_changed');
end $$;

create or replace function public.config_revert(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'config_reverted', 'Configuration');
  v public.config_versions;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'config_reverted', 'Configuration',
      p_entity_id => p_id::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v from public.config_versions where id = p_id;
  if v.id is null or v.previous is null or v.status not in ('active', 'superseded') then
    return jsonb_build_object('ok', false, 'code', 'config_not_found');
  end if;
  return public.config_change(v.key, v.previous, btrim(p_reason), null,
    (authz ->> 'staff')::uuid, 'config_reverted');
end $$;

create or replace function public.config_cancel_scheduled(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'config_change_cancelled', 'Configuration');
  v public.config_versions;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'config_change_cancelled', 'Configuration',
      p_entity_id => p_id::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into v from public.config_versions where id = p_id for update;
  if v.id is null or v.status <> 'scheduled' then
    return jsonb_build_object('ok', false, 'code', 'version_not_pending');
  end if;
  update public.config_versions set status = 'cancelled' where id = p_id;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'config_change_cancelled', 'Configuration',
    'config_version', p_id::text, jsonb_build_object('value', v.value, 'effectiveAt', v.effective_at),
    jsonb_build_object('status', 'cancelled'), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'cancelled');
end $$;

create or replace function public.config_history(p_key text default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.is_super_admin() then coalesce(jsonb_agg(jsonb_build_object(
      'id', v.id, 'key', v.key, 'value', v.value, 'previous', v.previous,
      'effectiveAt', v.effective_at, 'appliedAt', v.applied_at, 'reason', v.reason,
      'createdBy', v.created_by, 'createdAt', v.created_at, 'status', v.status)
      order by v.created_at desc), '[]'::jsonb) else '[]'::jsonb end
  from public.config_versions v where p_key is null or v.key = p_key;
$$;

-- ---------------------------------------------------------------------------------------------
-- Feature flags. Environment comes from platform_config.environment; rollout is a stable hash so
-- one user sees the same experience on every request.
-- ---------------------------------------------------------------------------------------------
create table public.feature_flags (
  key text primary key,
  enabled boolean not null default false,
  environment text not null default 'all'
    check (environment in ('all', 'development', 'staging', 'production')),
  rollout_percent integer not null default 100 check (rollout_percent between 0 and 100),
  starts_at timestamptz,
  ends_at timestamptz,
  emergency_off boolean not null default false,
  emergency_reason text,
  updated_at timestamptz not null default now(),
  constraint feature_flags_window check (ends_at is null or starts_at is null or ends_at > starts_at),
  constraint feature_flags_emergency_reason
    check (emergency_off = (emergency_reason is not null))
);
alter table public.feature_flags enable row level security;

insert into public.feature_flags (key, enabled) values
  ('auction_enabled', true), ('delivery_enabled', true), ('insurance_enabled', true),
  ('ai_listing_draft', true), ('places_autocomplete', true),
  ('rewards_enabled', false), ('referral_enabled', false);

create or replace function public.flag_enabled(p_key text, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select f.enabled and not f.emergency_off
       and (f.environment = 'all' or f.environment = (select c.environment from public.platform_config c limit 1))
       and (f.starts_at is null or now() >= f.starts_at)
       and (f.ends_at is null or now() < f.ends_at)
       and (f.rollout_percent >= 100
            or abs((('x' || md5(p_key || ':' || coalesce(p_user::text, 'anon')))::bit(32)::integer)::bigint) % 100
               < f.rollout_percent)
      from public.feature_flags f where f.key = p_key), false);
$$;

create or replace function public.flag_set(
  p_key text, p_enabled boolean, p_environment text, p_rollout_percent integer,
  p_starts_at timestamptz default null, p_ends_at timestamptz default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'flag_changed', 'Feature flags');
  before_value jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or nullif(btrim(coalesce(p_key, '')), '') is null
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or p_environment not in ('all', 'development', 'staging', 'production')
     or p_rollout_percent is null or p_rollout_percent not between 0 and 100
     or p_ends_at is not null and p_starts_at is not null and p_ends_at <= p_starts_at then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'flag_changed', 'Feature flags',
      p_entity_type => 'feature_flag', p_entity_id => p_key, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select to_jsonb(f) into before_value from public.feature_flags f where f.key = p_key;
  if before_value is null then return jsonb_build_object('ok', false, 'code', 'config_not_found'); end if;
  update public.feature_flags set enabled = p_enabled, environment = p_environment,
    rollout_percent = p_rollout_percent, starts_at = p_starts_at, ends_at = p_ends_at,
    emergency_off = false, emergency_reason = null, updated_at = now()
   where key = p_key;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'flag_changed', 'Feature flags',
    'feature_flag', p_key, before_value, jsonb_build_object('enabled', p_enabled,
      'environment', p_environment, 'rolloutPercent', p_rollout_percent), btrim(p_reason));
  return jsonb_build_object('ok', true, 'enabled', public.flag_enabled(p_key, (authz ->> 'staff')::uuid));
end $$;

-- Emergency off: AAL2 and a reason, deliberately no fresh code so it works during an incident.
create or replace function public.flag_emergency_off(p_key text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'flag_emergency_off', 'Feature flags');
  before_value jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or nullif(btrim(coalesce(p_key, '')), '') is null
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'flag_emergency_off', 'Feature flags',
      p_entity_type => 'feature_flag', p_entity_id => p_key, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select to_jsonb(f) into before_value from public.feature_flags f where f.key = p_key;
  if before_value is null then return jsonb_build_object('ok', false, 'code', 'config_not_found'); end if;
  update public.feature_flags set emergency_off = true, emergency_reason = btrim(p_reason),
    updated_at = now() where key = p_key;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'flag_emergency_off', 'Feature flags',
    'feature_flag', p_key, before_value,
    jsonb_build_object('emergencyOff', true, 'reason', btrim(p_reason)), btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.flag_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.is_super_admin() then coalesce(jsonb_agg(jsonb_build_object(
      'key', f.key, 'enabled', f.enabled, 'environment', f.environment,
      'rolloutPercent', f.rollout_percent, 'startsAt', f.starts_at, 'endsAt', f.ends_at,
      'emergencyOff', f.emergency_off, 'emergencyReason', f.emergency_reason)
      order by f.key), '[]'::jsonb) else '[]'::jsonb end from public.feature_flags f;
$$;

-- Feature entry points for planned modules (13k). Every one of them asks the database, never the UI.
create or replace function public.feature_gate(p_key text, p_user uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.flag_enabled(p_key, p_user) then jsonb_build_object('ok', true)
              else jsonb_build_object('ok', false, 'code', 'feature_disabled') end;
$$;
create or replace function public.rewards_access(p_user uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.feature_gate('rewards_enabled', p_user);
$$;
create or replace function public.referral_access(p_user uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.feature_gate('referral_enabled', p_user);
$$;

-- ---------------------------------------------------------------------------------------------
-- Flag checks inside the RPCs that use the features. Existing RPCs keep their signatures.
-- ---------------------------------------------------------------------------------------------
create or replace function public.place_bid(target uuid, p_amount_cents integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.flag_enabled('auction_enabled', auth.uid()) then
    perform public.raise_code('feature_disabled');
  end if;
  perform public.refuse_if_unpaid_balance((select auth.uid()));
  return public.place_bid_unchecked(target, p_amount_cents);
end;
$$;

create or replace function public.auction_start_payment(target uuid, renter uuid, p_session_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.flag_enabled('auction_enabled', auth.uid()) then
    perform public.raise_code('feature_disabled');
  end if;
  perform public.refuse_if_unpaid_balance(renter);
  return public.auction_start_payment_unchecked(target, renter, p_session_expires_at);
end;
$$;

-- Every auction insert (including service-role callers) obeys the kill switch.
create function public.auctions_feature_flag() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not public.flag_enabled('auction_enabled', new.owner_id) then
    raise exception 'feature_disabled' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger auctions_feature_flag before insert on public.auctions
  for each row execute function public.auctions_feature_flag();

create or replace function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null, delivery_unit text default null,
  delivery_postal_code text default null, drop_off_slot uuid default null, return_slot uuid default null,
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pickup_at timestamptz := pickup_window;
begin
  if handoff = 'delivery' and not public.flag_enabled('delivery_enabled', renter) then
    perform public.raise_code('feature_disabled');
  end if;
  perform public.refuse_if_unpaid_balance(renter);
  if renter is not null and (select count(*) from public.bookings x where x.renter_id = renter
       and x.created_at > now() - interval '1 hour') >= (select c.booking_rate_limit_per_hour from public.platform_config c) then
    perform public.raise_code('rate_limited');
  end if;
  if coalesce(quote ? 'auction', false) then
    if handoff is distinct from 'pickup' then
      perform public.raise_code('pickup_only');
    end if;
  else
    if pickup_at is null and drop_off_slot is not null then
      select (s.slot_date + s.window_start) at time zone public.listing_tz(target) into pickup_at
        from public.delivery_slots s where s.id = drop_off_slot and s.listing_id = target;
    end if;
    perform public.listing_booking_rules_check(target, start_date, end_date, pickup_at);
  end if;
  return public.create_booking_unchecked(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code, drop_off_slot,
    return_slot, pickup_window, return_window);
end;
$$;

create or replace function public.get_quote_inputs(target uuid, start_date date, end_date date,
                                                    delivery_zip text default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'listingId', l.id,
    'dailyRateCents', pr.daily_rate_cents,
    'totalUnits', pr.quantity,
    'unitsAvailable', public.listing_units_available(l.id, start_date, end_date),
    'itemValueCents', l.item_value_cents,
    'discountTiers', coalesce((select jsonb_agg(jsonb_build_object('minDays', d.min_days,
                                                                      'percentOffBps', d.percent_off_bps)
                                                  order by d.min_days)
                                   from public.listing_discount_tiers d where d.listing_id = l.id), '[]'::jsonb),
    'deliveryEnabled', h.delivery_enabled and public.flag_enabled('delivery_enabled', auth.uid()),
    'tripFeeCents', h.trip_fee_cents,
    'roundTripDiscountBps', nullif(h.round_trip_discount_bps, 0),
    'installationOffered', h.installation_offered,
    'installationFeeCents', h.installation_fee_cents,
    'deliveryZipCheck', case when delivery_zip is null then null
                             else public.listing_delivery_zip_check(l.id, delivery_zip) end,
    'blockedRanges', coalesce((select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on)
                                                  order by a.starts_on)
                                   from public.listing_availability a
                                  where a.listing_id = l.id and a.kind = 'blocked'
                                    and a.starts_on <= public.rental_last_day(start_date, end_date)
                                    and a.ends_on >= start_date), '[]'::jsonb),
    'config', jsonb_build_object(
      'serviceFeeBps', cfg.service_fee_bps,
      'serviceFeeMinCents', cfg.service_fee_min_cents,
      'serviceFeeMaxCents', cfg.service_fee_max_cents,
      'taxRateBps', cfg.tax_rate_bps,
      'taxBase', cfg.tax_base,
      'taxIncludesProtection', cfg.tax_includes_protection,
      'taxIncludesInstallation', cfg.tax_includes_installation,
      'holdAmountCents', public.hold_for_item_value(l.item_value_cents),
      'maxRentalDays', cfg.max_rental_days,
      'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
      'protectionRateBps', cfg.protection_rate_bps,
      'protectionCoverageCents', cfg.protection_coverage_cents,
      'protectionOffered', cfg.protection_offered,
      'protectionPricingMode', cfg.protection_pricing_mode,
      'protectionItemValueBps', cfg.protection_item_value_bps,
      'protectionMinCents', cfg.protection_min_cents,
      'damageWaiverDeductibleCents', cfg.damage_waiver_deductible_cents,
      'bookingHoldMinutes', cfg.booking_hold_minutes,
      'cancelFullRefundHours', cfg.cancel_full_refund_hours,
      'holdLeadHours', cfg.hold_lead_hours)
  )
  from public.listings l
  join public.listing_pricing pr on pr.listing_id = l.id
  join public.listing_handoff h on h.listing_id = l.id
  cross join public.platform_config cfg
  where l.id = target and l.status = 'published';
$$;

create or replace function public.protection_available(p_value integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select c.protection_offered and public.flag_enabled('insurance_enabled', auth.uid())
     and coalesce(p_value, 0) > c.damage_waiver_deductible_cents
    from public.platform_config c limit 1;
$$;

create or replace function public.ai_draft_reserve(target uuid, p_photo_count integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  usage_id uuid;
begin
  if not public.flag_enabled('ai_listing_draft', me) then
    perform public.raise_code('feature_disabled');
  end if;
  if me is null then
    perform public.raise_code('unauthorized');
  end if;
  if p_photo_count is null or p_photo_count < 1 then
    perform public.raise_code('invalid_request');
  end if;
  if not exists (select 1 from public.listings l where l.id = target and l.owner_id = me and l.status <> 'archived') then
    perform public.raise_code('listing_not_found');
  end if;
  select * into cfg from public.platform_config limit 1;
  if (select count(*) from public.ai_draft_usage u
       where u.user_id = me and u.created_at > now() - interval '24 hours') >= cfg.ai_draft_daily_limit then
    perform public.raise_code('ai_daily_limit');
  end if;
  if (select count(*) from public.ai_draft_usage u
       where u.listing_id = target and u.status <> 'failed') >= cfg.ai_draft_max_regenerations + 1 then
    perform public.raise_code('ai_listing_limit');
  end if;
  insert into public.ai_draft_usage (user_id, listing_id, model, photo_count)
  values (me, target, cfg.ai_draft_model, p_photo_count)
  returning id into usage_id;
  return jsonb_build_object('usageId', usage_id, 'model', cfg.ai_draft_model,
                            'timeoutSeconds', cfg.ai_draft_timeout_seconds);
end;
$$;

create or replace function public.places_rate_hit(p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  win timestamptz := date_trunc('minute', now());
  cap integer;
  used integer;
begin
  if not public.flag_enabled('places_autocomplete', auth.uid()) then
    return false;
  end if;
  select places_rate_limit_per_minute into cap from public.platform_config limit 1;
  delete from public.places_usage where window_start < now() - interval '1 hour';
  insert into public.places_usage (key, window_start, hits) values (left(p_key, 80), win, 1)
  on conflict (key, window_start) do update set hits = public.places_usage.hits + 1
  returning hits into used;
  return used <= cap;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Expose environment + current flag states to the app without exposing flag management tables.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'environment', c.environment,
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
    'featureFlags', coalesce((select jsonb_object_agg(f.key, public.flag_enabled(f.key, null))
                                from public.feature_flags f), '{}'::jsonb),
    'security', jsonb_build_object('staffMfaRequired', true, 'reauthMinutes', c.staff_reauth_minutes,
                                   'idleTimeoutMinutes', c.staff_idle_timeout_minutes),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object(
      'photos', jsonb_build_object(
        'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
        'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
      'pricing', jsonb_build_object(
        'maxRentalDays', c.max_rental_days, 'weeklyDiscountMinDays', c.weekly_discount_min_days,
        'monthlyDiscountMinDays', c.monthly_discount_min_days, 'maxDiscountBps', c.max_discount_bps,
        'suggestedRateBps', c.suggested_rate_bps, 'suggestedRateMinCents', c.suggested_rate_min_cents,
        'ownerFeeBps', c.owner_fee_bps),
      'window', jsonb_build_object(
        'maxAdvanceDays', c.listing_max_advance_days, 'maxOpenDays', c.listing_max_open_days,
        'noticeOptions', to_jsonb(c.listing_notice_options), 'sameDayMinLeadMinutes', c.same_day_min_lead_minutes,
        'closeReminderDays', c.listing_close_reminder_days, 'maxBlockedRanges', c.max_blocked_ranges),
      'handoff', jsonb_build_object(
        'presets', c.handoff_presets, 'pickupSlotMinutes', c.pickup_window_minutes,
        'deliverySlotMinutes', c.delivery_slot_minutes, 'defaultSlotCapacity', c.default_slot_capacity,
        'maxSlotCapacity', c.max_slot_capacity, 'maxTurnaroundDays', c.max_turnaround_days,
        'maxDeliveryFeeCents', c.max_delivery_fee_cents,
        'defaultDeliveryRadiusMiles', c.default_delivery_radius_miles,
        'maxDeliveryRadiusMiles', c.max_delivery_radius_miles,
        'maxInstallationFeeCents', c.max_installation_fee_cents),
      'review', jsonb_build_object('newOwnerListings', c.new_owner_review_listings,
                                   'newOwnerValueCents', c.new_owner_review_value_cents),
      'bidding', jsonb_build_object(
        'minStartDays', c.bid_min_start_days, 'floorBps', c.bid_floor_bps, 'capBps', c.bid_cap_bps,
        'incrementCents', c.bid_increment_cents, 'stepBps', c.bid_step_bps,
        'stepMinCents', c.bid_step_min_cents, 'maxBidsPerBidder', c.auction_max_bids_per_bidder,
        'autoBidEnabled', c.auction_auto_bid_enabled, 'visibility', c.auction_visibility,
        'closeBeforePickupHours', c.bid_close_before_pickup_hours,
        'antiSnipeWindowSeconds', c.auction_extension_window_seconds,
        'antiSnipeExtensionSeconds', c.auction_extension_seconds,
        'antiSnipeMaxSeconds', c.auction_max_extension_seconds)),
    'places', jsonb_build_object('minChars', c.places_min_chars, 'debounceMs', c.places_debounce_ms,
                                 'countries', to_jsonb(c.places_country_codes)))
  from public.platform_config c limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants. Tables are never writable from the API; management is RPC-only.
-- ---------------------------------------------------------------------------------------------
revoke all on public.config_versions, public.config_validation, public.feature_flags
  from public, anon, authenticated;
revoke all on function
  public.config_validate(jsonb), public.config_set_column(text, jsonb),
  public.config_change(text, jsonb, text, timestamptz, uuid, text),
  public.config_apply_version(uuid), public.config_apply_due_versions()
  from public, anon, authenticated;
grant execute on function public.config_validate(jsonb) to service_role;
grant execute on function public.config_change(text, jsonb, text, timestamptz, uuid, text) to service_role;
grant execute on function public.config_apply_version(uuid) to service_role;
grant execute on function public.config_apply_due_versions() to service_role;
grant execute on function public.flag_enabled(text, uuid) to anon, authenticated, service_role;
grant execute on function public.feature_gate(text, uuid) to anon, authenticated, service_role;
grant execute on function public.rewards_access(uuid), public.referral_access(uuid)
  to anon, authenticated, service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'config_set(text,jsonb,text,timestamptz)', 'config_revert(uuid,text)',
    'config_cancel_scheduled(uuid,text)', 'config_history(text)',
    'flag_set(text,boolean,text,integer,timestamptz,timestamptz,text)',
    'flag_emergency_off(text,text)', 'flag_list()']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

comment on function public.flag_enabled(text, uuid) is
  'DB-side feature gate. Called inside feature RPCs; the client is never the source of truth.';
comment on function public.config_apply_due_versions() is 'pg_cron entry point for scheduled config versions.';
