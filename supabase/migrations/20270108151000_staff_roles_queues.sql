-- =============================================================================================
-- Staff apps: three roles, support queues, routing, triage, SLA in support hours, team capacity,
-- and the customer side of a support conversation.
--
-- Roles. The stored values stay so every existing role check keeps working:
--   'agent'       = Support agent (new)       refunds up to $200 per refund
--   'admin'       = Support supervisor        refunds up to $1,000, approves agent requests
--   'super_admin' = Admin                     no limit, approves everything, runs /control
-- No existing migration is edited; functions are patched at runtime from their current source
-- with CRLF normalized, and each patch raises if its anchor is missing.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Roles and refund limits
-- ---------------------------------------------------------------------------------------------
alter table public.staff_members drop constraint staff_members_role_check;
alter table public.staff_members add constraint staff_members_role_check
  check (role in ('agent', 'admin', 'super_admin'));

alter table public.staff_members
  add column capacity integer not null default 12 check (capacity between 1 and 100),
  add column available boolean not null default true;

alter table public.platform_config
  add column default_agent_refund_limit_cents integer not null default 20000
    check (default_agent_refund_limit_cents > 0),
  add column default_agent_refund_daily_limit_cents integer not null default 100000
    check (default_agent_refund_daily_limit_cents > 0),
  add column support_on_call uuid references public.staff_members (user_id) on delete set null,
  add column support_triage_words text not null
    default '\m(lawyer|attorney|police|sue|lawsuit|court|chargeback)\M'
    check (char_length(support_triage_words) between 1 and 500),
  add constraint platform_config_agent_refund_limits
    check (default_agent_refund_limit_cents <= default_agent_refund_daily_limit_cents);

-- Supervisors (stored 'admin') move from $200 to $1,000 per refund. Only rows still on the old
-- default move; a limit someone set by hand is kept.
update public.platform_config
   set default_admin_refund_daily_limit_cents = greatest(default_admin_refund_daily_limit_cents, 500000);
update public.platform_config
   set default_admin_refund_limit_cents = 100000
 where default_admin_refund_limit_cents = 20000;
update public.staff_members
   set refund_limit_cents = 100000, refund_daily_limit_cents = greatest(refund_daily_limit_cents, 500000)
 where role = 'admin' and refund_limit_cents = 20000;

-- Role defaults: new rows, and any role change, get that role's limits.
create or replace function public.staff_members_defaults() returns trigger
language plpgsql set search_path = '' as $$
declare cfg public.platform_config;
begin
  select * into cfg from public.platform_config limit 1;
  if new.role = 'super_admin' then
    new.refund_limit_cents := null;
    new.refund_daily_limit_cents := null;
  elsif tg_op = 'INSERT' and new.refund_limit_cents is null
     or tg_op = 'UPDATE' and new.role is distinct from old.role then
    if new.role = 'agent' then
      new.refund_limit_cents := cfg.default_agent_refund_limit_cents;
      new.refund_daily_limit_cents := cfg.default_agent_refund_daily_limit_cents;
    else
      new.refund_limit_cents := cfg.default_admin_refund_limit_cents;
      new.refund_daily_limit_cents := cfg.default_admin_refund_daily_limit_cents;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

create function public.staff_role_rank(p_role text) returns integer
language sql immutable set search_path = '' as $$
  select case p_role when 'agent' then 1 when 'admin' then 2 when 'super_admin' then 3 else 0 end;
$$;

create function public.staff_role_label(p_role text) returns text
language sql immutable set search_path = '' as $$
  select case p_role when 'agent' then 'Support agent' when 'admin' then 'Support supervisor'
                     when 'super_admin' then 'Admin' else p_role end;
$$;

-- Role changes and limits accept agents.
do $$
declare
  f regprocedure;
  src text;
  fixed text;
