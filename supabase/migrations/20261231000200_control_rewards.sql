-- =============================================================================================
-- Phase 13j/13k: Super Admin control-center reads and rewards/referrals database contracts.
-- Uses the existing staff_assert / write_admin_audit / config engine / feature flags. Nothing here
-- redefines those functions or reads a Vault secret. Every staff RPC asserts first, refuses with
-- {ok:false,code}, audits, and returns camelCase JSON. Money values come from platform_config.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config-backed rewards rules. The mirror keeps config_validate's constraint checks in step.
-- 100 points = $1 means value_of_100_points_cents = 100 (one cent per point) by default.
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column if not exists value_of_100_points_cents integer not null default 100
    check (value_of_100_points_cents between 1 and 100000),
  add column if not exists reward_signup_points integer not null default 500
    check (reward_signup_points between 0 and 100000),
  add column if not exists reward_referral_points integer not null default 500
    check (reward_referral_points between 0 and 100000),
  add column if not exists reward_multiplier_bps integer not null default 10000
    check (reward_multiplier_bps between 0 and 50000),
  add column if not exists reward_monthly_cap_points integer not null default 10000
    check (reward_monthly_cap_points >= 0),
  add column if not exists reward_expiry_days integer not null default 365
    check (reward_expiry_days between 1 and 3650);

alter table public.config_validation
  add column if not exists value_of_100_points_cents integer not null default 100
    check (value_of_100_points_cents between 1 and 100000),
  add column if not exists reward_signup_points integer not null default 500
    check (reward_signup_points between 0 and 100000),
  add column if not exists reward_referral_points integer not null default 500
    check (reward_referral_points between 0 and 100000),
  add column if not exists reward_multiplier_bps integer not null default 10000
    check (reward_multiplier_bps between 0 and 50000),
  add column if not exists reward_monthly_cap_points integer not null default 10000
    check (reward_monthly_cap_points >= 0),
  add column if not exists reward_expiry_days integer not null default 365
    check (reward_expiry_days between 1 and 3650);

