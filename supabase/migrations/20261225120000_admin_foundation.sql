-- =============================================================================================
-- Phase 13a: staff roles, MFA/re-auth guardrails, approvals, insert-only audit and rule defaults.
--
-- Supabase Auth signs `aal` and `amr[].timestamp` into every access token, so the database can
-- check AAL2 and a fresh TOTP re-auth without trusting a client-supplied value. Refused staff
-- actions return {ok:false, code:...} instead of raising: an exception would roll back the audit
-- row we just wrote. Later phases add money RPCs that call staff_authorize_refund / approvals.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config: security windows, default refund limits and the editable rule defaults from the spec.
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column staff_reauth_minutes integer not null default 10
    check (staff_reauth_minutes between 1 and 60),
  add column staff_idle_timeout_minutes integer not null default 30
    check (staff_idle_timeout_minutes between 5 and 240),
  add column staff_login_rate_limit integer not null default 5
    check (staff_login_rate_limit between 1 and 50),
  add column default_admin_refund_limit_cents integer not null default 20000
    check (default_admin_refund_limit_cents > 0),
  add column default_admin_refund_daily_limit_cents integer not null default 100000
    check (default_admin_refund_daily_limit_cents > 0),
  add column bid_step_bps integer not null default 500
    check (bid_step_bps between 0 and 5000),
  add column bid_step_min_cents integer not null default 50
    check (bid_step_min_cents >= 0),
  add column auction_auto_bid_enabled boolean not null default true,
  add column auction_visibility text not null default 'anonymous_top_3'
    check (auction_visibility in ('anonymous_top_3', 'public')),
  add column owner_fee_bps integer not null default 0
    check (owner_fee_bps between 0 and 1000),
  add column new_owner_review_listings integer not null default 2
    check (new_owner_review_listings between 0 and 50),
  add column new_owner_review_value_cents integer not null default 30000
    check (new_owner_review_value_cents > 0),
  add constraint platform_config_staff_refund_limits
    check (default_admin_refund_limit_cents <= default_admin_refund_daily_limit_cents);

-- ---------------------------------------------------------------------------------------------
-- Staff. Two roles only; a super admin has NULL limits (= unlimited). No permission tables.
-- ---------------------------------------------------------------------------------------------
create table public.staff_members (
  user_id uuid primary key references auth.users (id) on delete restrict,
  role text not null check (role in ('admin', 'super_admin')),
  status text not null check (status in ('invited', 'active', 'disabled')),
  refund_limit_cents integer check (refund_limit_cents > 0),
  refund_daily_limit_cents integer check (refund_daily_limit_cents > 0),
  invited_by uuid references public.staff_members (user_id),
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint staff_members_limits check (refund_limit_cents <= refund_daily_limit_cents),
  constraint staff_members_super_unlimited check (
    (role = 'super_admin') = (refund_limit_cents is null and refund_daily_limit_cents is null))
);
alter table public.staff_members enable row level security;

create function public.staff_members_defaults() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.role = 'admin' and new.refund_limit_cents is null then
    select c.default_admin_refund_limit_cents, c.default_admin_refund_daily_limit_cents
      into new.refund_limit_cents, new.refund_daily_limit_cents
      from public.platform_config c limit 1;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger staff_members_defaults before insert or update on public.staff_members
  for each row execute function public.staff_members_defaults();

create function public.staff_members_no_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'use staff_set_role_status to disable staff';
end $$;
create trigger staff_members_no_delete before delete on public.staff_members
  for each row execute function public.staff_members_no_delete();

create table public.staff_sign_in_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id),
  at timestamptz not null default now(),
  ip text,
  user_agent text,
  session_id text,
  result text not null check (result in ('ok', 'refused')),
  reason text
);
alter table public.staff_sign_in_history enable row level security;
create index staff_sign_in_history_user_at on public.staff_sign_in_history (user_id, at desc);

