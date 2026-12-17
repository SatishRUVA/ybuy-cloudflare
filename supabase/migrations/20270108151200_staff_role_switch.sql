-- Owner testing: one staff account may switch between the three staff roles.
-- Only accounts given switch_roles (by the demo-staff script or an Admin, never self-service) can
-- switch, and only to a role in that list. The account holds ONE role at a time, so role locking,
-- refund limits and team scoping behave exactly as for real staff. Every switch is audited.

alter table public.staff_members
  add column switch_roles text[] not null default '{}'
    check (switch_roles <@ '{agent,admin,super_admin}'::text[]);

comment on column public.staff_members.switch_roles is
  'Roles this account may switch itself to (owner testing). Empty for normal staff.';

-- Per-role settings applied on a switch, so limits and queues match a real person in that role.
create function public.staff_role_switch_settings(p_role text)
returns jsonb language sql immutable set search_path = '' as $$
  select case p_role
    when 'agent' then jsonb_build_object('refundLimit', 20000, 'team', 'support', 'canApprove', false,
      'queues', '{general,callbacks,disputes}'::text[])
    when 'admin' then jsonb_build_object('refundLimit', 100000, 'team', 'support', 'canApprove', true,
      'queues', '{triage,disputes,escalations}'::text[])
    else jsonb_build_object('refundLimit', null, 'team', 'leadership', 'canApprove', true,
      'queues', '{}'::text[]) end;
$$;
revoke all on function public.staff_role_switch_settings(text) from public, anon, authenticated;

create function public.staff_switch_role(p_role text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'staff_role_switched', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  me public.staff_members;
  cfg jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into me from public.staff_members where user_id = actor for update;
  if p_role is null or not (p_role = any (me.switch_roles)) then
    return public.mp_refuse(actor, 'staff_role_switched', 'Staff', 'staff_member', actor::text,
      'role switch not allowed', 'forbidden');
  end if;
  if me.role = p_role then
    return jsonb_build_object('ok', true, 'role', p_role, 'changed', false);
  end if;
  cfg := public.staff_role_switch_settings(p_role);
  update public.staff_members set
    role = p_role,
    team = cfg ->> 'team',
    refund_limit_cents = (cfg ->> 'refundLimit')::integer,
    can_approve = (cfg ->> 'canApprove')::boolean,
    queues = array(select jsonb_array_elements_text(cfg -> 'queues')),
    title = public.staff_role_label(p_role)
   where user_id = actor;
  perform public.write_admin_audit(actor, 'staff_role_switched', 'Staff', 'staff_member', actor::text,
    jsonb_build_object('role', me.role), jsonb_build_object('role', p_role), 'Switched role for testing');
  return jsonb_build_object('ok', true, 'role', p_role, 'changed', true);
end $$;
revoke all on function public.staff_switch_role(text) from public, anon;
grant execute on function public.staff_switch_role(text) to authenticated;

-- staff_me (sign-in check) and staff_app_frame (sidebar) also return switchRoles.
create or replace function public.staff_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('userId', s.user_id, 'role', s.role, 'status', s.status,
    'refundLimitCents', s.refund_limit_cents, 'refundDailyLimitCents', s.refund_daily_limit_cents,
    'switchRoles', to_jsonb(s.switch_roles))
    from public.staff_members s where s.user_id = auth.uid() and public.is_staff();
$$;

do $$
declare
  src text := replace(pg_get_functiondef('public.staff_app_frame(text)'::regprocedure), E'\r\n', E'\n');
  old_ text := '''alertsUnread'', ';
begin
  if position(old_ in src) = 0 then raise exception 'staff_app_frame: alertsUnread not found'; end if;
  execute replace(src, old_,
    '''switchRoles'', (select to_jsonb(z.switch_roles) from public.staff_members z where z.user_id = actor), ''alertsUnread'', ');
end $$;