-- Presentation group only; the authoritative values remain in platform_config/config_versions.
create or replace function public.config_group(p_key text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_key like 'reward%' or p_key like '%points%' then 'rewards'
    when p_key like 'staff%' or p_key like '%refund_limit%' or p_key like 'default_admin_refund%' then 'staff'
    when p_key like '%tax%' then 'tax'
    when p_key like '%delivery%' then 'delivery'
    when p_key like '%bid%' or p_key like '%auction%' then 'bidding'
    when p_key like '%protection%' or p_key like '%damage%' or p_key like '%insurance%' then 'protection'
    when p_key like '%fee%' or p_key like '%commission%' then 'fees'
    when p_key like '%photo%' or p_key like '%listing%' or p_key like '%review%'
      or p_key like '%window%' or p_key like '%value%' then 'listings'
    else 'platform'
  end;
$$;
revoke all on function public.config_group(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Reward state. Ledger is append-only; balances are the derived, lockable summary.
-- ---------------------------------------------------------------------------------------------
create table if not exists public.reward_balances (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  points integer not null default 0 check (points >= 0),
  held_points integer not null default 0 check (held_points >= 0),
  lifetime_points integer not null default 0 check (lifetime_points >= 0),
  referrals integer not null default 0 check (referrals >= 0),
  status text not null default 'active' check (status in ('active', 'held', 'suspended')),
  last_activity timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.reward_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('award', 'campaign', 'signup', 'referral', 'redeem', 'hold',
                                     'release', 'expiry', 'adjustment')),
  points integer not null,
  balance_after integer not null check (balance_after >= 0),
  cost_cents integer check (cost_cents is null or cost_cents >= 0),
  reason text,
  campaign text,
  staff_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists reward_ledger_user_at on public.reward_ledger (user_id, created_at desc);
create index if not exists reward_ledger_kind on public.reward_ledger (kind, created_at desc);

create table if not exists public.reward_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  points integer not null check (points > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'active', 'paused', 'ended')),
  created_at timestamptz not null default now(),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create or replace function public.reward_ledger_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'reward_ledger is append-only';
end $$;
drop trigger if exists reward_ledger_append_only on public.reward_ledger;
create trigger reward_ledger_append_only
  before update or delete on public.reward_ledger
  for each row execute function public.reward_ledger_append_only();

alter table public.reward_balances enable row level security;
alter table public.reward_ledger enable row level security;
alter table public.reward_campaigns enable row level security;
revoke all on public.reward_balances, public.reward_ledger, public.reward_campaigns
  from anon, authenticated, service_role;

-- Internal: cents for a point award, always read from config, never from a client.
create or replace function public.reward_cost_cents(p_points integer)
returns integer language sql stable security definer set search_path = '' as $$
  select round(c.value_of_100_points_cents::numeric * greatest(coalesce(p_points, 0), 0) / 100.0)::integer
    from public.platform_config c limit 1;
$$;
revoke all on function public.reward_cost_cents(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Phase 13j: control-center reads. Replaced staff functions keep their old behaviour but use the
-- exact argument names the portal calls with (p_user, p_limit, p_daily).
-- ---------------------------------------------------------------------------------------------
drop function if exists public.staff_set_role_status(uuid, text, text, text);
drop function if exists public.staff_set_refund_limit(uuid, integer, integer, text);

create function public.staff_set_role_status(
  p_user uuid, p_role text, p_status text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_access_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  before_value jsonb;
  after_value jsonb;
  s public.staff_members;
  new_role text;
  new_status text;
  active_supers integer;
  default_per integer;
  default_daily integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_user = actor then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'staff_self_change');
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  select * into s from public.staff_members where user_id = p_user;
  if s.user_id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  new_role := coalesce(p_role, s.role);
  new_status := coalesce(p_status, s.status);
  if new_role not in ('admin', 'super_admin')
     or new_status not in ('invited', 'active', 'disabled') then
    return jsonb_build_object('ok', false, 'code', 'invalid_access');
  end if;
  select count(*) into active_supers from public.staff_members
   where role = 'super_admin' and status = 'active' and user_id <> p_user;
  if active_supers = 0 and s.role = 'super_admin' and s.status = 'active'
     and (new_role <> 'super_admin' or new_status <> 'active') then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'last_super_admin');
  end if;
  select c.default_admin_refund_limit_cents, c.default_admin_refund_daily_limit_cents
    into default_per, default_daily from public.platform_config c limit 1;
  before_value := jsonb_build_object('role', s.role, 'status', s.status);
  update public.staff_members set role = new_role, status = new_status,
    refund_limit_cents = case when new_role = 'super_admin' then null
                              else coalesce(s.refund_limit_cents, default_per) end,
    refund_daily_limit_cents = case when new_role = 'super_admin' then null
                                    else coalesce(s.refund_daily_limit_cents, default_daily) end
   where user_id = p_user;
  if new_status = 'disabled' then
    update auth.users set banned_until = now() where id = p_user;
  elsif s.status = 'disabled' then
    update auth.users set banned_until = null where id = p_user;
  end if;
  after_value := jsonb_build_object('role', new_role, 'status', new_status);
  perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff', 'staff_member',
    p_user::text, before_value, after_value, p_reason);
  return jsonb_build_object('ok', true, 'role', new_role, 'status', new_status);
end $$;