-- ---------------------------------------------------------------------------------------------
-- Insert-only audit log. Nobody (service_role included) gets INSERT/UPDATE/DELETE on the table;
-- only write_admin_audit, owned by the migration role, can append. Refusals are appended too.
-- ---------------------------------------------------------------------------------------------
create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  staff_user uuid,
  action text not null,
  module text not null,
  entity_type text,
  entity_id text,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  ip text,
  user_agent text,
  request_id text,
  result text not null check (result in ('ok', 'refused', 'failed')),
  created_at timestamptz not null default now()
);
alter table public.admin_audit_log enable row level security;
create index admin_audit_log_created_at on public.admin_audit_log (created_at desc);
create index admin_audit_log_staff on public.admin_audit_log (staff_user, created_at desc);

create function public.admin_audit_log_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'admin_audit_log is append-only';
end $$;
create trigger admin_audit_log_append_only before update or delete or truncate
  on public.admin_audit_log for each statement execute function public.admin_audit_log_append_only();

create or replace function public.staff_claims() returns jsonb
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb;
$$;

create or replace function public.write_admin_audit(
  p_staff uuid, p_action text, p_module text,
  p_entity_type text default null, p_entity_id text default null,
  p_previous jsonb default null, p_new jsonb default null,
  p_reason text default null, p_result text default 'ok')
returns void language plpgsql security definer set search_path = '' as $$
declare
  headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
begin
  insert into public.admin_audit_log (staff_user, action, module, entity_type, entity_id,
                                      previous_value, new_value, reason, ip, user_agent,
                                      request_id, result)
  values (p_staff, p_action, p_module, p_entity_type, p_entity_id, p_previous, p_new, p_reason,
          headers ->> 'x-forwarded-for', headers ->> 'user-agent', headers ->> 'x-request-id',
          p_result);
end $$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.staff_claims() ->> 'role', '') = 'authenticated'
     and coalesce(public.staff_claims() ->> 'aal', '') = 'aal2'
     and exists (select 1 from public.staff_members s
                  where s.user_id = auth.uid() and s.status = 'active');
$$;

create or replace function public.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_staff() and exists (select 1 from public.staff_members s
    where s.user_id = auth.uid() and s.role = 'super_admin' and s.status = 'active');
$$;

create or replace function public.staff_reauth_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select bool_or((m ->> 'method') = 'totp'
      and coalesce((m ->> 'timestamp')::numeric, 0)
          >= extract(epoch from now())
             - (select c.staff_reauth_minutes from public.platform_config c limit 1) * 60)
    from jsonb_array_elements(
      case when jsonb_typeof(public.staff_claims() -> 'amr') = 'array'
           then public.staff_claims() -> 'amr' else '[]'::jsonb end) m), false);
$$;

-- All staff RPCs call this first. It never raises: the refusal must be committed with its audit row.
create or replace function public.staff_assert(
  p_reauth boolean default false, p_action text default 'staff_action',
  p_module text default 'general')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  claims jsonb := public.staff_claims();
  s public.staff_members;
begin
  select * into s from public.staff_members where user_id = actor;
  if s.user_id is null or s.status <> 'active' then
    perform public.write_admin_audit(actor, p_action, p_module, p_reason => 'not active staff',
                                     p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if coalesce(claims ->> 'role', '') <> 'authenticated'
     or coalesce(claims ->> 'aal', '') <> 'aal2' then
    perform public.write_admin_audit(actor, p_action, p_module, p_reason => 'AAL2 required',
                                     p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'mfa_required');
  end if;
  if p_reauth and not public.staff_reauth_ok() then
    perform public.write_admin_audit(actor, p_action, p_module, p_reason => 'TOTP older than window',
                                     p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'reauth_required');
  end if;
  return jsonb_build_object('ok', true, 'staff', actor, 'role', s.role);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Approvals and refund authorization. 13g wires the approved request to the real Stripe refund.
-- ---------------------------------------------------------------------------------------------
create table public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('refund', 'dispute_payout', 'config_change')),
  entity_type text not null,
  entity_id text not null,
  requested_cents integer check (requested_cents >= 0),
  requested_by uuid not null references auth.users (id),
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'cancelled')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now()
);
alter table public.approval_requests enable row level security;
create index approval_requests_status on public.approval_requests (status, created_at desc);