begin
  f := 'public.staff_set_role_status(uuid,text,text,text)'::regprocedure;
  src := replace(pg_get_functiondef(f), E'\r\n', E'\n');
  fixed := replace(src, 'if new_role not in (''admin'', ''super_admin'')',
                        'if new_role not in (''agent'', ''admin'', ''super_admin'')');
  if fixed = src then raise exception 'staff_set_role_status: role anchor missing'; end if;
  execute fixed;

  f := 'public.staff_set_refund_limit(uuid,integer,integer,text)'::regprocedure;
  src := replace(pg_get_functiondef(f), E'\r\n', E'\n');
  fixed := replace(src, 's.role <> ''admin'' or s.status <> ''active''',
                        's.role not in (''agent'', ''admin'') or s.status <> ''active''');
  if fixed = src then raise exception 'staff_set_refund_limit: role anchor missing'; end if;
  execute fixed;

  -- Supervisors decide an agent's refund request up to their own per-refund limit.
  f := 'public.staff_decide_approval(uuid,boolean,text)'::regprocedure;
  src := replace(pg_get_functiondef(f), E'\r\n', E'\n');
  fixed := replace(src, 'if (authz ->> ''role'') <> ''super_admin'' then',
                        'if (authz ->> ''role'') not in (''super_admin'', ''admin'') then');
  fixed := replace(fixed,
    'if r.id is null then return jsonb_build_object(''ok'', false, ''code'', ''not_found''); end if;',
    'if r.id is null then return jsonb_build_object(''ok'', false, ''code'', ''not_found''); end if;
  if (authz ->> ''role'') = ''admin'' and not (
       r.kind = ''refund''
       and exists (select 1 from public.staff_members q where q.user_id = r.requested_by and q.role = ''agent'')
       and coalesce(r.requested_cents, 0) <= coalesce((select m.refund_limit_cents from public.staff_members m
                                                        where m.user_id = (authz ->> ''staff'')::uuid), 0)) then
    perform public.write_admin_audit((authz ->> ''staff'')::uuid, ''approval_decided'', ''Approvals'',
      p_entity_id => p_request::text, p_reason => ''over supervisor limit'', p_result => ''refused'');
    return jsonb_build_object(''ok'', false, ''code'', ''needs_admin'');
  end if;');
  if fixed = src or position('needs_admin' in fixed) = 0 then
    raise exception 'staff_decide_approval: anchors missing';
  end if;
  execute fixed;
end $$;

-- Agents can't do enforcement, privacy reveals, money decisions or booking changes. Each listed
-- function refuses an agent right after its staff check, with an audit row.
create function public.staff_refuse_agent(p_actor uuid, p_action text, p_module text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.write_admin_audit(p_actor, p_action, p_module, p_reason => 'supervisor or admin only',
                                   p_result => 'refused');
  return jsonb_build_object('ok', false, 'code', 'forbidden');
end $$;
revoke all on function public.staff_refuse_agent(uuid, text, text) from public, anon, authenticated;

do $$
declare
  item record;
  src text;
  fixed text;
  anchor text := 'if not (authz ->> ''ok'')::boolean then return authz; end if;';
  anchor2 text := 'if coalesce(authz ->> ''ok'', '''') <> ''true'' then return authz; end if;';
begin
  for item in select * from (values
    ('public.staff_owner_action(uuid,text,text,text)', 'p_action in (''pause'', ''re_enable'', ''release_cancel_review'')'),
    ('public.staff_listing_action(uuid,text,text,text)', 'true'),
    ('public.staff_listing_suspend(uuid,text)', 'true'),
    ('public.staff_listing_restore(uuid,text)', 'true'),
    ('public.staff_remove_listing(uuid,text,text)', 'true'),
    ('public.staff_approve_listing(uuid,text)', 'true'),
    ('public.staff_reject_listing(uuid,text)', 'true'),
    ('public.staff_review_action(uuid,text,text,text)', 'true'),
    ('public.staff_auction_action(uuid,text,text,text)', 'true'),
    ('public.staff_payout_retry(uuid,text,text)', 'true'),
    ('public.staff_release_cancel_review(uuid,text)', 'true'),
    ('public.staff_open_messages(uuid,text,text)', 'true'),
    ('public.staff_reveal(uuid,text,text,text)', 'true'),
    ('public.staff_cancel_booking(uuid,text,text,text)', 'true'),
    ('public.staff_settle_handoff(uuid,text,text,text)', 'true'),
    ('public.staff_booking_action(uuid,text,text,text,jsonb)', 'p_action in (''cancel'', ''no_show'')'),
    ('public.staff_dispute_act(uuid,text,text,uuid,text,integer)', 'p_action in (''decide'', ''close'')'),
    ('public.staff_refund_mark(uuid,text,text,text)', 'true'),
    ('public.reward_award(uuid,integer,text,text)', 'true'),
    ('public.reward_redeem(uuid,integer)', 'true')
  ) v(sig, cond)
  loop
    src := replace(pg_get_functiondef(item.sig::regprocedure), E'\r\n', E'\n');
    if position(anchor in src) > 0 then
      fixed := replace(src, anchor, anchor || E'\n  if (authz ->> ''role'') = ''agent'' and (' || item.cond
        || ') then return public.staff_refuse_agent((authz ->> ''staff'')::uuid, '''
        || split_part(split_part(item.sig, '.', 2), '(', 1) || ''', ''Staff''); end if;');
    elsif position(anchor2 in src) > 0 then
      fixed := replace(src, anchor2, anchor2 || E'\n  if (authz ->> ''role'') = ''agent'' and (' || item.cond
        || ') then return public.staff_refuse_agent((authz ->> ''staff'')::uuid, '''
        || split_part(split_part(item.sig, '.', 2), '(', 1) || ''', ''Staff''); end if;');
    else
      raise exception '%: staff check anchor missing', item.sig;
    end if;
    execute fixed;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Queues, routing rules and case fields
-- ---------------------------------------------------------------------------------------------
create table public.support_queues (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{1,30}$'),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  team text not null check (team in ('support', 'finance', 'trust', 'engineering', 'leadership')),
  stream text not null check (stream in ('help', 'tech', 'disputes')),
  first_reply_hours integer not null check (first_reply_hours between 1 and 168),
  resolve_hours integer not null check (resolve_hours between 1 and 720),
  auto_assign boolean not null default false,
  supervisor_only boolean not null default false,
  position integer not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.support_queues (id, name, team, stream, first_reply_hours, resolve_hours, auto_assign, supervisor_only, position) values
  ('triage', 'Triage', 'support', 'help', 1, 24, false, true, 1),
  ('general', 'General support', 'support', 'help', 4, 24, true, false, 2),
  ('callbacks', 'Call backs', 'support', 'help', 2, 8, true, false, 3),
  ('disputes', 'Disputes and claims', 'support', 'disputes', 4, 24, false, false, 4),
  ('payments', 'Payments and payouts', 'finance', 'help', 8, 24, true, false, 5),
  ('safety', 'Trust and safety', 'trust', 'help', 1, 24, true, false, 6),
  ('bugs', 'Bugs', 'engineering', 'tech', 8, 40, false, false, 7),
  ('escalations', 'Escalations', 'leadership', 'help', 4, 16, false, true, 8);
alter table public.support_queues enable row level security;
revoke all on public.support_queues from anon, authenticated;

create table public.support_routing_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  kind text check (kind in ('contact', 'problem', 'callback')),
  pattern text check (pattern is null or char_length(pattern) between 1 and 300),
  queue text not null references public.support_queues (id),
  priority text references public.support_priorities (name),
  position integer not null default 0,
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  check (kind is not null or pattern is not null)
);
insert into public.support_routing_rules (name, kind, pattern, queue, priority, position) values
  ('Safety words', null, '\m(unsafe|threat|harass|zelle|venmo|cash app|outside ybuy|scam|weapon)', 'safety', 'urgent', 1),
  ('Call back requests', 'callback', null, 'callbacks', null, 2),
  ('Payments and payouts', null, '\m(refund|payout|paid|charge[ds]?|payment|card|bank|deposit|hold)', 'payments', null, 3),
  ('App problems', null, '\m(bug|crash|error|log ?out|logs me out|won''t load|upload|freez)', 'bugs', null, 4),
  ('Booking problems', 'problem', null, 'disputes', null, 5),
  ('Questions', 'contact', null, 'general', null, 6);
alter table public.support_routing_rules enable row level security;
revoke all on public.support_routing_rules from anon, authenticated;

alter table public.support_requests
  add column queue text not null default 'triage' references public.support_queues (id),
  add column triage_reasons text[] not null default '{}',
  add column resolve_by timestamptz,
  add column escalated_at timestamptz,
  add column escalated_by uuid references auth.users (id) on delete set null,
  add column escalation_reason text check (escalation_reason is null or char_length(escalation_reason) <= 1000),
  add column last_customer_at timestamptz;
create index support_requests_queue_open on public.support_requests (queue, created_at desc)
  where status in ('open', 'waiting');
create index support_requests_assignee_open on public.support_requests (assignee)
  where status in ('open', 'waiting');

-- Adds business hours (the support schedule and holidays) to a time, in 15-minute steps.
create function public.support_business_due(p_from timestamptz, p_hours numeric)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  remaining integer := ceil(greatest(coalesce(p_hours, 0), 0) * 4);
  x timestamptz := date_trunc('minute', coalesce(p_from, now()));
  guard integer := 0;
begin
  select * into cfg from public.platform_config limit 1;
  while remaining > 0 and guard < 20000 loop
    if public.support_is_open(x) then remaining := remaining - 1; end if;
    x := x + interval '15 minutes';
    guard := guard + 1;
  end loop;
  return x;
end $$;

create function public.support_is_open(p_at timestamptz default now())
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  local_ts timestamp;
  hours jsonb;
begin
  select * into cfg from public.platform_config limit 1;
  local_ts := p_at at time zone cfg.support_timezone;
  if local_ts::date = any (cfg.support_holidays) then return false; end if;
  hours := cfg.support_hours -> lower(to_char(local_ts, 'FMDay'));
  if jsonb_typeof(hours) <> 'object' then return false; end if;
  return local_ts::time >= (hours ->> 'open')::time and local_ts::time < (hours ->> 'close')::time;
end $$;

-- Sets the case's due times from its queue: wall-clock for urgent, support hours otherwise.
create function public.support_set_due(p_row public.support_requests, p_from timestamptz)
returns public.support_requests language plpgsql stable security definer set search_path = '' as $$
declare q public.support_queues; r public.support_requests := p_row;
begin
  select * into q from public.support_queues where id = r.queue;
  if q.id is null then return r; end if;
  if r.priority = 'urgent' then
    r.respond_by := p_from + make_interval(hours => q.first_reply_hours);
    r.resolve_by := p_from + make_interval(hours => q.resolve_hours);
  else
    r.respond_by := public.support_business_due(p_from, q.first_reply_hours);
    r.resolve_by := public.support_business_due(p_from, q.resolve_hours);
  end if;
  return r;
end $$;

-- New requests: routing rules pick the queue; a supervisor sees risky ones first (triage).
create function public.support_requests_route() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  rule public.support_routing_rules;
  text_ text := lower(coalesce(new.topic, '') || ' ' || coalesce(new.message, ''));
  reasons text[] := '{}';
  other_code text;
  queue_ text;
begin
  select * into cfg from public.platform_config limit 1;
  select * into rule from public.support_routing_rules r
   where r.enabled and (r.kind is null or r.kind = new.kind)
     and (r.pattern is null or text_ ~* r.pattern)
   order by r.position, r.id limit 1;
  queue_ := coalesce(rule.queue, 'general');
  if rule.priority is not null then new.priority := rule.priority; end if;
  if queue_ <> 'safety' then
    if rule.id is null then reasons := reasons || 'No routing rule matched'::text; end if;
    if new.booking_id is not null then
      select s.public_code into other_code from public.support_requests s
       where s.booking_id = new.booking_id and s.status in ('open', 'waiting') limit 1;
      if other_code is not null then reasons := reasons || ('Same booking as ' || other_code); end if;
    end if;
    if text_ ~* cfg.support_triage_words then reasons := reasons || 'Mentions legal action'::text; end if;
    if exists (select 1 from public.account_restrictions a where a.user_id = new.user_id and a.status::text <> 'active') then
      reasons := reasons || 'Account is restricted'::text;
    end if;
  end if;
  if cardinality(reasons) > 0 then
    new.triage_reasons := reasons;
    new.queue := 'triage';
  else
    new.queue := queue_;
  end if;
  new.last_customer_at := coalesce(new.last_customer_at, new.created_at, now());
  new := public.support_set_due(new, coalesce(new.created_at, now()));
  -- Auto-assign in queues that allow it: the available member with room and the fewest open cases.
  if new.assignee is null and exists (select 1 from public.support_queues q where q.id = new.queue and q.auto_assign) then
    select m.user_id into new.assignee from public.staff_members m
     where m.status = 'active' and m.available
       and public.staff_role_rank(m.role) between 1 and 2
       and (select count(*) from public.support_requests x where x.assignee = m.user_id
             and x.status in ('open', 'waiting')) < m.capacity
     order by (select count(*) from public.support_requests x where x.assignee = m.user_id
               and x.status in ('open', 'waiting')), m.user_id
     limit 1;
  end if;
  return new;
end $$;
create trigger support_requests_route before insert on public.support_requests
  for each row execute function public.support_requests_route();

-- Existing open requests get a queue and due times once.
update public.support_requests s set queue = case
    when s.kind = 'callback' then 'callbacks'
    when s.kind = 'problem' then 'disputes' else 'general' end
 where s.status in ('open', 'waiting');

-- ---------------------------------------------------------------------------------------------
-- 3. Staff RPCs
-- ---------------------------------------------------------------------------------------------
create function public.staff_case_json(s public.support_requests, actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'publicCode', s.public_code, 'subject', s.topic, 'kind', s.kind,
    'status', s.status, 'priority', s.priority, 'queue', s.queue,
    'queueName', (select q.name from public.support_queues q where q.id = s.queue),
    'stream', (select q.stream from public.support_queues q where q.id = s.queue),
    'assignee', s.assignee, 'assigneeName', case when s.assignee is null then null else public.dashboard_person_name(s.assignee) end,
    'mine', s.assignee = actor,
    'customerName', public.dashboard_person_name(s.user_id),
    'bookingId', s.booking_id, 'bookingCode', (select b.public_code from public.bookings b where b.id = s.booking_id),
    'triageReasons', to_jsonb(s.triage_reasons),
    'escalated', s.escalated_at is not null and s.status in ('open', 'waiting'),
    'escalationReason', s.escalation_reason,
    'escalatedBy', case when s.escalated_by is null then null else public.dashboard_person_name(s.escalated_by) end,
    'createdAt', s.created_at, 'firstReplyAt', s.first_reply_at, 'respondBy', s.respond_by,
    'resolveBy', s.resolve_by, 'waitingSince', s.waiting_since, 'lastCustomerAt', s.last_customer_at,
    'resolvedAt', s.resolved_at);
$$;
revoke all on function public.staff_case_json(public.support_requests, uuid) from public, anon, authenticated;

-- Case list. Views: all_open, mine, unassigned, overdue, waiting, escalated, triage, resolved.
create function public.staff_cases(p_view text, p_queue text default null, p_search text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'cases_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  v text := lower(btrim(coalesce(p_view, 'all_open')));
  q text := nullif(btrim(coalesce(p_queue, '')), '');
  term text := nullif(btrim(coalesce(p_search, '')), '');
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if v not in ('all_open', 'mine', 'unassigned', 'overdue', 'waiting', 'escalated', 'triage', 'resolved')
     or (v in ('triage', 'escalated') and role_ = 'agent') then
    return public.mp_refuse(actor, 'cases_viewed', 'Support', null, null, 'invalid view', 'invalid_view');
  end if;
  perform public.write_admin_audit(actor, 'cases_viewed', 'Support',
    p_new => jsonb_build_object('view', v, 'queue', q));
  select coalesce(jsonb_agg(public.staff_case_json(x.s, actor) order by
      case when (x.s).priority = 'urgent' then 0 else 1 end, (x.s).respond_by nulls last, (x.s).created_at desc), '[]'::jsonb)
    into items
    from (
      select s from public.support_requests s
      where (q is null or s.queue = q)
        -- Agents never work supervisor-only queues (triage, escalations).
        and (role_ <> 'agent' or not exists (select 1 from public.support_queues z where z.id = s.queue and z.supervisor_only)
             or s.assignee = actor or s.escalated_by = actor)
        and (term is null or s.public_code ilike '%' || term || '%' or s.topic ilike '%' || term || '%'
             or public.dashboard_person_name(s.user_id) ilike '%' || term || '%')
        and case v
          when 'all_open' then s.status in ('open', 'waiting')
          when 'mine' then s.assignee = actor and s.status in ('open', 'waiting')
          when 'unassigned' then s.assignee is null and s.status in ('open', 'waiting')
          when 'overdue' then s.status = 'open' and s.respond_by < now()
          when 'waiting' then s.status = 'waiting'
          when 'escalated' then s.escalated_at is not null and s.status in ('open', 'waiting')
          when 'triage' then s.queue = 'triage' and s.status in ('open', 'waiting')
          else s.status in ('closed', 'resolved') end
      order by s.created_at desc limit 200) x;
  return jsonb_build_object('ok', true, 'items', items);
end $$;

-- Overview: streams, queues, attention list, team load and support hours.
create function public.staff_support_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'support_overview_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'support_overview_viewed', 'Support');
  return jsonb_build_object('ok', true,
    'role', authz ->> 'role',
    'openNow', public.support_is_open(now()),
    'hours', cfg.support_hours, 'timeZone', cfg.support_timezone,
    'onCall', case when cfg.support_on_call is null then null else public.dashboard_person_name(cfg.support_on_call) end,
    'streams', (select jsonb_agg(jsonb_build_object('id', st.id,
        'open', (select count(*) from public.support_requests s join public.support_queues q on q.id = s.queue
                  where q.stream = st.id and s.status in ('open', 'waiting')),
        'triage', (select count(*) from public.support_requests s
                    where s.queue = 'triage' and s.status in ('open', 'waiting')
                      and (case when s.kind = 'problem' then 'disputes' else 'help' end) = st.id),
        'overdue', (select count(*) from public.support_requests s join public.support_queues q on q.id = s.queue
                     where q.stream = st.id and s.status = 'open' and s.respond_by < now()),
        'resolved', (select count(*) from public.support_requests s join public.support_queues q on q.id = s.queue
                      where q.stream = st.id and s.status in ('closed', 'resolved')),
        'disputesOpen', case when st.id = 'disputes' then (select count(*) from public.disputes d where d.stage <> 'resolved') else 0 end)
        order by st.pos)
      from (values ('help', 1), ('tech', 2), ('disputes', 3)) st(id, pos)),
    'counts', jsonb_build_object(
      'open', (select count(*) from public.support_requests where status in ('open', 'waiting')),
      'unassigned', (select count(*) from public.support_requests where assignee is null and status in ('open', 'waiting')),
      'overdue', (select count(*) from public.support_requests where status = 'open' and respond_by < now()),
      'mine', (select count(*) from public.support_requests where assignee = actor and status in ('open', 'waiting')),
      'triage', (select count(*) from public.support_requests where queue = 'triage' and status in ('open', 'waiting')),
      'escalated', (select count(*) from public.support_requests where escalated_at is not null and status in ('open', 'waiting')),
      'approvals', (select count(*) from public.approval_requests where status = 'pending'),
      'satisfaction', (select round(avg(v.score)::numeric, 1) from public.support_surveys v where v.score is not null)),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team,
        'open', (select count(*) from public.support_requests s where s.queue = q.id and s.status in ('open', 'waiting')),
        'overdue', (select count(*) from public.support_requests s where s.queue = q.id and s.status = 'open' and s.respond_by < now()))
        order by q.position), '[]'::jsonb) from public.support_queues q),
    'attention', (select coalesce(jsonb_agg(public.staff_case_json(x.s, actor) order by (x.s).respond_by), '[]'::jsonb)
      from (select s from public.support_requests s
             where s.status = 'open' and s.respond_by < now() + interval '2 hours'
             order by s.respond_by limit 8) x),
    'escalations', case when authz ->> 'role' = 'agent' then '[]'::jsonb else
      (select coalesce(jsonb_agg(public.staff_case_json(x.s, actor) order by (x.s).escalated_at), '[]'::jsonb)
         from (select s from public.support_requests s where s.escalated_at is not null
                 and s.status in ('open', 'waiting') order by s.escalated_at limit 10) x) end,
    'team', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id,
        'name', public.dashboard_person_name(m.user_id), 'role', m.role,
        'roleLabel', public.staff_role_label(m.role), 'available', m.available, 'capacity', m.capacity,
        'onCall', m.user_id = cfg.support_on_call,
        'load', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status in ('open', 'waiting')))
        order by public.staff_role_rank(m.role), m.user_id), '[]'::jsonb)
      from public.staff_members m where m.status = 'active'));
end $$;

-- Case detail: the existing ticket detail plus queue, SLA, triage and the lists the actions need.
create function public.staff_case_detail(p_ticket uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  base jsonb := public.staff_ticket_detail(p_ticket);
  authz jsonb;
  actor uuid := auth.uid();
  s public.support_requests;
  b public.bookings;
begin
  if base ? 'ok' and not (base ->> 'ok')::boolean then return base; end if;
  select * into s from public.support_requests where id = p_ticket;
  authz := jsonb_build_object('role', (select m.role from public.staff_members m where m.user_id = actor));
  if authz ->> 'role' = 'agent' and s.assignee is distinct from actor and s.escalated_by is distinct from actor
     and exists (select 1 from public.support_queues z where z.id = s.queue and z.supervisor_only) then
    return public.mp_refuse(actor, 'ticket_viewed', 'Support', 'ticket', p_ticket::text, 'supervisor queue', 'forbidden');
  end if;
  select * into b from public.bookings where id = s.booking_id;
  return jsonb_build_object('ok', true) || base || jsonb_build_object(
    'case', public.staff_case_json(s, actor),
    'booking', case when b.id is null then null else jsonb_build_object(
      'id', b.id, 'publicCode', b.public_code, 'title', (select l.title from public.listings l where l.id = b.listing_id),
      'status', public.dashboard_booking_status(b), 'startDate', b.start_date, 'endDate', b.end_date,
      'totalCents', b.total_cents, 'ownerName', public.dashboard_person_name(b.owner_id),
      'renterName', public.dashboard_person_name(b.renter_id)) end,
    'queues', (select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name) order by q.position) from public.support_queues q),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'roleLabel', public.staff_role_label(m.role), 'available', m.available,
        'load', (select count(*) from public.support_requests x where x.assignee = m.user_id and x.status in ('open', 'waiting')),
        'capacity', m.capacity) order by public.staff_role_rank(m.role), m.user_id), '[]'::jsonb)
      from public.staff_members m where m.status = 'active'),
    'role', authz ->> 'role',
    'refundLimitCents', (select m.refund_limit_cents from public.staff_members m where m.user_id = actor));
end $$;

-- Case actions that the original ticket action doesn't cover, plus a customer-notifying reply.
--   reply {body}                 customer sees it in Help and gets an email (their settings)
--   assign {assignee}            agents may only take a case for themselves
--   transfer {queue}             agents can't move into supervisor-only queues
--   escalate (reason)            asks a supervisor: Escalations queue, unassigned
--   priority {priority}          supervisor or admin
--   reopen
--   triage {queue, assignee?}    supervisor or admin: sends a triage case to its team
create function public.staff_case_action(
  p_ticket uuid, p_action text, p_payload jsonb default '{}'::jsonb, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'case_action', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  payload jsonb := coalesce(p_payload, '{}'::jsonb);
  s public.support_requests;
  r public.support_requests;
  target uuid;
  queue_ text;
  pri text;
  result jsonb;
  notification_id bigint;
  before_state jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into s from public.support_requests where id = p_ticket for update;
  if s.id is null or p_action not in ('reply', 'assign', 'transfer', 'escalate', 'priority', 'reopen', 'triage') then
    return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', p_ticket::text, 'invalid case action', 'invalid_request');
  end if;
  if role_ = 'agent' and (p_action in ('priority', 'triage')
     or exists (select 1 from public.support_queues z where z.id = s.queue and z.supervisor_only) and s.assignee is distinct from actor) then
    return public.staff_refuse_agent(actor, 'case_action', 'Support');
  end if;
  before_state := public.staff_case_json(s, actor);

  if p_action = 'reply' then
    result := public.staff_ticket_action(p_ticket, 'reply', p_reason, null,
      jsonb_build_object('body', payload ->> 'body', 'channel', 'in_app'));
    if not (result ->> 'ok')::boolean then return result; end if;
    update public.support_requests set escalated_at = null where id = s.id and escalated_at is not null and assignee = actor;
    insert into public.notifications (user_id, type, payload)
    values (s.user_id, 'support_reply', jsonb_build_object(
      'title', 'Support replied to ' || coalesce(s.public_code, 'your request'),
      'body', left(btrim(payload ->> 'body'), 200), 'ticketId', s.id, 'ticketCode', s.public_code,
      'url', '/help/requests/' || s.id::text))
    returning id into notification_id;
    -- A reply the customer asked for: always in the app and by email (critical type).
    insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id, priority)
    values ('notification', 'renter', s.user_id, notification_id, 2);
    return result;
  elsif p_action = 'assign' then
    target := coalesce(nullif(payload ->> 'assignee', '')::uuid, actor);
    if role_ = 'agent' and target <> actor then return public.staff_refuse_agent(actor, 'case_action', 'Support'); end if;
    if not exists (select 1 from public.staff_members m where m.user_id = target and m.status = 'active') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'not active staff', 'invalid_assignee');
    end if;
    update public.support_requests set assignee = target where id = s.id;
  elsif p_action in ('transfer', 'triage') then
    queue_ := payload ->> 'queue';
    if not exists (select 1 from public.support_queues q where q.id = queue_)
       or (role_ = 'agent' and exists (select 1 from public.support_queues q where q.id = queue_ and q.supervisor_only))
       or not public.mp_reason_ok(coalesce(p_reason, 'Sent to ' || queue_)) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid queue', 'invalid_queue');
    end if;
    target := nullif(payload ->> 'assignee', '')::uuid;
    if target is not null and not exists (select 1 from public.staff_members m where m.user_id = target and m.status = 'active') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'not active staff', 'invalid_assignee');
    end if;
    r := s;
    r.queue := queue_;
    if s.first_reply_at is null then r := public.support_set_due(r, s.created_at); end if;
    update public.support_requests set queue = r.queue, respond_by = r.respond_by, resolve_by = r.resolve_by,
      assignee = case when p_action = 'triage' then target when target is not null then target else null end,
      triage_reasons = case when p_action = 'triage' then '{}' else triage_reasons end,
      escalated_at = case when queue_ = 'escalations' then escalated_at else null end
     where id = s.id;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal',
      'Moved to ' || (select q.name from public.support_queues q where q.id = queue_)
      || coalesce(': ' || nullif(btrim(p_reason), ''), ''), true);
  elsif p_action = 'escalate' then
    if not public.mp_reason_ok(p_reason) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'reason required', 'reason_required');
    end if;
    update public.support_requests set escalated_at = now(), escalated_by = actor,
      escalation_reason = btrim(p_reason), queue = 'escalations', assignee = null
     where id = s.id;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', 'Asked a supervisor: ' || btrim(p_reason), true);
  elsif p_action = 'priority' then
    pri := payload ->> 'priority';
    if not exists (select 1 from public.support_priorities p where p.name = pri) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid priority', 'invalid_request');
    end if;
    r := s;
    r.priority := pri;
    if s.first_reply_at is null then r := public.support_set_due(r, s.created_at); end if;
    update public.support_requests set priority = pri, respond_by = r.respond_by, resolve_by = r.resolve_by where id = s.id;
  elsif p_action = 'reopen' then
    if s.status not in ('resolved', 'closed') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'not resolved', 'invalid_request');
    end if;
    r := public.support_set_due(s, now());
    update public.support_requests set status = 'open', resolved_at = null,
      respond_by = r.respond_by, resolve_by = r.resolve_by where id = s.id;
  end if;

  select * into r from public.support_requests where id = s.id;
  perform public.write_admin_audit(actor, 'case_action', 'Support', 'ticket', s.id::text,
    before_state, public.staff_case_json(r, actor) || jsonb_build_object('action', p_action, 'payload', payload),
    coalesce(btrim(p_reason), p_action));
  return jsonb_build_object('ok', true, 'action', p_action, 'case', public.staff_case_json(r, actor));
end $$;

-- Bulk assign or transfer (supervisor or admin).
create function public.staff_cases_bulk(p_tickets uuid[], p_action text, p_payload jsonb, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'cases_bulk', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  t uuid;
  r jsonb;
  done integer := 0;
  failed integer := 0;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'cases_bulk', 'Support'); end if;
  if p_action not in ('assign', 'transfer', 'priority') or cardinality(coalesce(p_tickets, '{}')) not between 1 and 100 then
    return public.mp_refuse(actor, 'cases_bulk', 'Support', null, null, 'invalid bulk action', 'invalid_request');
  end if;
  foreach t in array p_tickets loop
    r := public.staff_case_action(t, p_action, p_payload, p_reason);
    if (r ->> 'ok')::boolean then done := done + 1; else failed := failed + 1; end if;
  end loop;
  return jsonb_build_object('ok', true, 'done', done, 'failed', failed);
end $$;

-- The signed-in staff member's own availability.
create function public.staff_set_available(p_available boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare authz jsonb := public.staff_assert(false, 'availability_changed', 'Support');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  update public.staff_members set available = coalesce(p_available, true) where user_id = (authz ->> 'staff')::uuid;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'availability_changed', 'Support',
    p_new => jsonb_build_object('available', p_available));
  return jsonb_build_object('ok', true, 'available', coalesce(p_available, true));
end $$;

-- Team settings: capacity (supervisor or admin), on call (admin).
create function public.staff_set_team(p_user uuid, p_capacity integer default null, p_on_call boolean default null,
                                      p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'team_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  m public.staff_members;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' or (p_on_call is not null and authz ->> 'role' <> 'super_admin') then
    return public.staff_refuse_agent(actor, 'team_changed', 'Staff');
  end if;
  select * into m from public.staff_members where user_id = p_user;
  if m.user_id is null or m.status <> 'active' or (p_capacity is not null and p_capacity not between 1 and 100) then
    return public.mp_refuse(actor, 'team_changed', 'Staff', 'staff_member', p_user::text, 'invalid', 'invalid_request');
  end if;
  if p_capacity is not null then update public.staff_members set capacity = p_capacity where user_id = p_user; end if;
  if p_on_call is true then update public.platform_config set support_on_call = p_user;
  elsif p_on_call is false then update public.platform_config set support_on_call = null where support_on_call = p_user; end if;
  perform public.write_admin_audit(actor, 'team_changed', 'Staff', 'staff_member', p_user::text,
    jsonb_build_object('capacity', m.capacity), jsonb_build_object('capacity', p_capacity, 'onCall', p_on_call), p_reason);
  return jsonb_build_object('ok', true);
end $$;

-- Approvals a supervisor or admin can decide.
create function public.staff_my_approvals()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'approvals_viewed', 'Approvals');
  actor uuid := (authz ->> 'staff')::uuid;
  lim integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'approvals_viewed', 'Approvals'); end if;
  select refund_limit_cents into lim from public.staff_members where user_id = actor;
  perform public.write_admin_audit(actor, 'approvals_viewed', 'Approvals');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'entityType', r.entity_type,
      'entityId', r.entity_id, 'requestedCents', r.requested_cents, 'reason', r.reason,
      'requestedBy', public.dashboard_person_name(r.requested_by),
      'requesterRole', public.staff_role_label((select m.role from public.staff_members m where m.user_id = r.requested_by)),
      'createdAt', r.created_at,
      'bookingCode', case when r.entity_type = 'booking' then
        (select b.public_code from public.bookings b where b.id::text = r.entity_id) end,
      'canDecide', r.requested_by <> actor and (authz ->> 'role' = 'super_admin' or (r.kind = 'refund'
         and exists (select 1 from public.staff_members q where q.user_id = r.requested_by and q.role = 'agent')
         and coalesce(r.requested_cents, 0) <= coalesce(lim, 0))))
      order by r.created_at)
    from public.approval_requests r where r.status = 'pending'), '[]'::jsonb));
end $$;

-- Admin: queues and routing rules.
create function public.staff_support_setup()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare authz jsonb := public.staff_assert(false, 'support_setup_viewed', 'Configuration');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse((authz ->> 'staff')::uuid, 'support_setup_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'support_setup_viewed', 'Configuration');
  return jsonb_build_object('ok', true,
    'queues', (select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team, 'stream', q.stream,
        'firstReplyHours', q.first_reply_hours, 'resolveHours', q.resolve_hours, 'autoAssign', q.auto_assign,
        'supervisorOnly', q.supervisor_only, 'position', q.position) order by q.position) from public.support_queues q),
    'rules', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'kind', r.kind, 'pattern', r.pattern,
        'queue', r.queue, 'priority', r.priority, 'position', r.position, 'enabled', r.enabled) order by r.position, r.id)
      from public.support_routing_rules r), '[]'::jsonb),
    'priorities', (select jsonb_agg(p.name order by p.rank) from public.support_priorities p),
    'triageWords', (select c.support_triage_words from public.platform_config c limit 1));
end $$;

create function public.staff_queue_save(p_queue jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'queue_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  before_value jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' or not public.mp_reason_ok(p_reason) then
    return public.mp_refuse(actor, 'queue_saved', 'Configuration', 'support_queue', p_queue ->> 'id', 'admin and reason required', 'forbidden');
  end if;
  select to_jsonb(q) into before_value from public.support_queues q where q.id = p_queue ->> 'id';
  begin
    insert into public.support_queues (id, name, team, stream, first_reply_hours, resolve_hours, auto_assign, supervisor_only, position)
    values (p_queue ->> 'id', btrim(p_queue ->> 'name'), p_queue ->> 'team', p_queue ->> 'stream',
            (p_queue ->> 'firstReplyHours')::integer, (p_queue ->> 'resolveHours')::integer,
            coalesce((p_queue ->> 'autoAssign')::boolean, false), coalesce((p_queue ->> 'supervisorOnly')::boolean, false),
            coalesce((p_queue ->> 'position')::integer, 99))
    on conflict (id) do update set name = excluded.name, team = excluded.team, stream = excluded.stream,
      first_reply_hours = excluded.first_reply_hours, resolve_hours = excluded.resolve_hours,
      auto_assign = excluded.auto_assign, supervisor_only = excluded.supervisor_only,
      position = excluded.position, updated_at = now();
  exception when check_violation or not_null_violation or invalid_text_representation then
    return public.mp_refuse(actor, 'queue_saved', 'Configuration', 'support_queue', p_queue ->> 'id', 'invalid queue', 'invalid_request');
  end;
  perform public.write_admin_audit(actor, 'queue_saved', 'Configuration', 'support_queue', p_queue ->> 'id',
    before_value, p_queue, btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

create function public.staff_routing_rule_save(p_rule jsonb, p_delete boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'routing_rule_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  rid uuid := nullif(p_rule ->> 'id', '')::uuid;
  before_value jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' or not public.mp_reason_ok(p_reason) then
    return public.mp_refuse(actor, 'routing_rule_saved', 'Configuration', 'routing_rule', rid::text, 'admin and reason required', 'forbidden');
  end if;
  select to_jsonb(r) into before_value from public.support_routing_rules r where r.id = rid;
  begin
    if p_delete then
      delete from public.support_routing_rules where id = rid;
    elsif rid is null then
      insert into public.support_routing_rules (name, kind, pattern, queue, priority, position, enabled)
      values (btrim(p_rule ->> 'name'), nullif(p_rule ->> 'kind', ''), nullif(p_rule ->> 'pattern', ''), p_rule ->> 'queue',
              nullif(p_rule ->> 'priority', ''), coalesce((p_rule ->> 'position')::integer, 99),
              coalesce((p_rule ->> 'enabled')::boolean, true))
      returning id into rid;
    else
      update public.support_routing_rules set name = btrim(p_rule ->> 'name'), kind = nullif(p_rule ->> 'kind', ''),
        pattern = nullif(p_rule ->> 'pattern', ''), queue = p_rule ->> 'queue', priority = nullif(p_rule ->> 'priority', ''),
        position = coalesce((p_rule ->> 'position')::integer, position),
        enabled = coalesce((p_rule ->> 'enabled')::boolean, enabled), updated_at = now()
       where id = rid;
    end if;
    -- An invalid pattern fails here instead of on the next customer request.
    perform 'x' ~* coalesce(nullif(p_rule ->> 'pattern', ''), 'x');
  exception when check_violation or not_null_violation or foreign_key_violation
              or invalid_regular_expression or invalid_text_representation then
    return public.mp_refuse(actor, 'routing_rule_saved', 'Configuration', 'routing_rule', rid::text, 'invalid rule', 'invalid_request');
  end;
  perform public.write_admin_audit(actor, 'routing_rule_saved', 'Configuration', 'routing_rule', rid::text,
    before_value, case when p_delete then null else p_rule end, btrim(p_reason));
  return jsonb_build_object('ok', true, 'id', rid);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Customer side of the conversation
-- ---------------------------------------------------------------------------------------------
insert into public.notification_types (type, label, description, critical, default_email) values
  ('support_reply', 'Support replies', 'When our support team replies to your request.', true, true)
on conflict (type) do nothing;

create function public.my_support_thread(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select * into s from public.support_requests where id = p_ticket and user_id = me;
  if s.id is null then return null; end if;
  return jsonb_build_object(
    'id', s.id, 'publicCode', s.public_code, 'topic', s.topic, 'kind', s.kind, 'status', s.status,
    'createdAt', s.created_at, 'bookingId', s.booking_id,
    'bookingCode', (select b.public_code from public.bookings b where b.id = s.booking_id),
    'canReply', s.status in ('open', 'waiting', 'resolved')
                and (s.resolved_at is null or s.resolved_at > now() - interval '14 days'),
    'messages', (select jsonb_agg(m order by m ->> 'at', m ->> 'id') from (
        select jsonb_build_object('id', s.id, 'at', s.created_at, 'from', 'customer', 'author', 'You', 'body', s.message) as m
        union all
        select jsonb_build_object('id', x.id, 'at', x.created_at,
          'from', x.author_role,
          'author', case when x.author_role = 'staff'
                         then split_part(public.dashboard_person_name(x.author), ' ', 1) || ' from YBuy support'
                         else 'You' end,
          'body', x.body)
          from public.support_messages x where x.ticket_id = s.id and not x.internal) t));
end $$;

create function public.my_support_reply(p_ticket uuid, p_body text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
  r public.support_requests;
  body_ text := btrim(coalesce(p_body, ''));
  max_chars integer;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select support_message_max_chars into max_chars from public.platform_config limit 1;
  select * into s from public.support_requests where id = p_ticket and user_id = me for update;
  if s.id is null then perform public.raise_code('not_found'); end if;
  if char_length(body_) not between 1 and coalesce(max_chars, 5000) then perform public.raise_code('invalid_message'); end if;
  if s.status = 'closed' or (s.resolved_at is not null and s.resolved_at <= now() - interval '14 days') then
    perform public.raise_code('request_closed');
  end if;
  insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
  values (s.id, me, 'customer', 'in_app', body_, false);
  r := public.support_set_due(s, now());
  update public.support_requests set status = 'open', resolved_at = null, waiting_since = null,
    last_customer_at = now(), respond_by = r.respond_by,
    resolve_by = case when s.status = 'resolved' then r.resolve_by else resolve_by end
   where id = s.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
revoke all on function public.staff_role_rank(text), public.staff_role_label(text),
  public.support_business_due(timestamptz, numeric), public.support_is_open(timestamptz),
  public.support_set_due(public.support_requests, timestamptz), public.support_requests_route()
  from public, anon, authenticated;
revoke all on function public.staff_cases(text, text, text), public.staff_support_overview(),
  public.staff_case_detail(uuid), public.staff_case_action(uuid, text, jsonb, text),
  public.staff_cases_bulk(uuid[], text, jsonb, text), public.staff_set_available(boolean),
  public.staff_set_team(uuid, integer, boolean, text), public.staff_my_approvals(),
  public.staff_support_setup(), public.staff_queue_save(jsonb, text),
  public.staff_routing_rule_save(jsonb, boolean, text),
  public.my_support_thread(uuid), public.my_support_reply(uuid, text)
  from public, anon;
grant execute on function public.staff_cases(text, text, text), public.staff_support_overview(),
  public.staff_case_detail(uuid), public.staff_case_action(uuid, text, jsonb, text),
  public.staff_cases_bulk(uuid[], text, jsonb, text), public.staff_set_available(boolean),
  public.staff_set_team(uuid, integer, boolean, text), public.staff_my_approvals(),
  public.staff_support_setup(), public.staff_queue_save(jsonb, text),
  public.staff_routing_rule_save(jsonb, boolean, text),
  public.my_support_thread(uuid), public.my_support_reply(uuid, text)
  to authenticated;