create function public.staff_set_refund_limit(
  p_user uuid, p_limit integer, p_daily integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_limits_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.staff_members;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' or p_user = actor
     or p_limit is null or p_limit <= 0
     or p_daily is null or p_daily < p_limit
     or nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit(actor, 'staff_limits_changed', 'Staff',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden_or_invalid');
  end if;
  select * into s from public.staff_members where user_id = p_user;
  if s.user_id is null or s.role <> 'admin' or s.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'not_active_admin');
  end if;
  update public.staff_members set refund_limit_cents = p_limit,
    refund_daily_limit_cents = p_daily where user_id = p_user;
  perform public.write_admin_audit(actor, 'staff_limits_changed', 'Staff', 'staff_member',
    p_user::text, jsonb_build_object('perCents', s.refund_limit_cents,
                                     'dailyCents', s.refund_daily_limit_cents),
    jsonb_build_object('perCents', p_limit, 'dailyCents', p_daily), p_reason);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.staff_config_rows(p_group text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'config_rows_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cap integer := public.admin_page_size(200);
  wanted text := nullif(btrim(coalesce(p_group, '')), '');
  col record;
  value jsonb;
  v_by uuid;
  v_at timestamptz;
  v_status text;
  v_version integer;
  items jsonb := '[]'::jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'config_rows_viewed', 'Configuration',
      p_reason => p_group, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  for col in
    select c.column_name from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = 'platform_config'
       and c.column_name not in ('id', 'updated_at')
     order by c.ordinal_position
  loop
    continue when wanted is not null and lower(public.config_group(col.column_name)) <> lower(wanted);
    execute format('select to_jsonb(c) -> %L from public.platform_config c limit 1', col.column_name)
      into value;
    select v.created_by, v.created_at, v.status,
           (select count(*)::integer from public.config_versions x
             where x.key = col.column_name and x.status in ('active', 'superseded'))
      into v_by, v_at, v_status, v_version
      from public.config_versions v where v.key = col.column_name
      order by case when v.status = 'active' then 0 when v.status = 'scheduled' then 1 else 2 end,
               v.created_at desc
      limit 1;
    items := items || jsonb_build_array(jsonb_build_object(
      'key', col.column_name, 'value', value, 'version', coalesce(v_version, 0),
      'changedBy', v_by, 'changedAt', v_at, 'group', public.config_group(col.column_name)));
    if jsonb_array_length(items) >= cap then exit; end if;
  end loop;
  perform public.write_admin_audit(actor, 'config_rows_viewed', 'Configuration',
    btrim(coalesce(p_group, 'all')));
  return jsonb_build_object('ok', true, 'items', items);
end $$;

create or replace function public.staff_staff_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'staff_list_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'staff_list_viewed', 'Staff', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'staff_list_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'userId', s.user_id, 'email', u.email, 'role', s.role, 'status', s.status,
      'refundLimitCents', s.refund_limit_cents,
      'refundDailyLimitCents', s.refund_daily_limit_cents,
      'lastSignInAt', s.last_sign_in_at) order by s.role, s.user_id)
     from public.staff_members s left join auth.users u on u.id = s.user_id), '[]'::jsonb));
end $$;

create or replace function public.staff_audit(p_module text, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'audit_viewed', 'Audit');
  actor uuid := (authz ->> 'staff')::uuid;
  cap integer := public.admin_page_size(p_limit);
  wanted text := nullif(btrim(coalesce(p_module, '')), '');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'audit_viewed', 'Audit',
      p_reason => p_module, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'audit_viewed', 'Audit', btrim(coalesce(p_module, 'all')));
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(x.item order by x.at desc, x.id desc) from (
      select u.at, u.id, u.item from (
        select a.created_at as at, a.id::text as id, jsonb_build_object(
          'id', a.id, 'at', a.created_at, 'staffEmail', u.email, 'action', a.action,
          'module', a.module, 'entityType', a.entity_type, 'entityId', a.entity_id,
          'result', a.result, 'reason', a.reason) as item
          from public.admin_audit_log a left join auth.users u on u.id = a.staff_user
         where wanted is null or lower(a.module) = lower(wanted)
        union all
        select r.created_at as at, r.id::text as id, jsonb_build_object(
          'id', r.id, 'at', r.created_at, 'staffEmail', u.email, 'action', 'approval_pending',
          'module', 'approvals', 'entityType', r.kind, 'entityId', r.entity_id,
          'result', 'pending', 'reason', r.reason) as item
          from public.approval_requests r left join auth.users u on u.id = r.requested_by
         where r.status = 'pending'
           and lower(wanted) in ('approvals', 'approval', 'approval_requests')
      ) u order by u.at desc, u.id desc limit cap
    ) x), '[]'::jsonb));
end $$;

-- Browser-safe Run now entry point: applies due versions through the existing config engine.
create or replace function public.staff_run_config_versions()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'health_job_run', 'System health');
  actor uuid := (authz ->> 'staff')::uuid;
  applied integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'health_job_run', 'System health', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  applied := public.config_apply_due_versions();
  perform public.write_admin_audit(actor, 'health_job_run', 'System health',
    p_entity_type => 'cron_job', p_entity_id => 'apply-config-versions',
    p_new => jsonb_build_object('applied', applied));
  return jsonb_build_object('ok', true, 'applied', applied);