create or replace function public.staff_authorize_refund(
  p_cents integer, p_entity_type text, p_entity_id text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'refund_authorized', 'Refunds');
  s public.staff_members;
  spent integer;
  request_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if p_cents is null or p_cents <= 0 or nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'refund_authorized', 'Refunds',
      p_reason => 'invalid amount or reason', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_refund_request');
  end if;
  select * into s from public.staff_members where user_id = (authz ->> 'staff')::uuid;
  if s.refund_limit_cents is not null then
    select coalesce(sum(requested_cents), 0) into spent from public.approval_requests
     where requested_by = s.user_id and kind = 'refund' and created_at >= current_date
       and status in ('pending', 'approved');
    if p_cents <= s.refund_limit_cents and spent + p_cents <= s.refund_daily_limit_cents then
      perform public.write_admin_audit(s.user_id, 'refund_authorized', 'Refunds', p_entity_type,
        p_entity_id, p_new => jsonb_build_object('cents', p_cents), p_reason => p_reason);
      return jsonb_build_object('ok', true, 'allowed', true);
    end if;
    insert into public.approval_requests (kind, entity_type, entity_id, requested_cents,
                                          requested_by, reason)
    values ('refund', p_entity_type, p_entity_id, p_cents, s.user_id, p_reason)
    returning id into request_id;
    perform public.write_admin_audit(s.user_id, 'refund_approval_requested', 'Refunds',
      p_entity_type, p_entity_id, p_new => jsonb_build_object('cents', p_cents, 'requestId', request_id),
      p_reason => p_reason);
    return jsonb_build_object('ok', false, 'allowed', false, 'code', 'needs_approval',
                              'requestId', request_id);
  end if;
  perform public.write_admin_audit(s.user_id, 'refund_authorized', 'Refunds', p_entity_type,
    p_entity_id, p_new => jsonb_build_object('cents', p_cents), p_reason => p_reason);
  return jsonb_build_object('ok', true, 'allowed', true, 'unlimited', true);
end $$;

create or replace function public.staff_decide_approval(
  p_request uuid, p_approve boolean, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'approval_decided', 'Approvals');
  r public.approval_requests;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'approval_decided', 'Approvals',
      p_entity_id => p_request::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'approval_decided', 'Approvals',
      p_entity_id => p_request::text, p_reason => 'reason required', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  select * into r from public.approval_requests where id = p_request for update;
  if r.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if r.status <> 'pending' or r.requested_by = (authz ->> 'staff')::uuid then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'approval_decided', 'Approvals',
      p_entity_id => p_request::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_pending_or_own');
  end if;
  update public.approval_requests set status = case when p_approve then 'approved' else 'denied' end,
    decided_by = (authz ->> 'staff')::uuid, decided_at = now(), decision_reason = p_reason
   where id = p_request;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'approval_decided', 'Approvals',
    p_entity_type => 'approval_request', p_entity_id => p_request::text,
    p_previous => jsonb_build_object('status', 'pending'),
    p_new => jsonb_build_object('status', case when p_approve then 'approved' else 'denied' end),
    p_reason => p_reason);
  return jsonb_build_object('ok', true, 'status', case when p_approve then 'approved' else 'denied' end);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Staff management: no self-service access changes, never the last active Super Admin.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_set_role_status(
  p_target uuid, p_role text default null, p_status text default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_access_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  before jsonb;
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
      p_entity_id => p_target::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_target = actor or nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_target::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'self_or_reason_required');
  end if;
  select * into s from public.staff_members where user_id = p_target;
  if s.user_id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  new_role := coalesce(p_role, s.role);
  new_status := coalesce(p_status, s.status);
  if new_role not in ('admin', 'super_admin') or new_status not in ('invited', 'active', 'disabled') then
    return jsonb_build_object('ok', false, 'code', 'invalid_access');
  end if;
  select count(*) into active_supers from public.staff_members
   where role = 'super_admin' and status = 'active' and user_id <> p_target;
  if active_supers = 0 and s.role = 'super_admin' and s.status = 'active'
     and (new_role <> 'super_admin' or new_status <> 'active') then
    perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff',
      p_entity_id => p_target::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'last_super_admin');
  end if;
  select c.default_admin_refund_limit_cents, c.default_admin_refund_daily_limit_cents
    into default_per, default_daily from public.platform_config c limit 1;
  before := jsonb_build_object('role', s.role, 'status', s.status);
  update public.staff_members set role = new_role, status = new_status,
    refund_limit_cents = case when new_role = 'super_admin' then null
                              else coalesce(s.refund_limit_cents, default_per) end,
    refund_daily_limit_cents = case when new_role = 'super_admin' then null
                                    else coalesce(s.refund_daily_limit_cents, default_daily) end
   where user_id = p_target;
  -- Disabling signs the user out everywhere; enabling lifts the auth ban.
  if new_status = 'disabled' then
    update auth.users set banned_until = now() where id = p_target;
  elsif s.status = 'disabled' then
    update auth.users set banned_until = null where id = p_target;
  end if;
  after_value := jsonb_build_object('role', new_role, 'status', new_status);
  perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff', 'staff_member',
    p_target::text, before, after_value, p_reason);
  return jsonb_build_object('ok', true, 'role', new_role, 'status', new_status);
end $$;

create or replace function public.staff_set_refund_limit(
  p_target uuid, p_per_cents integer, p_daily_cents integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_limits_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.staff_members;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' or p_target = actor
     or p_per_cents is null or p_per_cents <= 0
     or p_daily_cents is null or p_daily_cents < p_per_cents
     or nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit(actor, 'staff_limits_changed', 'Staff',
      p_entity_id => p_target::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden_or_invalid');
  end if;
  select * into s from public.staff_members where user_id = p_target;
  if s.user_id is null or s.role <> 'admin' or s.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'not_active_admin');
  end if;
  update public.staff_members set refund_limit_cents = p_per_cents,
    refund_daily_limit_cents = p_daily_cents where user_id = p_target;
  perform public.write_admin_audit(actor, 'staff_limits_changed', 'Staff', 'staff_member',
    p_target::text, jsonb_build_object('perCents', s.refund_limit_cents,
                                      'dailyCents', s.refund_daily_limit_cents),
    jsonb_build_object('perCents', p_per_cents, 'dailyCents', p_daily_cents), p_reason);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.staff_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('userId', s.user_id, 'role', s.role, 'status', s.status,
    'refundLimitCents', s.refund_limit_cents, 'refundDailyLimitCents', s.refund_daily_limit_cents)
    from public.staff_members s where s.user_id = auth.uid() and public.is_staff();
$$;

create or replace function public.staff_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId', s.user_id, 'role', s.role,
    'status', s.status, 'refundLimitCents', s.refund_limit_cents,
    'refundDailyLimitCents', s.refund_daily_limit_cents, 'lastSignInAt', s.last_sign_in_at)
    order by s.role, s.user_id), '[]'::jsonb)
  from public.staff_members s where public.is_super_admin();
$$;