end $$;

create or replace function public.staff_health()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'health_viewed', 'System health');
  actor uuid := (authz ->> 'staff')::uuid;
  due integer;
  active_versions integer;
  cron_count integer := 0;
  cron_status text := 'unavailable';
  cron_detail text := 'pg_cron is not available here';
  webhooks integer;
  webhook_failures integer;
  webhook_last timestamptz;
  email_pending integer;
  email_failed integer;
  sessions_stale integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'health_viewed', 'System health', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  select count(*) filter (where status = 'scheduled' and effective_at <= now()),
         count(*) filter (where status = 'active')
    into due, active_versions from public.config_versions;
  if to_regclass('cron.job') is not null then
    execute 'select count(*)::integer from cron.job where active' into cron_count;
    cron_status := case when cron_count > 0 then 'ok' else 'warning' end;
    cron_detail := cron_count || ' active cron jobs';
  end if;
  select count(*), count(*) filter (where outcome = 'failed'), max(received_at)
    into webhooks, webhook_failures, webhook_last from public.stripe_events;
  select count(*) filter (where status in ('pending', 'sending')),
         count(*) filter (where status = 'failed')
    into email_pending, email_failed from public.notification_emails;
  select count(*) into sessions_stale from public.checkout_sessions
   where status = 'open' and expires_at < now();

  perform public.write_admin_audit(actor, 'health_viewed', 'System health');
  return jsonb_build_object('ok', true, 'items', jsonb_build_array(
    jsonb_build_object('name', 'Scheduled configuration',
      'status', case when due > 0 then 'warning' else 'ok' end,
      'detail', format('%s due versions, %s active', coalesce(due, 0), coalesce(active_versions, 0)),
      'runNow', true, 'rpc', 'staff_run_config_versions'),
    jsonb_build_object('name', 'Cron jobs', 'status', cron_status, 'detail', cron_detail,
      'runNow', false),
    jsonb_build_object('name', 'Webhook backlog',
      'status', case when coalesce(webhook_failures, 0) > 0 then 'warning' else 'ok' end,
      'detail', format('%s events, %s failed, last %s', coalesce(webhooks, 0),
                       coalesce(webhook_failures, 0), coalesce(webhook_last::text, 'never')),
      'runNow', false),
    jsonb_build_object('name', 'Email queue',
      'status', case when coalesce(email_failed, 0) > 0 then 'warning' else 'ok' end,
      'detail', format('%s queued, %s failed', coalesce(email_pending, 0), coalesce(email_failed, 0)),
      'runNow', false),
    jsonb_build_object('name', 'Stripe reconciliation',
      'status', case when coalesce(sessions_stale, 0) > 0 then 'warning' else 'ok' end,
      'detail', format('%s expired open checkout sessions', coalesce(sessions_stale, 0)),
      'runNow', false)));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Phase 13k: rewards. Writes always check feature flag rewards_enabled for the affected user.