-- Called after a staff sign-in. Failed TOTP/password attempts stay in Supabase Auth's own log;
-- a browser without a session cannot be trusted to report them here.
create or replace function public.staff_record_sign_in(p_session_id text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  claims jsonb := public.staff_claims();
  headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  s public.staff_members;
  attempts integer;
  max_attempts integer;
  ip text := headers ->> 'x-forwarded-for';
begin
  select * into s from public.staff_members where user_id = actor;
  if s.user_id is null or s.status <> 'active'
     or coalesce(claims ->> 'aal', '') <> 'aal2' then
    perform public.write_admin_audit(actor, 'sign_in_refused', 'Staff', p_reason => 'not active AAL2 staff',
                                     p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  select c.staff_login_rate_limit into max_attempts from public.platform_config c limit 1;
  select count(*) into attempts from public.staff_sign_in_history h
   where h.user_id = actor and h.at >= now() - interval '15 minutes';
  if attempts >= max_attempts then
    perform public.write_admin_audit(actor, 'sign_in_refused', 'Staff', p_reason => 'rate limit',
                                     p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'too_many_attempts');
  end if;
  insert into public.staff_sign_in_history (user_id, ip, user_agent, session_id, result)
  values (actor, ip, headers ->> 'user-agent', p_session_id, 'ok');
  update public.staff_members set last_sign_in_at = now() where user_id = actor;
  perform public.write_admin_audit(actor, 'sign_in', 'Staff', p_entity_type => 'staff_member',
    p_entity_id => actor::text);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.staff_list_sign_ins(p_user uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_super_admin() then coalesce(jsonb_agg(jsonb_build_object(
      'userId', h.user_id, 'at', h.at, 'ip', h.ip, 'result', h.result, 'reason', h.reason)
      order by h.at desc), '[]'::jsonb) else '[]'::jsonb end
  from public.staff_sign_in_history h
  where p_user is null or h.user_id = p_user;
$$;

-- ---------------------------------------------------------------------------------------------
-- Account and listing status. Suspension is staff-only, reason-bearing and audited.
-- ---------------------------------------------------------------------------------------------
create type public.account_status as enum
  ('active', 'pending_verification', 'restricted', 'suspended', 'deactivated', 'banned');

create table public.account_restrictions (
  user_id uuid primary key references auth.users (id),
  status public.account_status not null,
  reason text check (char_length(reason) <= 1000),
  expires_at timestamptz,
  set_by uuid,
  set_at timestamptz not null default now(),
  constraint account_restrictions_reason check (status = 'active' or char_length(btrim(coalesce(reason, ''))) > 0)
);
alter table public.account_restrictions enable row level security;

create or replace function public.staff_set_account_status(
  p_user uuid, p_status public.account_status, p_reason text default null,
  p_expires_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'account_status_changed', 'Users');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.account_restrictions;
  before jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if p_user = actor then
    perform public.write_admin_audit(actor, 'account_status_changed', 'Users',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'self_not_allowed');
  end if;
  if p_status in ('banned') and (authz ->> 'role') <> 'super_admin'
     or (p_status <> 'active' and nullif(btrim(coalesce(p_reason, '')), '') is null) then
    perform public.write_admin_audit(actor, 'account_status_changed', 'Users',
      p_entity_id => p_user::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code',
      case when p_status in ('banned') and (authz ->> 'role') <> 'super_admin'
           then 'forbidden' else 'reason_required' end);
  end if;
  select * into s from public.account_restrictions where user_id = p_user;
  before := case when s.user_id is null then 'null'::jsonb else jsonb_build_object('status', s.status) end;
  insert into public.account_restrictions (user_id, status, reason, expires_at, set_by, set_at)
  values (p_user, p_status, p_reason,
          case when p_status in ('suspended', 'banned') then p_expires_at else null end,
          actor, now())
  on conflict (user_id) do update set status = excluded.status, reason = excluded.reason,
    expires_at = excluded.expires_at, set_by = excluded.set_by, set_at = excluded.set_at;
  if p_status in ('suspended', 'banned') then
    update auth.users set banned_until = coalesce(p_expires_at, now() + interval '100 years')
     where id = p_user;
  elsif p_status = 'active' then
    update auth.users set banned_until = null where id = p_user;
  end if;
  perform public.write_admin_audit(actor, 'account_status_changed', 'Users', 'account_restriction',
    p_user::text, before, jsonb_build_object('status', p_status), p_reason);
  return jsonb_build_object('ok', true);
end $$;

-- 'suspended' is the staff removal status; 'rejected' stays draft + review_note, 'expired' closed.
alter type public.listing_status add value if not exists 'suspended';

-- The normalize trigger previously wiped paused_reason for every non-paused status.
create or replace function public.listings_normalize() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status::text in ('paused', 'suspended') then
    new.paused_reason := coalesce(new.paused_reason,
      case when new.status::text = 'suspended' then 'suspended' else 'owner' end);
  else
    new.paused_reason := null;
    new.suspended_from := null;
  end if;
  return new;
end $$;

alter table public.listings drop constraint listings_paused_reason_check;
alter table public.listings add constraint listings_paused_reason_check
  check (paused_reason in ('owner', 'payouts_disabled', 'cancel_review', 'suspended'));
alter table public.listings drop constraint listings_paused_reason_status;
alter table public.listings add constraint listings_paused_reason_status
  check ((status::text in ('paused', 'suspended')) = (paused_reason is not null));
alter table public.listings add column suspended_from public.listing_status;
alter table public.listings add constraint listings_suspended_from_status
  check ((status::text = 'suspended') = (suspended_from is not null));

create or replace function public.staff_listing_suspend(p_listing uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'listing_suspended', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing;
  if l.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null or l.owner_id = actor
     or l.status = 'suspended' then
    perform public.write_admin_audit(actor, 'listing_suspended', 'Listings',
      p_entity_id => p_listing::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_suspension');
  end if;
  update public.listings set status = 'suspended', suspended_from = l.status,
    paused_reason = 'suspended', review_note = p_reason where id = p_listing;
  perform public.write_admin_audit(actor, 'listing_suspended', 'Listings', 'listing',
    p_listing::text, jsonb_build_object('status', l.status),
    jsonb_build_object('status', 'suspended'), p_reason);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.staff_listing_restore(p_listing uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'listing_restored', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing;
  if l.id is null or l.status <> 'suspended' then
    return jsonb_build_object('ok', false, 'code', 'not_suspended');
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    perform public.write_admin_audit(actor, 'listing_restored', 'Listings',
      p_entity_id => p_listing::text, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  update public.listings set status = l.suspended_from, suspended_from = null,
    paused_reason = null, review_note = null where id = p_listing;
  perform public.write_admin_audit(actor, 'listing_restored', 'Listings', 'listing',
    p_listing::text, jsonb_build_object('status', 'suspended'),
    jsonb_build_object('status', l.suspended_from), p_reason);
  return jsonb_build_object('ok', true, 'status', l.suspended_from);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Auction rule snapshot. Stored once when the auction opens and immutable afterwards. Bid RPCs
-- still read live config for legacy (NULL snapshot) auctions; 13j switches them to auction_rules().
-- ---------------------------------------------------------------------------------------------
alter table public.auctions add column rules_snapshot jsonb
  check (rules_snapshot is null or jsonb_typeof(rules_snapshot) = 'object');

create or replace function public.auction_snapshot_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.rules_snapshot is null then
      select jsonb_build_object(
        'maxBidsPerBidder', c.auction_max_bids_per_bidder,
        'minIncrementCents', c.auction_min_increment_cents,
        'stepBps', c.bid_step_bps, 'stepMinCents', c.bid_step_min_cents,
        'autoBidEnabled', c.auction_auto_bid_enabled,
        'antiSnipeWindowSeconds', c.auction_extension_window_seconds,
        'antiSnipeExtensionSeconds', c.auction_extension_seconds,
        'antiSnipeMaxSeconds', c.auction_max_extension_seconds,
        'paymentMinutes', c.auction_payment_minutes,
        'visibility', c.auction_visibility) into new.rules_snapshot
      from public.platform_config c limit 1;
    end if;
    return new;
  end if;
  if new.rules_snapshot is distinct from old.rules_snapshot then
    raise exception 'auction rules are snapshotted at open';
  end if;
  return new;
end $$;
create trigger auction_snapshot_rules before insert or update on public.auctions
  for each row execute function public.auction_snapshot_rules();

create or replace function public.auction_rules(p_auction uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'floorCents', a.floor_cents, 'capCents', a.cap_cents,
    'maxBidsPerBidder', coalesce((a.rules_snapshot ->> 'maxBidsPerBidder')::integer,
      c.auction_max_bids_per_bidder),
    'minIncrementCents', coalesce((a.rules_snapshot ->> 'minIncrementCents')::integer,
      c.auction_min_increment_cents),
    'stepCents', greatest(public.apply_bps(pr.daily_rate_cents,
      coalesce((a.rules_snapshot ->> 'stepBps')::integer, c.bid_step_bps)),
      coalesce((a.rules_snapshot ->> 'stepMinCents')::integer, c.bid_step_min_cents)),
    'autoBidEnabled', coalesce((a.rules_snapshot ->> 'autoBidEnabled')::boolean, c.auction_auto_bid_enabled),
    'antiSnipeWindowSeconds', coalesce((a.rules_snapshot ->> 'antiSnipeWindowSeconds')::integer,
      c.auction_extension_window_seconds),
    'antiSnipeExtensionSeconds', coalesce((a.rules_snapshot ->> 'antiSnipeExtensionSeconds')::integer,
      c.auction_extension_seconds),
    'antiSnipeMaxSeconds', coalesce((a.rules_snapshot ->> 'antiSnipeMaxSeconds')::integer,
      c.auction_max_extension_seconds),
    'paymentMinutes', coalesce((a.rules_snapshot ->> 'paymentMinutes')::integer,
      c.auction_payment_minutes),
    'visibility', coalesce(a.rules_snapshot ->> 'visibility', c.auction_visibility))
  from public.auctions a
  join public.listing_pricing pr on pr.listing_id = a.listing_id
  cross join public.platform_config c
  where a.id = p_auction;
$$;

-- Seed the first Super Admin from SUPER_ADMIN_EMAIL via the service role (scripts/seed/super-admin.mjs).
create or replace function public.seed_super_admin(p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u auth.users;
  supers integer;
begin
  select * into u from auth.users where lower(email) = lower(p_email)
    and email_confirmed_at is not null;
  if u.id is null then return jsonb_build_object('ok', false, 'code', 'user_not_found'); end if;
  select count(*) into supers from public.staff_members
   where role = 'super_admin' and status = 'active';
  if supers > 0 and not exists (select 1 from public.staff_members
      where user_id = u.id and role = 'super_admin' and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'super_admin_exists');
  end if;
  insert into public.staff_members (user_id, role, status)
  values (u.id, 'super_admin', 'active')
  on conflict (user_id) do update set role = 'super_admin', status = 'active',
    refund_limit_cents = null, refund_daily_limit_cents = null
   where staff_members.role <> 'super_admin' or staff_members.status <> 'active';
  perform public.write_admin_audit(u.id, 'super_admin_seeded', 'Staff', 'staff_member',
    u.id::text, null, jsonb_build_object('role', 'super_admin'), p_email);
  return jsonb_build_object('ok', true, 'userId', u.id);
end $$;

-- ---------------------------------------------------------------------------------------------
-- App config for the portals, plus grants. Internal helpers stay off the API surface.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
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

revoke all on public.staff_members, public.staff_sign_in_history from public, anon, authenticated;
revoke all on public.approval_requests, public.account_restrictions from public, anon, authenticated;
revoke all on public.admin_audit_log from public, anon, authenticated, service_role;
grant select on public.admin_audit_log to authenticated;

create policy admin_audit_log_staff_read on public.admin_audit_log for select to authenticated
  using (public.is_staff() and (staff_user = auth.uid() or public.is_super_admin()));

revoke execute on function public.staff_claims() from public, anon, authenticated;
revoke execute on function public.write_admin_audit(uuid, text, text, text, text, jsonb, jsonb, text, text)
  from public, anon, authenticated;
revoke execute on function public.staff_assert(boolean, text, text) from public, anon, authenticated;
revoke execute on function public.seed_super_admin(text) from public, anon, authenticated;
grant execute on function public.seed_super_admin(text) to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'is_staff()', 'is_super_admin()', 'staff_reauth_ok()', 'staff_me()', 'staff_list()',
    'staff_list_sign_ins(uuid)', 'staff_authorize_refund(integer,text,text,text)',
    'staff_decide_approval(uuid,boolean,text)', 'staff_set_role_status(uuid,text,text,text)',
    'staff_set_refund_limit(uuid,integer,integer,text)', 'staff_record_sign_in(text)',
    'staff_set_account_status(uuid,public.account_status,text,timestamptz)',
    'staff_listing_suspend(uuid,text)', 'staff_listing_restore(uuid,text)',
    'auction_rules(uuid)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

comment on function public.staff_assert(boolean, text, text) is
  'First call in every staff RPC: active role, signed AAL2 claim and optional fresh TOTP re-auth.';
comment on table public.admin_audit_log is 'Append-only staff action log, including refusals.';