-- ---------------------------------------------------------------------------------------------
create or replace function public.reward_award(
  p_user uuid, p_points integer, p_reason text, p_campaign text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb;
  actor uuid;
  bal public.reward_balances;
  campaign_row public.reward_campaigns;
  cap integer;
  awarded integer;
  lid uuid;
begin
  -- Internal signup/referral jobs call as service_role; staff actions use the signed AAL2 claims.
  if coalesce(public.staff_claims() ->> 'role', '') = 'service_role' then
    authz := jsonb_build_object('ok', true, 'role', 'service_role');
  else
    authz := public.staff_assert(true, 'reward_awarded', 'Rewards');
  end if;
  actor := nullif(authz ->> 'staff', '')::uuid;
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.flag_enabled('rewards_enabled', p_user) then
    perform public.write_admin_audit(actor, 'reward_awarded', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'feature_disabled');
  end if;
  if p_points is null or p_points <= 0
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or not exists (select 1 from public.profiles where id = p_user) then
    perform public.write_admin_audit(actor, 'reward_awarded', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if nullif(btrim(coalesce(p_campaign, '')), '') is not null then
    select * into campaign_row from public.reward_campaigns
     where id::text = btrim(p_campaign) or name = btrim(p_campaign);
    if campaign_row.id is null or campaign_row.status <> 'active'
       or (campaign_row.starts_at is not null and campaign_row.starts_at > now())
       or (campaign_row.ends_at is not null and campaign_row.ends_at <= now()) then
      perform public.write_admin_audit(actor, 'reward_awarded', 'Rewards',
        p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'invalid_campaign');
    end if;
  end if;
  select c.reward_monthly_cap_points into cap from public.platform_config c limit 1;
  if cap > 0 and p_points + coalesce((
       select sum(l.points) from public.reward_ledger l
      where l.user_id = p_user and l.points > 0
        and l.created_at >= date_trunc('month', now())), 0) > cap then
    perform public.write_admin_audit(actor, 'reward_awarded', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'monthly_cap');
  end if;

  insert into public.reward_balances (user_id) values (p_user)
    on conflict (user_id) do nothing;
  select * into bal from public.reward_balances where user_id = p_user for update;
  awarded := p_points;
  update public.reward_balances
     set points = points + awarded, lifetime_points = lifetime_points + awarded,
         last_activity = now(), updated_at = now()
   where user_id = p_user returning points into awarded;

  insert into public.reward_ledger (user_id, kind, points, balance_after, reason, campaign, staff_id)
  values (p_user, case when campaign_row.id is null then 'award' else 'campaign' end,
          p_points, awarded, btrim(p_reason),
          coalesce(campaign_row.name, nullif(btrim(coalesce(p_campaign, '')), '')), actor)
  returning id into lid;

  perform public.write_admin_audit(actor, 'reward_awarded', 'Rewards', 'reward_balance',
    p_user::text, jsonb_build_object('points', bal.points),
    jsonb_build_object('points', awarded, 'awarded', p_points, 'ledgerId', lid), btrim(p_reason));
  return jsonb_build_object('ok', true, 'balance', awarded);
end $$;

create or replace function public.reward_redeem(p_user uuid, p_points integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb;
  actor uuid;
  bal public.reward_balances;
  cost integer;
  balance integer;
  lid uuid;
begin
  -- Redemption is self-service; staff may redeem on behalf of a member with fresh re-auth.
  if coalesce(public.staff_claims() ->> 'role', '') = 'service_role' then
    authz := jsonb_build_object('ok', true, 'role', 'service_role');
  elsif p_user = auth.uid() then
    authz := jsonb_build_object('ok', true, 'role', 'authenticated', 'staff', auth.uid()::text);
  else
    authz := public.staff_assert(true, 'reward_redeemed', 'Rewards');
  end if;
  actor := nullif(authz ->> 'staff', '')::uuid;
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.flag_enabled('rewards_enabled', p_user) then
    perform public.write_admin_audit(actor, 'reward_redeemed', 'Rewards',
      p_entity_id => p_user::text, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'feature_disabled');
  end if;
  if p_points is null or p_points <= 0 then
    perform public.write_admin_audit(actor, 'reward_redeemed', 'Rewards',
      p_entity_id => p_user::text, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  cost := public.reward_cost_cents(p_points);
  select * into bal from public.reward_balances where user_id = p_user for update;
  if bal.user_id is null or bal.points < p_points then
    perform public.write_admin_audit(actor, 'reward_redeemed', 'Rewards',
      p_entity_id => p_user::text, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'insufficient_points');
  end if;
  update public.reward_balances set points = points - p_points, last_activity = now(),
    updated_at = now() where user_id = p_user returning points into balance;
  insert into public.reward_ledger (user_id, kind, points, balance_after, cost_cents, reason, staff_id)
  values (p_user, 'redeem', -p_points, balance, cost, 'points redeemed', actor)
  returning id into lid;
  perform public.write_admin_audit(actor, 'reward_redeemed', 'Rewards', 'reward_balance',
    p_user::text, jsonb_build_object('points', bal.points),
    jsonb_build_object('points', balance, 'redeemed', p_points, 'costCents', cost));
  return jsonb_build_object('ok', true, 'redemptionId', lid, 'costCents', cost);
end $$;

create or replace function public.staff_reward_hold(
  p_user uuid, p_points integer, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'reward_hold', 'Rewards');
  actor uuid := (authz ->> 'staff')::uuid;
  bal public.reward_balances;
  held integer;
  lid uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'reward_hold', 'Rewards',
      p_entity_id => p_user::text, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if not public.flag_enabled('rewards_enabled', p_user) then
    perform public.write_admin_audit(actor, 'reward_hold', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'feature_disabled');
  end if;
  if not public.staff_reason_code_ok(actor, 'reward_hold', 'Rewards', p_reason, p_code, p_user::text) then
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;
  if p_points is null or p_points <= 0 then
    perform public.write_admin_audit(actor, 'reward_hold', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into bal from public.reward_balances where user_id = p_user for update;
  if bal.user_id is null or bal.points < p_points then
    perform public.write_admin_audit(actor, 'reward_hold', 'Rewards',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'insufficient_points');
  end if;
  update public.reward_balances set points = points - p_points, held_points = held_points + p_points,
    status = 'held', last_activity = now(), updated_at = now()
   where user_id = p_user returning held_points into held;
  insert into public.reward_ledger (user_id, kind, points, balance_after, reason, staff_id)
  values (p_user, 'hold', -p_points, bal.points - p_points, btrim(p_reason), actor)
  returning id into lid;
  perform public.write_admin_audit(actor, 'reward_hold', 'Rewards', 'reward_balance',
    p_user::text, jsonb_build_object('points', bal.points),
    jsonb_build_object('heldPoints', held, 'held', p_points, 'ledgerId', lid), btrim(p_reason));
  return jsonb_build_object('ok', true, 'heldPoints', held);
end $$;

create or replace function public.staff_rewards(p_query text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'rewards_viewed', 'Rewards');
  actor uuid := (authz ->> 'staff')::uuid;
  cap integer := public.admin_page_size(200);
  q text := nullif(btrim(coalesce(p_query, '')), '');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'rewards_viewed', 'Rewards', btrim(coalesce(p_query, 'all')));
  return jsonb_build_object(
    'ok', true,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'userId', p.id, 'name', btrim(concat_ws(' ', p.first_name, p.last_name)),
        'emailMasked', public.staff_mask_email(u.email),
        'points', coalesce(b.points, 0), 'heldPoints', coalesce(b.held_points, 0),
        'lifetimePoints', coalesce(b.lifetime_points, 0), 'referrals', coalesce(b.referrals, 0),
        'lastActivity', b.last_activity, 'status', coalesce(b.status, 'active'),
        'profileRoute', '/admin/customers/' || p.id)
        order by b.last_activity desc nulls last, p.id)
       from public.profiles p
       join auth.users u on u.id = p.id
       left join public.reward_balances b on b.user_id = p.id
      where q is null or p.first_name ilike '%' || q || '%' or p.last_name ilike '%' || q || '%'
         or u.email ilike '%' || q || '%'
      limit cap), '[]'::jsonb),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'points', c.points,
        'costCents', public.reward_cost_cents(c.points),
        'startsAt', c.starts_at, 'endsAt', c.ends_at, 'status', c.status)
        order by c.created_at desc, c.name)
       from public.reward_campaigns c), '[]'::jsonb),
    'summary', jsonb_build_object(
      'pointsIssued', coalesce((select sum(l.points) from public.reward_ledger l
        where l.points > 0 and l.kind in ('award', 'campaign', 'signup', 'referral')), 0),
      'pointsRedeemed', coalesce((select -sum(l.points) from public.reward_ledger l
        where l.kind = 'redeem'), 0),
      'redemptions', (select count(*) from public.reward_ledger where kind = 'redeem'),
      'abuseHolds', (select count(*) from public.reward_ledger where kind = 'hold')));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Grants. The two renamed legacy functions lose their original grants when dropped.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.staff_set_role_status(uuid, text, text, text) from public, anon;
revoke all on function public.staff_set_refund_limit(uuid, integer, integer, text) from public, anon;
grant execute on function public.staff_set_role_status(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.staff_set_refund_limit(uuid, integer, integer, text) to authenticated, service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'config_group(text)', 'staff_config_rows(text)', 'staff_staff_list()',
    'staff_audit(text,integer)', 'staff_run_config_versions()', 'staff_health()',
    'staff_reward_hold(uuid,integer,text,text)', 'staff_rewards(text)',
    'reward_award(uuid,integer,text,text)', 'reward_redeem(uuid,integer)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
