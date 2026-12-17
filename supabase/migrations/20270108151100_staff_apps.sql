-- =============================================================================================
-- Staff apps (docs/staff-apps-scenarios.md): the three role-locked sites, their frame data,
-- people and teams, and alerts. Later sections of this file add the case model, decisions,
-- approvals and settings. Builds on 20270108151000_staff_roles_queues.sql; edits no applied
-- migration.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- People and teams (F7, S10–S13, D9)
-- ---------------------------------------------------------------------------------------------
alter table public.staff_members
  add column title text check (title is null or char_length(btrim(title)) between 1 and 80),
  add column team text not null default 'support'
    check (team in ('support', 'finance', 'trust', 'engineering', 'leadership')),
  add column manager_id uuid references public.staff_members (user_id) on delete set null,
  add column shift text check (shift is null or char_length(shift) <= 80),
  add column queues text[] not null default '{}',
  add column skills jsonb not null default '{}'::jsonb check (jsonb_typeof(skills) = 'object'),
  add column can_approve boolean not null default false,
  add column invited_at timestamptz,
  add constraint staff_members_not_own_manager check (manager_id is null or manager_id <> user_id);

-- Supervisors approve within their limit; Admins approve everything.
update public.staff_members set can_approve = true where role in ('admin', 'super_admin');
update public.staff_members set team = 'leadership' where role = 'super_admin';
update public.staff_members set title = public.staff_role_label(role) where title is null;
update public.staff_members set queues = array['general', 'callbacks', 'disputes'] where role = 'agent' and queues = '{}';
update public.staff_members set queues = array['triage', 'disputes', 'escalations'] where role = 'admin' and queues = '{}';

-- ---------------------------------------------------------------------------------------------
-- Alerts (F6): staff-only notifications that open a case
-- ---------------------------------------------------------------------------------------------
create table public.staff_alerts (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff_members (user_id) on delete cascade,
  text text not null check (char_length(text) between 1 and 300),
  ticket_id uuid references public.support_requests (id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index staff_alerts_unread on public.staff_alerts (staff_id, created_at desc) where read_at is null;
alter table public.staff_alerts enable row level security;
revoke all on public.staff_alerts from anon, authenticated;

create function public.staff_alert(p_staff uuid, p_text text, p_ticket uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.staff_alerts (staff_id, text, ticket_id)
  select p_staff, left(p_text, 300), p_ticket
   where p_staff is not null and exists (select 1 from public.staff_members m where m.user_id = p_staff and m.status = 'active');
$$;
revoke all on function public.staff_alert(uuid, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Which app each role uses (F1). The page gate and every app RPC use this.
-- ---------------------------------------------------------------------------------------------
create function public.staff_app_role(p_app text) returns text
language sql immutable set search_path = '' as $$
  select case p_app when 'support' then 'agent' when 'supervisor' then 'admin' when 'admin' then 'super_admin' end;
$$;
revoke all on function public.staff_app_role(text) from public, anon, authenticated;

-- The frame's data: who is signed in, sidebar counts, alerts and support hours.
create function public.staff_app_frame(p_app text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'app_opened', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  m public.staff_members;
  cfg public.platform_config;
  scope text[];
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if public.staff_app_role(p_app) is distinct from authz ->> 'role' then
    return public.mp_refuse(actor, 'app_opened', 'Staff', null, p_app, 'wrong app for role', 'wrong_app');
  end if;
  select * into m from public.staff_members where user_id = actor;
  select * into cfg from public.platform_config limit 1;
  -- Agents count their team's queues (never triage or escalations); supervisors count all.
  scope := case when m.role = 'agent'
                then array(select q.id from public.support_queues q where q.team = m.team and not q.supervisor_only)
                else array(select q.id from public.support_queues q) end;
  return jsonb_build_object('ok', true,
    'me', jsonb_build_object('userId', actor, 'name', public.dashboard_person_name(actor), 'role', m.role,
      'roleLabel', public.staff_role_label(m.role), 'title', coalesce(m.title, public.staff_role_label(m.role)),
      'team', m.team, 'available', m.available, 'capacity', m.capacity,
      'refundLimitCents', m.refund_limit_cents, 'canApprove', m.can_approve),
    'supportOpen', public.support_is_open(now()),
    'timeZone', cfg.support_timezone,
    'onCall', case when cfg.support_on_call is null then null else public.dashboard_person_name(cfg.support_on_call) end,
    'counts', jsonb_build_object(
      'open', (select count(*) from public.support_requests s where s.status in ('open', 'waiting')
                 and (s.queue = any (scope) or s.assignee = actor)),
      'overdue', (select count(*) from public.support_requests s where s.status = 'open' and s.respond_by < now()
                   and (s.queue = any (scope) or s.assignee = actor)),
      'triage', (select count(*) from public.support_requests s where s.queue = 'triage' and s.status in ('open', 'waiting')),
      'approvals', (select count(*) from public.approval_requests r where r.status = 'pending')),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'stream', q.stream,
        'open', (select count(*) from public.support_requests s where s.queue = q.id and s.status in ('open', 'waiting')))
        order by q.position), '[]'::jsonb)
      from public.support_queues q where q.id = any (scope) and q.id <> 'triage'
        and (m.role <> 'agent' or q.id <> 'escalations')),
    'streams', (select jsonb_agg(jsonb_build_object('id', st.id,
        'open', (select count(*) from public.support_requests s join public.support_queues q on q.id = s.queue
                  where q.stream = st.id and s.queue <> 'triage' and s.status in ('open', 'waiting'))) order by st.pos)
      from (values ('help', 1), ('tech', 2), ('disputes', 3)) st(id, pos)),
    'alertsUnread', (select count(*) from public.staff_alerts a where a.staff_id = actor and a.read_at is null));
end $$;

create function public.staff_alerts_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'alerts_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'text', a.text, 'ticketId', a.ticket_id,
      'createdAt', a.created_at, 'read', a.read_at is not null) order by a.created_at desc)
    from (select * from public.staff_alerts where staff_id = actor order by created_at desc limit 20) a), '[]'::jsonb));
end $$;

create function public.staff_alerts_read(p_alert uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'alerts_read', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  update public.staff_alerts set read_at = now()
   where staff_id = actor and read_at is null and (p_alert is null or id = p_alert);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.staff_app_frame(text), public.staff_alerts_list(), public.staff_alerts_read(uuid)
  from public, anon;
grant execute on function public.staff_app_frame(text), public.staff_alerts_list(), public.staff_alerts_read(uuid)
  to authenticated;

-- ============================================================================================
-- S2. One case model (docs/staff-apps-scenarios.md A1–A29). Help requests, call backs, disputes,
-- safety reports and chargebacks are all cases with a type, a category and a detailed stage.
-- `status` stays the coarse value older code and the customer side read (open, waiting, resolved,
-- closed); `stage` is the detailed one staff see. A trigger keeps them in step.
-- ============================================================================================
alter table public.platform_config
  add column support_triage_mode text not null default 'unclear' check (support_triage_mode in ('unclear', 'all', 'off')),
  add column support_triage_amount_cents integer not null default 20000 check (support_triage_amount_cents between 0 and 500000),
  add column support_reminder_hours integer not null default 12 check (support_reminder_hours between 1 and 71),
  add column support_no_response text not null default 'default' check (support_no_response in ('default', 'resolve')),
  add column support_appeal_days integer not null default 7 check (support_appeal_days between 1 and 30),
  add column support_auto_close_days integer not null default 7 check (support_auto_close_days between 1 and 30),
  add column support_retention_years integer not null default 2 check (support_retention_years between 1 and 10),
  -- Who sees full contact details: 'supervisor', 'trust' (Trust & safety agents) and 'admin'.
  add column support_pii_roles text[] not null default '{supervisor,trust,admin}'
    check (support_pii_roles <@ '{supervisor,trust,admin}'::text[]),
  add column support_about_you boolean not null default true,
  add column demographics_min_group integer not null default 5 check (demographics_min_group between 5 and 100);

-- "When the customer picks <category>, send to <queue>" (Admin → Queues and routing).
create table public.support_category_routes (
  category text primary key check (category in ('Booking', 'Payments', 'Payouts', 'Chargeback', 'Bidding', 'Handoff',
    'Damage', 'Not as described', 'Account', 'Safety', 'Bug', 'Other')),
  queue text not null references public.support_queues (id)
);
insert into public.support_category_routes (category, queue) values
  ('Booking', 'general'), ('Payments', 'payments'), ('Payouts', 'payments'), ('Chargeback', 'payments'),
  ('Bidding', 'general'), ('Handoff', 'disputes'), ('Damage', 'disputes'), ('Not as described', 'disputes'),
  ('Account', 'general'), ('Safety', 'safety'), ('Bug', 'bugs'), ('Other', 'general');
alter table public.support_category_routes enable row level security;
revoke all on public.support_category_routes from anon, authenticated;

alter table public.support_requests
  add column case_type text not null default 'support'
    check (case_type in ('support', 'dispute', 'callback', 'safety', 'chargeback', 'bug')),
  add column category text references public.support_category_routes (category),
  add column channel text not null default 'app' check (channel in ('app', 'help_chat', 'email', 'phone', 'stripe')),
  add column stage text not null default 'new' check (stage in ('new', 'open', 'waiting_customer', 'waiting_other',
    'under_review', 'pending_approval', 'appeal_review', 'resolved', 'closed')),
  add column amount_cents integer check (amount_cents >= 0),
  add column wait_until timestamptz,
  add column wait_party text check (wait_party in ('renter', 'owner', 'both', 'customer')),
  add column reminded_at timestamptz,
  add column call_attempts integer not null default 0 check (call_attempts >= 0),
  add column legal_hold boolean not null default false,
  add column merged_into uuid references public.support_requests (id) on delete set null,
  add column linked uuid[] not null default '{}',
  add column dispute_id uuid unique references public.disputes (id) on delete set null,
  add column resolution text check (resolution is null or char_length(resolution) <= 300),
  add column decision jsonb,
  add column appeal_until timestamptz,
  add column appeal jsonb,
  add column closed_at timestamptz,
  add constraint support_requests_not_self_merged check (merged_into is distinct from id);
create index support_requests_waiting on public.support_requests (wait_until) where stage in ('waiting_customer', 'waiting_other');
create index support_requests_resolved on public.support_requests (resolved_at) where stage = 'resolved';

alter table public.support_requests drop constraint support_requests_kind_check;
alter table public.support_requests add constraint support_requests_kind_check
  check (kind in ('contact', 'problem', 'callback', 'dispute', 'chargeback', 'safety'));

update public.support_requests set
  case_type = case kind when 'callback' then 'callback' else 'support' end,
  channel = case kind when 'callback' then 'help_chat' else 'app' end,
  stage = case status when 'waiting' then 'waiting_customer' when 'resolved' then 'resolved' when 'closed' then 'closed'
                      else case when first_reply_at is null then 'new' else 'open' end end;

create function public.support_stage_status(p_stage text) returns text
language sql immutable set search_path = '' as $$
  select case when p_stage like 'waiting%' then 'waiting' when p_stage in ('resolved', 'closed') then p_stage else 'open' end;
$$;

create function public.support_requests_stage() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.status := public.support_stage_status(new.stage);
  elsif new.stage is distinct from old.stage then
    new.status := public.support_stage_status(new.stage);
  elsif new.status is distinct from old.status then
    -- Older code (ticket replies, reopen) moved the coarse status: pick the matching stage.
    new.stage := case new.status
      when 'waiting' then case when old.stage like 'waiting%' then old.stage else 'waiting_customer' end
      when 'open' then case when old.stage in ('new', 'open', 'under_review', 'pending_approval', 'appeal_review')
                            then old.stage else 'open' end
      else new.status end;
  end if;
  if tg_op = 'UPDATE' and new.stage = 'new' and new.first_reply_at is not null and old.first_reply_at is null then
    new.stage := 'open';
  end if;
  if new.stage not like 'waiting%' then
    new.wait_until := null; new.wait_party := null; new.reminded_at := null;
  end if;
  if new.stage = 'resolved' and (tg_op = 'INSERT' or old.stage <> 'resolved') then
    new.resolved_at := coalesce(new.resolved_at, now());
  elsif new.stage = 'closed' and (tg_op = 'INSERT' or old.stage <> 'closed') then
    new.closed_at := now();
  elsif new.stage not in ('resolved', 'closed') then
    new.resolved_at := null; new.closed_at := null;
  end if;
  return new;
end $$;
create trigger support_requests_stage before insert or update on public.support_requests
  for each row execute function public.support_requests_stage();

-- Routing (replaces the 151000 version): categories first, then the free-text rules. Triage follows
-- Admin → Case rules: only unclear cases, all cases, or off. Auto-assign stays inside the queue's team.
create or replace function public.support_requests_route() returns trigger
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
  if new.case_type = 'safety' or new.category = 'Safety' then
    queue_ := 'safety'; new.priority := 'urgent'; new.category := 'Safety';
  elsif new.case_type = 'callback' then
    queue_ := 'callbacks';
  elsif new.case_type = 'chargeback' then
    queue_ := 'payments'; new.category := coalesce(new.category, 'Chargeback');
  elsif new.category is not null then
    select r.queue into queue_ from public.support_category_routes r where r.category = new.category;
  end if;
  if queue_ is null then
    select * into rule from public.support_routing_rules r
     where r.enabled and (r.kind is null or r.kind = new.kind)
       and (r.pattern is null or text_ ~* r.pattern)
     order by r.position, r.id limit 1;
    queue_ := coalesce(rule.queue, 'general');
    if rule.priority is not null then new.priority := rule.priority; end if;
    if rule.id is null and new.category is null then reasons := reasons || 'No routing rule matched'::text; end if;
  end if;
  if queue_ <> 'safety' and cfg.support_triage_mode <> 'off' then
    if new.category = 'Other' then reasons := reasons || 'Customer picked “Other”'::text; end if;
    if new.booking_id is not null then
      select s.public_code into other_code from public.support_requests s
       where s.booking_id = new.booking_id and s.status in ('open', 'waiting') limit 1;
      if other_code is not null then reasons := reasons || ('Same booking as ' || other_code); end if;
    end if;
    if coalesce(new.amount_cents, 0) > cfg.support_triage_amount_cents then
      reasons := reasons || ('Amount $' || to_char(new.amount_cents / 100.0, 'FM999990.00') || ' is over $'
        || to_char(cfg.support_triage_amount_cents / 100.0, 'FM999990'));
    end if;
    if text_ ~* cfg.support_triage_words then reasons := reasons || 'Mentions legal action'::text; end if;
    if new.user_id is not null and exists (select 1 from public.account_restrictions a
        where a.user_id = new.user_id and a.status::text <> 'active') then
      reasons := reasons || 'Account is restricted'::text;
    end if;
    if cfg.support_triage_mode = 'all' and cardinality(reasons) = 0 then
      reasons := reasons || 'Triage is on for all new cases'::text;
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
  if new.assignee is null and exists (select 1 from public.support_queues q where q.id = new.queue and q.auto_assign) then
    select m.user_id into new.assignee from public.staff_members m
     where m.status = 'active' and m.available and m.role = 'agent'
       and m.team = (select q.team from public.support_queues q where q.id = new.queue)
       and new.queue = any (m.queues)
       and (select count(*) from public.support_requests x where x.assignee = m.user_id
             and x.status in ('open', 'waiting')) < m.capacity
     order by (select count(*) from public.support_requests x where x.assignee = m.user_id
               and x.status in ('open', 'waiting')), m.user_id
     limit 1;
  end if;
  return new;
end $$;

-- The other side of a case's booking (the person the customer is in a dispute with).
create function public.support_other_party(s public.support_requests) returns uuid
language sql stable security definer set search_path = '' as $$
  select case when b.renter_id = s.user_id then b.owner_id when b.owner_id = s.user_id then b.renter_id end
    from public.bookings b where b.id = s.booking_id;
$$;
revoke all on function public.support_other_party(public.support_requests) from public, anon, authenticated;

-- Disputes become cases. The dispute row keeps the money flow (decide, approvals); the case is
-- where staff work it and where the customer follows it.
create function public.disputes_case_sync() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  case_id uuid;
begin
  if tg_op = 'INSERT' then
    insert into public.support_requests (user_id, kind, topic, message, booking_id, case_type, category, channel,
                                         dispute_id, amount_cents, public_code, created_at)
    values (new.opened_by, 'dispute', new.subject, new.description, new.booking_id, 'dispute',
            case when coalesce(new.requested_cents, 0) > 0 then 'Damage' else 'Not as described' end, 'app',
            new.id, new.requested_cents, new.public_code, new.created_at);
    return new;
  end if;
  select id into case_id from public.support_requests where dispute_id = new.id;
  if case_id is null or new.stage is not distinct from old.stage and new.decision is not distinct from old.decision then
    return new;
  end if;
  update public.support_requests set
    stage = case new.stage
      when 'waiting_for_other' then 'waiting_other'
      when 'waiting_for_customer' then 'waiting_other'
      when 'under_review' then case when new.decision is not null then 'pending_approval' else 'under_review' end
      when 'resolved' then 'resolved'
      else case when stage = 'new' then 'new' else 'open' end end,
    wait_until = case when new.stage like 'waiting%' then new.respond_by else wait_until end,
    decision = case when new.decision is null then decision else jsonb_build_object(
      'outcome', coalesce(decision ->> 'outcome', new.decision), 'amountCents', new.decision_cents,
      'reason', new.decision_reason, 'by', new.decided_by, 'at', new.decided_at,
      'state', case when new.stage = 'resolved' then 'done' else 'pending' end) end,
    resolution = case when new.stage = 'resolved' and new.decision is not null then
      initcap(replace(new.decision, '_', ' ')) || coalesce(' $' || to_char(new.decision_cents / 100.0, 'FM999990.00'), '')
      else resolution end,
    appeal_until = case when new.stage = 'resolved' and new.decision is not null
      then now() + make_interval(days => (select c.support_appeal_days from public.platform_config c limit 1))
      else appeal_until end
   where id = case_id;
  return new;
end $$;
create trigger disputes_case_sync after insert or update on public.disputes
  for each row execute function public.disputes_case_sync();

insert into public.support_requests (user_id, kind, topic, message, booking_id, case_type, category, channel,
                                     dispute_id, amount_cents, public_code, created_at)
select d.opened_by, 'dispute', d.subject, d.description, d.booking_id, 'dispute',
       case when coalesce(d.requested_cents, 0) > 0 then 'Damage' else 'Not as described' end, 'app',
       d.id, d.requested_cents, d.public_code, d.created_at
  from public.disputes d
 where d.stage <> 'resolved' and not exists (select 1 from public.support_requests s where s.dispute_id = d.id);

-- Agents work their own team's queues (never supervisor-only ones), plus anything assigned to them.
create function public.staff_can_see_case(s public.support_requests, actor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (select m.role from public.staff_members m where m.user_id = actor and m.status = 'active')
    when 'agent' then coalesce(s.assignee = actor, false) or coalesce(s.escalated_by = actor, false)
      or exists (select 1 from public.support_queues q join public.staff_members m on m.user_id = actor
                  where q.id = s.queue and not q.supervisor_only and q.team = m.team)
    when 'admin' then true
    when 'super_admin' then true
    else false end;
$$;
revoke all on function public.staff_can_see_case(public.support_requests, uuid) from public, anon, authenticated;

create or replace function public.staff_case_json(s public.support_requests, actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'publicCode', s.public_code, 'subject', s.topic, 'kind', s.kind,
    'caseType', s.case_type, 'category', s.category, 'channel', s.channel, 'stage', s.stage,
    'status', s.status, 'priority', s.priority, 'queue', s.queue,
    'queueName', (select q.name from public.support_queues q where q.id = s.queue),
    'team', (select q.team from public.support_queues q where q.id = s.queue),
    'stream', (select q.stream from public.support_queues q where q.id = s.queue),
    'assignee', s.assignee, 'assigneeName', case when s.assignee is null then null else public.dashboard_person_name(s.assignee) end,
    'mine', s.assignee = actor,
    'customerId', s.user_id,
    'customerName', coalesce(public.dashboard_person_name(s.user_id), s.reply_email),
    'customerSide', (select case when b.renter_id = s.user_id then 'renter' when b.owner_id = s.user_id then 'owner' end
                       from public.bookings b where b.id = s.booking_id),
    'otherPartyName', (select public.dashboard_person_name(public.support_other_party(s))),
    'bookingId', s.booking_id, 'bookingCode', (select b.public_code from public.bookings b where b.id = s.booking_id),
    'tags', to_jsonb(coalesce(s.tags, '{}')),
    'amountCents', s.amount_cents,
    'triageReasons', to_jsonb(s.triage_reasons),
    'escalated', s.escalated_at is not null and s.status in ('open', 'waiting'),
    'escalationReason', s.escalation_reason,
    'escalatedBy', case when s.escalated_by is null then null else public.dashboard_person_name(s.escalated_by) end,
    'waitUntil', s.wait_until, 'waitParty', s.wait_party, 'callAttempts', s.call_attempts,
    'legalHold', s.legal_hold, 'mergedInto', (select m.public_code from public.support_requests m where m.id = s.merged_into),
    'linked', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'publicCode', l.public_code, 'subject', l.topic,
        'stage', l.stage)) from public.support_requests l where l.id = any (s.linked)), '[]'::jsonb),
    'sameBooking', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'publicCode', o.public_code,
        'customerName', public.dashboard_person_name(o.user_id), 'subject', o.topic))
      from public.support_requests o where s.booking_id is not null and o.booking_id = s.booking_id and o.id <> s.id
        and o.status in ('open', 'waiting') and o.merged_into is null and not (o.id = any (s.linked))), '[]'::jsonb),
    'disputeId', s.dispute_id, 'resolution', s.resolution, 'decision', s.decision,
    'appealUntil', s.appeal_until, 'appeal', s.appeal,
    'createdAt', s.created_at, 'firstReplyAt', s.first_reply_at, 'respondBy', s.respond_by,
    'resolveBy', s.resolve_by, 'waitingSince', s.waiting_since, 'lastCustomerAt', s.last_customer_at,
    'resolvedAt', s.resolved_at, 'closedAt', s.closed_at);
$$;

-- Case list (replaces 151000): the prototype's filter chips plus supervisor views.
create or replace function public.staff_cases(p_view text, p_queue text default null, p_search text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'cases_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  v text := lower(btrim(coalesce(p_view, 'all_open')));
  q text := nullif(btrim(coalesce(p_queue, '')), '');
  term text := nullif(btrim(coalesce(p_search, '')), '');
  stream_ text;
  items jsonb;
  counts jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if v not in ('all_open', 'mine', 'unassigned', 'overdue', 'high', 'waiting', 'escalated', 'triage', 'resolved')
     or (v in ('triage', 'escalated') and role_ = 'agent') then
    return public.mp_refuse(actor, 'cases_viewed', 'Support', null, null, 'invalid view', 'invalid_view');
  end if;
  if q like 'stream:%' then stream_ := substr(q, 8); q := null; end if;
  perform public.write_admin_audit(actor, 'cases_viewed', 'Support',
    p_new => jsonb_build_object('view', v, 'queue', q, 'stream', stream_));
  create temporary table if not exists pg_temp.case_scope (s public.support_requests) on commit drop;
  truncate pg_temp.case_scope;
  insert into pg_temp.case_scope
  select s from public.support_requests s
   where s.merged_into is null
     and public.staff_can_see_case(s, actor)
     and (q is null or s.queue = q)
     and (stream_ is null or exists (select 1 from public.support_queues z where z.id = s.queue and z.stream = stream_)
          and s.queue <> 'triage')
     and (term is null or s.public_code ilike '%' || term || '%' or s.topic ilike '%' || term || '%'
          or public.dashboard_person_name(s.user_id) ilike '%' || term || '%'
          or exists (select 1 from public.bookings b where b.id = s.booking_id and b.public_code ilike '%' || term || '%'));
  select jsonb_build_object(
      'all_open', count(*) filter (where (x.s).status in ('open', 'waiting')),
      'mine', count(*) filter (where (x.s).assignee = actor and (x.s).status in ('open', 'waiting')),
      'overdue', count(*) filter (where (x.s).status = 'open' and (x.s).respond_by < now() and (x.s).first_reply_at is null
                                     or (x.s).status in ('open', 'waiting') and (x.s).resolve_by < now()),
      'high', count(*) filter (where (x.s).priority in ('high', 'urgent') and (x.s).status in ('open', 'waiting')),
      'waiting', count(*) filter (where (x.s).status = 'waiting'),
      'resolved', count(*) filter (where (x.s).status in ('resolved', 'closed')),
      'unassigned', count(*) filter (where (x.s).assignee is null and (x.s).status in ('open', 'waiting')))
    into counts from pg_temp.case_scope x;
  select coalesce(jsonb_agg(public.staff_case_json(y.s, actor) order by
      case when (y.s).priority = 'urgent' then 0 when (y.s).priority = 'high' then 1 else 2 end,
      (y.s).respond_by nulls last, (y.s).created_at desc), '[]'::jsonb)
    into items
    from (select x.s from pg_temp.case_scope x
           where case v
             when 'all_open' then (x.s).status in ('open', 'waiting')
             when 'mine' then (x.s).assignee = actor and (x.s).status in ('open', 'waiting')
             when 'unassigned' then (x.s).assignee is null and (x.s).status in ('open', 'waiting')
             when 'overdue' then (x.s).status = 'open' and (x.s).respond_by < now() and (x.s).first_reply_at is null
                                 or (x.s).status in ('open', 'waiting') and (x.s).resolve_by < now()
             when 'high' then (x.s).priority in ('high', 'urgent') and (x.s).status in ('open', 'waiting')
             when 'waiting' then (x.s).status = 'waiting'
             when 'escalated' then (x.s).escalated_at is not null and (x.s).status in ('open', 'waiting')
             when 'triage' then (x.s).queue = 'triage' and (x.s).status in ('open', 'waiting')
             else (x.s).status in ('closed', 'resolved') end
           order by (x.s).created_at desc limit 200) y;
  return jsonb_build_object('ok', true, 'items', items, 'counts', counts);
end $$;

-- Timeline rows: `system` marks events YBuy wrote (routing, assignment, reminders); `to_party` is who
-- a customer-visible staff message was addressed to.
alter table public.support_messages
  add column system boolean not null default false,
  add column to_party text check (to_party in ('renter', 'owner', 'both', 'customer')),
  add constraint support_messages_system_internal check (not system or internal);

alter table public.support_saved_replies
  add column follow_up text not null default 'none' check (follow_up in ('none', 'wait', 'resolve'));

create function public.support_event(p_ticket uuid, p_actor uuid, p_text text) returns void
language sql security definer set search_path = '' as $$
  insert into public.support_messages (ticket_id, author, author_role, channel, body, internal, system)
  values (p_ticket, p_actor, 'staff', 'internal', left(p_text, 10000), true, true);
$$;
revoke all on function public.support_event(uuid, uuid, text) from public, anon, authenticated;

-- Tell a case's customer (or the other side of its booking) something: in the app and by email.
-- Required types (Decision, Response requested, Reminder, Closed with no reply, Requests combined …)
-- always send; others follow the person's settings in notification_emails processing.
create function public.support_notify(s public.support_requests, p_party text, p_template text, p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  who uuid := case when p_party in ('customer') or p_party is null then s.user_id
                   when p_party = (select case when b.renter_id = s.user_id then 'renter' else 'owner' end
                                     from public.bookings b where b.id = s.booking_id) then s.user_id
                   else public.support_other_party(s) end;
  nid bigint;
begin
  if p_party = 'both' then
    perform public.support_notify(s, 'renter', p_template, p_body);
    perform public.support_notify(s, 'owner', p_template, p_body);
    return;
  end if;
  if who is null then return; end if;
  insert into public.notifications (user_id, type, payload)
  values (who, 'support_reply', jsonb_build_object('title', p_template || ' · ' || coalesce(s.public_code, 'your request'),
    'body', left(p_body, 300), 'ticketId', case when who = s.user_id then s.id end, 'ticketCode', s.public_code,
    'template', p_template, 'url', case when who = s.user_id then '/help/requests/' || s.id::text else '/help' end))
  returning id into nid;
  insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id, priority)
  values ('notification', 'renter', who, nid, 2);
end $$;
revoke all on function public.support_notify(public.support_requests, text, text, text) from public, anon, authenticated;

-- Case screen (replaces 151000): conversation, evidence, related cases, details, people and booking money.
create or replace function public.staff_case_detail(p_ticket uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'ticket_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  me public.staff_members;
  cfg public.platform_config;
  s public.support_requests;
  b public.bookings;
  pay public.booking_payments;
  other_ uuid;
  full_contact boolean;
  person jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into s from public.support_requests where id = p_ticket;
  if s.id is null then
    return public.mp_refuse(actor, 'ticket_viewed', 'Support', 'ticket', p_ticket::text, 'not found', 'not_found');
  end if;
  if not public.staff_can_see_case(s, actor) then
    return public.mp_refuse(actor, 'ticket_viewed', 'Support', 'ticket', p_ticket::text, 'outside your team', 'forbidden');
  end if;
  select * into me from public.staff_members where user_id = actor;
  select * into cfg from public.platform_config limit 1;
  select * into b from public.bookings where id = s.booking_id;
  select * into pay from public.booking_payments where booking_id = b.id;
  other_ := public.support_other_party(s);
  full_contact := role_ = 'admin' and 'supervisor' = any (cfg.support_pii_roles)
    or role_ = 'super_admin' and 'admin' = any (cfg.support_pii_roles)
    or me.team = 'trust' and 'trust' = any (cfg.support_pii_roles);
  perform public.write_admin_audit(actor, 'ticket_viewed', 'Support', 'ticket', s.id::text);

  return jsonb_build_object('ok', true,
    'case', public.staff_case_json(s, actor),
    'events', coalesce((select jsonb_agg(e.j order by e.at, e.k) from (
        select s.created_at as at, 0 as k, jsonb_build_object('kind', 'customer', 'at', s.created_at, 'body', s.message,
          'side', coalesce((select case when b.renter_id = s.user_id then 'renter' when b.owner_id = s.user_id then 'owner' end), 'customer'),
          'author', coalesce(public.dashboard_person_name(s.user_id), s.reply_email)) as j
        union all
        select m.created_at, 1, jsonb_build_object(
          'kind', case when m.system then 'system' when m.internal then 'note' when m.author_role = 'staff' then 'staff' else 'customer' end,
          'at', m.created_at, 'body', m.body, 'toParty', m.to_party,
          'side', case when m.author_role = 'customer' then
            coalesce((select case when b.renter_id = m.author then 'renter' when b.owner_id = m.author then 'owner' end), 'customer') end,
          'author', public.dashboard_person_name(m.author))
          from public.support_messages m where m.ticket_id = s.id
        union all
        select dm.created_at, 2, jsonb_build_object(
          'kind', case when dm.internal then 'note' when exists (select 1 from public.staff_members z where z.user_id = dm.author) then 'staff' else 'customer' end,
          'at', dm.created_at, 'body', dm.body,
          'side', case when dm.author = b.renter_id then 'renter' when dm.author = b.owner_id then 'owner' end,
          'author', public.dashboard_person_name(dm.author))
          from public.dispute_messages dm where dm.dispute_id = s.dispute_id
      ) e), '[]'::jsonb),
    'evidence', case when b.id is null then null else jsonb_build_object(
      'photos', coalesce((select jsonb_agg(jsonb_build_object('label', initcap(replace(r.kind, '_', ' ')), 'note', r.note,
          'by', public.dashboard_person_name(r.author_id), 'at', r.created_at,
          'count', (select count(*) from public.condition_photos p where p.report_id = r.id)) order by r.created_at)
        from public.condition_reports r where r.booking_id = b.id), '[]'::jsonb),
      'thread', coalesce((select jsonb_agg(jsonb_build_object('side', case when m.sender_id = b.renter_id then 'renter' else 'owner' end,
          'body', case when m.redacted then '[removed]' else m.body end, 'at', m.created_at) order by m.created_at)
        from public.message_threads t join public.messages m on m.thread_id = t.id where t.booking_id = b.id), '[]'::jsonb),
      'bookingEvents', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'at', e.created_at) order by e.created_at)
        from public.booking_events e where e.booking_id = b.id), '[]'::jsonb)) end,
    'related', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'publicCode', o.public_code, 'subject', o.topic,
        'stage', o.stage, 'createdAt', o.created_at, 'sameBooking', o.booking_id = s.booking_id) order by o.created_at desc)
      from public.support_requests o where o.id <> s.id and (o.user_id = s.user_id or o.booking_id = s.booking_id
        or (other_ is not null and o.user_id = other_))), '[]'::jsonb),
    'people', (select coalesce(jsonb_agg(p.j), '[]'::jsonb) from (
        select jsonb_build_object('id', u.id, 'name', public.dashboard_person_name(u.id),
          'side', case when u.id = b.renter_id then 'renter' when u.id = b.owner_id then 'owner' else 'customer' end,
          'phoneVerified', u.phone is not null,
          'phone', case when full_contact then u.phone else public.staff_mask_phone(u.phone) end,
          'contactMasked', not full_contact,
          'otherCases', (select count(*) from public.support_requests x where x.user_id = u.id and x.id <> s.id),
          'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = u.id), 'active')) as j
          from public.profiles u where u.id in (s.user_id, other_)
          order by u.id = s.user_id desc) p),
    'booking', case when b.id is null then null else jsonb_build_object(
      'id', b.id, 'publicCode', b.public_code, 'title', (select l.title from public.listings l where l.id = b.listing_id),
      'area', (select l.approx_area from public.listings l where l.id = b.listing_id),
      'status', public.dashboard_booking_status(b), 'startDate', b.start_date, 'endDate', b.end_date,
      'renterPaidCents', coalesce(pay.amount_cents, b.total_cents), 'ownerGetsCents', pay.owner_share_cents,
      'refundedCents', coalesce(pay.refunded_cents, 0), 'waiver', coalesce(b.protection_cents, 0) > 0,
      'itemValueCents', b.item_value_cents, 'holdCents', b.hold_cents) end,
    'queues', (select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team,
        'supervisorOnly', q.supervisor_only) order by q.position) from public.support_queues q),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'roleLabel', public.staff_role_label(m.role), 'team', m.team, 'available', m.available,
        'load', (select count(*) from public.support_requests x where x.assignee = m.user_id and x.status in ('open', 'waiting')),
        'capacity', m.capacity) order by public.staff_role_rank(m.role), m.user_id), '[]'::jsonb)
      from public.staff_members m where m.status = 'active' and m.role <> 'super_admin'),
    'savedReplies', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body,
        'followUp', r.follow_up) order by r.title) from public.support_saved_replies r), '[]'::jsonb),
    'categories', (select jsonb_agg(c.category order by c.category) from public.support_category_routes c),
    'role', role_, 'team', me.team, 'canApprove', me.can_approve,
    'refundLimitCents', me.refund_limit_cents,
    'settings', jsonb_build_object('appealDays', cfg.support_appeal_days, 'reminderHours', cfg.support_reminder_hours,
      'noResponse', cfg.support_no_response, 'autoCloseDays', cfg.support_auto_close_days));
end $$;

-- Case actions added for the staff apps (A5–A20). The 151000 staff_case_action keeps reply, assign,
-- transfer, escalate, priority, reopen and triage.
--   message {party, body, followUp}       reply to the customer, the renter, the owner or both; followUp
--                                         wait (48h for their reply) or resolve; the first reply assigns
--   close                                 ends the appeal window now
--   stage {stage}                         open, waiting_customer, waiting_other, under_review
--   category {category}                   re-files the case (does not move it)
--   tags {tags}
--   ask_info {party, hours, body}         Response requested; waits 24, 48 or 72 hours, reminder before
--   log_call {outcome, note}              reached, no_answer, voicemail, wrong_number; 3 misses close it
--   note {body, mentions}                 internal; each @mention gets an alert
--   resolve {resolution, body}            optional last message to the customer
--   link {other}                          both cases show each other
--   merge {from}                          the other case closes into this one; its messages move here
--   legal_hold {on}                       supervisor or Admin; stops auto-close and deletion
--   decision {outcome, amountCents, reasonCode, note}   disputes only, through the dispute money flow
create function public.staff_case_update(
  p_ticket uuid, p_action text, p_payload jsonb default '{}'::jsonb, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(p_action = 'decision', 'case_action', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  payload jsonb := coalesce(p_payload, '{}'::jsonb);
  cfg public.platform_config;
  s public.support_requests;
  o public.support_requests;
  r public.support_requests;
  b public.bookings;
  pay public.booking_payments;
  before_state jsonb;
  body_ text := nullif(btrim(coalesce(payload ->> 'body', '')), '');
  party text;
  hours_ integer;
  outcome text;
  amount integer;
  cap integer;
  cap_label text;
  result jsonb;
  mention uuid;
  tags_ text[];
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config limit 1;
  select * into s from public.support_requests where id = p_ticket for update;
  if s.id is null or p_action not in ('message', 'close', 'stage', 'category', 'tags', 'ask_info', 'log_call', 'note', 'resolve',
                                       'link', 'merge', 'legal_hold', 'decision') then
    return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', p_ticket::text, 'invalid case action', 'invalid_request');
  end if;
  if role_ = 'super_admin' and p_action not in ('note', 'legal_hold') then
    -- Admins set things up; they don't work cases (scenario F2).
    return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'admins do not work cases', 'forbidden');
  end if;
  if not public.staff_can_see_case(s, actor)
     or role_ = 'agent' and p_action not in ('note') and s.assignee is distinct from actor then
    return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'take the case first', 'not_assigned');
  end if;
  if (s.status = 'closed' or s.status = 'resolved' and p_action not in ('message', 'close'))
     and p_action not in ('note', 'legal_hold', 'link', 'tags') then
    return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'case is closed', 'case_closed');
  end if;
  before_state := public.staff_case_json(s, actor);
  select * into b from public.bookings where id = s.booking_id;

  if p_action = 'message' then
    party := coalesce(payload ->> 'party', 'customer');
    if body_ is null or char_length(body_) > 5000 or party not in ('renter', 'owner', 'both', 'customer')
       or party <> 'customer' and b.id is null or coalesce(payload ->> 'followUp', 'none') not in ('none', 'wait', 'resolve') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid message', 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal, to_party)
    values (s.id, actor, 'staff', 'in_app', body_, false, party);
    perform public.support_notify(s, party, 'New reply', body_);
    update public.support_requests set first_reply_at = coalesce(first_reply_at, now()),
      assignee = coalesce(assignee, actor), escalated_at = case when assignee = actor then null else escalated_at end,
      stage = case when stage in ('resolved', 'new') then 'open' else stage end
     where id = s.id;
    if payload ->> 'followUp' = 'wait' then
      update public.support_requests set
        stage = case when party = 'customer' or party = (select case when b.renter_id = s.user_id then 'renter' else 'owner' end)
                     then 'waiting_customer' else 'waiting_other' end where id = s.id;
      update public.support_requests set wait_until = now() + interval '48 hours', wait_party = party, reminded_at = null
       where id = s.id;
    elsif payload ->> 'followUp' = 'resolve' then
      update public.support_requests set stage = 'resolved', resolution = 'Answered' where id = s.id;
    end if;
  elsif p_action = 'close' then
    if s.legal_hold then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'legal hold', 'legal_hold');
    end if;
    update public.support_requests set stage = 'closed', appeal_until = least(appeal_until, now()) where id = s.id;
    perform public.support_event(s.id, actor, 'Closed now. The appeal window has ended.');
  elsif p_action = 'stage' then
    if payload ->> 'stage' not in ('open', 'waiting_customer', 'waiting_other', 'under_review') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid stage', 'invalid_request');
    end if;
    update public.support_requests set stage = payload ->> 'stage' where id = s.id;
    if payload ->> 'stage' like 'waiting%' then
      update public.support_requests set wait_until = now() + interval '48 hours',
        wait_party = case when payload ->> 'stage' = 'waiting_customer' then 'customer'
          else (select case when b.renter_id = s.user_id then 'owner' else 'renter' end) end
       where id = s.id;
    end if;
    perform public.support_event(s.id, actor, 'Status set to ' || replace(payload ->> 'stage', '_', ' ') || '.');
  elsif p_action = 'category' then
    if not exists (select 1 from public.support_category_routes c where c.category = payload ->> 'category') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid category', 'invalid_request');
    end if;
    update public.support_requests set category = payload ->> 'category' where id = s.id;
  elsif p_action = 'tags' then
    select coalesce(array_agg(distinct lower(btrim(t))), '{}') into tags_
      from jsonb_array_elements_text(coalesce(payload -> 'tags', '[]'::jsonb)) t where btrim(t) <> '';
    if cardinality(tags_) > 10 or exists (select 1 from unnest(tags_) t where char_length(t) > 30) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'too many tags', 'invalid_request');
    end if;
    update public.support_requests set tags = tags_ where id = s.id;
  elsif p_action = 'ask_info' then
    party := coalesce(payload ->> 'party', 'customer');
    hours_ := coalesce((payload ->> 'hours')::integer, 0);
    if hours_ not in (24, 48, 72) or body_ is null or party not in ('renter', 'owner', 'both', 'customer')
        or party <> 'customer' and b.id is null then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid request for information', 'invalid_request');
    end if;
    if s.dispute_id is not null then
      result := public.staff_dispute_act(s.dispute_id, 'request_response', body_);
      if not (result ->> 'ok')::boolean then return result; end if;
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal, to_party)
    values (s.id, actor, 'staff', 'in_app', body_, false, party);
    perform public.support_notify(s, party, 'Response requested',
      body_ || ' Please reply by ' || to_char((now() + make_interval(hours => hours_)) at time zone 'America/Chicago', 'Mon FMDD, FMHH12:MI AM') || ' CT.');
    update public.support_requests set
      stage = case when party = 'customer' or party = (select case when b.renter_id = s.user_id then 'renter' else 'owner' end)
                   then 'waiting_customer' else 'waiting_other' end,
      first_reply_at = coalesce(first_reply_at, now())
     where id = s.id;
    update public.support_requests set wait_until = now() + make_interval(hours => hours_), wait_party = party, reminded_at = null
     where id = s.id;
    perform public.support_event(s.id, actor, 'Asked the ' || party || ' to respond within ' || hours_ || ' hours.');
  elsif p_action = 'log_call' then
    if payload ->> 'outcome' not in ('reached', 'no_answer', 'voicemail', 'wrong_number') then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid outcome', 'invalid_request');
    end if;
    update public.support_requests set
      call_attempts = call_attempts + case when payload ->> 'outcome' = 'reached' then 0 else 1 end,
      first_reply_at = coalesce(first_reply_at, now()),
      stage = case when stage = 'new' then 'open' else stage end
     where id = s.id returning * into r;
    update public.support_callbacks set outcome = case when payload ->> 'outcome' = 'reached' then 'called' else 'no_answer' end,
      completed_at = case when payload ->> 'outcome' = 'reached' then now() end
     where ticket_id = s.id;
    perform public.support_event(s.id, actor, 'Call: ' || replace(payload ->> 'outcome', '_', ' ')
      || coalesce(' · ' || body_, '') || '.');
    if payload ->> 'outcome' <> 'reached' and r.call_attempts < 3 then
      perform public.support_notify(r, 'customer', 'Missed call',
        'We tried to call you about ' || r.topic || '. Reply here, or we’ll try again.');
      update public.support_requests set stage = 'waiting_customer' where id = s.id;
      update public.support_requests set wait_until = now() + interval '24 hours', wait_party = 'customer', reminded_at = null
       where id = s.id;
    elsif payload ->> 'outcome' = 'reached' then
      update public.support_requests set stage = 'open' where id = s.id;
    end if;
    if payload ->> 'outcome' <> 'reached' and r.call_attempts >= 3 then
      perform public.support_notify(r, 'customer', 'Closed with no reply',
        'We tried to call you 3 times and couldn’t reach you, so we closed this request. Reply here any time to reopen it.');
      update public.support_requests set stage = 'resolved', resolution = 'Couldn’t reach the customer' where id = s.id;
    end if;
  elsif p_action = 'note' then
    if body_ is null then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'note required', 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', body_, true);
    for mention in select distinct (x)::uuid from jsonb_array_elements_text(coalesce(payload -> 'mentions', '[]'::jsonb)) x loop
      if exists (select 1 from public.staff_members m where m.user_id = mention and m.status = 'active') and mention <> actor then
        perform public.staff_alert(mention, public.dashboard_person_name(actor) || ' mentioned you on ' || coalesce(s.public_code, 'a case'), s.id);
      end if;
    end loop;
  elsif p_action = 'resolve' then
    if s.dispute_id is not null and s.decision is null then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'record a decision first', 'decision_required');
    end if;
    if body_ is not null then
      result := public.staff_case_action(s.id, 'reply', jsonb_build_object('body', body_), p_reason);
      if not (result ->> 'ok')::boolean then return result; end if;
    end if;
    update public.support_requests set stage = 'resolved',
      resolution = left(coalesce(nullif(btrim(payload ->> 'resolution'), ''), 'Answered'), 300)
     where id = s.id returning * into r;
    perform public.support_event(s.id, actor, 'Resolved: ' || r.resolution || '.');
    if coalesce((payload ->> 'survey')::boolean, false) and r.user_id is not null then
      insert into public.support_surveys (ticket_id, user_id, sent_at) values (r.id, r.user_id, now());
    end if;
  elsif p_action in ('link', 'merge') then
    select * into o from public.support_requests
     where id = nullif(payload ->> case when p_action = 'link' then 'other' else 'from' end, '')::uuid for update;
    if o.id is null or o.id = s.id or not public.staff_can_see_case(o, actor) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'case not found', 'invalid_request');
    end if;
    if p_action = 'link' then
      update public.support_requests set linked = array(select distinct unnest(linked || o.id)) where id = s.id;
      update public.support_requests set linked = array(select distinct unnest(linked || s.id)) where id = o.id;
      perform public.support_event(s.id, actor, 'Linked to ' || coalesce(o.public_code, 'another case') || '.');
      perform public.support_event(o.id, actor, 'Linked to ' || coalesce(s.public_code, 'another case') || '.');
    else
      if o.status in ('resolved', 'closed') or o.legal_hold
         or not (o.user_id = s.user_id or o.booking_id is not distinct from s.booking_id and s.booking_id is not null) then
        return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'cases can’t be combined', 'invalid_request');
      end if;
      update public.support_messages set ticket_id = s.id where ticket_id = o.id;
      insert into public.support_messages (ticket_id, author, author_role, channel, body, internal, system)
      values (s.id, actor, 'staff', 'internal', 'Combined ' || coalesce(o.public_code, 'a case') || ' into this case. Their first message: '
        || left(o.message, 2000), true, true);
      update public.support_requests set merged_into = s.id, stage = 'closed', resolution = 'Combined into ' || coalesce(s.public_code, 'another case')
       where id = o.id;
      update public.support_requests set linked = array_remove(linked, o.id) where id = s.id;
      perform public.support_notify(o, 'customer', 'Requests combined',
        'We combined your request ' || coalesce(o.public_code, '') || ' with ' || coalesce(s.public_code, 'another request')
        || ' so one person handles it. Follow it there.');
    end if;
  elsif p_action = 'legal_hold' then
    if role_ = 'agent' then return public.staff_refuse_agent(actor, 'case_action', 'Support'); end if;
    if not public.mp_reason_ok(p_reason) then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'reason required', 'reason_required');
    end if;
    update public.support_requests set legal_hold = coalesce((payload ->> 'on')::boolean, true) where id = s.id;
    perform public.support_event(s.id, actor, case when coalesce((payload ->> 'on')::boolean, true)
      then 'Legal hold on: ' else 'Legal hold off: ' end || btrim(p_reason));
  elsif p_action = 'decision' then
    outcome := payload ->> 'outcome';
    amount := coalesce((payload ->> 'amountCents')::integer, 0);
    if s.dispute_id is null or b.id is null
       or outcome not in ('refund_renter', 'charge_renter', 'charge_deposit', 'split', 'no_change')
       or coalesce(payload ->> 'reasonCode', '') not in ('damage', 'late_return', 'not_working', 'no_show', 'no_response',
                                                         'insufficient_evidence', 'goodwill', 'chargeback')
       or nullif(btrim(coalesce(payload ->> 'note', '')), '') is null
       or amount < 0 or outcome = 'no_change' and amount <> 0 or outcome <> 'no_change' and amount = 0 then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'invalid decision', 'invalid_decision');
    end if;
    select * into pay from public.booking_payments where booking_id = b.id;
    -- Caps (A12): a refund can't exceed what the renter paid; a charge can't exceed the item's value,
    -- or $50 when the renter bought the damage waiver; a deposit charge can't exceed the hold.
    if outcome in ('refund_renter', 'split') then
      cap := coalesce(pay.amount_cents, b.total_cents) - coalesce(pay.refunded_cents, 0); cap_label := 'what the renter paid';
    elsif outcome = 'charge_deposit' then
      cap := coalesce(b.hold_cents, 0); cap_label := 'the deposit hold';
    elsif coalesce(b.protection_cents, 0) > 0 then
      cap := 5000; cap_label := '$50 (the renter has the damage waiver)';
    else
      cap := coalesce(b.item_value_cents, 0); cap_label := 'the item value';
    end if;
    if amount > cap then
      return public.mp_refuse(actor, 'case_action', 'Support', 'ticket', s.id::text, 'over the cap: ' || cap_label, 'over_cap')
        || jsonb_build_object('capCents', cap, 'capLabel', cap_label);
    end if;
    result := public.staff_dispute_act(s.dispute_id, 'decide', btrim(payload ->> 'note'), null,
      case when outcome = 'charge_deposit' then 'charge_renter' else outcome end, amount);
    if not (result ->> 'ok')::boolean then return result; end if;
    update public.support_requests set decision = jsonb_build_object('outcome', outcome, 'amountCents', amount,
        'reasonCode', payload ->> 'reasonCode', 'note', btrim(payload ->> 'note'), 'by', actor, 'at', now(),
        'state', case when (result ->> 'needsApproval')::boolean then 'pending' else 'done' end,
        'requestId', result ->> 'requestId')
     where id = s.id returning * into r;
    if coalesce((result ->> 'needsApproval')::boolean, false) then
      perform public.support_event(s.id, actor, 'Decision sent for approval: ' || replace(outcome, '_', ' ')
        || ' $' || to_char(amount / 100.0, 'FM999990.00') || ' (over your limit).');
    else
      perform public.support_event(s.id, actor, 'Decision applied: ' || replace(outcome, '_', ' ')
        || ' $' || to_char(amount / 100.0, 'FM999990.00') || '. Either side can appeal within ' || cfg.support_appeal_days || ' days.');
      perform public.support_notify(r, 'renter', 'Decision', btrim(payload ->> 'note'));
      perform public.support_notify(r, 'owner', 'Decision', btrim(payload ->> 'note'));
    end if;
  end if;

  select * into r from public.support_requests where id = s.id;
  perform public.write_admin_audit(actor, 'case_action', 'Support', 'ticket', s.id::text,
    before_state, public.staff_case_json(r, actor) || jsonb_build_object('action', p_action, 'payload', payload),
    coalesce(nullif(btrim(p_reason), ''), p_action));
  return jsonb_build_object('ok', true, 'action', p_action, 'case', public.staff_case_json(r, actor));
end $$;
revoke all on function public.staff_case_update(uuid, text, jsonb, text) from public, anon;
grant execute on function public.staff_case_update(uuid, text, jsonb, text) to authenticated;

-- Timed rules (A13, A14): reminders before an ask-for-information deadline, what happens when no one
-- answers, and auto-close after the appeal window. Safe to run twice.
create function public.support_cases_tick() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  s public.support_requests;
  reminded integer := 0;
  lapsed integer := 0;
  closed_ integer := 0;
begin
  select * into cfg from public.platform_config limit 1;
  for s in select * from public.support_requests
            where stage in ('waiting_customer', 'waiting_other') and wait_until is not null and reminded_at is null
              and wait_until - make_interval(hours => cfg.support_reminder_hours) <= now() and wait_until > now()
            for update skip locked loop
    perform public.support_notify(s, s.wait_party, 'Reminder', 'We still need your reply about ' || s.topic || '.');
    update public.support_requests set reminded_at = now() where id = s.id;
    perform public.support_event(s.id, coalesce(s.assignee, s.user_id), 'Reminder sent to the ' || s.wait_party || '.');
    reminded := reminded + 1;
  end loop;
  for s in select * from public.support_requests
            where stage in ('waiting_customer', 'waiting_other') and wait_until <= now() for update skip locked loop
    if s.case_type = 'dispute' and cfg.support_no_response = 'default' then
      update public.support_requests set stage = 'under_review' where id = s.id;
      perform public.support_event(s.id, coalesce(s.assignee, s.user_id),
        'No reply by the deadline. Decide with the evidence you have.');
      if s.assignee is not null then
        perform public.staff_alert(s.assignee, 'No reply by the deadline on ' || coalesce(s.public_code, 'a case') || ': ready to decide', s.id);
      end if;
    else
      perform public.support_notify(s, s.wait_party, 'Closed with no reply',
        'We didn’t hear back, so we closed this request. Reply here any time to reopen it.');
      update public.support_requests set stage = 'resolved', resolution = 'No reply from the customer' where id = s.id;
      perform public.support_event(s.id, coalesce(s.assignee, s.user_id), 'Resolved automatically: no reply by the deadline.');
    end if;
    lapsed := lapsed + 1;
  end loop;
  update public.support_requests set stage = 'closed'
   where stage = 'resolved' and not legal_hold
     and resolved_at <= now() - make_interval(days => cfg.support_auto_close_days)
     and (appeal_until is null or appeal_until <= now()) and appeal is null;
  get diagnostics closed_ = row_count;
  return jsonb_build_object('reminded', reminded, 'lapsed', lapsed, 'closed', closed_);
end $$;
revoke all on function public.support_cases_tick() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('support-cases-tick', '*/15 * * * *', 'select public.support_cases_tick()');
  end if;
end $$;

-- Announcements (X14) and quality reviews (X12): supervisors write them; agents see them on
-- My work and My performance. The supervisor screens are in the S3 section below.
create table public.staff_announcements (
  id uuid primary key default gen_random_uuid(),
  body text not null check (char_length(btrim(body)) between 1 and 500),
  team text check (team in ('support', 'finance', 'trust', 'engineering', 'leadership')),
  created_by uuid not null references public.staff_members (user_id),
  created_at timestamptz not null default now(),
  ends_at timestamptz not null,
  check (ends_at > created_at)
);
alter table public.staff_announcements enable row level security;
revoke all on public.staff_announcements from anon, authenticated;

create table public.staff_quality_reviews (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_requests (id) on delete cascade,
  agent_id uuid not null references public.staff_members (user_id),
  reviewer_id uuid not null references public.staff_members (user_id),
  accuracy smallint not null check (accuracy between 1 and 4),
  tone smallint not null check (tone between 1 and 4),
  policy smallint not null check (policy between 1 and 4),
  resolution smallint not null check (resolution between 1 and 4),
  note text not null check (char_length(btrim(note)) between 1 and 2000),
  agent_reply text check (agent_reply is null or char_length(agent_reply) <= 2000),
  acknowledged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (ticket_id),
  check (agent_id <> reviewer_id)
);
alter table public.staff_quality_reviews enable row level security;
revoke all on public.staff_quality_reviews from anon, authenticated;

-- Customers can add a comment to their rating (C5).
alter table public.support_surveys
  add column comment text check (comment is null or char_length(comment) <= 1000);

-- My work (A1–A4): my counts, the next case, my cases by deadline, my team's unassigned cases.
create function public.staff_my_work()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'my_work_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  me public.staff_members;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into me from public.staff_members where user_id = actor;
  return jsonb_build_object('ok', true,
    'counts', jsonb_build_object(
      'mine', (select count(*) from public.support_requests s where s.assignee = actor and s.status in ('open', 'waiting') and s.merged_into is null),
      'dueSoon', (select count(*) from public.support_requests s where s.assignee = actor and s.status = 'open'
                    and least(case when s.first_reply_at is null then s.respond_by end, s.resolve_by) < now() + interval '2 hours'),
      'waiting', (select count(*) from public.support_requests s where s.assignee = actor and s.status = 'waiting'),
      'awaitingApproval', (select count(*) from public.support_requests s where s.stage = 'pending_approval' and (s.decision ->> 'by')::uuid = actor)),
    'next', (select public.staff_case_json(s, actor) from public.support_requests s
              where s.assignee is null and s.status in ('open', 'waiting') and s.merged_into is null and public.staff_can_see_case(s, actor)
              order by case when s.priority = 'urgent' then 0 else 1 end, s.created_at limit 1),
    'mine', coalesce((select jsonb_agg(public.staff_case_json(x.s, actor) order by x.due nulls last) from (
        select s, least(case when s.first_reply_at is null then s.respond_by end, coalesce(s.wait_until, s.resolve_by)) as due
          from public.support_requests s where s.assignee = actor and s.status in ('open', 'waiting') and s.merged_into is null
          limit 50) x), '[]'::jsonb),
    'unassigned', coalesce((select jsonb_agg(public.staff_case_json(x.s, actor) order by (x.s).created_at) from (
        select s from public.support_requests s where s.assignee is null and s.status in ('open', 'waiting') and s.merged_into is null
           and public.staff_can_see_case(s, actor) order by s.created_at limit 6) x), '[]'::jsonb),
    'unassignedCount', (select count(*) from public.support_requests s where s.assignee is null and s.status in ('open', 'waiting')
                          and s.merged_into is null and public.staff_can_see_case(s, actor)),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'body', a.body, 'by', public.dashboard_person_name(a.created_by),
        'endsAt', a.ends_at) order by a.created_at desc)
      from public.staff_announcements a where a.ends_at > now() and (a.team is null or a.team = me.team)), '[]'::jsonb),
    'me', jsonb_build_object('name', public.dashboard_person_name(actor), 'team', me.team, 'available', me.available));
end $$;

-- My performance (A28, X12).
create function public.staff_my_performance()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'my_performance_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  return jsonb_build_object('ok', true,
    'resolved', (select count(*) from public.support_requests s where s.assignee = actor and s.status in ('resolved', 'closed')),
    'open', (select count(*) from public.support_requests s where s.assignee = actor and s.status in ('open', 'waiting')),
    'rating', (select round(avg(v.score)::numeric, 1) from public.support_surveys v join public.support_requests s on s.id = v.ticket_id
                where s.assignee = actor and v.score is not null),
    'ratings', (select count(*) from public.support_surveys v join public.support_requests s on s.id = v.ticket_id
                where s.assignee = actor and v.score is not null),
    'decisions', (select count(*) from public.support_requests s where (s.decision ->> 'by')::uuid = actor),
    'decisionsPending', (select count(*) from public.support_requests s where (s.decision ->> 'by')::uuid = actor and s.stage = 'pending_approval'),
    'comments', coalesce((select jsonb_agg(jsonb_build_object('score', v.score, 'comment', v.comment, 'publicCode', s.public_code)
        order by v.responded_at desc)
      from public.support_surveys v join public.support_requests s on s.id = v.ticket_id
      where s.assignee = actor and v.comment is not null), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'publicCode', s.public_code, 'subject', s.topic,
        'accuracy', q.accuracy, 'tone', q.tone, 'policy', q.policy, 'resolution', q.resolution, 'note', q.note,
        'reviewer', public.dashboard_person_name(q.reviewer_id), 'reply', q.agent_reply, 'acknowledged', q.acknowledged_at is not null,
        'createdAt', q.created_at) order by q.created_at desc)
      from public.staff_quality_reviews q join public.support_requests s on s.id = q.ticket_id where q.agent_id = actor), '[]'::jsonb));
end $$;

-- An agent acknowledges a quality review and can reply to the coaching note.
create function public.staff_quality_reply(p_review uuid, p_reply text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'quality_reply', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  q public.staff_quality_reviews;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  update public.staff_quality_reviews set acknowledged_at = coalesce(acknowledged_at, now()),
    agent_reply = coalesce(nullif(btrim(coalesce(p_reply, '')), ''), agent_reply)
   where id = p_review and agent_id = actor returning * into q;
  if q.id is null then return public.mp_refuse(actor, 'quality_reply', 'Support', 'quality_review', p_review::text, 'not yours', 'not_found'); end if;
  if nullif(btrim(coalesce(p_reply, '')), '') is not null then
    perform public.staff_alert(q.reviewer_id, public.dashboard_person_name(actor) || ' replied to your quality review', q.ticket_id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.staff_my_work(), public.staff_my_performance(), public.staff_quality_reply(uuid, text) from public, anon;
grant execute on function public.staff_my_work(), public.staff_my_performance(), public.staff_quality_reply(uuid, text) to authenticated;


-- ============================================================================================
-- Changes to functions from 20270108151000 (applied; never edited). Each is replaced here.
-- ============================================================================================
-- Agents decide disputes within their refund limit (larger ones go for approval); they still
-- can't close one undecided. 151000 refused 'decide' for agents.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_dispute_act(uuid,text,text,uuid,text,integer)'::regprocedure), E'\r\n', E'\n');
  old_ text := '(authz ->> ''role'') = ''agent'' and (p_action in (''decide'', ''close''))';
begin
  if position(old_ in src) = 0 then raise exception 'staff_dispute_act: agent check not found'; end if;
  execute replace(src, old_, '(authz ->> ''role'') = ''agent'' and (p_action = ''close'')');
end $$;

-- "Ask a supervisor" keeps the case with the agent and makes it High; the first reply assigns.
create or replace function public.staff_case_action(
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
    -- The first reply assigns an unassigned case to whoever sent it.
    update public.support_requests set assignee = actor where id = s.id and assignee is null and role_ <> 'super_admin';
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
    -- The case stays with the agent and becomes High; supervisors get an alert (prototype "Ask a supervisor").
    update public.support_requests set escalated_at = now(), escalated_by = actor,
      escalation_reason = btrim(p_reason), assignee = coalesce(assignee, actor),
      priority = case when priority = 'urgent' then priority else 'high' end
     where id = s.id;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', 'Asked a supervisor: ' || btrim(p_reason)
      || coalesce(E'\n' || nullif(btrim(payload ->> 'details'), ''), ''), true);
    insert into public.staff_alerts (staff_id, text, ticket_id)
    select m.user_id, public.dashboard_person_name(actor) || ' asked for help on ' || coalesce(s.public_code, 'a case'), s.id
      from public.staff_members m where m.status = 'active' and m.role = 'admin';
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

-- Staff messages addressed to the other side of a booking stay with that person.
create or replace function public.my_support_thread(p_ticket uuid)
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
          from public.support_messages x where x.ticket_id = s.id and not x.internal
           -- Staff messages addressed to the other side of a booking stay with that person.
           and (x.to_party is null or x.to_party = 'customer' or x.to_party = 'both'
                or x.to_party = (select case when b.renter_id = s.user_id then 'renter' else 'owner' end
                                   from public.bookings b where b.id = s.booking_id))) t));
end $$;


-- ============================================================================================
-- Agent app: call backs, customers, bookings and payments (scenarios X1–X3).
-- ============================================================================================

-- Customers who ask for a call back through the app are filed as call-back cases.
create function public.support_requests_callback_type() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind = 'callback' and new.case_type = 'support' then
    new.case_type := 'callback';
    new.channel := 'help_chat';
  end if;
  return new;
end $$;
create trigger support_requests_callback_type before insert on public.support_requests
  for each row execute function public.support_requests_callback_type();

-- Whether this staff member sees full contact details (Admin → Case rules → who sees contact details).
create function public.staff_sees_contact(p_actor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.role = 'admin' and 'supervisor' = any (c.support_pii_roles)
      or m.role = 'super_admin' and 'admin' = any (c.support_pii_roles)
      or m.team = 'trust' and 'trust' = any (c.support_pii_roles)
    from public.staff_members m cross join public.platform_config c where m.user_id = p_actor), false);
$$;
revoke all on function public.staff_sees_contact(uuid) from public, anon, authenticated;

-- X1: call-back cases with their window, tries and outcome. Open ones first, then the last week's.
create function public.staff_callbacks_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'callbacks_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'callbacks_viewed', 'Support');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'publicCode', r.public_code, 'subject', r.topic, 'note', nullif(r.message, 'Callback requested.'),
      'customerId', r.user_id, 'customerName', public.dashboard_person_name(r.user_id),
      'phoneMasked', public.staff_mask_phone(cb.phone),
      'start', cb.window_start, 'end', cb.window_end, 'attempts', r.call_attempts,
      'stage', r.stage, 'status', r.status, 'outcome', cb.outcome,
      'assignee', r.assignee, 'assigneeName', case when r.assignee is null then null else public.dashboard_person_name(r.assignee) end,
      'mine', r.assignee = actor,
      'overdue', r.status in ('open', 'waiting') and cb.window_end < now(),
      'bookingCode', (select b.public_code from public.bookings b where b.id = r.booking_id))
      order by r.status in ('open', 'waiting') desc, cb.window_start, r.id)
    from (select x.* from public.support_requests x
           where x.case_type = 'callback' and x.merged_into is null and public.staff_can_see_case(x, actor)
             and (x.status in ('open', 'waiting') or coalesce(x.resolved_at, x.closed_at, x.created_at) > now() - interval '7 days')
           order by x.created_at desc limit 200) r
    join public.support_callbacks cb on cb.ticket_id = r.id), '[]'::jsonb));
end $$;

-- X1: schedule a call back for a customer (in 1 hour, 3 hours or tomorrow morning). The customer is
-- texted the window; the case is assigned to an agent who schedules it.
create function public.staff_callback_schedule(p_customer uuid, p_reason text, p_when text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'callback_scheduled', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  reason_ text := btrim(coalesce(p_reason, ''));
  phone_ text;
  starts timestamptz;
  s public.support_requests;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'super_admin' then
    return public.mp_refuse(actor, 'callback_scheduled', 'Support', 'customer', p_customer::text, 'admins do not work cases', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  if not cfg.callback_enabled or char_length(reason_) not between 3 and 100 or p_when not in ('1h', '3h', 'tomorrow')
     or not exists (select 1 from public.profiles p where p.id = p_customer and p.deleted_at is null) then
    return public.mp_refuse(actor, 'callback_scheduled', 'Support', 'customer', p_customer::text, 'invalid call back', 'invalid_request');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('callback-user:' || p_customer::text, 0));
  if exists (select 1 from public.support_requests r where r.user_id = p_customer and r.kind = 'callback' and r.status in ('open', 'waiting')) then
    return public.mp_refuse(actor, 'callback_scheduled', 'Support', 'customer', p_customer::text, 'already has a call back', 'callback_exists');
  end if;
  select p.phone into phone_ from auth.users u join public.profiles p on p.id = u.id
   where u.id = p_customer and u.phone_confirmed_at is not null and p.phone = '+' || regexp_replace(u.phone, '^\+', '');
  if phone_ is null or phone_ !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$' then
    return public.mp_refuse(actor, 'callback_scheduled', 'Support', 'customer', p_customer::text, 'no verified phone', 'no_phone');
  end if;
  starts := case p_when when '1h' then now() + interval '1 hour' when '3h' then now() + interval '3 hours'
    else ((now() at time zone cfg.support_timezone)::date + 1 + time '09:00') at time zone cfg.support_timezone end;
  insert into public.support_requests (user_id, kind, case_type, channel, topic, message, assignee)
  values (p_customer, 'callback', 'callback', 'phone', 'Call back: ' || reason_, 'Callback requested.',
          case when authz ->> 'role' = 'agent' then actor end)
  returning * into s;
  insert into public.support_callbacks (ticket_id, phone, window_start, window_end)
  values (s.id, phone_, starts, starts + make_interval(mins => cfg.callback_window_minutes));
  perform public.support_notify(s, 'customer', 'Call back scheduled',
    'We’ll call you between ' || to_char(starts at time zone cfg.support_timezone, 'Dy Mon FMDD, FMHH12:MI AM') || ' and '
    || to_char((starts + make_interval(mins => cfg.callback_window_minutes)) at time zone cfg.support_timezone, 'FMHH12:MI AM')
    || ' about: ' || reason_ || '.');
  perform public.support_event(s.id, actor, 'Call back scheduled by staff for ' || to_char(starts at time zone cfg.support_timezone, 'Dy Mon FMDD, FMHH12:MI AM') || '.');
  perform public.write_admin_audit(actor, 'callback_scheduled', 'Support', 'ticket', s.id::text,
    p_new => jsonb_build_object('customer', p_customer, 'when', p_when), p_reason => reason_);
  return jsonb_build_object('ok', true, 'id', s.id, 'publicCode', s.public_code, 'start', starts);
end $$;

-- X2: find a customer by name, email, phone digits or a fragment of their ID.
create function public.staff_customers_search(p_term text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customers_searched', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  term text := lower(btrim(coalesce(p_term, '')));
  digits text := regexp_replace(lower(btrim(coalesce(p_term, ''))), '\D', '', 'g');
  full_ boolean;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if char_length(term) < 2 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb); end if;
  full_ := public.staff_sees_contact(actor);
  perform public.write_admin_audit(actor, 'customers_searched', 'Customers', p_new => jsonb_build_object('length', char_length(term)));
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'city', c.city,
      'email', case when full_ then c.email else public.staff_mask_email(c.email) end,
      'phone', case when full_ then c.phone else public.staff_mask_phone(c.phone) end,
      'contactMasked', not full_,
      'renter', exists (select 1 from public.bookings b where b.renter_id = c.id),
      'owner', c.owner_enabled_at is not null,
      'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = c.id), 'active'),
      'openCases', (select count(*) from public.support_requests x where x.user_id = c.id and x.status in ('open', 'waiting'))))
    from (select p.id, nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') as name, p.city, p.owner_enabled_at, u.email, u.phone
            from public.profiles p join auth.users u on u.id = p.id
           where p.deleted_at is null and (
                 lower(concat_ws(' ', p.first_name, p.last_name)) like '%' || term || '%'
              or lower(coalesce(u.email, '')) like '%' || term || '%'
              or (char_length(digits) >= 4 and regexp_replace(coalesce(u.phone, ''), '\D', '', 'g') like '%' || digits || '%')
              or (char_length(term) >= 8 and p.id::text like '%' || term || '%'))
           order by p.created_at desc limit 20) c), '[]'::jsonb));
end $$;

-- X2: one customer: who they are, what's verified, bookings, payments and the support history
-- this person is allowed to see.
create function public.staff_customer_card(p_user uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customer_card_viewed', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  full_ boolean;
  p public.profiles;
  u auth.users;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into p from public.profiles where id = p_user and deleted_at is null;
  if p.id is null then
    return public.mp_refuse(actor, 'customer_card_viewed', 'Customers', 'customer', p_user::text, 'not found', 'not_found');
  end if;
  select * into u from auth.users where id = p_user;
  full_ := public.staff_sees_contact(actor);
  perform public.write_admin_audit(actor, 'customer_card_viewed', 'Customers', 'customer', p_user::text);
  return jsonb_build_object('ok', true,
    'customer', jsonb_build_object('id', p.id, 'name', coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Customer'),
      'city', p.city, 'joinedAt', p.created_at, 'ownerSince', p.owner_enabled_at,
      'email', case when full_ then u.email else public.staff_mask_email(u.email) end,
      'phone', case when full_ then u.phone else public.staff_mask_phone(u.phone) end,
      'contactMasked', not full_,
      'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = p_user), 'active'),
      'hasOpenCallback', exists (select 1 from public.support_requests r where r.user_id = p_user and r.kind = 'callback' and r.status in ('open', 'waiting'))),
    'verifications', jsonb_build_array(
      jsonb_build_object('label', 'Email confirmed', 'ok', u.email_confirmed_at is not null),
      jsonb_build_object('label', 'Phone verified', 'ok', u.phone_confirmed_at is not null),
      jsonb_build_object('label', 'Profile completed', 'ok', p.onboarding_completed_at is not null),
      jsonb_build_object('label', 'Payouts set up', 'ok', coalesce((select a.payouts_enabled from public.owner_payout_accounts a where a.owner_id = p_user), false),
        'na', p.owner_enabled_at is null)),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'publicCode', b.public_code, 'title', l.title,
        'status', public.dashboard_booking_status(b), 'side', case when b.renter_id = p_user then 'renter' else 'owner' end,
        'startDate', b.start_date, 'endDate', b.end_date, 'totalCents', b.total_cents) order by b.created_at desc)
      from (select * from public.bookings x where x.renter_id = p_user or x.owner_id = p_user order by x.created_at desc limit 20) b
      left join public.listings l on l.id = b.listing_id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('bookingId', b.id, 'bookingCode', b.public_code,
        'amountCents', pay.amount_cents, 'refundedCents', pay.refunded_cents, 'status', pay.status, 'paidAt', pay.paid_at) order by pay.created_at desc)
      from public.booking_payments pay join public.bookings b on b.id = pay.booking_id where b.renter_id = p_user), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(jsonb_build_object('bookingCode', b.public_code, 'kind', t.kind,
        'amountCents', t.amount_cents, 'status', t.status) order by t.eligible_at desc)
      from public.owner_transfers t join public.bookings b on b.id = t.booking_id where t.owner_id = p_user and t.status <> 'cancelled'), '[]'::jsonb),
    'categories', (select coalesce(jsonb_agg(c.category order by c.category), '[]'::jsonb) from public.support_category_routes c),
    'cases', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'publicCode', c.public_code, 'subject', c.topic,
        'caseType', c.case_type, 'stage', c.stage, 'createdAt', c.created_at) order by c.created_at desc)
      from (select * from public.support_requests x where x.user_id = p_user and x.merged_into is null
              and public.staff_can_see_case(x, actor) order by x.created_at desc limit 20) c), '[]'::jsonb));
end $$;

-- X2: open a case for a customer who contacted support by phone or in person.
create function public.staff_case_create(
  p_customer uuid, p_subject text, p_message text, p_category text default null, p_booking uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'case_created', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  subject_ text := btrim(coalesce(p_subject, ''));
  message_ text := btrim(coalesce(p_message, ''));
  s public.support_requests;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'super_admin' then
    return public.mp_refuse(actor, 'case_created', 'Support', 'customer', p_customer::text, 'admins do not work cases', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  if char_length(subject_) not between 3 and 120 or char_length(message_) not between 1 and cfg.support_message_max_chars
     or not exists (select 1 from public.profiles p where p.id = p_customer and p.deleted_at is null)
     or p_category is not null and not exists (select 1 from public.support_category_routes c where c.category = p_category)
     or p_booking is not null and not exists (select 1 from public.bookings b where b.id = p_booking and p_customer in (b.renter_id, b.owner_id)) then
    return public.mp_refuse(actor, 'case_created', 'Support', 'customer', p_customer::text, 'invalid case', 'invalid_request');
  end if;
  insert into public.support_requests (user_id, kind, case_type, channel, topic, message, booking_id, category, assignee)
  values (p_customer, 'contact', 'support', 'phone', subject_, message_, p_booking, p_category,
          case when authz ->> 'role' = 'agent' then actor end)
  returning * into s;
  perform public.support_event(s.id, actor, 'Opened by ' || public.dashboard_person_name(actor) || ' for the customer.');
  perform public.write_admin_audit(actor, 'case_created', 'Support', 'ticket', s.id::text,
    p_new => jsonb_build_object('customer', p_customer, 'category', p_category), p_reason => subject_);
  return jsonb_build_object('ok', true, 'id', s.id, 'publicCode', s.public_code);
end $$;

-- X3: find a booking by its code, the item, or either person's name. Read-only.
create function public.staff_bookings_lookup(p_term text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'bookings_searched', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  term text := lower(btrim(coalesce(p_term, '')));
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'bookings_searched', 'Bookings', p_new => jsonb_build_object('length', char_length(term)));
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', b.id, 'publicCode', b.public_code, 'title', l.title,
        'status', public.dashboard_booking_status(b), 'startDate', b.start_date, 'endDate', b.end_date,
        'renterName', public.dashboard_person_name(b.renter_id), 'ownerName', public.dashboard_person_name(b.owner_id),
        'totalCents', b.total_cents,
        'openCases', (select count(*) from public.support_requests x where x.booking_id = b.id and x.status in ('open', 'waiting')))
        order by b.created_at desc)
    from (select x.* from public.bookings x left join public.listings y on y.id = x.listing_id
           where term = '' or lower(coalesce(x.public_code, '')) like '%' || term || '%'
              or lower(coalesce(y.title, '')) like '%' || term || '%'
              or lower(public.dashboard_person_name(x.renter_id)) like '%' || term || '%'
              or lower(public.dashboard_person_name(x.owner_id)) like '%' || term || '%'
           order by x.created_at desc limit 20) b
    left join public.listings l on l.id = b.listing_id), '[]'::jsonb));
end $$;

-- X3: one booking: the money, the timeline and the cases on it. Money changes only inside a case.
create function public.staff_booking_card(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'booking_card_viewed', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  pay public.booking_payments;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking;
  if b.id is null then
    return public.mp_refuse(actor, 'booking_card_viewed', 'Bookings', 'booking', p_booking::text, 'not found', 'not_found');
  end if;
  select * into pay from public.booking_payments where booking_id = b.id;
  perform public.write_admin_audit(actor, 'booking_card_viewed', 'Bookings', 'booking', b.id::text);
  return jsonb_build_object('ok', true,
    'booking', jsonb_build_object('id', b.id, 'publicCode', b.public_code,
      'title', (select l.title from public.listings l where l.id = b.listing_id),
      'status', public.dashboard_booking_status(b), 'startDate', b.start_date, 'endDate', b.end_date,
      'quantity', b.quantity, 'handoff', b.handoff, 'createdAt', b.created_at,
      'renterId', b.renter_id, 'renterName', public.dashboard_person_name(b.renter_id),
      'ownerId', b.owner_id, 'ownerName', public.dashboard_person_name(b.owner_id)),
    'money', jsonb_build_object('rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
      'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents, 'installationCents', b.installation_cents,
      'protectionCents', b.protection_cents, 'taxCents', b.tax_cents, 'totalCents', b.total_cents, 'holdCents', b.hold_cents,
      'paymentStatus', pay.status, 'paidAt', pay.paid_at, 'paidCents', pay.amount_cents, 'refundedCents', coalesce(pay.refunded_cents, 0),
      'ownerShareCents', pay.owner_share_cents, 'platformShareCents', pay.platform_share_cents, 'transferStatus', pay.transfer_status),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amountCents', r.amount_cents, 'status', r.status, 'createdAt', r.created_at)
        order by r.created_at) from public.payment_refunds r where r.booking_id = b.id), '[]'::jsonb),
    'transfers', coalesce((select jsonb_agg(jsonb_build_object('kind', t.kind, 'amountCents', t.amount_cents, 'status', t.status,
        'eligibleAt', t.eligible_at) order by t.eligible_at) from public.owner_transfers t where t.booking_id = b.id), '[]'::jsonb),
    'timeline', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'at', e.created_at) order by e.created_at, e.id)
        from public.booking_events e where e.booking_id = b.id), '[]'::jsonb),
    'cases', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'publicCode', c.public_code, 'subject', c.topic,
        'stage', c.stage, 'customerName', public.dashboard_person_name(c.user_id)) order by c.created_at desc)
      from public.support_requests c where c.booking_id = b.id and c.merged_into is null and public.staff_can_see_case(c, actor)), '[]'::jsonb));
end $$;

revoke all on function public.staff_callbacks_list(), public.staff_callback_schedule(uuid, text, text),
  public.staff_customers_search(text), public.staff_customer_card(uuid),
  public.staff_case_create(uuid, text, text, text, uuid),
  public.staff_bookings_lookup(text), public.staff_booking_card(uuid) from public, anon;
grant execute on function public.staff_callbacks_list(), public.staff_callback_schedule(uuid, text, text),
  public.staff_customers_search(text), public.staff_customer_card(uuid),
  public.staff_case_create(uuid, text, text, text, uuid),
  public.staff_bookings_lookup(text), public.staff_booking_card(uuid) to authenticated;

-- Customers and Bookings pages match the prototype: the list shows everyone (name, contact, member since, verified,
-- open cases) and the customer page shows rentals and listings counts.
create or replace function public.staff_customers_search(p_term text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customers_searched', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  term text := lower(btrim(coalesce(p_term, '')));
  digits text := regexp_replace(lower(btrim(coalesce(p_term, ''))), '\D', '', 'g');
  full_ boolean;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if char_length(term) = 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb); end if;
  full_ := public.staff_sees_contact(actor);
  perform public.write_admin_audit(actor, 'customers_searched', 'Customers', p_new => jsonb_build_object('length', char_length(term)));
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'city', c.city,
      'email', case when full_ then c.email else public.staff_mask_email(c.email) end,
      'phone', case when full_ then c.phone else public.staff_mask_phone(c.phone) end,
      'contactMasked', not full_,
      'joinedAt', c.created_at,
      'verified', to_jsonb(array_remove(array[case when c.email_confirmed_at is not null then 'Email' end,
        case when c.phone_confirmed_at is not null then 'Phone' end, case when c.onboarding_completed_at is not null then 'Profile' end], null)),
      'renter', exists (select 1 from public.bookings b where b.renter_id = c.id),
      'owner', c.owner_enabled_at is not null,
      'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = c.id), 'active'),
      'openCases', (select count(*) from public.support_requests x where x.user_id = c.id and x.status in ('open', 'waiting'))))
    from (select p.id, nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') as name, p.city, p.owner_enabled_at, p.created_at, p.onboarding_completed_at, u.email, u.phone, u.email_confirmed_at, u.phone_confirmed_at
            from public.profiles p join auth.users u on u.id = p.id
           where p.deleted_at is null and (term = ''
              or lower(concat_ws(' ', p.first_name, p.last_name)) like '%' || term || '%'
              or lower(coalesce(u.email, '')) like '%' || term || '%'
              or (char_length(digits) >= 4 and regexp_replace(coalesce(u.phone, ''), '\D', '', 'g') like '%' || digits || '%')
              or (char_length(term) >= 8 and p.id::text like '%' || term || '%'))
           order by p.created_at desc limit 50) c), '[]'::jsonb));
end $$;

create or replace function public.staff_customer_card(p_user uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customer_card_viewed', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  full_ boolean;
  p public.profiles;
  u auth.users;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into p from public.profiles where id = p_user and deleted_at is null;
  if p.id is null then
    return public.mp_refuse(actor, 'customer_card_viewed', 'Customers', 'customer', p_user::text, 'not found', 'not_found');
  end if;
  select * into u from auth.users where id = p_user;
  full_ := public.staff_sees_contact(actor);
  perform public.write_admin_audit(actor, 'customer_card_viewed', 'Customers', 'customer', p_user::text);
  return jsonb_build_object('ok', true,
    'customer', jsonb_build_object('id', p.id, 'name', coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Customer'),
      'city', p.city, 'joinedAt', p.created_at, 'ownerSince', p.owner_enabled_at,
      'email', case when full_ then u.email else public.staff_mask_email(u.email) end,
      'phone', case when full_ then u.phone else public.staff_mask_phone(u.phone) end,
      'contactMasked', not full_,
      'rentals', (select count(*) from public.bookings x where x.renter_id = p_user),
      'listings', (select count(*) from public.listings x where x.owner_id = p_user and x.status <> 'draft'),
      'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = p_user), 'active'),
      'hasOpenCallback', exists (select 1 from public.support_requests r where r.user_id = p_user and r.kind = 'callback' and r.status in ('open', 'waiting'))),
    'verifications', jsonb_build_array(
      jsonb_build_object('label', 'Email confirmed', 'ok', u.email_confirmed_at is not null),
      jsonb_build_object('label', 'Phone verified', 'ok', u.phone_confirmed_at is not null),
      jsonb_build_object('label', 'Profile completed', 'ok', p.onboarding_completed_at is not null),
      jsonb_build_object('label', 'Payouts set up', 'ok', coalesce((select a.payouts_enabled from public.owner_payout_accounts a where a.owner_id = p_user), false),
        'na', p.owner_enabled_at is null)),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'publicCode', b.public_code, 'title', l.title,
        'status', public.dashboard_booking_status(b), 'side', case when b.renter_id = p_user then 'renter' else 'owner' end,
        'startDate', b.start_date, 'endDate', b.end_date, 'totalCents', b.total_cents) order by b.created_at desc)
      from (select * from public.bookings x where x.renter_id = p_user or x.owner_id = p_user order by x.created_at desc limit 20) b
      left join public.listings l on l.id = b.listing_id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('bookingId', b.id, 'bookingCode', b.public_code,
        'amountCents', pay.amount_cents, 'refundedCents', pay.refunded_cents, 'status', pay.status, 'paidAt', pay.paid_at) order by pay.created_at desc)
      from public.booking_payments pay join public.bookings b on b.id = pay.booking_id where b.renter_id = p_user), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(jsonb_build_object('bookingCode', b.public_code, 'kind', t.kind,
        'amountCents', t.amount_cents, 'status', t.status) order by t.eligible_at desc)
      from public.owner_transfers t join public.bookings b on b.id = t.booking_id where t.owner_id = p_user and t.status <> 'cancelled'), '[]'::jsonb),
    'categories', (select coalesce(jsonb_agg(c.category order by c.category), '[]'::jsonb) from public.support_category_routes c),
    'cases', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'publicCode', c.public_code, 'subject', c.topic,
        'caseType', c.case_type, 'stage', c.stage, 'createdAt', c.created_at) order by c.created_at desc)
      from (select * from public.support_requests x where x.user_id = p_user and x.merged_into is null
              and public.staff_can_see_case(x, actor) order by x.created_at desc limit 20) c), '[]'::jsonb));
end $$;
revoke all on function public.staff_customers_search(text), public.staff_customer_card(uuid) from public, anon;
grant execute on function public.staff_customers_search(text), public.staff_customer_card(uuid) to authenticated;

-- ============================================================================================
-- Agent app, Finance team: refunds, chargebacks and payouts (scenarios X5–X7).
-- Money is decided here and queued; the payments cron sends it to Stripe. Only agents on the
-- Finance team use these. Refunds above the agent's limit become approval requests.
-- ============================================================================================

-- The customer's star rating on the customer page (hidden when they have no ratings).
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_customer_card(uuid)'::regprocedure), E'\r\n', E'\n');
  anchor text := '''rentals'', (select count(*) from public.bookings x where x.renter_id = p_user),';
begin
  if position(anchor in src) = 0 then raise exception 'staff_customer_card: rentals anchor not found'; end if;
  execute replace(src, anchor,
    '''rating'', (select case when sum(rs.review_count) > 0 then jsonb_build_object(''avg'', round(sum(rs.avg_rating * rs.review_count) / sum(rs.review_count), 1), ''count'', sum(rs.review_count)::integer) end '
    || 'from public.rating_stats rs where rs.subject_kind in (''owner'', ''renter'') and rs.subject_id = p_user), ' || anchor);
end $$;

alter table public.owner_transfers add column paused_note text check (paused_note is null or char_length(paused_note) <= 300);

-- A chargeback response is recorded here, then sent to Stripe by the payments cron.
alter table public.payment_disputes
  add column response_submitted_at timestamptz,
  add column response_by uuid references auth.users (id),
  add column response_evidence text[],
  add column response_summary text check (response_summary is null or char_length(response_summary) <= 2000),
  add column response_sent_at timestamptz,
  add column response_attempts integer not null default 0,
  add column response_error text;

create function public.staff_is_finance(p_actor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff_members m
                  where m.user_id = p_actor and m.status = 'active' and m.role = 'agent' and m.team = 'finance');
$$;
revoke all on function public.staff_is_finance(uuid) from public, anon, authenticated;

-- What YBuy holds that can be sent to the bank for one booking.
create function public.staff_dispute_evidence(p_booking uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'pin', exists (select 1 from public.booking_legs l where l.booking_id = p_booking and l.leg = 'pickup' and l.completed_via = 'pin'),
    'receipt', exists (select 1 from public.booking_payments p where p.booking_id = p_booking and p.payment_intent_id is not null),
    'msgs', exists (select 1 from public.message_threads t join public.messages m on m.thread_id = t.id where t.booking_id = p_booking),
    'photos', (select count(*) from public.condition_photos ph join public.condition_reports r on r.id = ph.report_id where r.booking_id = p_booking));
$$;
revoke all on function public.staff_dispute_evidence(uuid) from public, anon, authenticated;

-- X5: refund requests (over an agent's limit) and the refunds Finance issued directly.
create function public.staff_finance_refunds()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'finance_refunds_viewed', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
  limit_ integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_refunds_viewed', 'Finance', null, null, 'finance team only', 'forbidden');
  end if;
  select m.refund_limit_cents into limit_ from public.staff_members m where m.user_id = actor;
  perform public.write_admin_audit(actor, 'finance_refunds_viewed', 'Finance');
  return jsonb_build_object('ok', true, 'limitCents', coalesce(limit_, 0), 'me', actor, 'items', coalesce((
    select jsonb_agg(x.j order by x.at desc) from (
      select r.created_at as at, jsonb_build_object(
        'id', r.id, 'code', 'RF-' || upper(left(replace(r.id::text, '-', ''), 6)), 'request', true,
        'caseId', case when c.id is not null and public.staff_can_see_case(c, actor) then c.id end, 'caseCode', c.public_code,
        'customer', public.dashboard_person_name(b.renter_id), 'amountCents', r.requested_cents, 'reason', r.reason,
        'askedBy', public.dashboard_person_name(r.requested_by), 'askedById', r.requested_by,
        'status', case r.status
          when 'pending' then 'needs_approval'
          when 'approved' then case pr.status when 'failed' then 'failed' when 'pending' then 'sending' else 'refunded' end
          when 'denied' then 'rejected' else 'cancelled' end,
        'at', r.created_at) as j
      from (select * from public.approval_requests q where q.kind = 'refund' order by q.created_at desc limit 100) r
      left join public.bookings b on b.id = case when r.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then r.entity_id::uuid end
      left join lateral (select s.* from public.support_requests s where s.booking_id = b.id and s.merged_into is null
                          order by s.created_at desc limit 1) c on true
      left join lateral (select p.status from public.payment_refunds p where p.parts ->> 'approvalRequestId' = r.id::text limit 1) pr on true
      union all
      select p.created_at, jsonb_build_object(
        'id', p.id, 'code', coalesce(p.public_code, 'RF-' || upper(left(replace(p.id::text, '-', ''), 6))), 'request', false,
        'caseId', case when c.id is not null and public.staff_can_see_case(c, actor) then c.id end, 'caseCode', c.public_code,
        'customer', public.dashboard_person_name(b.renter_id), 'amountCents', p.amount_cents, 'reason', coalesce(p.parts ->> 'reason', 'Support refund'),
        'askedBy', case when p.parts ->> 'requestedBy' is null then null else public.dashboard_person_name((p.parts ->> 'requestedBy')::uuid) end,
        'askedById', p.parts ->> 'requestedBy',
        'status', case p.status when 'created' then 'refunded' when 'failed' then 'failed' else 'sending' end,
        'at', p.created_at)
      from (select * from public.payment_refunds q where q.reason = 'support' order by q.created_at desc limit 100) p
      join public.bookings b on b.id = p.booking_id
      left join lateral (select s.* from public.support_requests s where s.booking_id = b.id and s.merged_into is null
                          order by s.created_at desc limit 1) c on true
    ) x), '[]'::jsonb));
end $$;

-- X5: "Issue a refund…". Up to the agent's limit it is queued to the original card now; above it, it waits for approval.
create function public.staff_finance_refund_issue(p_case_code text, p_amount_cents integer, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'finance_refund_issued', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
  me public.staff_members;
  s public.support_requests;
  b public.bookings;
  pay public.booking_payments;
  reason_ text := btrim(coalesce(p_reason, ''));
  room integer;
  spent integer;
  request_id uuid;
  queued integer;
  refund public.payment_refunds;
  who text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', null, null, 'finance team only', 'forbidden');
  end if;
  select * into me from public.staff_members where user_id = actor;
  select * into s from public.support_requests where public_code = upper(btrim(coalesce(p_case_code, ''))) and merged_into is null;
  if s.id is null or not public.staff_can_see_case(s, actor) then
    return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', 'ticket', p_case_code, 'case not found', 'not_found');
  end if;
  select * into b from public.bookings where id = s.booking_id;
  select * into pay from public.booking_payments where booking_id = b.id;
  if b.id is null or pay.payment_intent_id is null or pay.status <> 'paid' then
    return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', 'ticket', s.id::text, 'no paid booking on the case', 'no_booking');
  end if;
  if coalesce(p_amount_cents, 0) <= 0 or not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', 'ticket', s.id::text, 'invalid amount or reason', 'invalid_request');
  end if;
  select pay.amount_cents - coalesce(sum(x.amount_cents), 0) into room
    from public.payment_refunds x where x.booking_id = b.id and x.payment_intent_id = pay.payment_intent_id;
  if p_amount_cents > room then
    return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', 'ticket', s.id::text, 'more than is left to refund', 'no_room');
  end if;
  who := coalesce(public.dashboard_person_name(b.renter_id), 'the customer');

  spent := coalesce((select sum(r.requested_cents) from public.approval_requests r
                      where r.requested_by = actor and r.kind = 'refund' and r.created_at >= current_date
                        and r.status in ('pending', 'approved')), 0)
         + coalesce((select sum(p.amount_cents) from public.payment_refunds p
                      where p.reason = 'support' and p.parts ->> 'requestedBy' = actor::text and p.created_at >= current_date), 0);
  if p_amount_cents <= coalesce(me.refund_limit_cents, 0) and spent + p_amount_cents <= coalesce(me.refund_daily_limit_cents, 0) then
    queued := public.booking_queue_refund(b, p_amount_cents, 'support', false, 0,
      jsonb_build_object('reason', reason_, 'requestedBy', actor, 'caseId', s.id));
    if queued <= 0 then
      return public.mp_refuse(actor, 'finance_refund_issued', 'Finance', 'ticket', s.id::text, 'already queued', 'already_queued');
    end if;
    select * into refund from public.payment_refunds x where x.booking_id = b.id and x.reason = 'support' order by x.created_at desc limit 1;
    perform public.support_event(s.id, actor, 'Refund of $' || to_char(queued / 100.0, 'FM999990.00') || ' to ' || who || ' queued: ' || reason_);
    perform public.write_admin_audit(actor, 'finance_refund_issued', 'Finance', 'refund', refund.id::text,
      null, jsonb_build_object('amountCents', queued, 'caseId', s.id), reason_);
    return jsonb_build_object('ok', true, 'needsApproval', false, 'amountCents', queued, 'publicCode', refund.public_code);
  end if;

  insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason)
  values ('refund', 'booking', b.id::text, p_amount_cents, actor, reason_) returning id into request_id;
  perform public.support_event(s.id, actor, 'Refund of $' || to_char(p_amount_cents / 100.0, 'FM999990.00') || ' to ' || who || ' sent for approval: ' || reason_);
  perform public.staff_alert(m.user_id, public.dashboard_person_name(actor) || ' asked to refund $' || to_char(p_amount_cents / 100.0, 'FM999990.00') || ' on ' || coalesce(s.public_code, 'a case'), s.id)
    from public.staff_members m
   where m.status = 'active' and m.user_id <> actor and (m.role = 'admin' and coalesce(m.refund_limit_cents, 0) >= p_amount_cents
      or m.role = 'agent' and m.team = 'finance' and coalesce(m.refund_limit_cents, 0) >= p_amount_cents);
  perform public.write_admin_audit(actor, 'finance_refund_requested', 'Finance', 'approval_request', request_id::text,
    null, jsonb_build_object('amountCents', p_amount_cents, 'caseId', s.id), reason_);
  return jsonb_build_object('ok', true, 'needsApproval', true, 'requestId', request_id, 'amountCents', p_amount_cents);
end $$;

-- X5: approve or decline a refund request. Approving needs the amount to be within your own limit;
-- you can't decide your own request.
create function public.staff_finance_refund_decide(p_request uuid, p_approve boolean, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'finance_refund_decided', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
  me public.staff_members;
  r public.approval_requests;
  b public.bookings;
  pay public.booking_payments;
  reason_ text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), case when p_approve then 'Approved' end);
  room integer;
  queued integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  -- Finance agents approve within their own limit; supervisors up to theirs ($1,000); Admins any amount.
  if not (public.staff_is_finance(actor) or authz ->> 'role' in ('admin', 'super_admin')) then
    return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'finance team only', 'forbidden');
  end if;
  select * into me from public.staff_members where user_id = actor;
  select * into r from public.approval_requests where id = p_request and kind = 'refund' for update;
  if r.id is null then
    return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'not found', 'not_found');
  end if;
  if r.status <> 'pending' or r.requested_by = actor then
    return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'not pending or your own request', 'invalid_state');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'reason required', 'reason_required');
  end if;
  select * into b from public.bookings where id = case when r.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then r.entity_id::uuid end;
  if p_approve then
    if authz ->> 'role' <> 'super_admin' and coalesce(r.requested_cents, 0) > coalesce(me.refund_limit_cents, 0) then
      return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'over your limit', 'over_limit')
        || jsonb_build_object('limitCents', coalesce(me.refund_limit_cents, 0));
    end if;
    select * into pay from public.booking_payments where booking_id = b.id;
    select pay.amount_cents - coalesce(sum(x.amount_cents), 0) into room
      from public.payment_refunds x where x.booking_id = b.id and x.payment_intent_id = pay.payment_intent_id;
    if b.id is null or pay.payment_intent_id is null or pay.status <> 'paid' or coalesce(r.requested_cents, 0) <= 0 or r.requested_cents > room then
      return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'refund no longer possible', 'no_room');
    end if;
    queued := public.booking_queue_refund(b, r.requested_cents, 'support_approved', false, 0,
      jsonb_build_object('approvalRequestId', r.id, 'reason', r.reason, 'approvedBy', actor));
    if queued <= 0 then
      return public.mp_refuse(actor, 'finance_refund_decided', 'Finance', 'approval_request', p_request::text, 'already queued', 'already_queued');
    end if;
  end if;
  update public.approval_requests set status = case when p_approve then 'approved' else 'denied' end,
    decided_by = actor, decided_at = now(), decision_reason = reason_ where id = r.id;
  perform public.staff_alert(r.requested_by, 'Refund RF-' || upper(left(replace(r.id::text, '-', ''), 6)) || ' for '
    || coalesce(public.dashboard_person_name(b.renter_id), 'the customer') || case when p_approve then ' was approved' else ' was declined: ' || reason_ end, null);
  perform public.write_admin_audit(actor, 'finance_refund_decided', 'Finance', 'approval_request', r.id::text,
    jsonb_build_object('status', 'pending'), jsonb_build_object('status', case when p_approve then 'approved' else 'denied' end, 'amountCents', r.requested_cents), reason_);
  return jsonb_build_object('ok', true, 'status', case when p_approve then 'approved' else 'denied' end, 'amountCents', coalesce(queued, 0));
end $$;

-- X6: chargebacks: open ones first with what to answer by, then the year's decided ones.
create function public.staff_finance_chargebacks()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'finance_chargebacks_viewed', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_chargebacks_viewed', 'Finance', null, null, 'finance team only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'finance_chargebacks_viewed', 'Finance');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'payment', public.staff_mask_id(d.payment_intent_id), 'bookingCode', b.public_code,
      'customer', public.dashboard_person_name(b.renter_id), 'amountCents', d.amount_cents, 'reason', d.reason,
      'status', case when d.closed_at is not null then coalesce(d.outcome, 'won')
                     when d.status not in ('needs_response', 'warning_needs_response') then 'under_review'
                     -- Evidence is saved to Stripe as a draft; Finance submits it in the Stripe dashboard.
                     when d.response_submitted_at is not null then 'draft_saved'
                     else 'needs_response' end,
      'draftInStripe', d.response_sent_at is not null,
      'due', case when d.closed_at is null and d.status in ('needs_response', 'warning_needs_response') then d.evidence_due_by end,
      'closedAt', d.closed_at, 'evidence', public.staff_dispute_evidence(d.booking_id))
      order by (d.closed_at is null) desc, d.evidence_due_by nulls last, d.created_at desc)
    from (select * from public.payment_disputes x
           where x.closed_at is null or x.closed_at > now() - interval '1 year'
           order by x.created_at desc limit 200) d
    left join public.bookings b on b.id = d.booking_id), '[]'::jsonb));
end $$;

-- X6: "Build response…". Records the evidence to send; the payments cron sends it to Stripe.
create function public.staff_finance_chargeback_respond(p_dispute text, p_evidence text[], p_summary text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'finance_chargeback_responded', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
  d public.payment_disputes;
  have jsonb;
  summary_ text := btrim(coalesce(p_summary, ''));
  k text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'finance team only', 'forbidden');
  end if;
  select * into d from public.payment_disputes where id = p_dispute for update;
  if d.id is null then
    return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'not found', 'not_found');
  end if;
  if d.closed_at is not null or d.response_submitted_at is not null or d.status not in ('needs_response', 'warning_needs_response') then
    return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'not waiting for a response', 'invalid_state');
  end if;
  if d.evidence_due_by is not null and d.evidence_due_by < now() then
    return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'past the deadline', 'past_due');
  end if;
  if char_length(summary_) not between 10 and 2000 or coalesce(cardinality(p_evidence), 0) = 0 then
    return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'summary and evidence required', 'invalid_request');
  end if;
  have := public.staff_dispute_evidence(d.booking_id);
  foreach k in array p_evidence loop
    if k not in ('pin', 'receipt', 'msgs', 'photos') or not (case k when 'photos' then (have ->> 'photos')::integer > 0 else (have ->> k)::boolean end) then
      return public.mp_refuse(actor, 'finance_chargeback_responded', 'Finance', 'dispute', p_dispute, 'evidence not available', 'evidence_unavailable');
    end if;
  end loop;
  update public.payment_disputes set response_submitted_at = now(), response_by = actor, response_evidence = p_evidence,
    response_summary = summary_, response_attempts = 0, response_error = null, updated_at = now() where id = d.id;
  perform public.write_admin_audit(actor, 'finance_chargeback_responded', 'Finance', 'dispute', d.id,
    jsonb_build_object('status', d.status), jsonb_build_object('evidence', p_evidence), left(summary_, 200));
  return jsonb_build_object('ok', true);
end $$;

-- The payments cron sends recorded chargeback responses to Stripe and reports back.
create function public.payment_dispute_responses_due(p_limit integer default 20)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'summary', d.response_summary, 'evidence', d.response_evidence,
    'bookingCode', (select b.public_code from public.bookings b where b.id = d.booking_id))), '[]'::jsonb)
    from (select * from public.payment_disputes x
           where x.id like 'dp\_%' and x.response_submitted_at is not null and x.response_sent_at is null and x.closed_at is null
             and x.response_attempts < 5
           order by x.response_submitted_at limit greatest(p_limit, 1)) d;
$$;
create function public.record_dispute_response_result(p_dispute text, p_ok boolean, p_error text default null)
returns void language sql volatile security definer set search_path = '' as $$
  update public.payment_disputes
     set response_sent_at = case when p_ok then now() end, response_attempts = response_attempts + 1,
         response_error = case when p_ok then null else left(p_error, 300) end, updated_at = now()
   where id = p_dispute and response_sent_at is null;
$$;
revoke all on function public.payment_dispute_responses_due(integer), public.record_dispute_response_result(text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.payment_dispute_responses_due(integer), public.record_dispute_response_result(text, boolean, text) to service_role;

-- X7: payouts to owners: held and failed first, then what's coming and what was paid.
create function public.staff_finance_payouts()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'finance_payouts_viewed', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_payouts_viewed', 'Finance', null, null, 'finance team only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'finance_payouts_viewed', 'Finance');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'code', coalesce(t.public_code, 'po_' || left(replace(t.id::text, '-', ''), 6)), 'owner', public.dashboard_person_name(t.owner_id),
      'amountCents', t.amount_cents, 'bookingCode', b.public_code,
      'status', case t.status when 'paused' then 'held' when 'failed' then 'failed' when 'transferred' then 'paid' else 'pending' end,
      'canPause', t.status in ('accruing', 'scheduled'),
      'why', case t.status
        when 'paused' then coalesce(t.paused_note, case t.paused_reason
          when 'dispute' then 'Open chargeback' || coalesce(' ' || (select coalesce(d.public_code, d.id) from public.payment_disputes d
                                                                    where d.booking_id = t.booking_id and d.closed_at is null limit 1), '')
          when 'manual_review' then 'Under manual review' else 'Paused by support' end)
        when 'failed' then coalesce(t.last_error, 'Transfer failed') end,
      'eligibleAt', t.eligible_at, 'paidAt', t.transferred_at,
      'askedAt', case t.status when 'failed' then (select max(e.created_at) from public.notification_emails e
                                                    where e.recipient_id = t.owner_id and e.kind = 'payout_setup' and e.created_at > now() - interval '7 days') end)
      order by t.status in ('paused', 'failed') desc, t.eligible_at desc)
    from (select * from public.owner_transfers x
           where x.status <> 'cancelled' and (x.status <> 'transferred' or x.transferred_at > now() - interval '30 days')
           order by x.eligible_at desc limit 200) t
    join public.bookings b on b.id = t.booking_id), '[]'::jsonb));
end $$;

-- X7: release a held payout, pause an upcoming one, or ask the owner to fix a failed one.
create function public.staff_finance_payout_act(p_transfer uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'finance_payout_changed', 'Finance');
  actor uuid := (authz ->> 'staff')::uuid;
  t public.owner_transfers;
  reason_ text := btrim(coalesce(p_reason, ''));
  next_ text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_finance(actor) then
    return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', p_transfer::text, 'finance team only', 'forbidden');
  end if;
  if p_action not in ('release', 'pause', 'ask_bank') then
    return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', p_transfer::text, 'invalid action', 'invalid_request');
  end if;
  select * into t from public.owner_transfers where id = p_transfer for update;
  if t.id is null then
    return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', p_transfer::text, 'not found', 'not_found');
  end if;
  if p_action <> 'ask_bank' and not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'reason required', 'reason_required');
  end if;

  if p_action = 'release' then
    if t.status <> 'paused' then
      return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'not paused', 'invalid_state');
    end if;
    if (select c.dispute_pauses_payouts from public.platform_config c limit 1)
       and exists (select 1 from public.payment_disputes d where d.booking_id = t.booking_id and d.closed_at is null) then
      return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'chargeback still open', 'open_dispute');
    end if;
    next_ := case when public.owner_payouts_on(t.owner_id) then 'scheduled' else 'accruing' end;
    update public.owner_transfers set status = next_, paused_reason = null, paused_note = null, updated_at = now() where id = t.id;
  elsif p_action = 'pause' then
    if t.status not in ('accruing', 'scheduled') then
      return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'not waiting for a payout run', 'invalid_state');
    end if;
    next_ := 'paused';
    update public.owner_transfers set status = 'paused', paused_reason = 'support', paused_note = left(reason_, 300), updated_at = now() where id = t.id;
  else
    if t.status <> 'failed' then
      return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'not failed', 'invalid_state');
    end if;
    if exists (select 1 from public.notification_emails e where e.recipient_id = t.owner_id and e.kind = 'payout_setup' and e.created_at > now() - interval '1 day') then
      return public.mp_refuse(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text, 'asked in the last day', 'already_asked');
    end if;
    next_ := 'failed';
    insert into public.notification_emails (recipient_id, recipient_role, kind, payload)
    values (t.owner_id, 'owner', 'payout_setup', jsonb_build_object('reason', coalesce(t.last_error, 'Your bank details need updating'), 'queuedBy', actor));
  end if;
  perform public.write_admin_audit(actor, 'finance_payout_changed', 'Finance', 'payout', t.id::text,
    jsonb_build_object('status', t.status), jsonb_build_object('status', next_, 'action', p_action),
    coalesce(nullif(reason_, ''), 'Asked the owner for bank details'));
  return jsonb_build_object('ok', true, 'status', next_);
end $$;

revoke all on function public.staff_finance_refunds(), public.staff_finance_refund_issue(text, integer, text),
  public.staff_finance_refund_decide(uuid, boolean, text), public.staff_finance_chargebacks(),
  public.staff_finance_chargeback_respond(text, text[], text), public.staff_finance_payouts(),
  public.staff_finance_payout_act(uuid, text, text) from public, anon;
grant execute on function public.staff_finance_refunds(), public.staff_finance_refund_issue(text, integer, text),
  public.staff_finance_refund_decide(uuid, boolean, text), public.staff_finance_chargebacks(),
  public.staff_finance_chargeback_respond(text, text[], text), public.staff_finance_payouts(),
  public.staff_finance_payout_act(uuid, text, text) to authenticated;

-- ============================================================================================
-- Agent app, Trust & safety team: risk flags, ID reviews, reports and takedowns, restrictions and
-- appeals, and the case screen's account actions (scenarios X8–X11). Only agents on the Trust &
-- safety team use the pages. Restrictions a Trust & safety agent sets are temporary and applied now;
-- suspensions and the account actions that need approval wait in approval_requests for a supervisor.
-- ============================================================================================
alter table public.platform_config
  add column trust_restrict_days integer[] not null default '{7,14,30}'
    check (cardinality(trust_restrict_days) between 1 and 6 and 1 <= all (trust_restrict_days) and 365 >= all (trust_restrict_days)),
  add column trust_report_restrict_days integer not null default 7 check (trust_report_restrict_days between 1 and 365),
  add column trust_appeal_lockout_months integer not null default 6 check (trust_appeal_lockout_months between 1 and 24);

alter table public.approval_requests
  drop constraint approval_requests_kind_check,
  add constraint approval_requests_kind_check check (kind in ('refund', 'dispute_payout', 'config_change', 'account_action')),
  add column payload jsonb;

alter table public.account_restrictions
  add column warned_at timestamptz,
  add column payouts_blocked boolean not null default false,
  add column listings_hidden boolean not null default false;

-- Signals that an account may be risky. Raised by automatic checks; a person decides what to do.
create table public.risk_flags (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  user_id uuid not null references public.profiles (id) on delete cascade,
  signal text not null check (char_length(btrim(signal)) between 3 and 300),
  score integer not null check (score between 0 and 100),
  status text not null default 'open' check (status in ('open', 'dismissed', 'restricted')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now()
);
create index risk_flags_status on public.risk_flags (status, created_at desc);

-- Identity checks that need a person. YBuy keeps Stripe's result and reason, never the ID image.
create table public.id_checks (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  user_id uuid not null references public.profiles (id) on delete cascade,
  document text not null default 'Any accepted document' check (char_length(document) <= 100),
  issue text not null default '' check (char_length(issue) <= 500),
  status text not null default 'needs_review' check (status in ('needs_review', 'pending', 'approved', 'rejected', 'cancelled')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now()
);
create index id_checks_status on public.id_checks (status, created_at desc);
create index id_checks_user on public.id_checks (user_id, status);

-- A customer's appeal of a restriction or suspension.
create table public.account_appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  message text not null check (char_length(btrim(message)) between 3 and 2000),
  status text not null default 'open' check (status in ('open', 'kept', 'lifted')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now()
);
create unique index account_appeals_one_open on public.account_appeals (user_id) where status = 'open';

alter table public.user_reports
  add column handled_at timestamptz,
  add column handled_by uuid references auth.users (id),
  add column handled_action text check (handled_action in ('removed', 'dismissed')),
  add column handled_reason text;
alter table public.review_reports
  add column handled_at timestamptz,
  add column handled_by uuid references auth.users (id),
  add column handled_action text check (handled_action in ('removed', 'dismissed')),
  add column handled_reason text;

alter table public.risk_flags enable row level security;
alter table public.id_checks enable row level security;
alter table public.account_appeals enable row level security;
revoke all on public.risk_flags, public.id_checks, public.account_appeals from public, anon, authenticated, service_role;

create function public.staff_is_trust(p_actor uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff_members m
                  where m.user_id = p_actor and m.status = 'active' and m.role = 'agent' and m.team = 'trust');
$$;
revoke all on function public.staff_is_trust(uuid) from public, anon, authenticated;

-- Tells a customer something in the app and by email, without needing a case.
create function public.trust_notify(p_user uuid, p_title text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare nid bigint;
begin
  if p_user is null or not exists (select 1 from public.profiles p where p.id = p_user) then return; end if;
  insert into public.notifications (user_id, type, payload)
  values (p_user, 'support_reply', jsonb_build_object('title', p_title, 'body', left(p_body, 300), 'template', p_title, 'url', '/help'))
  returning id into nid;
  insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id, priority)
  values ('notification', 'renter', p_user, nid, 2);
end $$;
revoke all on function public.trust_notify(uuid, text, text) from public, anon, authenticated;

-- Payouts blocked on an account behave like payouts that aren't set up: transfers accrue until lifted.
create or replace function public.owner_payouts_on(p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select a.payouts_enabled from public.owner_payout_accounts a where a.owner_id = p_owner), false)
     and not coalesce((select r.payouts_blocked from public.account_restrictions r where r.user_id = p_owner), false);
$$;

-- The one place an account's status, payout block and hidden listings change. 'warned' is an active
-- account with a warning on file. Callers decide whether the change is allowed and write the audit row.
create function public.trust_set_account(
  p_actor uuid, p_user uuid, p_state text, p_expires timestamptz, p_payouts boolean, p_listings boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  cur public.account_restrictions;
  status_ text := case p_state when 'warned' then 'active' else p_state end;
  reason_ text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into cur from public.account_restrictions where user_id = p_user;
  insert into public.account_restrictions (user_id, status, reason, expires_at, set_by, set_at, warned_at, payouts_blocked, listings_hidden)
  values (p_user, status_::public.account_status, case when status_ = 'active' then null else reason_ end,
          case when status_ = 'active' then null else p_expires end, p_actor, now(),
          case when p_state = 'warned' then coalesce(case when cur.status = 'active' then cur.warned_at end, now()) end,
          p_payouts, p_listings)
  on conflict (user_id) do update set status = excluded.status, reason = excluded.reason, expires_at = excluded.expires_at,
    set_by = excluded.set_by, set_at = excluded.set_at, warned_at = excluded.warned_at,
    payouts_blocked = excluded.payouts_blocked, listings_hidden = excluded.listings_hidden;

  if status_ = 'suspended' then
    update auth.users set banned_until = coalesce(p_expires, now() + interval '100 years') where id = p_user;
  elsif cur.status = 'suspended' then
    update auth.users set banned_until = null where id = p_user;
  end if;

  if p_payouts and not coalesce(cur.payouts_blocked, false) then
    update public.owner_transfers set status = 'accruing', next_attempt_at = null where owner_id = p_user and status = 'scheduled';
  elsif not p_payouts and coalesce(cur.payouts_blocked, false) then
    update public.owner_transfers set status = 'scheduled' where owner_id = p_user and status = 'accruing' and public.owner_payouts_on(p_user);
  end if;

  -- Hidden listings use the staff "suspended" listing status; the note marks which ones this action hid.
  if p_listings and not coalesce(cur.listings_hidden, false) then
    update public.listings set status = 'suspended', suspended_from = status, paused_reason = 'suspended',
      review_note = left('Account action: ' || coalesce(reason_, 'hidden by support'), 1000)
     where owner_id = p_user and status in ('published', 'paused', 'pending_review');
  elsif not p_listings and coalesce(cur.listings_hidden, false) then
    update public.listings set status = suspended_from, suspended_from = null, paused_reason = null, review_note = null
     where owner_id = p_user and status = 'suspended' and review_note like 'Account action: %';
  end if;
end $$;
revoke all on function public.trust_set_account(uuid, uuid, text, timestamptz, boolean, boolean, text) from public, anon, authenticated;

-- X8: risk flags, open ones first.
create function public.staff_trust_flags()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_flags_viewed', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_flags_viewed', 'Trust & safety', null, null, 'trust and safety team only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'trust_flags_viewed', 'Trust & safety');
  return jsonb_build_object('ok', true, 'restrictDays', to_jsonb(cfg.trust_restrict_days), 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', f.id, 'code', 'F-' || f.seq, 'userId', f.user_id,
      'account', public.dashboard_person_name(f.user_id), 'signal', f.signal, 'score', f.score,
      'status', f.status, 'at', f.created_at) order by f.status = 'open' desc, f.created_at desc)
    from (select * from public.risk_flags x order by x.status = 'open' desc, x.created_at desc limit 200) f), '[]'::jsonb));
end $$;

-- X8: dismiss a flag, or restrict the account for a number of days (one of the configured choices).
create function public.staff_trust_flag_decide(p_flag uuid, p_action text, p_days integer, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_flag_decided', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  f public.risk_flags;
  cur public.account_restrictions;
  reason_ text := btrim(coalesce(p_reason, ''));
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', p_flag::text, 'trust and safety team only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  select * into f from public.risk_flags where id = p_flag for update;
  if f.id is null then
    return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', p_flag::text, 'not found', 'not_found');
  end if;
  if f.status <> 'open' then
    return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', f.id::text, 'already decided', 'invalid_state');
  end if;
  if p_action not in ('dismiss', 'restrict') or (p_action = 'restrict' and not coalesce(p_days = any (cfg.trust_restrict_days), false)) then
    return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', f.id::text, 'invalid action', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', f.id::text, 'reason required', 'reason_required');
  end if;
  if p_action = 'restrict' then
    select * into cur from public.account_restrictions where user_id = f.user_id;
    if f.user_id = actor or exists (select 1 from public.staff_members m where m.user_id = f.user_id)
       or cur.status in ('suspended', 'banned', 'deactivated') then
      return public.mp_refuse(actor, 'trust_flag_decided', 'Trust & safety', 'risk_flag', f.id::text, 'account can''t be restricted', 'invalid_state');
    end if;
    perform public.trust_set_account(actor, f.user_id, 'restricted', now() + make_interval(days => p_days),
      coalesce(cur.payouts_blocked, false), coalesce(cur.listings_hidden, false), reason_);
    perform public.trust_notify(f.user_id, 'Your account is under review',
      'We’ve limited your account for ' || p_days || ' days while we review it. Your existing bookings continue. If you think this is a mistake, you can appeal from the Help page.');
  end if;
  update public.risk_flags set status = case p_action when 'dismiss' then 'dismissed' else 'restricted' end,
    decided_by = actor, decided_at = now(), decision_reason = reason_ where id = f.id;
  perform public.write_admin_audit(actor, case p_action when 'dismiss' then 'trust_flag_dismissed' else 'trust_flag_restricted' end,
    'Trust & safety', 'risk_flag', f.id::text, jsonb_build_object('status', 'open'),
    jsonb_build_object('status', case p_action when 'dismiss' then 'dismissed' else 'restricted' end, 'user', f.user_id, 'days', p_days), reason_);
  return jsonb_build_object('ok', true, 'status', case p_action when 'dismiss' then 'dismissed' else 'restricted' end);
end $$;

-- X9: ID checks, the ones that need a person first.
create function public.staff_trust_id_checks()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_id_checks_viewed', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_id_checks_viewed', 'Trust & safety', null, null, 'trust and safety team only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'trust_id_checks_viewed', 'Trust & safety');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', k.id, 'code', 'ID-' || k.seq, 'userId', k.user_id,
      'account', public.dashboard_person_name(k.user_id), 'document', k.document, 'issue', k.issue,
      'status', k.status, 'at', k.created_at) order by k.status = 'needs_review' desc, k.created_at desc)
    from (select * from public.id_checks x where x.status <> 'cancelled' order by x.status = 'needs_review' desc, x.created_at desc limit 200) k), '[]'::jsonb));
end $$;

-- X9: approve, ask for a new photo, or reject a check that needs review.
create function public.staff_trust_id_decide(p_check uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_id_decided', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  k public.id_checks;
  reason_ text := btrim(coalesce(p_reason, ''));
  next_ text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_id_decided', 'Trust & safety', 'id_check', p_check::text, 'trust and safety team only', 'forbidden');
  end if;
  if p_action not in ('approve', 'retry', 'reject') then
    return public.mp_refuse(actor, 'trust_id_decided', 'Trust & safety', 'id_check', p_check::text, 'invalid action', 'invalid_request');
  end if;
  select * into k from public.id_checks where id = p_check for update;
  if k.id is null then
    return public.mp_refuse(actor, 'trust_id_decided', 'Trust & safety', 'id_check', p_check::text, 'not found', 'not_found');
  end if;
  if k.status <> 'needs_review' then
    return public.mp_refuse(actor, 'trust_id_decided', 'Trust & safety', 'id_check', k.id::text, 'not waiting for review', 'invalid_state');
  end if;
  if p_action <> 'retry' and not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'trust_id_decided', 'Trust & safety', 'id_check', k.id::text, 'reason required', 'reason_required');
  end if;
  next_ := case p_action when 'approve' then 'approved' when 'retry' then 'pending' else 'rejected' end;
  update public.id_checks set status = next_, decided_by = actor, decided_at = now(),
    decision_reason = coalesce(nullif(reason_, ''), 'Asked for a new photo'),
    issue = case when p_action = 'retry' then 'Waiting for a new photo' else issue end where id = k.id;
  perform public.trust_notify(k.user_id,
    case p_action when 'approve' then 'Your ID is verified' when 'retry' then 'We need a new photo of your ID' else 'We couldn’t verify your ID' end,
    case p_action when 'approve' then 'Your ID check passed. You can now book items worth more than the standard limit.'
      when 'retry' then 'Your last ID photo couldn’t be read. Open the new link we sent to try again.'
      else 'We couldn’t verify your ID. You can contact support to try again with another document.' end);
  perform public.write_admin_audit(actor, 'trust_id_' || next_, 'Trust & safety', 'id_check', k.id::text,
    jsonb_build_object('status', k.status), jsonb_build_object('status', next_, 'user', k.user_id),
    coalesce(nullif(reason_, ''), 'Asked for a new photo'));
  return jsonb_build_object('ok', true, 'status', next_);
end $$;

-- X10: reports on listings, reviews, messages and people, open ones first.
create function public.staff_trust_reports()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_reports_viewed', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_reports_viewed', 'Trust & safety', null, null, 'trust and safety team only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'trust_reports_viewed', 'Trust & safety');
  return jsonb_build_object('ok', true, 'restrictDays', cfg.trust_report_restrict_days, 'items', coalesce((
    select jsonb_agg(x.j order by x.open_ desc, x.at desc) from (
      select ur.created_at as at, ur.handled_at is null as open_, jsonb_build_object(
        'id', ur.id, 'kind', 'user', 'code', 'R-' || upper(left(replace(ur.id::text, '-', ''), 5)),
        'type', case ur.target_type when 'listing' then 'Listing' when 'person' then 'Person' else 'Message' end,
        'what', case ur.target_type
          when 'listing' then coalesce((select '“' || l.title || '” by ' || public.dashboard_person_name(l.owner_id) from public.listings l where l.id = tu.u), 'A listing')
          when 'person' then coalesce(public.dashboard_person_name(tu.u), 'An account')
          else 'Message from ' || coalesce((select public.dashboard_person_name(m.sender_id) from public.messages m where m.id = tm.n), 'a member') end,
        'by', public.dashboard_person_name(ur.reporter_id),
        'why', case ur.reason when 'scam_fraud' then 'Scam or fraud' when 'unsafe_or_banned_item' then 'Banned or unsafe item'
                 when 'harassment' then 'Harassment' when 'not_as_described' then 'Not as described'
                 when 'uses_my_photos' then 'Copyright notice: uses their photos' else 'Other' end
               || coalesce(': ' || nullif(btrim(ur.details), ''), ''),
        'copyright', ur.reason = 'uses_my_photos',
        'status', coalesce(ur.handled_action, 'open'), 'at', ur.created_at) as j
      from (select * from public.user_reports q
             where q.handled_at is null or q.handled_at > now() - interval '30 days' order by q.created_at desc limit 150) ur
      left join lateral (select case when ur.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ur.target_id::uuid end as u) tu on true
      left join lateral (select case when ur.target_id ~ '^[0-9]{1,18}$' then ur.target_id::bigint end as n) tm on true
      union all
      select rr.created_at, rr.handled_at is null, jsonb_build_object(
        'id', rr.id, 'kind', 'review', 'code', 'R-' || upper(left(replace(rr.id::text, '-', ''), 5)), 'type', 'Review',
        'what', 'Review on ' || coalesce(public.dashboard_person_name(rv.subject_id), 'a member') || ' by ' || coalesce(public.dashboard_person_name(rv.author_id), 'a member'),
        'by', public.dashboard_person_name(rr.reporter_id), 'why', rr.reason, 'copyright', false,
        'status', coalesce(rr.handled_action, 'open'), 'at', rr.created_at)
      from (select * from public.review_reports q
             where q.handled_at is null or q.handled_at > now() - interval '30 days' order by q.created_at desc limit 150) rr
      join public.reviews rv on rv.id = rr.review_id
    ) x), '[]'::jsonb));
end $$;

-- X10: remove what was reported (a listing is taken down, a review hidden, a message redacted, a person
-- restricted for the configured days), or close the report with no action. Other open reports on the
-- same thing close with it.
create function public.staff_trust_report_decide(p_kind text, p_report uuid, p_action text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_report_decided', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  ur public.user_reports;
  rr public.review_reports;
  rv public.reviews;
  l public.listings;
  cur public.account_restrictions;
  reason_ text := btrim(coalesce(p_reason, ''));
  target uuid;
  msg_id bigint;
  reporter uuid;
  affected uuid;
  removed boolean := p_action = 'remove';
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', p_report::text, 'trust and safety team only', 'forbidden');
  end if;
  if p_kind not in ('user', 'review') or p_action not in ('remove', 'dismiss') then
    return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', p_report::text, 'invalid action', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', p_report::text, 'reason required', 'reason_required');
  end if;
  select * into cfg from public.platform_config limit 1;

  if p_kind = 'user' then
    select * into ur from public.user_reports where id = p_report for update;
    if ur.id is null then
      return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', p_report::text, 'not found', 'not_found');
    end if;
    if ur.handled_at is not null then
      return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', ur.id::text, 'already handled', 'invalid_state');
    end if;
    reporter := ur.reporter_id;
    if removed then
      if ur.target_type = 'listing' and ur.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        select * into l from public.listings where id = ur.target_id::uuid for update;
        if l.id is not null and l.status <> 'suspended' then
          update public.listings set status = 'suspended', suspended_from = l.status, paused_reason = 'suspended',
            review_note = left(reason_, 1000) where id = l.id;
        end if;
        affected := l.owner_id;
      elsif ur.target_type = 'person' and ur.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        target := ur.target_id::uuid;
        select * into cur from public.account_restrictions where user_id = target;
        if target = actor or exists (select 1 from public.staff_members m where m.user_id = target) then
          return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', ur.id::text, 'account can''t be restricted', 'invalid_state');
        end if;
        if coalesce(cur.status::text, 'active') not in ('suspended', 'banned', 'deactivated') then
          perform public.trust_set_account(actor, target, 'restricted', now() + make_interval(days => cfg.trust_report_restrict_days),
            coalesce(cur.payouts_blocked, false), coalesce(cur.listings_hidden, false), reason_);
        end if;
        affected := target;
      elsif ur.target_type = 'message' and ur.target_id ~ '^[0-9]{1,18}$' then
        msg_id := ur.target_id::bigint;
        update public.messages set redacted = true where id = msg_id returning sender_id into affected;
      end if;
    end if;
    update public.user_reports set handled_at = now(), handled_by = actor, handled_reason = reason_,
      handled_action = case when removed then 'removed' else 'dismissed' end
     where target_type = ur.target_type and target_id = ur.target_id and handled_at is null;
  else
    select * into rr from public.review_reports where id = p_report for update;
    if rr.id is null then
      return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', p_report::text, 'not found', 'not_found');
    end if;
    if rr.handled_at is not null then
      return public.mp_refuse(actor, 'trust_report_decided', 'Trust & safety', 'report', rr.id::text, 'already handled', 'invalid_state');
    end if;
    reporter := rr.reporter_id;
    if removed then
      select * into rv from public.reviews where id = rr.review_id for update;
      if rv.id is not null and not rv.hidden then
        update public.reviews set hidden = true, hidden_at = now(), revealed_before_hide = revealed_at, revealed_at = null where id = rv.id;
        if rv.subject_role = 'owner' then
          perform public.refresh_rating_stats('owner', rv.subject_id);
          perform public.refresh_rating_stats('listing', rv.listing_id);
        else
          perform public.refresh_rating_stats('renter', rv.subject_id);
        end if;
      end if;
      affected := rv.author_id;
    end if;
    update public.review_reports set handled_at = now(), handled_by = actor, handled_reason = reason_,
      handled_action = case when removed then 'removed' else 'dismissed' end
     where review_id = rr.review_id and handled_at is null;
  end if;

  if removed and affected is not null then
    perform public.trust_notify(affected, 'We took action on your account activity',
      'A report was reviewed and we acted on it: ' || left(reason_, 200) || '. You can appeal from the Help page.');
  end if;
  perform public.trust_notify(reporter, 'We reviewed your report', 'Thanks for letting us know. We reviewed your report and handled it.');
  perform public.write_admin_audit(actor, case when removed then 'trust_report_removed' else 'trust_report_dismissed' end,
    'Trust & safety', 'report', p_report::text, jsonb_build_object('status', 'open'),
    jsonb_build_object('status', case when removed then 'removed' else 'dismissed' end, 'kind', p_kind), reason_);
  return jsonb_build_object('ok', true, 'status', case when removed then 'removed' else 'dismissed' end);
end $$;

-- Restrictions that ran out go back to normal (also run every 15 minutes).
create function public.trust_restrictions_lapse() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.account_restrictions r set status = 'active', reason = null, expires_at = null
   where r.status = 'restricted' and r.expires_at is not null and r.expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.trust_restrictions_lapse() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('trust-restrictions-lapse', '*/15 * * * *', 'select public.trust_restrictions_lapse()');
  end if;
end $$;

-- X11: limited accounts with their reason, dates, any appeal, and any request waiting for a supervisor.
create function public.staff_trust_restrictions()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_restrictions_viewed', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_restrictions_viewed', 'Trust & safety', null, null, 'trust and safety team only', 'forbidden');
  end if;
  perform public.trust_restrictions_lapse();
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'trust_restrictions_viewed', 'Trust & safety');
  return jsonb_build_object('ok', true, 'lockoutMonths', cfg.trust_appeal_lockout_months, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('userId', r.user_id, 'account', public.dashboard_person_name(r.user_id),
      'status', r.status::text, 'reason', r.reason, 'since', r.set_at, 'until', r.expires_at,
      'appeal', (select jsonb_build_object('id', a.id, 'message', a.message, 'at', a.created_at)
                   from public.account_appeals a where a.user_id = r.user_id and a.status = 'open'),
      'pending', (select q.payload -> 'changes' from public.approval_requests q
                   where q.kind = 'account_action' and q.entity_id = r.user_id::text and q.status = 'pending'
                   order by q.created_at desc limit 1))
      order by (r.status = 'suspended') desc, r.set_at desc)
    from (select * from public.account_restrictions x where x.status in ('restricted', 'suspended')
           order by x.set_at desc limit 200) r), '[]'::jsonb));
end $$;

-- X11: lift a restriction now. A suspension can only be lifted by a supervisor, so that becomes a request.
create function public.staff_trust_restriction_lift(p_user uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_restriction_lifted', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cur public.account_restrictions;
  reason_ text := btrim(coalesce(p_reason, ''));
  request_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_restriction_lifted', 'Trust & safety', 'account', p_user::text, 'trust and safety team only', 'forbidden');
  end if;
  select * into cur from public.account_restrictions where user_id = p_user for update;
  if cur.user_id is null or cur.status not in ('restricted', 'suspended') then
    return public.mp_refuse(actor, 'trust_restriction_lifted', 'Trust & safety', 'account', p_user::text, 'not limited', 'not_found');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'trust_restriction_lifted', 'Trust & safety', 'account', p_user::text, 'reason required', 'reason_required');
  end if;
  if cur.status = 'suspended' then
    if exists (select 1 from public.approval_requests q where q.kind = 'account_action' and q.entity_id = p_user::text and q.status = 'pending') then
      return public.mp_refuse(actor, 'trust_restriction_lifted', 'Trust & safety', 'account', p_user::text, 'request already waiting', 'already_pending');
    end if;
    insert into public.approval_requests (kind, entity_type, entity_id, requested_by, reason, payload)
    values ('account_action', 'account', p_user::text, actor, reason_, jsonb_build_object(
      'want', jsonb_build_object('status', 'active', 'payoutsBlocked', cur.payouts_blocked, 'listingsHidden', cur.listings_hidden),
      'changes', jsonb_build_array('Lift suspension'), 'notify', true, 'caseId', null))
    returning id into request_id;
    perform public.staff_alert(m.user_id, public.dashboard_person_name(actor) || ' asked to lift the suspension for ' || coalesce(public.dashboard_person_name(p_user), 'an account'), null)
      from public.staff_members m where m.status = 'active' and m.user_id <> actor and m.role = 'admin';
    perform public.write_admin_audit(actor, 'trust_suspension_lift_requested', 'Trust & safety', 'approval_request', request_id::text,
      jsonb_build_object('status', 'suspended'), jsonb_build_object('user', p_user), reason_);
    return jsonb_build_object('ok', true, 'needsApproval', true, 'requestId', request_id);
  end if;
  perform public.trust_set_account(actor, p_user, 'active', null, cur.payouts_blocked, cur.listings_hidden, reason_);
  perform public.trust_notify(p_user, 'Your account is back to normal', 'The restriction on your account has been lifted. You can book and list again.');
  perform public.write_admin_audit(actor, 'trust_restriction_lifted', 'Trust & safety', 'account', p_user::text,
    jsonb_build_object('status', 'restricted'), jsonb_build_object('status', 'active'), reason_);
  return jsonb_build_object('ok', true, 'needsApproval', false);
end $$;

-- X11: decide an appeal. Keeping the limit is final for now; lifting a restriction applies now and
-- lifting a suspension becomes a request for a supervisor.
create function public.staff_trust_appeal_decide(p_user uuid, p_decision text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'trust_appeal_decided', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  cur public.account_restrictions;
  a public.account_appeals;
  reason_ text := btrim(coalesce(p_reason, ''));
  request_id uuid;
  needs boolean := false;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_is_trust(actor) then
    return public.mp_refuse(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text, 'trust and safety team only', 'forbidden');
  end if;
  if p_decision not in ('keep', 'lift') then
    return public.mp_refuse(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text, 'invalid decision', 'invalid_request');
  end if;
  select * into a from public.account_appeals where user_id = p_user and status = 'open' for update;
  select * into cur from public.account_restrictions where user_id = p_user for update;
  if a.id is null or cur.user_id is null or cur.status not in ('restricted', 'suspended') then
    return public.mp_refuse(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text, 'no open appeal', 'not_found');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text, 'reason required', 'reason_required');
  end if;
  select * into cfg from public.platform_config limit 1;
  if p_decision = 'lift' and cur.status = 'suspended' then
    if exists (select 1 from public.approval_requests q where q.kind = 'account_action' and q.entity_id = p_user::text and q.status = 'pending') then
      return public.mp_refuse(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text, 'request already waiting', 'already_pending');
    end if;
    needs := true;
    insert into public.approval_requests (kind, entity_type, entity_id, requested_by, reason, payload)
    values ('account_action', 'account', p_user::text, actor, reason_, jsonb_build_object(
      'want', jsonb_build_object('status', 'active', 'payoutsBlocked', cur.payouts_blocked, 'listingsHidden', cur.listings_hidden),
      'changes', jsonb_build_array('Lift suspension'), 'notify', true, 'caseId', null))
    returning id into request_id;
    perform public.staff_alert(m.user_id, public.dashboard_person_name(actor) || ' asked to lift the suspension for ' || coalesce(public.dashboard_person_name(p_user), 'an account') || ' after an appeal', null)
      from public.staff_members m where m.status = 'active' and m.user_id <> actor and m.role = 'admin';
  elsif p_decision = 'lift' then
    perform public.trust_set_account(actor, p_user, 'active', null, cur.payouts_blocked, cur.listings_hidden, reason_);
  end if;
  update public.account_appeals set status = case p_decision when 'lift' then 'lifted' else 'kept' end,
    decided_by = actor, decided_at = now(), decision_reason = reason_ where id = a.id;
  perform public.trust_notify(p_user, 'Your appeal was decided',
    case when p_decision = 'keep' then 'We reviewed your appeal and the ' || cur.status::text || ' stays in place. Appeals are final; you can’t appeal again for '
         || cfg.trust_appeal_lockout_months || ' months.'
      when needs then 'We reviewed your appeal and agreed. A supervisor is confirming it and we’ll email you when your account is back.'
      else 'We reviewed your appeal and lifted the restriction. You can book and list again.' end);
  perform public.write_admin_audit(actor, 'trust_appeal_decided', 'Trust & safety', 'account', p_user::text,
    jsonb_build_object('status', cur.status::text), jsonb_build_object('decision', p_decision, 'requestId', request_id), reason_);
  return jsonb_build_object('ok', true, 'needsApproval', needs);
end $$;

-- X11: account actions on the case screen's People card. Warnings and ID checks apply now. Restricting,
-- suspending, blocking payouts, hiding listings, and lifting any of those wait for a supervisor when an
-- agent asks (a supervisor applies them directly).
create function public.staff_account_action(
  p_case uuid, p_user uuid, p_status text, p_block_payouts boolean, p_hide_listings boolean,
  p_id_check boolean, p_reason text, p_notify boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'account_action', 'Trust & safety');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  s public.support_requests;
  cur public.account_restrictions;
  cur_state text;
  id_now boolean;
  reason_ text := btrim(coalesce(p_reason, ''));
  who text := coalesce(public.dashboard_person_name(p_user), 'the customer');
  light text[] := '{}';
  heavy text[] := '{}';
  applied text[];
  st_now text;
  pay_now boolean;
  lst_now boolean;
  do_set boolean := false;
  direct boolean := role_ = 'admin';
  party text;
  request_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if role_ = 'super_admin' then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'admins do not work cases', 'forbidden');
  end if;
  select * into s from public.support_requests where id = p_case and merged_into is null;
  if s.id is null or not public.staff_can_see_case(s, actor) then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'ticket', p_case::text, 'case not found', 'not_found');
  end if;
  if p_user is null or p_user = actor or not coalesce(p_user = any (array[s.user_id, public.support_other_party(s)]), false)
     or p_status not in ('active', 'warned', 'restricted', 'suspended') or p_block_payouts is null
     or p_hide_listings is null or p_id_check is null
     or exists (select 1 from public.staff_members m where m.user_id = p_user) then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'invalid request', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'reason required', 'reason_required');
  end if;
  select * into cur from public.account_restrictions where user_id = p_user for update;
  if cur.status in ('banned', 'deactivated') then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'account is closed', 'invalid_state');
  end if;
  cur_state := case when coalesce(cur.status::text, 'active') in ('restricted', 'suspended') then cur.status::text
                    when cur.warned_at is not null and cur.status = 'active' then 'warned' else 'active' end;
  id_now := exists (select 1 from public.id_checks k where k.user_id = p_user and k.status = 'pending');

  if p_status <> cur_state then
    if p_status = 'warned' and cur_state = 'active' then light := array_append(light, 'warned');
    elsif p_status = 'active' and cur_state = 'warned' then light := array_append(light, 'warning cleared');
    elsif p_status = 'restricted' then heavy := array_append(heavy, 'restricted');
    elsif p_status = 'suspended' then heavy := array_append(heavy, 'suspended');
    else heavy := heavy || case when p_status = 'warned' then 'restrictions lifted, warned' else 'restrictions lifted' end;
    end if;
  end if;
  if p_block_payouts <> coalesce(cur.payouts_blocked, false) then
    heavy := heavy || case when p_block_payouts then 'payouts blocked' else 'payouts unblocked' end;
  end if;
  if p_hide_listings <> coalesce(cur.listings_hidden, false) then
    heavy := heavy || case when p_hide_listings then 'listings hidden' else 'listings visible' end;
  end if;
  if p_id_check and not id_now then light := array_append(light, 'ID check requested');
  elsif not p_id_check and id_now then light := array_append(light, 'ID check removed');
  end if;
  if cardinality(light) + cardinality(heavy) = 0 then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'nothing changed', 'no_change');
  end if;
  if not direct and cardinality(heavy) > 0 and exists (
       select 1 from public.approval_requests q where q.kind = 'account_action' and q.entity_id = p_user::text and q.status = 'pending') then
    return public.mp_refuse(actor, 'account_action', 'Trust & safety', 'account', p_user::text, 'request already waiting', 'already_pending');
  end if;

  st_now := cur_state;
  pay_now := coalesce(cur.payouts_blocked, false);
  lst_now := coalesce(cur.listings_hidden, false);
  if p_status <> cur_state and (direct or p_status in ('active', 'warned') and cur_state in ('active', 'warned')) then
    st_now := p_status; do_set := true;
  end if;
  if direct and (p_block_payouts <> pay_now or p_hide_listings <> lst_now) then
    pay_now := p_block_payouts; lst_now := p_hide_listings; do_set := true;
  end if;
  if do_set then
    perform public.trust_set_account(actor, p_user, st_now, null, pay_now, lst_now, reason_);
  end if;
  if p_id_check and not id_now then
    insert into public.id_checks (user_id, issue, status) values (p_user, 'Asked to verify again by support', 'pending');
  elsif not p_id_check and id_now then
    update public.id_checks set status = 'cancelled', decided_by = actor, decided_at = now(), decision_reason = reason_
     where user_id = p_user and status = 'pending';
  end if;

  applied := light || case when direct then heavy else '{}'::text[] end;
  if cardinality(applied) > 0 then
    perform public.support_event(s.id, actor, who || ': ' || array_to_string(applied, ', ') || ' by ' || public.dashboard_person_name(actor) || '. Reason: ' || reason_);
    if p_notify then
      party := case when p_user = s.user_id then 'customer'
                    else (select case when b.renter_id = p_user then 'renter' when b.owner_id = p_user then 'owner' end from public.bookings b where b.id = s.booking_id) end;
      if party is not null then
        perform public.support_notify(s, party, 'Account update',
          'We’ve made changes to your account: ' || array_to_string(applied, ', ') || '. If you think this is a mistake, reply to this message.');
      end if;
    end if;
    perform public.write_admin_audit(actor, 'account_action_applied', 'Trust & safety', 'account', p_user::text,
      jsonb_build_object('status', cur_state, 'payoutsBlocked', coalesce(cur.payouts_blocked, false), 'listingsHidden', coalesce(cur.listings_hidden, false)),
      jsonb_build_object('changes', applied, 'caseId', s.id), reason_);
  end if;
  if not direct and cardinality(heavy) > 0 then
    insert into public.approval_requests (kind, entity_type, entity_id, requested_by, reason, payload)
    values ('account_action', 'account', p_user::text, actor, reason_, jsonb_build_object(
      'want', jsonb_build_object('status', p_status, 'payoutsBlocked', p_block_payouts, 'listingsHidden', p_hide_listings),
      'changes', to_jsonb(heavy), 'notify', p_notify, 'caseId', s.id))
    returning id into request_id;
    perform public.support_event(s.id, actor, public.dashboard_person_name(actor) || ' asked for approval for ' || who || ': ' || array_to_string(heavy, ', ') || '. Reason: ' || reason_);
    perform public.staff_alert(m.user_id, 'Approve account action for ' || who || ': ' || array_to_string(heavy, ', '), s.id)
      from public.staff_members m
     where m.status = 'active' and m.user_id <> actor and (m.role = 'admin' or m.role = 'agent' and m.team = 'trust');
    perform public.write_admin_audit(actor, 'account_action_requested', 'Trust & safety', 'approval_request', request_id::text,
      null, jsonb_build_object('user', p_user, 'changes', heavy, 'caseId', s.id), reason_);
  end if;
  return jsonb_build_object('ok', true, 'applied', to_jsonb(applied), 'pending', to_jsonb(case when direct then '{}'::text[] else heavy end),
    'requestId', request_id);
end $$;

-- The case screen's People card also shows warnings, blocks, ID checks and any request waiting.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_case_detail(uuid)'::regprocedure), E'\r\n', E'\n');
  anchor text := '''status'', coalesce((select r.status::text from public.account_restrictions r where r.user_id = u.id), ''active'')) as j';
begin
  if position(anchor in src) = 0 then raise exception 'staff_case_detail: people status anchor not found'; end if;
  execute replace(src, anchor,
    '''status'', coalesce((select r.status::text from public.account_restrictions r where r.user_id = u.id), ''active''), '
    || '''warned'', coalesce((select r.status = ''active'' and r.warned_at is not null from public.account_restrictions r where r.user_id = u.id), false), '
    || '''payoutsBlocked'', coalesce((select r.payouts_blocked from public.account_restrictions r where r.user_id = u.id), false), '
    || '''listingsHidden'', coalesce((select r.listings_hidden from public.account_restrictions r where r.user_id = u.id), false), '
    || '''idCheck'', exists (select 1 from public.id_checks k where k.user_id = u.id and k.status = ''pending''), '
    || '''idVerified'', exists (select 1 from public.id_checks k where k.user_id = u.id and k.status = ''approved''), '
    || '''pending'', (select jsonb_build_object(''changes'', q.payload -> ''changes'', ''by'', public.dashboard_person_name(q.requested_by), ''byId'', q.requested_by) '
    || 'from public.approval_requests q where q.kind = ''account_action'' and q.entity_id = u.id::text and q.status = ''pending'' order by q.created_at desc limit 1)) as j');
end $$;

revoke all on function public.staff_trust_flags(), public.staff_trust_flag_decide(uuid, text, integer, text),
  public.staff_trust_id_checks(), public.staff_trust_id_decide(uuid, text, text), public.staff_trust_reports(),
  public.staff_trust_report_decide(text, uuid, text, text), public.staff_trust_restrictions(),
  public.staff_trust_restriction_lift(uuid, text), public.staff_trust_appeal_decide(uuid, text, text),
  public.staff_account_action(uuid, uuid, text, boolean, boolean, boolean, text, boolean) from public, anon;
grant execute on function public.staff_trust_flags(), public.staff_trust_flag_decide(uuid, text, integer, text),
  public.staff_trust_id_checks(), public.staff_trust_id_decide(uuid, text, text), public.staff_trust_reports(),
  public.staff_trust_report_decide(text, uuid, text, text), public.staff_trust_restrictions(),
  public.staff_trust_restriction_lift(uuid, text), public.staff_trust_appeal_decide(uuid, text, text),
  public.staff_account_action(uuid, uuid, text, boolean, boolean, boolean, text, boolean) to authenticated;

-- ============================================================================================
-- Supervisor app, part 1 (S1–S5, S10–S13): overview, triage, approvals and appeals, team.
-- Supervisors (stored 'admin') approve up to their own refund limit; Admins approve everything;
-- nobody decides their own request; an appeal is decided by someone other than whoever made the
-- original decision.
-- ============================================================================================

-- Supervisors also decide an agent's dispute decision (dispute_payout) up to their limit. Account
-- requests have their own decide function, so the money path refuses them.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_decide_approval(uuid,boolean,text)'::regprocedure), E'\r\n', E'\n');
  fixed text;
begin
  fixed := replace(src, E'       r.kind = ''refund''\n       and exists', E'       r.kind in (''refund'', ''dispute_payout'')\n       and exists');
  if fixed = src then raise exception 'staff_decide_approval: supervisor anchor missing'; end if;
  src := fixed;
  fixed := replace(src, 'if r.status <> ''pending'' or r.requested_by = (authz ->> ''staff'')::uuid then',
    'if r.kind = ''account_action'' then
    return public.mp_refuse((authz ->> ''staff'')::uuid, ''approval_decided'', ''Approvals'', ''approval_request'', p_request::text,
      ''account requests have their own decision'', ''use_account_action'');
  end if;
  if r.status <> ''pending'' or r.requested_by = (authz ->> ''staff'')::uuid then');
  if fixed = src then raise exception 'staff_decide_approval: pending anchor missing'; end if;
  execute fixed;
end $$;

-- A decision above an agent's limit waits as a dispute_payout request. Approving it resolves the
-- dispute (the agent stays the original decider); declining returns it to the agent for a new decision.
create function public.approval_dispute_apply() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  d public.disputes;
  c public.support_requests;
  by_ text := coalesce(public.dashboard_person_name(new.decided_by), 'A supervisor');
begin
  if new.kind <> 'dispute_payout' or old.status <> 'pending' or new.status not in ('approved', 'denied') then return new; end if;
  select * into d from public.disputes where id::text = new.entity_id for update;
  if d.id is null then return new; end if;
  select * into c from public.support_requests where dispute_id = d.id;
  if new.status = 'approved' then
    update public.disputes set stage = 'resolved', decided_by = new.requested_by, decided_at = now(), respond_by = null, updated_at = now()
     where id = d.id and stage <> 'resolved';
    if c.id is not null then
      perform public.support_event(c.id, new.decided_by, 'Decision approved by ' || by_ || ' and applied. Either side can appeal.');
      perform public.support_notify(c, 'renter', 'Decision', coalesce(d.decision_reason, 'A decision was made on your case.'));
      perform public.support_notify(c, 'owner', 'Decision', coalesce(d.decision_reason, 'A decision was made on your case.'));
    end if;
  else
    update public.disputes set decision = null, decision_cents = null, decision_reason = null, stage = 'under_review', updated_at = now()
     where id = d.id;
    if c.id is not null then
      update public.support_requests set decision = null, resolution = null, stage = 'under_review' where id = c.id;
      perform public.support_event(c.id, new.decided_by, 'Decision returned by ' || by_ || ': ' || coalesce(new.decision_reason, 'no reason given'));
      perform public.staff_alert(new.requested_by, 'Your decision on ' || coalesce(c.public_code, 'a case') || ' was returned: '
        || coalesce(new.decision_reason, ''), c.id);
    end if;
  end if;
  return new;
end $$;
create trigger approval_dispute_apply after update of status on public.approval_requests
  for each row execute function public.approval_dispute_apply();

-- Skills are keyed by queue (0 none, 1 basic, 2 skilled, 3 expert). Agents start with the queues they work.
update public.staff_members m
   set skills = (select jsonb_object_agg(q, 2) from unnest(m.queues) q)
 where m.role = 'agent' and m.skills = '{}'::jsonb and cardinality(m.queues) > 0;

-- S5: everything waiting for a supervisor or Admin. Each request says whether you can decide it and, if
-- not, why (your own request, above your limit, or Admin only). Appeals list who made the original decision.
create or replace function public.staff_my_approvals()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'approvals_viewed', 'Approvals');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  lim integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if role_ = 'agent' then return public.staff_refuse_agent(actor, 'approvals_viewed', 'Approvals'); end if;
  select m.refund_limit_cents into lim from public.staff_members m where m.user_id = actor;
  perform public.write_admin_audit(actor, 'approvals_viewed', 'Approvals');
  return jsonb_build_object('ok', true, 'role', role_, 'me', actor, 'limitCents', lim,
    'items', coalesce((select jsonb_agg(x.j order by x.at) from (
      select (q.r).created_at as at, jsonb_build_object(
        'id', (q.r).id, 'kind', (q.r).kind, 'entityType', (q.r).entity_type, 'entityId', (q.r).entity_id,
        'requestedCents', (q.r).requested_cents, 'reason', (q.r).reason,
        'requestedBy', public.dashboard_person_name((q.r).requested_by), 'requestedById', (q.r).requested_by,
        'requesterRole', public.staff_role_label(q.req_role), 'createdAt', (q.r).created_at,
        'bookingCode', (q.b).public_code, 'caseId', (q.c).id, 'caseCode', (q.c).public_code,
        'customer', case when (q.r).kind = 'account_action' then public.dashboard_person_name(nullif((q.r).entity_id, '')::uuid)
                         else public.dashboard_person_name((q.b).renter_id) end,
        'changes', (q.r).payload -> 'changes',
        'canDecide', q.why is null, 'why', q.why) as j
      from (
        select r, c, b, rm.role as req_role,
          case when r.requested_by = actor then 'own'
               when role_ = 'super_admin' then null
               when r.kind = 'config_change' then 'admin_only'
               when r.kind = 'account_action' then null
               when r.kind = 'dispute_payout' and rm.role is distinct from 'agent' then 'admin_only'
               when coalesce(r.requested_cents, 0) > coalesce(lim, 0) then 'over_limit'
               else null end as why
          from public.approval_requests r
          left join public.staff_members rm on rm.user_id = r.requested_by
          left join public.bookings b on b.id = case r.kind
            when 'refund' then case when r.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then r.entity_id::uuid end
            when 'dispute_payout' then (select d.booking_id from public.disputes d where d.id::text = r.entity_id) end
          left join lateral (select s.* from public.support_requests s
                              where s.merged_into is null and case r.kind
                                when 'dispute_payout' then s.dispute_id::text = r.entity_id
                                when 'account_action' then s.id::text = r.payload ->> 'caseId'
                                else s.booking_id = b.id end
                              order by s.created_at desc limit 1) c on true
         where r.status = 'pending') q) x), '[]'::jsonb),
    'appeals', coalesce((select jsonb_agg(y.j order by y.at) from (
      select ap.created_at as at, jsonb_build_object(
        'kind', 'account', 'id', ap.id, 'who', public.dashboard_person_name(ap.user_id), 'message', ap.message, 'at', ap.created_at,
        'what', initcap(cur.status::text) || coalesce(': ' || cur.reason, ''),
        'originalById', cur.set_by, 'originalBy', case when cur.set_by is null then null else public.dashboard_person_name(cur.set_by) end,
        'canDecide', cur.set_by is distinct from actor or cur.set_by is null,
        'why', case when cur.set_by = actor then 'own_decision' end) as j
        from public.account_appeals ap
        join public.account_restrictions cur on cur.user_id = ap.user_id and cur.status in ('restricted', 'suspended')
       where ap.status = 'open'
      union all
      select coalesce((s.appeal ->> 'at')::timestamptz, s.created_at), jsonb_build_object(
        'kind', 'case', 'id', s.id, 'caseId', s.id, 'caseCode', s.public_code, 'subject', s.topic,
        'who', coalesce(s.appeal ->> 'byName', public.dashboard_person_name(nullif(s.appeal ->> 'by', '')::uuid)),
        'message', s.appeal ->> 'reason', 'at', coalesce(s.appeal ->> 'at', s.created_at::text),
        'what', initcap(replace(coalesce(s.decision ->> 'outcome', 'decision'), '_', ' '))
                || coalesce(' $' || to_char((s.decision ->> 'amountCents')::numeric / 100, 'FM999990.00'), ''),
        'originalById', s.decision ->> 'by',
        'originalBy', case when s.decision ->> 'by' is null then null else public.dashboard_person_name((s.decision ->> 'by')::uuid) end,
        'canDecide', (s.decision ->> 'by')::uuid is distinct from actor or s.decision ->> 'by' is null,
        'why', case when (s.decision ->> 'by')::uuid = actor then 'own_decision' end)
        from public.support_requests s
       where s.stage = 'appeal_review' and s.appeal is not null and s.merged_into is null) y), '[]'::jsonb));
end $$;

-- S5: approve or decline a customer-account request an agent sent from the case screen (restrict,
-- suspend, block payouts, hide listings, or lift any of those).
create function public.staff_account_action_decide(p_request uuid, p_approve boolean, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'account_action_decided', 'Approvals');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  r public.approval_requests;
  cur public.account_restrictions;
  want jsonb;
  state_ text;
  user_ uuid;
  reason_ text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), case when p_approve then 'Approved' end);
  changes text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if role_ = 'agent' then return public.staff_refuse_agent(actor, 'account_action_decided', 'Approvals'); end if;
  if p_approve is null then
    return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'invalid request', 'invalid_request');
  end if;
  select * into r from public.approval_requests where id = p_request and kind = 'account_action' for update;
  if r.id is null then
    return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'not found', 'not_found');
  end if;
  if r.requested_by = actor then
    return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'your own request', 'own_request');
  end if;
  if r.status <> 'pending' then
    return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'not pending', 'invalid_state');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'reason required', 'reason_required');
  end if;
  user_ := r.entity_id::uuid;
  changes := array_to_string(array(select jsonb_array_elements_text(coalesce(r.payload -> 'changes', '[]'::jsonb))), ', ');
  if p_approve then
    want := coalesce(r.payload -> 'want', '{}'::jsonb);
    state_ := want ->> 'status';
    select * into cur from public.account_restrictions where user_id = user_ for update;
    if state_ not in ('active', 'warned', 'restricted', 'suspended') or cur.status in ('banned', 'deactivated')
       or exists (select 1 from public.staff_members m where m.user_id = user_) then
      return public.mp_refuse(actor, 'account_action_decided', 'Approvals', 'approval_request', p_request::text, 'account can’t be changed', 'invalid_state');
    end if;
    perform public.trust_set_account(actor, user_, state_, case when state_ = 'restricted' then cur.expires_at end,
      coalesce((want ->> 'payoutsBlocked')::boolean, false), coalesce((want ->> 'listingsHidden')::boolean, false), r.reason);
    if coalesce((r.payload ->> 'notify')::boolean, false) then
      perform public.trust_notify(user_,
        case when state_ = 'active' then 'Your account is back to normal' else 'Your account was updated' end,
        case when state_ = 'active' then 'The restriction on your account has been lifted. You can book and list again.'
             else 'We’ve made changes to your account: ' || changes || '. If you think this is a mistake, contact us from the Help page.' end);
    end if;
  end if;
  update public.approval_requests set status = case when p_approve then 'approved' else 'denied' end,
    decided_by = actor, decided_at = now(), decision_reason = reason_ where id = r.id;
  if nullif(r.payload ->> 'caseId', '') is not null then
    perform public.support_event((r.payload ->> 'caseId')::uuid, actor,
      public.dashboard_person_name(actor) || case when p_approve then ' approved ' else ' declined ' end
      || 'the account request (' || changes || '). ' || reason_);
  end if;
  perform public.staff_alert(r.requested_by, 'Your account request for ' || coalesce(public.dashboard_person_name(user_), 'an account')
    || case when p_approve then ' was approved' else ' was declined: ' || reason_ end, nullif(r.payload ->> 'caseId', '')::uuid);
  perform public.write_admin_audit(actor, 'account_action_decided', 'Approvals', 'approval_request', r.id::text,
    jsonb_build_object('status', 'pending'), jsonb_build_object('status', case when p_approve then 'approved' else 'denied' end,
      'user', user_, 'changes', r.payload -> 'changes'), reason_);
  return jsonb_build_object('ok', true, 'status', case when p_approve then 'approved' else 'denied' end);
end $$;

-- S5: decide an appeal. Keep the original decision, or change it. An account appeal that changes lifts the
-- limit; a case appeal that changes goes back under review with the supervisor to record the new decision.
-- Never the person who made the original decision.
create function public.staff_appeal_decide(p_kind text, p_id uuid, p_decision text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'appeal_decided', 'Approvals');
  actor uuid := (authz ->> 'staff')::uuid;
  role_ text := authz ->> 'role';
  reason_ text := btrim(coalesce(p_reason, ''));
  ap public.account_appeals;
  cur public.account_restrictions;
  s public.support_requests;
  original uuid;
  note text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if role_ = 'agent' then return public.staff_refuse_agent(actor, 'appeal_decided', 'Approvals'); end if;
  if p_kind not in ('account', 'case') or p_decision not in ('keep', 'change') then
    return public.mp_refuse(actor, 'appeal_decided', 'Approvals', p_kind, p_id::text, 'invalid request', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'appeal_decided', 'Approvals', p_kind, p_id::text, 'reason required', 'reason_required');
  end if;
  if p_kind = 'account' then
    select * into ap from public.account_appeals where id = p_id and status = 'open' for update;
    select * into cur from public.account_restrictions where user_id = ap.user_id for update;
    if ap.id is null or cur.user_id is null or cur.status not in ('restricted', 'suspended') then
      return public.mp_refuse(actor, 'appeal_decided', 'Approvals', 'account_appeal', p_id::text, 'no open appeal', 'not_found');
    end if;
    if cur.set_by = actor then
      return public.mp_refuse(actor, 'appeal_decided', 'Approvals', 'account_appeal', p_id::text, 'made the original decision', 'own_decision');
    end if;
    if p_decision = 'change' then
      perform public.trust_set_account(actor, ap.user_id, 'active', null, cur.payouts_blocked, cur.listings_hidden, reason_);
    end if;
    update public.account_appeals set status = case p_decision when 'change' then 'lifted' else 'kept' end,
      decided_by = actor, decided_at = now(), decision_reason = reason_ where id = ap.id;
    perform public.trust_notify(ap.user_id, 'Your appeal was decided',
      case when p_decision = 'keep' then 'We reviewed your appeal and the ' || cur.status::text || ' stays in place. Appeals are final; you can’t appeal again for '
             || (select c.trust_appeal_lockout_months from public.platform_config c limit 1) || ' months.'
           else 'We reviewed your appeal and lifted the limit on your account. You can book and list again.' end);
    perform public.write_admin_audit(actor, 'appeal_decided', 'Approvals', 'account_appeal', ap.id::text,
      jsonb_build_object('status', cur.status::text), jsonb_build_object('decision', p_decision), reason_);
    return jsonb_build_object('ok', true, 'decision', p_decision);
  end if;

  select * into s from public.support_requests where id = p_id and stage = 'appeal_review' and appeal is not null for update;
  if s.id is null then
    return public.mp_refuse(actor, 'appeal_decided', 'Approvals', 'ticket', p_id::text, 'no open appeal', 'not_found');
  end if;
  original := nullif(s.decision ->> 'by', '')::uuid;
  if original = actor then
    return public.mp_refuse(actor, 'appeal_decided', 'Approvals', 'ticket', s.id::text, 'made the original decision', 'own_decision');
  end if;
  note := case when p_decision = 'keep' then 'We reviewed your appeal and the original decision stands. ' || reason_
              else 'We reviewed your appeal and are making a new decision. ' || reason_ end;
  update public.support_requests set
    appeal = appeal || jsonb_build_object('outcome', case p_decision when 'keep' then 'kept' else 'new_decision' end,
      'decidedBy', actor, 'decidedAt', now(), 'reason', reason_, 'reasonText', appeal ->> 'reason'),
    stage = case p_decision when 'keep' then 'closed' else 'under_review' end,
    appeal_until = case p_decision when 'keep' then least(appeal_until, now()) else appeal_until end,
    assignee = case p_decision when 'keep' then assignee else actor end
   where id = s.id;
  perform public.support_event(s.id, actor, 'Appeal ' || case p_decision when 'keep' then 'turned down; the original decision stands' else 'accepted; a new decision will be recorded' end
    || ' by ' || public.dashboard_person_name(actor) || '. ' || reason_);
  if s.booking_id is not null then
    perform public.support_notify(s, 'renter', 'Appeal decision', note);
    perform public.support_notify(s, 'owner', 'Appeal decision', note);
  else
    perform public.support_notify(s, 'customer', 'Appeal decision', note);
  end if;
  perform public.write_admin_audit(actor, 'appeal_decided', 'Approvals', 'ticket', s.id::text,
    jsonb_build_object('stage', 'appeal_review'), jsonb_build_object('decision', p_decision), reason_);
  return jsonb_build_object('ok', true, 'decision', p_decision);
end $$;

-- A restriction's appeal is decided by someone other than whoever set the restriction.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_trust_appeal_decide(uuid,text,text)'::regprocedure), E'\r\n', E'\n');
  anchor text := E'  select * into cfg from public.platform_config limit 1;\n  if p_decision = ''lift'' and cur.status = ''suspended'' then';
begin
  if position(anchor in src) = 0 then raise exception 'staff_trust_appeal_decide: anchor missing'; end if;
  execute replace(src, anchor, E'  if cur.set_by = actor then\n'
    || E'    return public.mp_refuse(actor, ''trust_appeal_decided'', ''Trust & safety'', ''account'', p_user::text, ''made the original decision'', ''own_decision'');\n'
    || E'  end if;\n' || anchor);
end $$;

-- S1: the overview also shows the latest things staff did on cases.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_support_overview()'::regprocedure), E'\r\n', E'\n');
  anchor text := '''team'', (select coalesce(jsonb_agg(jsonb_build_object(''userId'', m.user_id,';
begin
  if position(anchor in src) = 0 then raise exception 'staff_support_overview: team anchor missing'; end if;
  execute replace(src, anchor,
    '''recent'', (select coalesce(jsonb_agg(jsonb_build_object(''at'', x.created_at, ''who'', public.dashboard_person_name(x.author),
        ''text'', left(x.body, 200), ''caseId'', x.ticket_id, ''caseCode'', x.public_code) order by x.created_at desc), ''[]''::jsonb)
      from (select g.created_at, g.author, g.body, g.ticket_id, s.public_code from public.support_messages g
              join public.support_requests s on s.id = g.ticket_id where g.system and g.author is not null
             order by g.created_at desc limit 8) x),
    ' || anchor);
end $$;

-- S2, S4: moving a case can tell the customer the team and the reply-by time. Triage always does.
do $$
declare
  src text := replace(pg_get_functiondef('public.staff_case_action(uuid,text,jsonb,text)'::regprocedure), E'\r\n', E'\n');
  anchor text := '      || coalesce('': '' || nullif(btrim(p_reason), ''''), ''''), true);';
begin
  if position(anchor in src) = 0 then raise exception 'staff_case_action: move anchor missing'; end if;
  execute replace(src, anchor, anchor || E'\n'
    || E'    if coalesce((payload ->> ''notify'')::boolean, p_action = ''triage'') then\n'
    || E'      perform public.support_notify(s, ''customer'', ''Request update'', ''Your request is now with '' || (select q.name from public.support_queues q where q.id = queue_) || ''.''\n'
    || E'        || case when s.first_reply_at is null and r.respond_by is not null\n'
    || E'                then '' We’ll reply by '' || to_char(r.respond_by at time zone ''America/Chicago'', ''Mon FMDD, FMHH12:MI AM'') || '' CT.'' else '''' end);\n'
    || E'    end if;');
end $$;

-- S2: the triage queue with what a supervisor needs to route each case: the first message, a suggested
-- queue (category route, then routing rules), the queues, and who is next available in each team.
create function public.staff_triage_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'triage_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'triage_viewed', 'Support'); end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'triage_viewed', 'Support');
  return jsonb_build_object('ok', true, 'mode', cfg.support_triage_mode,
    'items', coalesce((select jsonb_agg(jsonb_build_object('case', public.staff_case_json(x.s, actor), 'message', left((x.s).message, 600),
        'suggested', coalesce(
          (select r.queue from public.support_category_routes r where r.category = (x.s).category),
          (select u.queue from public.support_routing_rules u
            where u.enabled and (u.kind is null or u.kind = (x.s).kind)
              and (u.pattern is null or lower(coalesce((x.s).topic, '') || ' ' || coalesce((x.s).message, '')) ~* u.pattern)
            order by u.position, u.id limit 1), 'general')) order by (x.s).created_at)
      from (select s from public.support_requests s where s.queue = 'triage' and s.status in ('open', 'waiting')
              and s.merged_into is null order by s.created_at limit 100) x), '[]'::jsonb),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team, 'stream', q.stream,
        'supervisorOnly', q.supervisor_only, 'firstReplyHours', q.first_reply_hours,
        'next', (select m.user_id from public.staff_members m
                  where m.status = 'active' and m.available and m.role = 'agent' and m.team = q.team and q.id = any (m.queues)
                    and (select count(*) from public.support_requests z where z.assignee = m.user_id and z.status in ('open', 'waiting')) < m.capacity
                  order by (select count(*) from public.support_requests z where z.assignee = m.user_id and z.status in ('open', 'waiting')), m.user_id
                  limit 1)) order by q.position), '[]'::jsonb)
      from public.support_queues q where q.id <> 'triage'),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'team', m.team, 'queues', to_jsonb(m.queues), 'available', m.available, 'capacity', m.capacity,
        'load', (select count(*) from public.support_requests z where z.assignee = m.user_id and z.status in ('open', 'waiting')))
        order by m.team, public.dashboard_person_name(m.user_id)), '[]'::jsonb)
      from public.staff_members m where m.status = 'active' and m.role = 'agent'));
end $$;

-- S10–S13: everyone on the team with their load, queues, skills and manager, and queue coverage.
create function public.staff_team_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'team_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'team_viewed', 'Staff'); end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'team_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'me', actor, 'role', authz ->> 'role',
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'userId', m.user_id, 'name', public.dashboard_person_name(m.user_id), 'role', m.role,
        'roleLabel', public.staff_role_label(m.role), 'title', coalesce(m.title, public.staff_role_label(m.role)),
        'team', m.team, 'managerId', m.manager_id,
        'managerName', case when m.manager_id is null then null else public.dashboard_person_name(m.manager_id) end,
        'directReport', coalesce(m.manager_id = actor, false), 'queues', to_jsonb(m.queues), 'skills', m.skills, 'shift', m.shift,
        'capacity', m.capacity, 'available', m.available, 'onCall', m.user_id = cfg.support_on_call,
        'refundLimitCents', m.refund_limit_cents,
        'load', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status in ('open', 'waiting')),
        'overdue', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status = 'open'
                     and (s.respond_by < now() and s.first_reply_at is null or s.resolve_by < now())),
        'cases', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'publicCode', c.public_code, 'subject', c.topic,
            'priority', c.priority, 'stage', c.stage) order by c.respond_by nulls last), '[]'::jsonb)
          from (select * from public.support_requests s where s.assignee = m.user_id and s.status in ('open', 'waiting')
                  and s.merged_into is null order by s.respond_by nulls last limit 15) c))
        order by public.staff_role_rank(m.role) desc, m.team, public.dashboard_person_name(m.user_id)), '[]'::jsonb)
      from public.staff_members m where m.status = 'active'),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team,
        'skilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent'
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) > 0),
        'availableSkilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent' and m.available
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) > 0))
        order by q.position), '[]'::jsonb)
      from public.support_queues q where not q.supervisor_only));
end $$;

-- S11: capacity, shift, queues and skills for a supervisor's direct reports (an Admin can edit anyone).
create function public.staff_team_member_save(
  p_user uuid, p_capacity integer, p_shift text, p_queues text[], p_skills jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'team_member_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  m public.staff_members;
  reason_ text := btrim(coalesce(p_reason, ''));
  shift_ text := nullif(btrim(coalesce(p_shift, '')), '');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'team_member_changed', 'Staff'); end if;
  select * into m from public.staff_members where user_id = p_user and status = 'active';
  if m.user_id is null or m.role = 'super_admin' then
    return public.mp_refuse(actor, 'team_member_changed', 'Staff', 'staff_member', p_user::text, 'not found', 'not_found');
  end if;
  if authz ->> 'role' = 'admin' and m.manager_id is distinct from actor then
    return public.mp_refuse(actor, 'team_member_changed', 'Staff', 'staff_member', p_user::text, 'not a direct report', 'forbidden');
  end if;
  if p_capacity is null or p_capacity not between 1 and 100 or char_length(coalesce(shift_, '')) > 80
     or p_queues is null or cardinality(p_queues) > 12
     or exists (select 1 from unnest(p_queues) x where not exists (select 1 from public.support_queues q where q.id = x))
     or p_skills is null or jsonb_typeof(p_skills) <> 'object'
     or exists (select 1 from jsonb_each(p_skills) e where jsonb_typeof(e.value) <> 'number'
                 or (e.value #>> '{}')::numeric not between 0 and 3
                 or not exists (select 1 from public.support_queues q where q.id = e.key)) then
    return public.mp_refuse(actor, 'team_member_changed', 'Staff', 'staff_member', p_user::text, 'invalid request', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'team_member_changed', 'Staff', 'staff_member', p_user::text, 'reason required', 'reason_required');
  end if;
  update public.staff_members set capacity = p_capacity, shift = shift_, queues = p_queues,
    skills = (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(p_skills) e where (e.value #>> '{}')::numeric > 0)
   where user_id = p_user;
  perform public.staff_alert(p_user, public.dashboard_person_name(actor) || ' updated your capacity, shift, queues or skills.', null);
  perform public.write_admin_audit(actor, 'team_member_changed', 'Staff', 'staff_member', p_user::text,
    jsonb_build_object('capacity', m.capacity, 'shift', m.shift, 'queues', m.queues, 'skills', m.skills),
    jsonb_build_object('capacity', p_capacity, 'shift', shift_, 'queues', p_queues, 'skills', p_skills), reason_);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.staff_my_approvals(), public.staff_account_action_decide(uuid, boolean, text),
  public.staff_appeal_decide(text, uuid, text, text), public.staff_triage_list(), public.staff_team_overview(),
  public.staff_team_member_save(uuid, integer, text, text[], jsonb, text) from public, anon;
grant execute on function public.staff_my_approvals(), public.staff_account_action_decide(uuid, boolean, text),
  public.staff_appeal_decide(text, uuid, text, text), public.staff_triage_list(), public.staff_team_overview(),
  public.staff_team_member_save(uuid, integer, text, text[], jsonb, text) to authenticated;
revoke all on function public.approval_dispute_apply() from public, anon, authenticated;

-- ============================================================================================
-- Supervisor app polish: appeals in the approvals count, requester limits, set away with a
-- hand-off, and inviting a support agent.
-- ============================================================================================

-- Appeals waiting for a decision (account appeals and case appeals), counted with approvals.
create function public.staff_pending_appeals() returns bigint
language sql stable security definer set search_path = '' as $$
  select (select count(*) from public.account_appeals ap
            join public.account_restrictions cur on cur.user_id = ap.user_id and cur.status in ('restricted', 'suspended')
           where ap.status = 'open')
       + (select count(*) from public.support_requests s
           where s.stage = 'appeal_review' and s.appeal is not null and s.merged_into is null);
$$;
revoke all on function public.staff_pending_appeals() from public, anon, authenticated;

do $$
declare
  src text;
  fixed text;
begin
  -- The sidebar and the overview count approvals and appeals together.
  src := replace(pg_get_functiondef('public.staff_app_frame(text)'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, '''approvals'', (select count(*) from public.approval_requests r where r.status = ''pending'')',
    '''approvals'', (select count(*) from public.approval_requests r where r.status = ''pending'') + public.staff_pending_appeals()');
  if fixed = src then raise exception 'staff_app_frame: approvals anchor missing'; end if;
  execute fixed;

  src := replace(pg_get_functiondef('public.staff_support_overview()'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, '''approvals'', (select count(*) from public.approval_requests where status = ''pending'')',
    '''approvals'', (select count(*) from public.approval_requests where status = ''pending'') + public.staff_pending_appeals()');
  if fixed = src then raise exception 'staff_support_overview: approvals anchor missing'; end if;
  execute fixed;

  -- Approvals show the requester's own limit and the decision asked for; appeals show their reviewer.
  src := replace(pg_get_functiondef('public.staff_my_approvals()'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, '''requesterRole'', public.staff_role_label(q.req_role),',
    '''requesterRole'', public.staff_role_label(q.req_role),
        ''requesterLimitCents'', (select m.refund_limit_cents from public.staff_members m where m.user_id = (q.r).requested_by),
        ''outcome'', (q.c).decision ->> ''outcome'',');
  if fixed = src then raise exception 'staff_my_approvals: requester anchor missing'; end if;
  src := fixed;
  fixed := replace(src, '''originalById'', s.decision ->> ''by'',',
    '''reviewer'', case when s.assignee is null then null else public.dashboard_person_name(s.assignee) end,
        ''originalById'', s.decision ->> ''by'',');
  if fixed = src then raise exception 'staff_my_approvals: reviewer anchor missing'; end if;
  src := fixed;
  fixed := replace(src, '''limitCents'', lim,',
    '''limitCents'', lim, ''appealDays'', (select c.support_appeal_days from public.platform_config c limit 1),');
  if fixed = src then raise exception 'staff_my_approvals: limit anchor missing'; end if;
  execute fixed;

  -- The team list also shows people who were invited but aren't active yet, and each case's queue
  -- (so a hand-off can put a case back in its own queue).
  src := replace(pg_get_functiondef('public.staff_team_overview()'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, '''userId'', m.user_id, ''name'', public.dashboard_person_name(m.user_id), ''role'', m.role,',
    '''userId'', m.user_id, ''name'', public.dashboard_person_name(m.user_id), ''role'', m.role, ''status'', m.status,');
  if fixed = src then raise exception 'staff_team_overview: status anchor missing'; end if;
  src := fixed;
  fixed := replace(src, 'from public.staff_members m where m.status = ''active''),', 'from public.staff_members m where m.status in (''active'', ''invited'')),');
  if fixed = src then raise exception 'staff_team_overview: people anchor missing'; end if;
  src := fixed;
  fixed := replace(src, '''priority'', c.priority, ''stage'', c.stage)', '''priority'', c.priority, ''stage'', c.stage, ''queue'', c.queue)');
  if fixed = src then raise exception 'staff_team_overview: case anchor missing'; end if;
  src := fixed;
  -- Every open case, not just the first 15, so a hand-off covers all of them.
  fixed := replace(src, 'limit 15) c', 'limit 100) c');
  if fixed = src then raise exception 'staff_team_overview: case limit anchor missing'; end if;
  src := fixed;
  -- A queue is covered by people who can handle it on their own (skill 2 or 3), not learners.
  fixed := replace(src, 'end, 0) > 0)', 'end, 0) >= 2)');
  if fixed = src then raise exception 'staff_team_overview: skill anchor missing'; end if;
  src := fixed;
  fixed := replace(src, '''people'', (select coalesce(',
    '''unassigned'', (select coalesce(jsonb_agg(jsonb_build_object(''id'', z.id, ''name'', z.name, ''team'', z.team,
        ''count'', (select count(*) from public.support_requests s where s.queue = z.id and s.assignee is null
                     and s.status in (''open'', ''waiting'') and s.merged_into is null)) order by z.position), ''[]''::jsonb)
      from public.support_queues z),
    ''people'', (select coalesce(');
  if fixed = src then raise exception 'staff_team_overview: people anchor missing'; end if;
  execute fixed;
end $$;

-- S10: set a teammate away (or back). The page hands their open cases over first, with staff_cases_bulk.
create function public.staff_set_member_available(p_user uuid, p_available boolean, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'member_availability_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  m public.staff_members;
  note_ text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'member_availability_changed', 'Staff'); end if;
  select * into m from public.staff_members where user_id = p_user and status = 'active';
  if m.user_id is null or p_available is null or char_length(coalesce(note_, '')) > 300 then
    return public.mp_refuse(actor, 'member_availability_changed', 'Staff', 'staff_member', p_user::text, 'invalid request', 'invalid_request');
  end if;
  if m.role = 'super_admin' and authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'member_availability_changed', 'Staff', 'staff_member', p_user::text, 'admin only', 'forbidden');
  end if;
  update public.staff_members set available = p_available where user_id = p_user;
  if p_user <> actor then
    perform public.staff_alert(p_user, public.dashboard_person_name(actor) || case when p_available then ' set you to available.' else ' set you to away.' end, null);
  end if;
  perform public.write_admin_audit(actor, 'member_availability_changed', 'Staff', 'staff_member', p_user::text,
    jsonb_build_object('available', m.available), jsonb_build_object('available', p_available), note_);
  return jsonb_build_object('ok', true, 'available', p_available);
end $$;

-- S11: a supervisor invites a support agent onto their own team. The person needs a YBuy account with
-- that email; they show as invited until an Admin turns their staff access on. (The Admin app will
-- invite every role later.)
create function public.staff_invite_member(p_email text, p_name text, p_title text, p_queues text[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  authz jsonb := public.staff_assert(false, 'staff_invited', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  email_ text := lower(btrim(coalesce(p_email, '')));
  name_ text := btrim(coalesce(p_name, ''));
  title_ text := coalesce(nullif(btrim(coalesce(p_title, '')), ''), 'Support agent');
  invitee uuid;
  boss record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'staff_invited', 'Staff'); end if;
  if authz ->> 'role' <> 'admin' then
    return public.mp_refuse(actor, 'staff_invited', 'Staff', 'staff_member', null, 'supervisors invite agents', 'forbidden');
  end if;
  if email_ !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(email_) > 254
     or char_length(name_) not between 1 and 80 or char_length(title_) > 80
     or p_queues is null or cardinality(p_queues) not between 1 and 12
     or exists (select 1 from unnest(p_queues) x where not exists (
          select 1 from public.support_queues q where q.id = x and q.team = 'support' and not q.supervisor_only)) then
    return public.mp_refuse(actor, 'staff_invited', 'Staff', 'staff_member', null, 'invalid request', 'invalid_request');
  end if;
  select u.id into invitee from auth.users u where lower(u.email) = email_ limit 1;
  if invitee is null then
    return public.mp_refuse(actor, 'staff_invited', 'Staff', 'staff_member', null, 'no account with that email', 'user_not_found');
  end if;
  if exists (select 1 from public.staff_members m where m.user_id = invitee) then
    return public.mp_refuse(actor, 'staff_invited', 'Staff', 'staff_member', invitee::text, 'already staff', 'already_staff');
  end if;
  insert into public.staff_members (user_id, role, status, invited_by, title, team, manager_id, queues, invited_at)
  values (invitee, 'agent', 'invited', actor, title_, 'support', actor,
    (select array_agg(d.x order by d.n) from (select u.x, min(u.n) as n from unnest(p_queues) with ordinality u(x, n) group by u.x) d), now());
  for boss in select m.user_id from public.staff_members m where m.role = 'super_admin' and m.status = 'active' loop
    perform public.staff_alert(boss.user_id, public.dashboard_person_name(actor) || ' invited ' || name_ || ' as a Support agent. Turn on their staff access when they are ready.', null);
  end loop;
  perform public.write_admin_audit(actor, 'staff_invited', 'Staff', 'staff_member', invitee::text, null,
    jsonb_build_object('role', 'agent', 'team', 'support', 'title', title_, 'queues', p_queues, 'email', email_, 'name', name_), 'Invited');
  return jsonb_build_object('ok', true, 'userId', invitee);
end $$;

revoke all on function public.staff_set_member_available(uuid, boolean, text),
  public.staff_invite_member(text, text, text, text[]) from public, anon;
grant execute on function public.staff_set_member_available(uuid, boolean, text),
  public.staff_invite_member(text, text, text, text[]) to authenticated;

-- ============================================================================================
-- Supervisor app, part 2: quality reviews and coaching (X12), schedules and time off (X13),
-- announcements (X14), reports (S14), messages sent to customers (S15), the activity log (S16)
-- and requests to admin (X15). Supervisors and Admins use these; agents are refused.
-- ============================================================================================

-- Announcements get a title (the prototype shows title and message separately).
alter table public.staff_announcements
  add column title text check (title is null or char_length(btrim(title)) between 1 and 60);

-- Coaching plans (X12): a goal for an agent, progress and a running list of notes.
create table public.staff_coaching_plans (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.staff_members (user_id),
  goal text not null check (char_length(btrim(goal)) between 1 and 300),
  due_on date,
  progress smallint not null default 0 check (progress between 0 and 100),
  notes jsonb not null default '[]'::jsonb check (jsonb_typeof(notes) = 'array'),
  created_by uuid not null references public.staff_members (user_id),
  created_at timestamptz not null default now()
);
alter table public.staff_coaching_plans enable row level security;
revoke all on public.staff_coaching_plans from anon, authenticated;

-- The weekly shift pattern (X13): one row per person and weekday (0 = Monday); no row means off.
create table public.staff_shifts (
  user_id uuid not null references public.staff_members (user_id) on delete cascade,
  day smallint not null check (day between 0 and 6),
  shift text not null check (shift in ('8–4', '9–5', '10–6', 'On call')),
  primary key (user_id, day)
);
alter table public.staff_shifts enable row level security;
revoke all on public.staff_shifts from anon, authenticated;

create table public.staff_time_off (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.staff_members (user_id) on delete cascade,
  from_date date not null,
  to_date date not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references public.staff_members (user_id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  created_at timestamptz not null default now(),
  check (to_date >= from_date and to_date - from_date < 60)
);
create index staff_time_off_user on public.staff_time_off (user_id, from_date);
alter table public.staff_time_off enable row level security;
revoke all on public.staff_time_off from anon, authenticated;

create table public.staff_admin_requests (
  id uuid primary key default gen_random_uuid(),
  number integer generated always as identity,
  kind text not null check (kind in ('policy', 'setting', 'bug')),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  why text not null check (char_length(btrim(why)) between 1 and 2000),
  from_user uuid not null references public.staff_members (user_id),
  status text not null default 'sent' check (status in ('sent', 'in_progress', 'done', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.staff_admin_requests enable row level security;
revoke all on public.staff_admin_requests from anon, authenticated;

-- My work shows an announcement's title.
do $$
declare
  src text;
  fixed text;
begin
  src := replace(pg_get_functiondef('public.staff_my_work()'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, '''id'', a.id, ''body'', a.body,', '''id'', a.id, ''title'', a.title, ''body'', a.body,');
  if fixed = src then raise exception 'staff_my_work: announcement anchor missing'; end if;
  execute fixed;
end $$;

-- X12: each agent's average, closed cases ready to review, past reviews and coaching plans.
create function public.staff_quality_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'quality_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'quality_viewed', 'Staff'); end if;
  perform public.write_admin_audit(actor, 'quality_viewed', 'Staff');
  return jsonb_build_object('ok', true,
    'agents', coalesce((select jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'reviews', (select count(*) from public.staff_quality_reviews q where q.agent_id = m.user_id),
        'average', (select round(avg((q.accuracy + q.tone + q.policy + q.resolution) / 4.0), 1)
                      from public.staff_quality_reviews q where q.agent_id = m.user_id))
        order by public.dashboard_person_name(m.user_id))
      from public.staff_members m where m.status = 'active' and m.role = 'agent' and m.team = 'support'), '[]'::jsonb),
    'ready', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'publicCode', x.public_code, 'subject', x.topic,
        'agentId', x.assignee, 'agentName', public.dashboard_person_name(x.assignee))
        order by coalesce(x.resolved_at, x.closed_at, x.created_at) desc)
      from (select s.* from public.support_requests s
             where s.status in ('resolved', 'closed') and s.merged_into is null
               and exists (select 1 from public.staff_members m where m.user_id = s.assignee and m.status = 'active'
                            and m.role = 'agent' and m.team = 'support')
               and not exists (select 1 from public.staff_quality_reviews q where q.ticket_id = s.id)
             order by coalesce(s.resolved_at, s.closed_at, s.created_at) desc limit 6) x), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'code', 'QA-' || upper(left(q.id::text, 4)),
        'publicCode', s.public_code, 'agentName', public.dashboard_person_name(q.agent_id),
        'accuracy', q.accuracy, 'tone', q.tone, 'policy', q.policy, 'resolution', q.resolution, 'note', q.note,
        'acknowledged', q.acknowledged_at is not null, 'createdAt', q.created_at) order by q.created_at desc)
      from (select * from public.staff_quality_reviews order by created_at desc limit 50) q
      join public.support_requests s on s.id = q.ticket_id), '[]'::jsonb),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'agentId', p.agent_id,
        'agentName', public.dashboard_person_name(p.agent_id), 'goal', p.goal, 'dueOn', p.due_on, 'progress', p.progress,
        'lastNote', (p.notes -> -1) ->> 'text') order by p.created_at desc)
      from public.staff_coaching_plans p), '[]'::jsonb));
end $$;

-- X12: score a closed case on four points with a coaching note. The agent gets an alert.
create function public.staff_quality_review_save(
  p_ticket uuid, p_accuracy integer, p_tone integer, p_policy integer, p_resolution integer, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'quality_reviewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.support_requests;
  note_ text := btrim(coalesce(p_note, ''));
  review_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'quality_reviewed', 'Staff'); end if;
  select * into s from public.support_requests where id = p_ticket;
  if s.id is null then
    return public.mp_refuse(actor, 'quality_reviewed', 'Staff', 'ticket', p_ticket::text, 'not found', 'not_found');
  end if;
  if s.status not in ('resolved', 'closed') or s.merged_into is not null
     or not exists (select 1 from public.staff_members m where m.user_id = s.assignee and m.status = 'active'
                     and m.role = 'agent' and m.team = 'support')
     or coalesce(p_accuracy, 0) not between 1 and 4 or coalesce(p_tone, 0) not between 1 and 4
     or coalesce(p_policy, 0) not between 1 and 4 or coalesce(p_resolution, 0) not between 1 and 4
     or char_length(note_) not between 1 and 2000 then
    return public.mp_refuse(actor, 'quality_reviewed', 'Staff', 'ticket', p_ticket::text, 'invalid review', 'invalid_request');
  end if;
  if exists (select 1 from public.staff_quality_reviews q where q.ticket_id = s.id) then
    return public.mp_refuse(actor, 'quality_reviewed', 'Staff', 'ticket', p_ticket::text, 'already reviewed', 'invalid_state');
  end if;
  insert into public.staff_quality_reviews (ticket_id, agent_id, reviewer_id, accuracy, tone, policy, resolution, note)
  values (s.id, s.assignee, actor, p_accuracy, p_tone, p_policy, p_resolution, note_)
  returning id into review_id;
  perform public.staff_alert(s.assignee, 'New quality review on ' || coalesce(s.public_code, 'a case'), s.id);
  perform public.write_admin_audit(actor, 'quality_reviewed', 'Staff', 'quality_review', review_id::text, null,
    jsonb_build_object('case', s.public_code, 'agent', s.assignee, 'accuracy', p_accuracy, 'tone', p_tone,
      'policy', p_policy, 'resolution', p_resolution), 'Quality review saved');
  return jsonb_build_object('ok', true, 'id', review_id);
end $$;

-- X12: a coaching plan for a support agent, and notes that move its progress.
create function public.staff_coaching_plan_save(p_agent uuid, p_goal text, p_due date default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'coaching_plan_created', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  goal_ text := btrim(coalesce(p_goal, ''));
  plan_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'coaching_plan_created', 'Staff'); end if;
  if char_length(goal_) not between 1 and 300
     or not exists (select 1 from public.staff_members m where m.user_id = p_agent and m.status = 'active'
                     and m.role = 'agent' and m.team = 'support') then
    return public.mp_refuse(actor, 'coaching_plan_created', 'Staff', 'staff_member', p_agent::text, 'invalid plan', 'invalid_request');
  end if;
  insert into public.staff_coaching_plans (agent_id, goal, due_on, created_by)
  values (p_agent, goal_, p_due, actor) returning id into plan_id;
  perform public.staff_alert(p_agent, 'New coaching plan: ' || goal_, null);
  perform public.write_admin_audit(actor, 'coaching_plan_created', 'Staff', 'coaching_plan', plan_id::text, null,
    jsonb_build_object('agent', p_agent, 'goal', goal_, 'dueOn', p_due), 'Coaching plan created');
  return jsonb_build_object('ok', true, 'id', plan_id);
end $$;

create function public.staff_coaching_note(p_plan uuid, p_note text, p_progress integer default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'coaching_note_added', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  note_ text := btrim(coalesce(p_note, ''));
  plan public.staff_coaching_plans;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'coaching_note_added', 'Staff'); end if;
  select * into plan from public.staff_coaching_plans where id = p_plan;
  if plan.id is null then
    return public.mp_refuse(actor, 'coaching_note_added', 'Staff', 'coaching_plan', p_plan::text, 'not found', 'not_found');
  end if;
  if char_length(note_) not between 1 and 500 or p_progress is not null and p_progress not between 0 and 100 then
    return public.mp_refuse(actor, 'coaching_note_added', 'Staff', 'coaching_plan', p_plan::text, 'invalid note', 'invalid_request');
  end if;
  update public.staff_coaching_plans
     set notes = notes || jsonb_build_array(jsonb_build_object('at', now(), 'by', actor, 'text', note_)),
         progress = coalesce(p_progress, progress)
   where id = p_plan;
  perform public.staff_alert(plan.agent_id, 'New coaching note from ' || public.dashboard_person_name(actor), null);
  perform public.write_admin_audit(actor, 'coaching_note_added', 'Staff', 'coaching_plan', p_plan::text,
    jsonb_build_object('progress', plan.progress), jsonb_build_object('progress', coalesce(p_progress, plan.progress), 'note', note_),
    'Coaching note added');
  return jsonb_build_object('ok', true);
end $$;

-- X13: this week's shifts, today's coverage (expected new cases per hour against agents on shift) and
-- time-off requests. Expected volume is the same weekday's average over the last four weeks.
create function public.staff_schedule_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'schedule_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  today date;
  dow integer;
  week_start date;
  hours_ jsonb;
  closed_ boolean;
  open_h integer;
  close_h integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'schedule_viewed', 'Staff'); end if;
  select * into cfg from public.platform_config limit 1;
  today := (now() at time zone cfg.support_timezone)::date;
  dow := extract(isodow from today)::integer - 1;
  week_start := today - dow;
  hours_ := cfg.support_hours -> lower(to_char(today, 'FMDay'));
  closed_ := coalesce(today = any (cfg.support_holidays), false) or coalesce(jsonb_typeof(hours_) <> 'object', true);
  open_h := case when closed_ then 8 else extract(hour from (hours_ ->> 'open')::time)::integer end;
  close_h := case when closed_ then 18
    else extract(hour from (hours_ ->> 'close')::time)::integer + case when extract(minute from (hours_ ->> 'close')::time) > 0 then 1 else 0 end end;
  perform public.write_admin_audit(actor, 'schedule_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'weekStart', week_start, 'today', dow, 'closedToday', closed_,
    'timeZone', cfg.support_timezone,
    'people', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'title', coalesce(m.title, public.staff_role_label(m.role)),
        'days', (select jsonb_agg(jsonb_build_object('shift', coalesce(sh.shift, ''),
            'timeOff', exists (select 1 from public.staff_time_off o where o.user_id = m.user_id and o.status = 'approved'
                                 and week_start + d.n between o.from_date and o.to_date)) order by d.n)
          from generate_series(0, 6) d(n) left join public.staff_shifts sh on sh.user_id = m.user_id and sh.day = d.n))
        order by public.staff_role_rank(m.role), public.dashboard_person_name(m.user_id)), '[]'::jsonb)
      from public.staff_members m where m.status = 'active' and m.role in ('agent', 'admin')),
    'coverage', (select coalesce(jsonb_agg(jsonb_build_object('hour', h.n,
        'expected', (select ceil(count(*)::numeric / 4)::integer from public.support_requests s
                      where s.created_at >= now() - interval '28 days'
                        and (s.created_at at time zone cfg.support_timezone)::date < today
                        and extract(isodow from s.created_at at time zone cfg.support_timezone) = extract(isodow from today)
                        and extract(hour from s.created_at at time zone cfg.support_timezone) = h.n),
        'staffed', (select count(*) from public.staff_shifts sh join public.staff_members m on m.user_id = sh.user_id
                     where m.status = 'active' and m.role = 'agent' and sh.day = dow and sh.shift <> 'On call'
                       and h.n >= case sh.shift when '8–4' then 8 when '9–5' then 9 else 10 end
                       and h.n < case sh.shift when '8–4' then 16 when '9–5' then 17 else 18 end
                       and not exists (select 1 from public.staff_time_off o where o.user_id = sh.user_id
                                         and o.status = 'approved' and today between o.from_date and o.to_date)))
        order by h.n), '[]'::jsonb)
      from generate_series(open_h, close_h - 1) h(n)),
    'timeOff', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'userId', o.user_id,
        'name', public.dashboard_person_name(o.user_id), 'from', o.from_date, 'to', o.to_date, 'reason', o.reason,
        'status', o.status, 'decisionNote', o.decision_note, 'mine', o.user_id = actor)
        order by (o.status = 'pending') desc, o.from_date desc), '[]'::jsonb)
      from (select * from public.staff_time_off order by (status = 'pending') desc, created_at desc limit 30) o));
end $$;

-- X13: set or clear one person's shift on one weekday (p_day 0 = Monday; an empty shift means off).
create function public.staff_shift_save(p_user uuid, p_day integer, p_shift text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'shift_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  shift_ text := nullif(btrim(coalesce(p_shift, '')), '');
  before_ text;
  day_ text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'shift_changed', 'Staff'); end if;
  if coalesce(p_day, -1) not between 0 and 6 or shift_ is not null and shift_ not in ('8–4', '9–5', '10–6', 'On call')
     or not exists (select 1 from public.staff_members m where m.user_id = p_user and m.status = 'active' and m.role in ('agent', 'admin')) then
    return public.mp_refuse(actor, 'shift_changed', 'Staff', 'staff_member', p_user::text, 'invalid shift', 'invalid_request');
  end if;
  select sh.shift into before_ from public.staff_shifts sh where sh.user_id = p_user and sh.day = p_day;
  if before_ is not distinct from shift_ then
    return public.mp_refuse(actor, 'shift_changed', 'Staff', 'staff_member', p_user::text, 'no change', 'no_change');
  end if;
  if shift_ is null then
    delete from public.staff_shifts where user_id = p_user and day = p_day;
  else
    insert into public.staff_shifts (user_id, day, shift) values (p_user, p_day, shift_)
    on conflict (user_id, day) do update set shift = excluded.shift;
  end if;
  day_ := (array['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])[p_day + 1];
  perform public.staff_alert(p_user, 'Your ' || day_ || ' shift changed to ' || coalesce(shift_, 'off'), null);
  perform public.write_admin_audit(actor, 'shift_changed', 'Staff', 'staff_member', p_user::text,
    jsonb_build_object('day', day_, 'shift', before_), jsonb_build_object('day', day_, 'shift', shift_), 'Shift updated');
  return jsonb_build_object('ok', true);
end $$;

-- X13: anyone on the staff asks for time off; supervisors are alerted.
create function public.staff_time_off_request(p_from date, p_to date, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'time_off_requested', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  request_id uuid;
  boss record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'super_admin' then
    return public.mp_refuse(actor, 'time_off_requested', 'Staff', 'staff_member', actor::text, 'admins have no shifts', 'forbidden');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from >= 60 or p_to < current_date
     or char_length(reason_) not between 1 and 300 then
    return public.mp_refuse(actor, 'time_off_requested', 'Staff', 'staff_member', actor::text, 'invalid dates', 'invalid_request');
  end if;
  insert into public.staff_time_off (user_id, from_date, to_date, reason) values (actor, p_from, p_to, reason_)
  returning id into request_id;
  for boss in select m.user_id from public.staff_members m where m.role = 'admin' and m.status = 'active' and m.user_id <> actor loop
    perform public.staff_alert(boss.user_id, public.dashboard_person_name(actor) || ' asked for time off: '
      || to_char(p_from, 'Mon FMDD') || case when p_to <> p_from then '–' || to_char(p_to, 'Mon FMDD') else '' end, null);
  end loop;
  perform public.write_admin_audit(actor, 'time_off_requested', 'Staff', 'time_off', request_id::text, null,
    jsonb_build_object('from', p_from, 'to', p_to), reason_);
  return jsonb_build_object('ok', true, 'id', request_id);
end $$;

-- X13: approve or decline a time-off request (declining needs a reason). Someone else decides your own.
create function public.staff_time_off_decide(p_request uuid, p_approve boolean, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'time_off_decided', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  o public.staff_time_off;
  reason_ text := nullif(btrim(coalesce(p_reason, '')), '');
  dates_ text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'time_off_decided', 'Staff'); end if;
  select * into o from public.staff_time_off where id = p_request for update;
  if o.id is null or p_approve is null then
    return public.mp_refuse(actor, 'time_off_decided', 'Staff', 'time_off', p_request::text, 'not found', 'not_found');
  end if;
  if o.user_id = actor then
    return public.mp_refuse(actor, 'time_off_decided', 'Staff', 'time_off', p_request::text, 'own request', 'own_request');
  end if;
  if o.status <> 'pending' then
    return public.mp_refuse(actor, 'time_off_decided', 'Staff', 'time_off', p_request::text, 'already decided', 'not_pending');
  end if;
  if not p_approve and not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'time_off_decided', 'Staff', 'time_off', p_request::text, 'reason required', 'reason_required');
  end if;
  update public.staff_time_off set status = case when p_approve then 'approved' else 'declined' end,
    decided_by = actor, decided_at = now(), decision_note = case when p_approve then null else reason_ end
   where id = p_request;
  dates_ := to_char(o.from_date, 'Mon FMDD') || case when o.to_date <> o.from_date then '–' || to_char(o.to_date, 'Mon FMDD') else '' end;
  perform public.staff_alert(o.user_id, case when p_approve then 'Time off approved: ' || dates_
    else 'Time off declined: ' || reason_ end, null);
  perform public.write_admin_audit(actor, 'time_off_decided', 'Staff', 'time_off', p_request::text,
    jsonb_build_object('status', o.status), jsonb_build_object('status', case when p_approve then 'approved' else 'declined' end),
    coalesce(reason_, 'Approved'));
  return jsonb_build_object('ok', true);
end $$;

-- X14: announcements, newest first. Ended or expired ones stay in the list.
create function public.staff_announcements_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'announcements_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'announcements_viewed', 'Staff'); end if;
  perform public.write_admin_audit(actor, 'announcements_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'body', a.body, 'team', a.team,
        'by', public.dashboard_person_name(a.created_by), 'createdAt', a.created_at, 'endsAt', a.ends_at,
        'active', a.ends_at > now()) order by a.created_at desc)
    from (select * from public.staff_announcements order by created_at desc limit 50) a), '[]'::jsonb));
end $$;

-- p_audience: 'all', or the team that sees it (support, finance, trust). p_hours: 24, 72 or 168.
create function public.staff_announcement_save(p_title text, p_body text, p_audience text, p_hours integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'announcement_posted', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  title_ text := btrim(coalesce(p_title, ''));
  body_ text := btrim(coalesce(p_body, ''));
  announcement_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'announcement_posted', 'Staff'); end if;
  if char_length(title_) not between 1 and 60 or char_length(body_) not between 1 and 200
     or coalesce(p_audience, '') not in ('all', 'support', 'finance', 'trust') or coalesce(p_hours, 0) not in (24, 72, 168) then
    return public.mp_refuse(actor, 'announcement_posted', 'Staff', 'announcement', null, 'invalid announcement', 'invalid_request');
  end if;
  insert into public.staff_announcements (title, body, team, created_by, ends_at)
  values (title_, body_, case when p_audience = 'all' then null else p_audience end, actor, now() + make_interval(hours => p_hours))
  returning id into announcement_id;
  perform public.write_admin_audit(actor, 'announcement_posted', 'Staff', 'announcement', announcement_id::text, null,
    jsonb_build_object('title', title_, 'audience', p_audience, 'hours', p_hours), 'Announcement posted');
  return jsonb_build_object('ok', true, 'id', announcement_id);
end $$;

create function public.staff_announcement_end(p_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'announcement_ended', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  ended uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'announcement_ended', 'Staff'); end if;
  update public.staff_announcements set ends_at = clock_timestamp()
   where id = p_id and ends_at > clock_timestamp() returning id into ended;
  if ended is null then
    return public.mp_refuse(actor, 'announcement_ended', 'Staff', 'announcement', p_id::text, 'not active', 'not_found');
  end if;
  perform public.write_admin_audit(actor, 'announcement_ended', 'Staff', 'announcement', p_id::text, null, null, 'Announcement ended');
  return jsonb_build_object('ok', true);
end $$;

-- S14: the team's numbers for the last p_days days (1–365). Times count support hours only.
create function public.staff_reports(p_days integer default 30)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'reports_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  days_ integer := least(greatest(coalesce(p_days, 30), 1), 365);
  since timestamptz;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'reports_viewed', 'Staff'); end if;
  since := now() - make_interval(days => days_);
  perform public.write_admin_audit(actor, 'reports_viewed', 'Staff', p_new => jsonb_build_object('days', days_));
  return jsonb_build_object('ok', true, 'days', days_,
    'resolved', (select count(*) from public.support_requests s where s.status in ('resolved', 'closed') and s.merged_into is null
                   and coalesce(s.resolved_at, s.closed_at) >= since),
    'slaPct', coalesce((select round(100.0 * count(*) filter (where s.resolve_by is null or coalesce(s.resolved_at, s.closed_at) <= s.resolve_by)
                                    / nullif(count(*), 0))
                          from public.support_requests s where s.status in ('resolved', 'closed') and s.merged_into is null
                            and coalesce(s.resolved_at, s.closed_at) >= since), 100),
    'open', (select count(*) from public.support_requests s where s.status in ('open', 'waiting') and s.merged_into is null),
    'refundsCents', (select coalesce(sum(r.amount_cents), 0) from public.payment_refunds r where r.status = 'created' and r.created_at >= since),
    'satisfaction', (select round(avg(v.score)::numeric, 1) from public.support_surveys v where v.score is not null and v.responded_at >= since),
    'ratings', (select count(*) from public.support_surveys v where v.score is not null and v.responded_at >= since),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'name', public.dashboard_person_name(m.user_id),
        'title', coalesce(m.title, public.staff_role_label(m.role)),
        'open', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status in ('open', 'waiting') and s.merged_into is null),
        'resolved', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status in ('resolved', 'closed')
                       and s.merged_into is null and coalesce(s.resolved_at, s.closed_at) >= since),
        'overdue', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status = 'open' and s.merged_into is null
                      and (s.respond_by < now() and s.first_reply_at is null or s.resolve_by < now())),
        'rating', (select round(avg(v.score)::numeric, 1) from public.support_surveys v join public.support_requests s on s.id = v.ticket_id
                    where s.assignee = m.user_id and v.score is not null and v.responded_at >= since))
        order by public.staff_role_rank(m.role), public.dashboard_person_name(m.user_id)), '[]'::jsonb)
      from public.staff_members m where m.status = 'active' and m.role in ('agent', 'admin')),
    'comments', coalesce((select jsonb_agg(jsonb_build_object('score', x.score, 'comment', x.comment, 'publicCode', x.public_code) order by x.responded_at desc)
      from (select v.score, v.comment, v.responded_at, s.public_code from public.support_surveys v join public.support_requests s on s.id = v.ticket_id
             where v.comment is not null and v.responded_at >= since order by v.responded_at desc limit 20) x), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('category', c.category, 'count', c.n) order by c.n desc, c.category)
      from (select coalesce(s.category, 'Other') as category, count(*) as n from public.support_requests s
             where s.merged_into is null and s.created_at >= since group by 1) c), '[]'::jsonb));
end $$;

-- S15: the latest messages sent to renters and owners, with the channels used and what happened to them.
create function public.staff_messages_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'messages_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'messages_viewed', 'Staff'); end if;
  perform public.write_admin_audit(actor, 'messages_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id, 'at', n.created_at, 'to', public.dashboard_person_name(n.user_id),
        'caseCode', n.payload ->> 'ticketCode', 'template', coalesce(n.payload ->> 'template', t.label),
        'channels', case when e.id is null then 'In app' else 'In app, email' end,
        'text', coalesce(n.payload ->> 'body', n.payload ->> 'title', t.label),
        'status', case when e.status = 'failed' then 'Failed' when n.read_at is not null then 'Opened'
                       when e.status = 'sent' then 'Delivered' when e.status in ('pending', 'sending') then 'Queued' else 'Sent' end)
        order by n.id desc)
    from (select * from public.notifications order by id desc limit 200) n
    join public.notification_types t on t.type = n.type
    left join public.notification_emails e on e.notification_id = n.id), '[]'::jsonb));
end $$;

-- S16: the activity log, newest first, 100 at a time (p_before = the oldest id already shown).
create function public.staff_audit_list(p_before bigint default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'activity_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  rows_ jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'activity_viewed', 'Staff'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'at', x.created_at,
      'who', case when x.staff_user is null then 'System' else public.dashboard_person_name(x.staff_user) end,
      'action', x.action, 'module', x.module, 'entityType', x.entity_type, 'entityId', x.entity_id,
      'reason', x.reason, 'result', x.result) order by x.id desc), '[]'::jsonb)
    into rows_
    from (select * from public.admin_audit_log a where p_before is null or a.id < p_before order by a.id desc limit 101) x;
  return jsonb_build_object('ok', true, 'hasMore', jsonb_array_length(rows_) > 100,
    'items', (select coalesce(jsonb_agg(e.value order by e.ord), '[]'::jsonb) from jsonb_array_elements(rows_) with ordinality e(value, ord) where e.ord <= 100));
end $$;

-- X15: requests from supervisors to Admins, and sending one (Admins are alerted).
create function public.staff_admin_requests_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_requests_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'admin_requests_viewed', 'Staff'); end if;
  perform public.write_admin_audit(actor, 'admin_requests_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'code', 'AR-' || r.number, 'kind', r.kind, 'title', r.title, 'why', r.why,
        'from', public.dashboard_person_name(r.from_user), 'createdAt', r.created_at, 'status', r.status) order by r.created_at desc)
    from (select * from public.staff_admin_requests order by created_at desc limit 100) r), '[]'::jsonb));
end $$;

create function public.staff_admin_request_create(p_kind text, p_title text, p_why text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_request_sent', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  title_ text := btrim(coalesce(p_title, ''));
  why_ text := btrim(coalesce(p_why, ''));
  request_id uuid;
  boss record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'admin_request_sent', 'Staff'); end if;
  if coalesce(p_kind, '') not in ('policy', 'setting', 'bug') or char_length(title_) not between 1 and 200
     or char_length(why_) not between 1 and 2000 then
    return public.mp_refuse(actor, 'admin_request_sent', 'Staff', 'admin_request', null, 'invalid request', 'invalid_request');
  end if;
  insert into public.staff_admin_requests (kind, title, why, from_user) values (p_kind, title_, why_, actor)
  returning id into request_id;
  for boss in select m.user_id from public.staff_members m where m.role = 'super_admin' and m.status = 'active' and m.user_id <> actor loop
    perform public.staff_alert(boss.user_id, public.dashboard_person_name(actor) || ' sent a request to admin: ' || title_, null);
  end loop;
  perform public.write_admin_audit(actor, 'admin_request_sent', 'Staff', 'admin_request', request_id::text, null,
    jsonb_build_object('kind', p_kind, 'title', title_), why_);
  return jsonb_build_object('ok', true, 'id', request_id);
end $$;

revoke all on function public.staff_quality_overview(),
  public.staff_quality_review_save(uuid, integer, integer, integer, integer, text),
  public.staff_coaching_plan_save(uuid, text, date), public.staff_coaching_note(uuid, text, integer),
  public.staff_schedule_overview(), public.staff_shift_save(uuid, integer, text),
  public.staff_time_off_request(date, date, text), public.staff_time_off_decide(uuid, boolean, text),
  public.staff_announcements_list(), public.staff_announcement_save(text, text, text, integer), public.staff_announcement_end(uuid),
  public.staff_reports(integer), public.staff_messages_list(), public.staff_audit_list(bigint),
  public.staff_admin_requests_list(), public.staff_admin_request_create(text, text, text) from public, anon;
grant execute on function public.staff_quality_overview(),
  public.staff_quality_review_save(uuid, integer, integer, integer, integer, text),
  public.staff_coaching_plan_save(uuid, text, date), public.staff_coaching_note(uuid, text, integer),
  public.staff_schedule_overview(), public.staff_shift_save(uuid, integer, text),
  public.staff_time_off_request(date, date, text), public.staff_time_off_decide(uuid, boolean, text),
  public.staff_announcements_list(), public.staff_announcement_save(text, text, text, integer), public.staff_announcement_end(uuid),
  public.staff_reports(integer), public.staff_messages_list(), public.staff_audit_list(bigint),
  public.staff_admin_requests_list(), public.staff_admin_request_create(text, text, text) to authenticated;

-- S14: the CSV behind "Download CSV": one row per case opened in the last p_days days (at most 5,000).
create function public.staff_cases_export(p_days integer default 30)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'cases_exported', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  days_ integer := least(greatest(coalesce(p_days, 30), 1), 365);
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' = 'agent' then return public.staff_refuse_agent(actor, 'cases_exported', 'Staff'); end if;
  perform public.write_admin_audit(actor, 'cases_exported', 'Staff', p_new => jsonb_build_object('days', days_));
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('code', s.public_code, 'type', s.case_type, 'stream', q.stream, 'category', s.category,
        'stage', s.stage, 'priority', s.priority, 'queue', q.name,
        'assignee', case when s.assignee is null then null else public.dashboard_person_name(s.assignee) end,
        'openedAt', s.created_at, 'resolution', s.resolution, 'rating', v.score) order by s.created_at desc)
    from (select * from public.support_requests x where x.merged_into is null
            and x.created_at >= now() - make_interval(days => days_) order by x.created_at desc limit 5000) s
    join public.support_queues q on q.id = s.queue
    left join public.support_surveys v on v.ticket_id = s.id), '[]'::jsonb));
end $$;
revoke all on function public.staff_cases_export(integer) from public, anon;
grant execute on function public.staff_cases_export(integer) to authenticated;

-- ============================================================================================
-- Admin app, part 1 (docs/staff-apps-scenarios.md D1–D12, X16–X23): overview, analytics, support
-- hours, queues and routing, case rules, staff and org chart, saved replies and message
-- templates. Only Admins (stored 'super_admin') use these. Every change needs a reason and is
-- written to the activity log with the old and new values. Queue and routing-rule edits reuse
-- staff_queue_save and staff_routing_rule_save (20270108151000).
-- ============================================================================================

-- Holidays carry a name (the Admin app lists and adds them by name).
alter table public.platform_config
  add column support_holiday_names jsonb not null default '{}'::jsonb check (jsonb_typeof(support_holiday_names) = 'object');
update public.platform_config set support_holiday_names = jsonb_build_object(
  '2026-01-01', 'New Year’s Day', '2026-01-19', 'Martin Luther King Jr. Day', '2026-02-16', 'Presidents’ Day',
  '2026-05-25', 'Memorial Day', '2026-06-19', 'Juneteenth', '2026-07-03', 'Independence Day (observed)',
  '2026-09-07', 'Labor Day', '2026-10-12', 'Columbus Day', '2026-11-11', 'Veterans Day',
  '2026-11-26', 'Thanksgiving', '2026-12-25', 'Christmas Day',
  '2027-01-01', 'New Year’s Day', '2027-01-18', 'Martin Luther King Jr. Day', '2027-02-15', 'Presidents’ Day',
  '2027-05-31', 'Memorial Day', '2027-06-18', 'Juneteenth (observed)', '2027-07-05', 'Independence Day (observed)',
  '2027-09-06', 'Labor Day', '2027-10-11', 'Columbus Day', '2027-11-11', 'Veterans Day',
  '2027-11-25', 'Thanksgiving', '2027-12-24', 'Christmas Day (observed)', '2027-12-31', 'New Year’s Day (observed)');

-- Message templates keep a version so a change can be traced.
alter table public.notification_event_map
  add column version integer not null default 1 check (version >= 1),
  add column changed_at timestamptz,
  add column changed_by uuid references auth.users (id) on delete set null;

-- After support hours or holidays change, cases that are still open (and not yet late) get new due
-- times counted from now, the way a transfer does.
create function public.support_reset_open_due() returns void
language sql security definer set search_path = '' as $$
  update public.support_requests s
     set respond_by = case when s.first_reply_at is null then d.respond_by else s.respond_by end,
         resolve_by = d.resolve_by
    from (select r.id, (public.support_set_due(r, now())).respond_by as respond_by,
                 (public.support_set_due(r, now())).resolve_by as resolve_by
            from public.support_requests r
           where r.status = 'open' and r.merged_into is null and coalesce(r.resolve_by, now()) >= now()) d
   where d.id = s.id;
$$;
revoke all on function public.support_reset_open_due() from public, anon, authenticated;

-- Numbers behind Analytics for one period.
create function public.admin_period_stats(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'gmvCents', coalesce((select sum(p.amount_cents) from public.booking_payments p
                           where p.status = 'paid' and p.paid_at >= p_from and p.paid_at < p_to), 0)::bigint,
    'revenueCents', coalesce((select sum(p.platform_share_cents) from public.booking_payments p
                               where p.status = 'paid' and p.paid_at >= p_from and p.paid_at < p_to), 0)::bigint,
    'bookings', (select count(*) from public.bookings b where b.created_at >= p_from and b.created_at < p_to
                  and b.status not in ('draft', 'pending_payment')),
    'newCustomers', (select count(*) from public.profiles x where x.created_at >= p_from and x.created_at < p_to),
    'renters', (select count(distinct b.renter_id) from public.bookings b where b.created_at >= p_from and b.created_at < p_to
                 and b.status not in ('draft', 'pending_payment')),
    'repeatRenters', (select count(distinct b.renter_id) from public.bookings b
                       where b.created_at >= p_from and b.created_at < p_to and b.status not in ('draft', 'pending_payment')
                         and exists (select 1 from public.bookings o where o.renter_id = b.renter_id and o.created_at < p_from
                                       and o.status not in ('draft', 'pending_payment'))),
    'activeListings', (select count(*) from public.listings l where l.published_at < p_to and l.status = 'published'));
$$;
revoke all on function public.admin_period_stats(timestamptz, timestamptz) from public, anon, authenticated;

-- D1: how the marketplace and the support team are doing.
create function public.staff_admin_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_overview_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'admin_overview_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'admin_overview_viewed', 'Configuration');
  return jsonb_build_object('ok', true,
    'members', (select count(*) from public.profiles x where x.deleted_at is null),
    'open', (select count(*) from public.support_requests s where s.status in ('open', 'waiting') and s.merged_into is null),
    'overdue', (select count(*) from public.support_requests s where s.status = 'open' and s.merged_into is null
                 and (s.respond_by < now() and s.first_reply_at is null or s.resolve_by < now())),
    'staffAvailable', (select count(*) from public.staff_members m where m.status = 'active' and m.available),
    'staffTotal', (select count(*) from public.staff_members m where m.status = 'active'),
    'canApprove', (select count(*) from public.staff_members m where m.status = 'active' and m.can_approve),
    'takeRateBps', cfg.service_fee_bps + cfg.owner_fee_bps,
    'marketplace', jsonb_build_object('ownerFeeBps', cfg.owner_fee_bps, 'renterFeeBps', cfg.service_fee_bps,
      'minPhotos', cfg.min_listing_photos, 'maxPhotos', cfg.max_listing_photos, 'requestHours', cfg.booking_request_hours),
    'hours', cfg.support_hours, 'timeZone', cfg.support_timezone, 'triageMode', cfg.support_triage_mode,
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', (
        select count(*) from public.support_requests s where s.merged_into is null
           and (s.created_at at time zone cfg.support_timezone)::date = d.day)) order by d.day), '[]'::jsonb)
      from (select generate_series((now() at time zone cfg.support_timezone)::date - 13,
                                   (now() at time zone cfg.support_timezone)::date, interval '1 day')::date as day) d),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team,
        'open', (select count(*) from public.support_requests s where s.queue = q.id and s.status in ('open', 'waiting') and s.merged_into is null),
        'skilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent'
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) >= 2),
        'availableSkilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent' and m.available
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) >= 2),
        'supervisorOnly', q.supervisor_only) order by q.position), '[]'::jsonb)
      from public.support_queues q),
    'changes', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'action', x.action, 'at', x.created_at,
        'who', public.dashboard_person_name(x.staff_user), 'reason', x.reason, 'entityId', x.entity_id) order by x.id desc), '[]'::jsonb)
      from (select * from public.admin_audit_log a where a.result = 'ok' and a.action = any (array[
              'support_hours_changed', 'case_rules_changed', 'holiday_saved', 'category_routes_saved', 'queue_saved',
              'routing_rule_saved', 'staff_member_updated', 'staff_admin_invited', 'staff_access_changed',
              'saved_reply_saved', 'template_saved']) order by a.id desc limit 6) x));
end $$;

-- D2: the numbers for the last p_days days next to the days before them.
create function public.staff_admin_analytics(p_days integer default 30)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_analytics_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  days_ integer := least(greatest(coalesce(p_days, 30), 1), 90);
  start_ timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90));
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'admin_analytics_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'admin_analytics_viewed', 'Configuration', p_new => jsonb_build_object('days', days_));
  return jsonb_build_object('ok', true, 'days', days_,
    'now', public.admin_period_stats(start_, now() + interval '1 minute'),
    'before', public.admin_period_stats(start_ - make_interval(days => days_), start_),
    'funnel', (select jsonb_build_object(
        'started', count(*), 'booked', count(*) filter (where b.status not in ('draft', 'pending_payment')),
        'completed', count(*) filter (where b.status = 'completed'))
      from public.bookings b where b.created_at >= start_),
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'cents', x.cents) order by x.cents desc), '[]'::jsonb)
      from (select coalesce(c.name, 'Other') as name, sum(b.rental_cents - b.discount_cents)::bigint as cents
              from public.bookings b join public.listings l on l.id = b.listing_id
              left join public.categories c on c.id = l.category_id
             where b.created_at >= start_ and b.status not in ('draft', 'pending_payment')
             group by 1 order by 2 desc limit 6) x));
end $$;

-- D3, D7: support hours, holidays and the case rules as they are now.
create function public.staff_support_config()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'support_config_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'support_config_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'support_config_viewed', 'Configuration');
  return jsonb_build_object('ok', true, 'timeZone', cfg.support_timezone,
    'hours', jsonb_build_object(
      'days', (select coalesce(jsonb_agg(x.dow order by x.dow), '[]'::jsonb) from (
          select case lower(e.key) when 'sunday' then 0 when 'monday' then 1 when 'tuesday' then 2 when 'wednesday' then 3
                   when 'thursday' then 4 when 'friday' then 5 else 6 end as dow
            from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object') x),
      'open', (select min(e.value ->> 'open') from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object'),
      'close', (select min(e.value ->> 'close') from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object'),
      'callbackHours', round(cfg.callback_window_minutes / 60.0, 2)),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('date', h.d, 'name', coalesce(cfg.support_holiday_names ->> h.d::text, 'Holiday'))
        order by h.d), '[]'::jsonb) from unnest(cfg.support_holidays) h(d)),
    'cases', jsonb_build_object('triageMode', cfg.support_triage_mode, 'triageAmountCents', cfg.support_triage_amount_cents,
      'reminderHours', cfg.support_reminder_hours, 'noResponse', cfg.support_no_response,
      'autoCloseDays', cfg.support_auto_close_days, 'appealDays', cfg.support_appeal_days));
end $$;

-- D3, D7: change support hours ('hours') or case rules ('cases'). Only the fields sent are changed.
create function public.staff_support_config_save(p_section text, p_changes jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'support_config_changed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  reason_ text := btrim(coalesce(p_reason, ''));
  action_ text := case p_section when 'hours' then 'support_hours_changed' else 'case_rules_changed' end;
  before_ jsonb;
  after_ jsonb;
  hours_ jsonb := '{}'::jsonb;
  names_ text[] := array['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  d integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'reason required', 'reason_required');
  end if;
  if p_section not in ('hours', 'cases') or p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'invalid request', 'invalid_request');
  end if;
  select * into cfg from public.platform_config limit 1;
  begin
    if p_section = 'hours' then
      before_ := jsonb_build_object(
        'days', (select coalesce(jsonb_agg(x.dow order by x.dow), '[]'::jsonb) from (
            select case lower(e.key) when 'sunday' then 0 when 'monday' then 1 when 'tuesday' then 2 when 'wednesday' then 3
                     when 'thursday' then 4 when 'friday' then 5 else 6 end as dow
              from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object') x),
        'open', (select min(e.value ->> 'open') from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object'),
        'close', (select min(e.value ->> 'close') from jsonb_each(cfg.support_hours) e where jsonb_typeof(e.value) = 'object'),
        'callbackHours', round(cfg.callback_window_minutes / 60.0, 2));
      if exists (select 1 from jsonb_object_keys(p_changes) k where k <> all (array['days', 'open', 'close', 'callbackHours'])) then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'unknown field', 'invalid_request');
      end if;
      after_ := before_ || p_changes;
      if jsonb_typeof(after_ -> 'days') <> 'array' or jsonb_array_length(after_ -> 'days') not between 1 and 7
         or exists (select 1 from jsonb_array_elements_text(after_ -> 'days') v where v !~ '^[0-6]$') then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'invalid days', 'invalid_request');
      end if;
      after_ := jsonb_set(after_, '{days}', (select jsonb_agg(x.v order by x.v)
        from (select distinct (v)::integer as v from jsonb_array_elements_text(after_ -> 'days') v) x));
      if (after_ ->> 'callbackHours')::numeric not between 1 and 8 or (after_ ->> 'open') >= (after_ ->> 'close') then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'invalid hours', 'invalid_request');
      end if;
      if after_ = before_ then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'no change', 'no_change');
      end if;
      for d in 0..6 loop
        hours_ := hours_ || jsonb_build_object(names_[d + 1],
          case when (after_ -> 'days') @> to_jsonb(d) then jsonb_build_object('open', after_ ->> 'open', 'close', after_ ->> 'close') else null end);
      end loop;
      update public.platform_config
         set support_hours = hours_, callback_window_minutes = round((after_ ->> 'callbackHours')::numeric * 60)::integer,
             updated_at = now();
      perform public.support_reset_open_due();
    else
      before_ := jsonb_build_object('triageMode', cfg.support_triage_mode, 'triageAmountCents', cfg.support_triage_amount_cents,
        'reminderHours', cfg.support_reminder_hours, 'noResponse', cfg.support_no_response,
        'autoCloseDays', cfg.support_auto_close_days, 'appealDays', cfg.support_appeal_days);
      if exists (select 1 from jsonb_object_keys(p_changes) k where not before_ ? k) then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'unknown field', 'invalid_request');
      end if;
      after_ := before_ || p_changes;
      if after_ = before_ then
        return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'no change', 'no_change');
      end if;
      update public.platform_config
         set support_triage_mode = after_ ->> 'triageMode', support_triage_amount_cents = (after_ ->> 'triageAmountCents')::integer,
             support_reminder_hours = (after_ ->> 'reminderHours')::integer, support_no_response = after_ ->> 'noResponse',
             support_auto_close_days = (after_ ->> 'autoCloseDays')::integer, support_appeal_days = (after_ ->> 'appealDays')::integer,
             updated_at = now();
    end if;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range or datatype_mismatch then
    return public.mp_refuse(actor, action_, 'Configuration', 'platform_config', p_section, 'invalid value', 'invalid_request');
  end;
  perform public.write_admin_audit(actor, action_, 'Configuration', 'platform_config', p_section, before_, after_, reason_);
  return jsonb_build_object('ok', true);
end $$;

-- D3: add or remove a holiday (support is closed all day; urgent cases still page the person on call).
create function public.staff_holiday_save(p_date date, p_name text, p_remove boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'holiday_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  reason_ text := btrim(coalesce(p_reason, ''));
  name_ text := btrim(coalesce(p_name, ''));
  had boolean;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text, 'reason required', 'reason_required');
  end if;
  select * into cfg from public.platform_config limit 1;
  had := p_date = any (cfg.support_holidays);
  if p_date is null or p_remove is null or (not p_remove and char_length(name_) not between 1 and 60) then
    return public.mp_refuse(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text, 'invalid request', 'invalid_request');
  end if;
  if p_remove and not had then
    return public.mp_refuse(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text, 'not a holiday', 'not_found');
  end if;
  if not p_remove and had then
    return public.mp_refuse(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text, 'already a holiday', 'no_change');
  end if;
  if p_remove then
    update public.platform_config set support_holidays = array_remove(support_holidays, p_date),
      support_holiday_names = support_holiday_names - p_date::text, updated_at = now();
  else
    update public.platform_config set support_holidays = array_append(support_holidays, p_date),
      support_holiday_names = support_holiday_names || jsonb_build_object(p_date::text, name_), updated_at = now();
  end if;
  perform public.support_reset_open_due();
  perform public.write_admin_audit(actor, 'holiday_saved', 'Configuration', 'holiday', p_date::text,
    case when p_remove then jsonb_build_object('name', coalesce(cfg.support_holiday_names ->> p_date::text, 'Holiday')) end,
    case when not p_remove then jsonb_build_object('name', name_) end, reason_);
  return jsonb_build_object('ok', true);
end $$;

-- D4: queues, where each category goes, and the free-text routing rules.
create function public.staff_routing_overview()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'routing_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'routing_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'routing_viewed', 'Configuration');
  return jsonb_build_object('ok', true,
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team, 'stream', q.stream,
        'firstReplyHours', q.first_reply_hours, 'resolveHours', q.resolve_hours, 'autoAssign', q.auto_assign,
        'supervisorOnly', q.supervisor_only, 'position', q.position) order by q.position), '[]'::jsonb) from public.support_queues q),
    'routes', (select coalesce(jsonb_agg(jsonb_build_object('category', r.category, 'queue', r.queue) order by r.category), '[]'::jsonb)
                 from public.support_category_routes r),
    'rules', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'kind', r.kind, 'pattern', r.pattern,
        'queue', r.queue, 'priority', r.priority, 'position', r.position, 'enabled', r.enabled) order by r.position, r.id)
      from public.support_routing_rules r), '[]'::jsonb));
end $$;

-- D4: where new cases go for each category the customer can pick. p_routes is { category: queue }.
create function public.staff_category_routes_save(p_routes jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'category_routes_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  before_ jsonb := '{}'::jsonb;
  after_ jsonb := '{}'::jsonb;
  r record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'category_routes_saved', 'Configuration', 'category_routes', null, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'category_routes_saved', 'Configuration', 'category_routes', null, 'reason required', 'reason_required');
  end if;
  if p_routes is null or jsonb_typeof(p_routes) <> 'object' or p_routes = '{}'::jsonb
     or exists (select 1 from jsonb_each_text(p_routes) e
                 where not exists (select 1 from public.support_category_routes c where c.category = e.key)
                    or not exists (select 1 from public.support_queues q where q.id = e.value and q.id <> 'triage')) then
    return public.mp_refuse(actor, 'category_routes_saved', 'Configuration', 'category_routes', null, 'invalid routes', 'invalid_request');
  end if;
  for r in select c.category, c.queue as was, e.value as now_ from public.support_category_routes c
             join jsonb_each_text(p_routes) e on e.key = c.category where c.queue <> e.value loop
    before_ := before_ || jsonb_build_object(r.category, r.was);
    after_ := after_ || jsonb_build_object(r.category, r.now_);
    update public.support_category_routes set queue = r.now_ where category = r.category;
  end loop;
  if after_ = '{}'::jsonb then
    return public.mp_refuse(actor, 'category_routes_saved', 'Configuration', 'category_routes', null, 'no change', 'no_change');
  end if;
  perform public.write_admin_audit(actor, 'category_routes_saved', 'Configuration', 'category_routes', null, before_, after_, reason_);
  return jsonb_build_object('ok', true);
end $$;

-- D9: everyone on the staff (active and invited) with queues, skills, manager and load.
create function public.staff_admin_people()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'staff_people_viewed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'staff_people_viewed', 'Staff', null, null, 'admin only', 'forbidden');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'staff_people_viewed', 'Staff');
  return jsonb_build_object('ok', true, 'me', actor,
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
        'userId', m.user_id, 'name', public.dashboard_person_name(m.user_id), 'role', m.role, 'status', m.status,
        'roleLabel', public.staff_role_label(m.role), 'title', coalesce(m.title, public.staff_role_label(m.role)),
        'team', m.team, 'managerId', m.manager_id,
        'managerName', case when m.manager_id is null then null else public.dashboard_person_name(m.manager_id) end,
        'queues', to_jsonb(m.queues), 'skills', m.skills, 'shift', m.shift, 'capacity', m.capacity, 'available', m.available,
        'onCall', m.user_id = cfg.support_on_call, 'refundLimitCents', m.refund_limit_cents, 'canApprove', m.can_approve,
        'load', (select count(*) from public.support_requests s where s.assignee = m.user_id and s.status in ('open', 'waiting')
                   and s.merged_into is null))
        order by public.staff_role_rank(m.role) desc, m.team, public.dashboard_person_name(m.user_id)), '[]'::jsonb)
      from public.staff_members m where m.status in ('active', 'invited')),
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'team', q.team,
        'supervisorOnly', q.supervisor_only,
        'skilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent'
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) >= 2),
        'availableSkilled', (select count(*) from public.staff_members m where m.status = 'active' and m.role = 'agent' and m.available
                     and coalesce(case when jsonb_typeof(m.skills -> q.id) = 'number' then (m.skills ->> q.id)::numeric end, 0) >= 2))
        order by q.position), '[]'::jsonb) from public.support_queues q));
end $$;

-- D9: invite someone to the staff in any role. They need a YBuy account with that email and show as
-- invited until an Admin turns their access on.
create function public.staff_admin_invite(
  p_email text, p_name text, p_title text, p_role text, p_team text, p_manager uuid, p_refund_limit_cents integer, p_queues text[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_admin_invited', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  email_ text := lower(btrim(coalesce(p_email, '')));
  name_ text := btrim(coalesce(p_name, ''));
  title_ text := nullif(btrim(coalesce(p_title, '')), '');
  invitee uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'staff_admin_invited', 'Staff', 'staff_member', null, 'admin only', 'forbidden');
  end if;
  if email_ !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(email_) > 254
     or char_length(name_) not between 1 and 80 or char_length(coalesce(title_, '')) > 80
     or coalesce(p_role, '') not in ('agent', 'admin', 'super_admin')
     or coalesce(p_team, '') not in ('support', 'finance', 'trust', 'engineering', 'leadership')
     or p_queues is null or cardinality(p_queues) > 12
     or exists (select 1 from unnest(p_queues) x where not exists (select 1 from public.support_queues q where q.id = x))
     or (p_manager is not null and not exists (select 1 from public.staff_members m where m.user_id = p_manager and m.status in ('active', 'invited')))
     or (p_refund_limit_cents is not null and (p_refund_limit_cents <= 0 or p_role = 'super_admin')) then
    return public.mp_refuse(actor, 'staff_admin_invited', 'Staff', 'staff_member', null, 'invalid request', 'invalid_request');
  end if;
  select u.id into invitee from auth.users u where lower(u.email) = email_ limit 1;
  if invitee is null then
    return public.mp_refuse(actor, 'staff_admin_invited', 'Staff', 'staff_member', null, 'no account with that email', 'user_not_found');
  end if;
  if exists (select 1 from public.staff_members m where m.user_id = invitee) then
    return public.mp_refuse(actor, 'staff_admin_invited', 'Staff', 'staff_member', invitee::text, 'already staff', 'already_staff');
  end if;
  insert into public.staff_members (user_id, role, status, invited_by, title, team, manager_id, queues, invited_at, can_approve)
  values (invitee, p_role, 'invited', actor, coalesce(title_, public.staff_role_label(p_role)), p_team, p_manager,
    coalesce((select array_agg(d.x order by d.n) from (select u.x, min(u.n) as n from unnest(p_queues) with ordinality u(x, n) group by u.x) d), '{}'),
    now(), p_role <> 'agent');
  if p_refund_limit_cents is not null then
    update public.staff_members set refund_limit_cents = p_refund_limit_cents,
      refund_daily_limit_cents = greatest(coalesce(refund_daily_limit_cents, 0), p_refund_limit_cents) where user_id = invitee;
  end if;
  perform public.write_admin_audit(actor, 'staff_admin_invited', 'Staff', 'staff_member', invitee::text, null,
    jsonb_build_object('role', p_role, 'team', p_team, 'title', coalesce(title_, public.staff_role_label(p_role)),
      'queues', p_queues, 'email', email_, 'name', name_), 'Invited');
  return jsonb_build_object('ok', true, 'userId', invitee);
end $$;

-- D9: change someone's role, title, team, manager (no loops), refund limit, approval right, capacity,
-- shift, queues or skills. Only the fields sent are changed; the person gets an alert.
create function public.staff_member_update(p_user uuid, p_changes jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_member_updated', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  m public.staff_members;
  before_ jsonb;
  after_ jsonb;
  old_part jsonb := '{}'::jsonb;
  new_part jsonb := '{}'::jsonb;
  labels text[] := '{}';
  k text;
  new_role text;
  new_manager uuid;
  new_limit integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'reason required', 'reason_required');
  end if;
  select * into m from public.staff_members where user_id = p_user and status in ('active', 'invited');
  if m.user_id is null then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'not found', 'not_found');
  end if;
  if p_user = actor or p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'invalid request', 'invalid_request');
  end if;
  before_ := jsonb_build_object('role', m.role, 'title', coalesce(m.title, public.staff_role_label(m.role)), 'team', m.team,
    'managerId', m.manager_id, 'refundLimitCents', m.refund_limit_cents, 'canApprove', m.can_approve, 'capacity', m.capacity,
    'shift', m.shift, 'queues', to_jsonb(m.queues), 'skills', m.skills);
  if exists (select 1 from jsonb_object_keys(p_changes) x where not before_ ? x) then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'unknown field', 'invalid_request');
  end if;
  after_ := before_ || p_changes;
  if after_ ->> 'role' = 'super_admin' and not p_changes ? 'refundLimitCents' then
    after_ := after_ || jsonb_build_object('refundLimitCents', null);
  end if;
  begin
    new_role := after_ ->> 'role';
    new_manager := nullif(after_ ->> 'managerId', '')::uuid;
    new_limit := nullif(after_ ->> 'refundLimitCents', '')::integer;
    if new_role not in ('agent', 'admin', 'super_admin')
       or char_length(btrim(coalesce(after_ ->> 'title', ''))) not between 1 and 80
       or after_ ->> 'team' not in ('support', 'finance', 'trust', 'engineering', 'leadership')
       or jsonb_typeof(after_ -> 'canApprove') <> 'boolean'
       or (after_ ->> 'capacity')::integer not between 1 and 100
       or char_length(coalesce(after_ ->> 'shift', '')) > 80
       or jsonb_typeof(after_ -> 'queues') <> 'array' or jsonb_array_length(after_ -> 'queues') > 12
       or exists (select 1 from jsonb_array_elements_text(after_ -> 'queues') x where not exists (select 1 from public.support_queues q where q.id = x))
       or jsonb_typeof(after_ -> 'skills') <> 'object'
       or exists (select 1 from jsonb_each(after_ -> 'skills') e where jsonb_typeof(e.value) <> 'number'
                   or (e.value #>> '{}')::numeric not between 0 and 3
                   or not exists (select 1 from public.support_queues q where q.id = e.key))
       or (new_limit is not null and (new_limit <= 0 or new_role = 'super_admin')) then
      return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'invalid request', 'invalid_request');
    end if;
  exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'invalid request', 'invalid_request');
  end;
  if new_manager is not null and not exists (select 1 from public.staff_members b where b.user_id = new_manager and b.status in ('active', 'invited')) then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'manager not found', 'invalid_request');
  end if;
  if new_manager is not null and (new_manager = p_user
     or exists (with recursive up as (
          select b.user_id, b.manager_id from public.staff_members b where b.user_id = new_manager
          union select b.user_id, b.manager_id from public.staff_members b join up on b.user_id = up.manager_id)
        select 1 from up where up.user_id = p_user)) then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'org chart loop', 'org_loop');
  end if;
  if m.role = 'super_admin' and new_role <> 'super_admin'
     and not exists (select 1 from public.staff_members o where o.role = 'super_admin' and o.status = 'active' and o.user_id <> p_user) then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'last admin', 'last_admin');
  end if;
  for k in select x from jsonb_object_keys(after_) x loop
    if after_ -> k is distinct from before_ -> k then
      old_part := old_part || jsonb_build_object(k, before_ -> k);
      new_part := new_part || jsonb_build_object(k, after_ -> k);
      labels := labels || k;
    end if;
  end loop;
  if cardinality(labels) = 0 then
    return public.mp_refuse(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, 'no change', 'no_change');
  end if;
  update public.staff_members set role = new_role, title = btrim(after_ ->> 'title'), team = after_ ->> 'team',
    manager_id = new_manager, can_approve = (after_ ->> 'canApprove')::boolean, capacity = (after_ ->> 'capacity')::integer,
    shift = nullif(btrim(coalesce(after_ ->> 'shift', '')), ''),
    queues = array(select jsonb_array_elements_text(after_ -> 'queues')),
    skills = (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(after_ -> 'skills') e where (e.value #>> '{}')::numeric > 0)
   where user_id = p_user;
  -- A role change gives the role's standard limits; an explicit limit is applied after it.
  if new_role <> 'super_admin' and (new_part ? 'refundLimitCents') and new_limit is not null then
    update public.staff_members set refund_limit_cents = new_limit,
      refund_daily_limit_cents = greatest(coalesce(refund_daily_limit_cents, 0), new_limit) where user_id = p_user;
  end if;
  perform public.staff_alert(p_user, public.dashboard_person_name(actor) || ' updated your profile: ' || array_to_string(labels, ', ') || '.', null);
  perform public.write_admin_audit(actor, 'staff_member_updated', 'Staff', 'staff_member', p_user::text, old_part, new_part, reason_);
  return jsonb_build_object('ok', true);
end $$;

-- D9: turn a person's staff access on (invited people) or remove it. Removing access returns their
-- open cases to the queues, moves their direct reports up to their manager and clears on call.
create function public.staff_member_access(p_user uuid, p_on boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'staff_access_changed', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  m public.staff_members;
  returned integer := 0;
  c record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'reason required', 'reason_required');
  end if;
  select * into m from public.staff_members where user_id = p_user;
  if m.user_id is null or p_on is null or p_user = actor then
    return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'invalid request',
      case when m.user_id is null then 'not_found' else 'invalid_request' end);
  end if;
  if p_on then
    if m.status <> 'invited' then
      return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'not invited', 'invalid_state');
    end if;
    update public.staff_members set status = 'active' where user_id = p_user;
    perform public.staff_alert(p_user, public.dashboard_person_name(actor) || ' turned on your staff access.', null);
    if m.invited_by is not null and m.invited_by <> actor then
      perform public.staff_alert(m.invited_by, public.dashboard_person_name(p_user) || ' now has staff access.', null);
    end if;
  else
    if m.status = 'disabled' then
      return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'already removed', 'invalid_state');
    end if;
    if m.role = 'super_admin' and m.status = 'active'
       and not exists (select 1 from public.staff_members o where o.role = 'super_admin' and o.status = 'active' and o.user_id <> p_user) then
      return public.mp_refuse(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text, 'last admin', 'last_admin');
    end if;
    for c in select s.id, s.public_code from public.support_requests s
              where s.assignee = p_user and s.status in ('open', 'waiting') and s.merged_into is null loop
      update public.support_requests set assignee = null where id = c.id;
      perform public.support_event(c.id, actor, public.dashboard_person_name(p_user) || ' no longer has access. Back in the queue.');
      returned := returned + 1;
    end loop;
    update public.staff_members set manager_id = m.manager_id where manager_id = p_user;
    update public.staff_members set status = 'disabled', available = false where user_id = p_user;
    update public.platform_config set support_on_call = null where support_on_call = p_user;
  end if;
  perform public.write_admin_audit(actor, 'staff_access_changed', 'Staff', 'staff_member', p_user::text,
    jsonb_build_object('status', m.status), jsonb_build_object('status', case when p_on then 'active' else 'disabled' end, 'casesReturned', returned), reason_);
  return jsonb_build_object('ok', true, 'returned', returned);
end $$;

-- X16: the saved replies agents insert from the reply box.
create function public.staff_saved_replies_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'saved_replies_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'saved_replies_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'saved_replies_viewed', 'Configuration');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body, 'followUp', r.follow_up) order by r.created_at, r.title)
      from public.support_saved_replies r), '[]'::jsonb));
end $$;

-- X16: add, change or delete a saved reply. p_follow_up: 'none', 'wait' (set the case to wait) or 'resolve'.
create function public.staff_saved_reply_save(p_id uuid, p_title text, p_body text, p_follow_up text, p_delete boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'saved_reply_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  old_ public.support_saved_replies;
  rid uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text, 'reason required', 'reason_required');
  end if;
  select * into old_ from public.support_saved_replies where id = p_id;
  if p_delete is true then
    if old_.id is null then
      return public.mp_refuse(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text, 'not found', 'not_found');
    end if;
    delete from public.support_saved_replies where id = p_id;
    perform public.write_admin_audit(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text,
      jsonb_build_object('title', old_.title, 'followUp', old_.follow_up), null, reason_);
    return jsonb_build_object('ok', true);
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 120 or char_length(btrim(coalesce(p_body, ''))) not between 1 and 3000
     or coalesce(p_follow_up, 'none') not in ('none', 'wait', 'resolve') then
    return public.mp_refuse(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text, 'invalid saved reply', 'invalid_request');
  end if;
  if p_id is null then
    insert into public.support_saved_replies (title, body, follow_up, created_by, updated_by)
    values (btrim(p_title), btrim(p_body), coalesce(p_follow_up, 'none'), actor, actor) returning id into rid;
  else
    if old_.id is null then
      return public.mp_refuse(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', p_id::text, 'not found', 'not_found');
    end if;
    update public.support_saved_replies set title = btrim(p_title), body = btrim(p_body), follow_up = coalesce(p_follow_up, 'none'),
      updated_by = actor, updated_at = now() where id = p_id returning id into rid;
  end if;
  perform public.write_admin_audit(actor, 'saved_reply_saved', 'Configuration', 'saved_reply', rid::text,
    case when old_.id is null then null else jsonb_build_object('title', old_.title, 'followUp', old_.follow_up) end,
    jsonb_build_object('title', btrim(p_title), 'followUp', coalesce(p_follow_up, 'none')), reason_);
  return jsonb_build_object('ok', true, 'id', rid);
end $$;

-- X17: the messages customers get when something happens (one per booking event).
create function public.staff_templates_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'templates_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'templates_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'templates_viewed', 'Configuration');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('event', m.event_kind, 'type', t.type, 'typeLabel', t.label, 'title', m.title, 'body', m.body,
        'audience', m.audience, 'required', t.critical, 'channels', case when t.critical then 'In app and email' else 'In app' end,
        'defaultOn', t.default_in_app, 'version', m.version, 'changedAt', m.changed_at)
      order by t.critical desc, t.label, m.event_kind)
      from public.notification_event_map m join public.notification_types t on t.type = m.type), '[]'::jsonb));
end $$;

-- X17: publish new wording for a message. Required messages (always sent, even when a customer turns
-- notifications off) can't be turned off; for the others p_default_on sets whether new customers get them.
create function public.staff_template_save(p_event text, p_title text, p_body text, p_default_on boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'template_saved', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  m public.notification_event_map;
  t public.notification_types;
  title_ text := btrim(coalesce(p_title, ''));
  body_ text := btrim(coalesce(p_body, ''));
  words_changed boolean;
  switch_changed boolean;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'reason required', 'reason_required');
  end if;
  select * into m from public.notification_event_map where event_kind = p_event;
  if m.event_kind is null then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'not found', 'not_found');
  end if;
  select * into t from public.notification_types where type = m.type;
  if char_length(title_) not between 1 and 80 or char_length(body_) not between 1 and 300 then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'invalid template', 'invalid_request');
  end if;
  if t.critical and p_default_on is false then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'required message', 'required_message');
  end if;
  words_changed := title_ is distinct from m.title or body_ is distinct from m.body;
  switch_changed := p_default_on is not null and not t.critical and p_default_on is distinct from t.default_in_app;
  if not words_changed and not switch_changed then
    return public.mp_refuse(actor, 'template_saved', 'Configuration', 'template', p_event, 'no change', 'no_change');
  end if;
  if words_changed then
    update public.notification_event_map set title = title_, body = body_, version = version + 1, changed_at = now(), changed_by = actor
     where event_kind = p_event;
  end if;
  if switch_changed then
    update public.notification_types set default_in_app = p_default_on where type = t.type;
  end if;
  perform public.write_admin_audit(actor, 'template_saved', 'Configuration', 'template', p_event,
    jsonb_build_object('title', m.title, 'body', m.body, 'version', m.version, 'defaultOn', t.default_in_app),
    jsonb_build_object('title', title_, 'body', body_, 'version', m.version + case when words_changed then 1 else 0 end,
      'defaultOn', case when switch_changed then p_default_on else t.default_in_app end), reason_);
  return jsonb_build_object('ok', true, 'version', m.version + case when words_changed then 1 else 0 end);
end $$;

-- D1: an Admin finishes a request from support. The person who sent it gets an alert with the reply.
create function public.staff_admin_request_done(p_id uuid, p_reply text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_request_done', 'Staff');
  actor uuid := (authz ->> 'staff')::uuid;
  reply_ text := btrim(coalesce(p_reply, ''));
  r public.staff_admin_requests;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'admin_request_done', 'Staff', 'admin_request', p_id::text, 'admin only', 'forbidden');
  end if;
  select * into r from public.staff_admin_requests where id = p_id for update;
  if r.id is null then
    return public.mp_refuse(actor, 'admin_request_done', 'Staff', 'admin_request', p_id::text, 'not found', 'not_found');
  end if;
  if not public.mp_reason_ok(reply_) then
    return public.mp_refuse(actor, 'admin_request_done', 'Staff', 'admin_request', p_id::text, 'reply required', 'reason_required');
  end if;
  if r.status not in ('sent', 'in_progress') then
    return public.mp_refuse(actor, 'admin_request_done', 'Staff', 'admin_request', p_id::text, 'already finished', 'invalid_state');
  end if;
  update public.staff_admin_requests set status = 'done', updated_at = now() where id = p_id;
  perform public.staff_alert(r.from_user, 'Admin finished your request: ' || r.title, null);
  perform public.write_admin_audit(actor, 'admin_request_done', 'Staff', 'admin_request', p_id::text,
    jsonb_build_object('status', r.status), jsonb_build_object('status', 'done'), reply_);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.staff_admin_overview(), public.staff_admin_analytics(integer), public.staff_support_config(),
  public.staff_support_config_save(text, jsonb, text), public.staff_holiday_save(date, text, boolean, text),
  public.staff_routing_overview(), public.staff_category_routes_save(jsonb, text), public.staff_admin_people(),
  public.staff_admin_invite(text, text, text, text, text, uuid, integer, text[]),
  public.staff_member_update(uuid, jsonb, text), public.staff_member_access(uuid, boolean, text),
  public.staff_saved_replies_list(), public.staff_saved_reply_save(uuid, text, text, text, boolean, text),
  public.staff_templates_list(), public.staff_template_save(text, text, text, boolean, text),
  public.staff_admin_request_done(uuid, text) from public, anon;
grant execute on function public.staff_admin_overview(), public.staff_admin_analytics(integer), public.staff_support_config(),
  public.staff_support_config_save(text, jsonb, text), public.staff_holiday_save(date, text, boolean, text),
  public.staff_routing_overview(), public.staff_category_routes_save(jsonb, text), public.staff_admin_people(),
  public.staff_admin_invite(text, text, text, text, text, uuid, integer, text[]),
  public.staff_member_update(uuid, jsonb, text), public.staff_member_access(uuid, boolean, text),
  public.staff_saved_replies_list(), public.staff_saved_reply_save(uuid, text, text, text, boolean, text),
  public.staff_templates_list(), public.staff_template_save(text, text, text, boolean, text),
  public.staff_admin_request_done(uuid, text) to authenticated;

-- =============================================================================================
-- Prompt 3, part 2: Admin marketplace, moderation, privacy, feature switches and message history.
-- All admin-only reads and writes go through staff assertions; history tables are append-only.
-- =============================================================================================
alter table public.platform_config
  drop constraint if exists platform_config_owner_fee_bps_check,
  drop constraint if exists platform_config_service_fee_bps_check,
  add constraint platform_config_owner_fee_bps_check check (owner_fee_bps between 0 and 2200),
  add constraint platform_config_service_fee_bps_check check (service_fee_bps between 0 and 2200),
  add constraint platform_config_total_take_rate_check check (owner_fee_bps + service_fee_bps <= 2200),
  add column damage_waiver_fee_bps integer not null default 1000 check (damage_waiver_fee_bps between 0 and 3000),
  add column damage_waiver_cap_cents integer not null default 5000 check (damage_waiver_cap_cents between 0 and 50000),
  add column listing_request_hours integer not null default 12 check (listing_request_hours between 1 and 48),
  add column listing_id_check_over_cents integer not null default 50000 check (listing_id_check_over_cents between 0 and 1000000),
  add column listing_max_delivery_distance_miles integer not null default 25 check (listing_max_delivery_distance_miles between 1 and 100),
  add column listing_max_setup_fee_cents integer not null default 10000 check (listing_max_setup_fee_cents between 0 and 50000);

alter table public.categories
  add column id_check_threshold_cents integer not null default 50000
    check (id_check_threshold_cents between 0 and 1000000);

-- max_discount_bps stays as configured (up to 99%, migration 20270103120000_discount_max_99).

alter table public.profiles
  add column date_of_birth date,
  add column about_you text check (about_you in ('woman', 'man', 'non_binary', 'self_described', 'prefer_not_to_say'));

create table public.banned_listing_items (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 100),
  keywords text not null check (char_length(btrim(keywords)) between 2 and 500),
  updated_at timestamptz not null default now()
);
alter table public.banned_listing_items enable row level security;
revoke all on public.banned_listing_items from public, anon, authenticated;

create table public.admin_promotions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9_-]{3,30}$'),
  kind text not null check (kind in ('percent', 'credit')),
  value integer not null check (value > 0),
  budget_cents integer not null check (budget_cents > 0),
  spent_cents integer not null default 0 check (spent_cents between 0 and budget_cents),
  uses integer not null default 0 check (uses >= 0),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  status text not null default 'active' check (status in ('scheduled', 'active', 'ended')),
  payer text not null default 'ybuy' check (payer = 'ybuy'),
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);
alter table public.admin_promotions enable row level security;
revoke all on public.admin_promotions from public, anon, authenticated;

create table public.notification_template_versions (
  event_kind text not null references public.notification_event_map (event_kind),
  version integer not null check (version > 0),
  title text not null,
  body text not null,
  changed_at timestamptz not null,
  changed_by uuid references auth.users (id),
  reason text,
  primary key (event_kind, version)
);
alter table public.notification_template_versions enable row level security;
revoke all on public.notification_template_versions from public, anon, authenticated;
insert into public.notification_template_versions (event_kind, version, title, body, changed_at, changed_by, reason)
  select event_kind, version, title, body, coalesce(changed_at, now()), changed_by, 'Original template'
  from public.notification_event_map;

create function public.notification_template_version_capture()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.title is distinct from old.title or new.body is distinct from old.body then
    insert into public.notification_template_versions (event_kind, version, title, body, changed_at, changed_by)
    values (new.event_kind, new.version, new.title, new.body, coalesce(new.changed_at, now()), new.changed_by)
    on conflict (event_kind, version) do nothing;
  end if;
  return new;
end $$;
create trigger notification_template_version_after_update
  after update of title, body on public.notification_event_map
  for each row execute function public.notification_template_version_capture();
revoke all on function public.notification_template_version_capture() from public, anon, authenticated;

create or replace function public.staff_templates_list()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'templates_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'templates_viewed', 'Configuration', null, null, 'admin only', 'forbidden');
  end if;
  perform public.write_admin_audit(actor, 'templates_viewed', 'Configuration');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('event', m.event_kind, 'type', t.type, 'typeLabel', t.label, 'title', m.title, 'body', m.body,
        'audience', m.audience, 'required', t.critical, 'channels', case when t.critical then 'In app and email' else 'In app' end,
        'defaultOn', t.default_in_app, 'version', m.version, 'changedAt', m.changed_at,
        'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'title', v.title, 'body', v.body,
          'changedAt', v.changed_at, 'reason', v.reason) order by v.version desc), '[]'::jsonb)
          from public.notification_template_versions v where v.event_kind = m.event_kind))
      order by t.critical desc, t.label, m.event_kind)
      from public.notification_event_map m join public.notification_types t on t.type = m.type), '[]'::jsonb));
end $$;

create function public.staff_template_restore(p_event text, p_version integer, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'template_restored', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  m public.notification_event_map;
  v public.notification_template_versions;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'template_restored', 'Configuration', 'template', p_event, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'template_restored', 'Configuration', 'template', p_event, 'reason required', 'reason_required');
  end if;
  select * into m from public.notification_event_map where event_kind = p_event for update;
  select * into v from public.notification_template_versions where event_kind = p_event and version = p_version;
  if m.event_kind is null or v.event_kind is null then
    return public.mp_refuse(actor, 'template_restored', 'Configuration', 'template', p_event, 'version not found', 'not_found');
  end if;
  if m.title = v.title and m.body = v.body then
    return public.mp_refuse(actor, 'template_restored', 'Configuration', 'template', p_event, 'no change', 'no_change');
  end if;
  update public.notification_event_map set title = v.title, body = v.body,
    version = m.version + 1, changed_at = now(), changed_by = actor where event_kind = p_event;
  perform public.write_admin_audit(actor, 'template_restored', 'Configuration', 'template', p_event,
    jsonb_build_object('version', m.version, 'title', m.title, 'body', m.body),
    jsonb_build_object('restoredFrom', p_version, 'version', m.version + 1, 'title', v.title, 'body', v.body), reason_);
  return jsonb_build_object('ok', true, 'version', m.version + 1);
end $$;

create function public.staff_admin_console_data(p_view text, p_query text default '')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'admin_console_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  min_group integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'admin_console_viewed', 'Configuration', 'admin_view', p_view, 'admin only', 'forbidden');
  end if;
  if p_view not in ('fees', 'listing-rules', 'accounts', 'moderation', 'categories', 'discounts', 'who-uses-ybuy', 'roles', 'switches', 'privacy') then
    return public.mp_refuse(actor, 'admin_console_viewed', 'Configuration', 'admin_view', p_view, 'invalid view', 'invalid_request');
  end if;
  select * into cfg from public.platform_config limit 1;
  perform public.write_admin_audit(actor, 'admin_console_viewed', 'Configuration', 'admin_view', p_view);

  if p_view in ('fees', 'listing-rules', 'privacy') then
    return jsonb_build_object('ok', true, 'config', case p_view
      when 'fees' then jsonb_build_object('ownerFeeBps', cfg.owner_fee_bps, 'renterFeeBps', cfg.service_fee_bps,
        'waiverFeeBps', cfg.damage_waiver_fee_bps, 'waiverCapCents', cfg.damage_waiver_cap_cents,
        'weeklyMinDays', cfg.weekly_discount_min_days, 'monthlyMinDays', cfg.monthly_discount_min_days,
        'maxDiscountPercent', cfg.max_discount_bps / 100)
      when 'listing-rules' then jsonb_build_object('minPhotos', cfg.min_listing_photos, 'maxPhotos', cfg.max_listing_photos,
        'maxOpenDays', cfg.listing_max_open_days, 'requestHours', cfg.listing_request_hours,
        'idCheckOverCents', cfg.listing_id_check_over_cents, 'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
        'maxRadiusMiles', cfg.listing_max_delivery_distance_miles, 'maxSetupFeeCents', cfg.listing_max_setup_fee_cents)
      else jsonb_build_object('retentionYears', cfg.support_retention_years, 'piiRoles', cfg.support_pii_roles,
        'aboutYou', cfg.support_about_you, 'minGroup', cfg.demographics_min_group) end);
  elsif p_view = 'accounts' then
    return jsonb_build_object('ok', true, 'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id,
        'name', coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'YBuy member'),
        'usesYBuyAs', case when p.owner_enabled_at is not null then 'Renter and owner' else 'Renter' end,
        'joinedAt', u.created_at,
        'verified', jsonb_build_object('email', u.email_confirmed_at is not null, 'phone', u.phone_confirmed_at is not null,
          'id', exists(select 1 from public.id_checks i where i.user_id = u.id and i.status = 'approved'),
          'age', p.date_of_birth is not null and date_part('year', age(current_date, p.date_of_birth)) >= 18),
        'openCases', (select count(*) from public.support_requests s where s.user_id = u.id and s.status in ('open', 'waiting') and s.merged_into is null),
        'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = u.id), 'active'),
        'warned', exists(select 1 from public.account_restrictions r where r.user_id = u.id and r.warned_at is not null),
        'payoutsBlocked', coalesce((select r.payouts_blocked from public.account_restrictions r where r.user_id = u.id), false))
        order by u.created_at desc)
      from (select au.* from auth.users au where coalesce(p_query, '') = ''
        or au.id::text ilike '%' || p_query || '%' or exists (select 1 from public.profiles px
          where px.id = au.id and concat_ws(' ', px.first_name, px.last_name) ilike '%' || p_query || '%')
        order by au.created_at desc limit 200) u join public.profiles p on p.id = u.id), '[]'::jsonb));
  elsif p_view = 'moderation' then
    return jsonb_build_object('ok', true, 'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'item', l.title, 'owner', public.dashboard_person_name(l.owner_id),
        'category', coalesce(c.name, 'Other'), 'reason', coalesce(l.review_note, 'Held for review'),
        'photos', (select count(*) from public.listing_photos ph where ph.listing_id = l.id),
        'createdAt', l.created_at, 'status', l.status::text,
        'lastReview', (select jsonb_build_object('action', e.action, 'reason', e.reason, 'at', e.created_at)
          from public.listing_review_events e where e.listing_id = l.id order by e.id desc limit 1))
        order by l.created_at)
      from public.listings l left join public.categories c on c.id = l.category_id where l.status = 'pending_review'), '[]'::jsonb),
      'reviewEvents', coalesce((
        select jsonb_agg(jsonb_build_object('id', recent.id, 'item', recent.item, 'owner', recent.owner,
          'action', recent.action, 'reason', recent.reason, 'createdAt', recent.created_at) order by recent.id desc)
        from (
          select e.id, l.title as item, public.dashboard_person_name(l.owner_id) as owner,
            e.action, e.reason, e.created_at
          from public.listing_review_events e join public.listings l on l.id = e.listing_id
          order by e.id desc limit 200
        ) recent
      ), '[]'::jsonb));
  elsif p_view = 'categories' then
    return jsonb_build_object('ok', true,
      'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'liveListings',
        (select count(*) from public.listings l where l.category_id = c.id and l.status = 'published'),
        'idCheckThresholdCents', c.id_check_threshold_cents, 'active', c.is_active) order by c.sort_order, c.name)
        from public.categories c), '[]'::jsonb),
      'bannedItems', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'keywords', b.keywords)
        order by b.name) from public.banned_listing_items b), '[]'::jsonb));
  elsif p_view = 'discounts' then
    return jsonb_build_object('ok', true,
      'promotions', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code, 'kind', p.kind,
        'value', p.value, 'budgetCents', p.budget_cents, 'spentCents', p.spent_cents, 'uses', p.uses,
        'endsAt', p.ends_at, 'status', p.status) order by p.created_at desc) from public.admin_promotions p), '[]'::jsonb),
      'campaigns', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'points', c.points,
        'startsAt', c.starts_at, 'endsAt', c.ends_at, 'status', c.status) order by c.created_at desc)
        from public.reward_campaigns c), '[]'::jsonb));
  elsif p_view = 'who-uses-ybuy' then
    min_group := cfg.demographics_min_group;
    return jsonb_build_object('ok', true, 'minimumGroup', min_group, 'aboutYou', cfg.support_about_you,
      'members', (select count(*) from public.profiles),
      'ageBands', coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'count', b.n,
        'percent', round(100.0 * b.n / nullif((select count(*) from public.profiles), 0), 1)) order by b.ordinal)
        from (select x.label, x.ordinal, count(*)::integer n from public.profiles p cross join lateral (
          select case when age_years < 25 then '18–24' when age_years < 35 then '25–34' when age_years < 45 then '35–44'
            when age_years < 55 then '45–54' when age_years < 65 then '55–64' else '65 and over' end label,
            case when age_years < 25 then 1 when age_years < 35 then 2 when age_years < 45 then 3
              when age_years < 55 then 4 when age_years < 65 then 5 else 6 end ordinal,
            age_years from (select date_part('year', age(current_date, p.date_of_birth))::integer age_years) a
        ) x where p.date_of_birth is not null and x.age_years >= 18 group by x.label, x.ordinal having count(*) >= min_group) b), '[]'::jsonb),
      'aboutYouGroups', coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'count', b.n,
        'percent', round(100.0 * b.n / nullif((select count(*) from public.profiles where about_you is not null), 0), 1)) order by b.label)
        from (select p.about_you label, count(*)::integer n from public.profiles p where p.about_you is not null
          group by p.about_you having count(*) >= min_group) b), '[]'::jsonb),
      'answered', coalesce((select round(100.0 * count(*) / nullif((select count(*) from public.profiles), 0), 1)
        from public.profiles where about_you is not null), 0));
  elsif p_view = 'switches' then
    return jsonb_build_object('ok', true, 'items', coalesce((select jsonb_agg(jsonb_build_object('key', f.key,
      'enabled', f.enabled, 'environment', f.environment, 'rolloutPercent', f.rollout_percent,
      'emergencyOff', f.emergency_off, 'emergencyReason', f.emergency_reason) order by f.key)
      from public.feature_flags f), '[]'::jsonb));
  end if;
  return jsonb_build_object('ok', true, 'items', '[]'::jsonb);
end $$;

create function public.staff_admin_console_save(
  p_view text, p_action text, p_id text, p_payload jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'admin_console_changed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  cfg public.platform_config;
  before_ jsonb;
  after_ jsonb;
  account_id uuid;
  category_id uuid;
  status_ text;
  flag public.feature_flags;
  item_id uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, p_id, 'admin only', 'forbidden');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, p_id, 'reason required', 'reason_required');
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, p_id, 'invalid request', 'invalid_request');
  end if;

  if p_action = 'settings' and p_view in ('fees', 'listing-rules', 'privacy') then
    select * into cfg from public.platform_config limit 1;
    if p_view = 'fees' then
      before_ := jsonb_build_object('ownerFeeBps', cfg.owner_fee_bps, 'renterFeeBps', cfg.service_fee_bps,
        'waiverFeeBps', cfg.damage_waiver_fee_bps, 'waiverCapCents', cfg.damage_waiver_cap_cents,
        'weeklyMinDays', cfg.weekly_discount_min_days, 'monthlyMinDays', cfg.monthly_discount_min_days,
        'maxDiscountPercent', cfg.max_discount_bps / 100);
      after_ := before_ || p_payload;
      if exists(select 1 from jsonb_object_keys(p_payload) k where not before_ ? k)
        or (after_ ->> 'ownerFeeBps')::integer not between 0 and 2200
        or (after_ ->> 'renterFeeBps')::integer not between 0 and 2200
        or (after_ ->> 'ownerFeeBps')::integer + (after_ ->> 'renterFeeBps')::integer > 2200
        or (after_ ->> 'waiverFeeBps')::integer not between 0 and 3000
        or (after_ ->> 'waiverCapCents')::integer not between 0 and 50000
        or (after_ ->> 'weeklyMinDays')::integer not between 2 and 14
        or (after_ ->> 'monthlyMinDays')::integer not between 14 and 60
        or (after_ ->> 'monthlyMinDays')::integer <= (after_ ->> 'weeklyMinDays')::integer
        or (after_ ->> 'maxDiscountPercent')::integer not between 1 and 99 then
        return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', 'fees', null, 'invalid fee settings', 'invalid_request');
      end if;
      update public.platform_config set owner_fee_bps = (after_ ->> 'ownerFeeBps')::integer,
        service_fee_bps = (after_ ->> 'renterFeeBps')::integer,
        damage_waiver_fee_bps = (after_ ->> 'waiverFeeBps')::integer,
        damage_waiver_cap_cents = (after_ ->> 'waiverCapCents')::integer,
        weekly_discount_min_days = (after_ ->> 'weeklyMinDays')::integer,
        monthly_discount_min_days = (after_ ->> 'monthlyMinDays')::integer,
        max_discount_bps = (after_ ->> 'maxDiscountPercent')::integer * 100, updated_at = now();
    elsif p_view = 'listing-rules' then
      before_ := jsonb_build_object('minPhotos', cfg.min_listing_photos, 'maxPhotos', cfg.max_listing_photos,
        'maxOpenDays', cfg.listing_max_open_days, 'requestHours', cfg.listing_request_hours,
        'idCheckOverCents', cfg.listing_id_check_over_cents, 'maxDeliveryFeeCents', cfg.max_delivery_fee_cents,
        'maxRadiusMiles', cfg.listing_max_delivery_distance_miles, 'maxSetupFeeCents', cfg.listing_max_setup_fee_cents);
      after_ := before_ || p_payload;
      if exists(select 1 from jsonb_object_keys(p_payload) k where not before_ ? k)
        or (after_ ->> 'minPhotos')::integer not between 1 and 8
        or (after_ ->> 'maxPhotos')::integer not between 1 and 20
        or (after_ ->> 'minPhotos')::integer > (after_ ->> 'maxPhotos')::integer
        or (after_ ->> 'maxOpenDays')::integer not between 7 and 365
        or (after_ ->> 'requestHours')::integer not between 1 and 48
        or (after_ ->> 'idCheckOverCents')::integer not between 0 and 1000000
        or (after_ ->> 'maxDeliveryFeeCents')::integer not between 0 and 20000
        or (after_ ->> 'maxRadiusMiles')::integer not between 1 and 100
        or (after_ ->> 'maxSetupFeeCents')::integer not between 0 and 50000 then
        return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', 'listing-rules', null, 'invalid listing rules', 'invalid_request');
      end if;
      update public.platform_config set min_listing_photos = (after_ ->> 'minPhotos')::integer,
        max_listing_photos = (after_ ->> 'maxPhotos')::integer,
        listing_max_open_days = (after_ ->> 'maxOpenDays')::integer,
        listing_request_hours = (after_ ->> 'requestHours')::integer,
        listing_id_check_over_cents = (after_ ->> 'idCheckOverCents')::integer,
        max_delivery_fee_cents = (after_ ->> 'maxDeliveryFeeCents')::integer,
        listing_max_delivery_distance_miles = (after_ ->> 'maxRadiusMiles')::integer,
        listing_max_setup_fee_cents = (after_ ->> 'maxSetupFeeCents')::integer, updated_at = now();
    else
      before_ := jsonb_build_object('retentionYears', cfg.support_retention_years, 'piiRoles', cfg.support_pii_roles,
        'aboutYou', cfg.support_about_you, 'minGroup', cfg.demographics_min_group);
      after_ := before_ || p_payload;
      if exists(select 1 from jsonb_object_keys(p_payload) k where not before_ ? k)
        or (after_ ->> 'retentionYears')::integer not between 1 and 10
        or (after_ ->> 'minGroup')::integer not between 5 and 100
        or jsonb_typeof(after_ -> 'piiRoles') <> 'array'
        or exists(select 1 from jsonb_array_elements_text(after_ -> 'piiRoles') r where r not in ('supervisor', 'trust', 'admin'))
        or jsonb_typeof(after_ -> 'aboutYou') <> 'boolean' then
        return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', 'privacy', null, 'invalid privacy settings', 'invalid_request');
      end if;
      update public.platform_config set support_retention_years = (after_ ->> 'retentionYears')::integer,
        support_pii_roles = array(select distinct jsonb_array_elements_text(after_ -> 'piiRoles')),
        support_about_you = (after_ ->> 'aboutYou')::boolean,
        demographics_min_group = (after_ ->> 'minGroup')::integer, updated_at = now();
    end if;
    if after_ = before_ then
      return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, null, 'no change', 'no_change');
    end if;
    perform public.write_admin_audit(actor, 'admin_console_changed', 'Configuration', 'platform_config', p_view, before_, after_, reason_);
    return jsonb_build_object('ok', true);
  elsif p_action = 'account_status' and p_view = 'accounts' then
    account_id := p_id::uuid;
    status_ := p_payload ->> 'status';
    if account_id = actor or not exists(select 1 from public.profiles where id = account_id)
      or status_ not in ('active', 'warned', 'restricted', 'suspended')
      or jsonb_typeof(p_payload -> 'payoutsBlocked') <> 'boolean' then
      return public.mp_refuse(actor, 'admin_account_changed', 'Customers', 'account', p_id, 'invalid account status', 'invalid_request');
    end if;
    select coalesce(to_jsonb(r), jsonb_build_object('status', 'active', 'payouts_blocked', false, 'listings_hidden', false))
      into before_ from public.account_restrictions r where r.user_id = account_id;
    if before_ is null then before_ := jsonb_build_object('status', 'active', 'payouts_blocked', false, 'listings_hidden', false); end if;
    perform public.trust_set_account(actor, account_id, status_, null, (p_payload ->> 'payoutsBlocked')::boolean,
      status_ = 'suspended', reason_);
    select to_jsonb(r) into after_ from public.account_restrictions r where r.user_id = account_id;
    perform public.write_admin_audit(actor, 'admin_account_changed', 'Customers', 'account', p_id, before_, after_, reason_);
    return jsonb_build_object('ok', true);
  elsif p_action = 'category' and p_view = 'categories' then
    category_id := p_id::uuid;
    if not exists(select 1 from public.categories where id = category_id)
      or (p_payload ->> 'idCheckThresholdCents')::integer not between 0 and 1000000
      or jsonb_typeof(p_payload -> 'active') <> 'boolean' then
      return public.mp_refuse(actor, 'category_changed', 'Categories', 'category', p_id, 'invalid category', 'invalid_request');
    end if;
    select jsonb_build_object('idCheckThresholdCents', id_check_threshold_cents, 'active', is_active)
      into before_ from public.categories where id = category_id for update;
    after_ := jsonb_build_object('idCheckThresholdCents', (p_payload ->> 'idCheckThresholdCents')::integer, 'active', (p_payload ->> 'active')::boolean);
    if before_ = after_ then return public.mp_refuse(actor, 'category_changed', 'Categories', 'category', p_id, 'no change', 'no_change'); end if;
    update public.categories set id_check_threshold_cents = (after_ ->> 'idCheckThresholdCents')::integer,
      is_active = (after_ ->> 'active')::boolean where id = category_id;
    perform public.write_admin_audit(actor, 'category_changed', 'Categories', 'category', p_id, before_, after_, reason_);
    return jsonb_build_object('ok', true);
  elsif p_action = 'banned_item' and p_view = 'categories' then
    if char_length(btrim(coalesce(p_payload ->> 'name', ''))) not between 2 and 100
      or char_length(btrim(coalesce(p_payload ->> 'keywords', ''))) not between 2 and 500 then
      return public.mp_refuse(actor, 'banned_item_saved', 'Categories', 'banned_item', p_id, 'invalid banned item', 'invalid_request');
    end if;
    if coalesce(p_id, '') = '' then
      insert into public.banned_listing_items (name, keywords) values (btrim(p_payload ->> 'name'), btrim(p_payload ->> 'keywords'))
        returning id into item_id;
      after_ := jsonb_build_object('name', btrim(p_payload ->> 'name'), 'keywords', btrim(p_payload ->> 'keywords'));
    else
      item_id := p_id::uuid;
      select jsonb_build_object('name', name, 'keywords', keywords) into before_ from public.banned_listing_items where id = item_id for update;
      if before_ is null then return public.mp_refuse(actor, 'banned_item_saved', 'Categories', 'banned_item', p_id, 'not found', 'not_found'); end if;
      after_ := jsonb_build_object('name', btrim(p_payload ->> 'name'), 'keywords', btrim(p_payload ->> 'keywords'));
      update public.banned_listing_items set name = after_ ->> 'name', keywords = after_ ->> 'keywords', updated_at = now() where id = item_id;
    end if;
    perform public.write_admin_audit(actor, 'banned_item_saved', 'Categories', 'banned_item', item_id::text, before_, after_, reason_);
    return jsonb_build_object('ok', true, 'id', item_id);
  elsif p_action = 'promo_create' and p_view = 'discounts' then
    if char_length(btrim(coalesce(p_payload ->> 'code', ''))) not between 3 and 30
      or (p_payload ->> 'code') !~ '^[A-Za-z0-9_-]+$'
      or p_payload ->> 'kind' not in ('percent', 'credit')
      or (p_payload ->> 'value')::integer <= 0
      or (p_payload ->> 'budgetCents')::integer <= 0 then
      return public.mp_refuse(actor, 'promotion_created', 'Promotions', 'promotion', null, 'invalid promotion', 'invalid_request');
    end if;
    insert into public.admin_promotions (code, kind, value, budget_cents, ends_at, status, payer)
    values (upper(btrim(p_payload ->> 'code')), p_payload ->> 'kind', (p_payload ->> 'value')::integer,
      (p_payload ->> 'budgetCents')::integer, nullif(p_payload ->> 'endsAt', '')::timestamptz, 'active', 'ybuy')
    returning id into item_id;
    perform public.write_admin_audit(actor, 'promotion_created', 'Promotions', 'promotion', item_id::text, null,
      jsonb_build_object('code', upper(btrim(p_payload ->> 'code')), 'kind', p_payload ->> 'kind',
        'value', (p_payload ->> 'value')::integer, 'payer', 'YBuy'), reason_);
    return jsonb_build_object('ok', true, 'id', item_id);
  elsif p_action = 'promo_end' and p_view = 'discounts' then
    item_id := p_id::uuid;
    update public.admin_promotions set status = 'ended', ends_at = now()
      where id = item_id and status = 'active';
    if not found then return public.mp_refuse(actor, 'promotion_ended', 'Promotions', 'promotion', p_id, 'not active', 'invalid_state'); end if;
    perform public.write_admin_audit(actor, 'promotion_ended', 'Promotions', 'promotion', p_id, null,
      jsonb_build_object('status', 'ended'), reason_);
    return jsonb_build_object('ok', true);
  elsif p_action = 'switch' and p_view = 'switches' then
    select * into flag from public.feature_flags where key = p_id for update;
    if flag.key is null or jsonb_typeof(p_payload -> 'enabled') <> 'boolean'
      or p_payload ->> 'environment' not in ('all', 'development', 'staging', 'production')
      or (p_payload ->> 'rolloutPercent')::integer not between 0 and 100 then
      return public.mp_refuse(actor, 'flag_changed', 'Feature flags', 'feature_flag', p_id, 'invalid feature flag', 'invalid_request');
    end if;
    before_ := to_jsonb(flag);
    update public.feature_flags set enabled = (p_payload ->> 'enabled')::boolean,
      environment = p_payload ->> 'environment', rollout_percent = (p_payload ->> 'rolloutPercent')::integer,
      emergency_off = false, emergency_reason = null, updated_at = now() where key = p_id;
    select to_jsonb(f) into after_ from public.feature_flags f where f.key = p_id;
    if before_ = after_ then return public.mp_refuse(actor, 'flag_changed', 'Feature flags', 'feature_flag', p_id, 'no change', 'no_change'); end if;
    perform public.write_admin_audit(actor, 'flag_changed', 'Feature flags', 'feature_flag', p_id, before_, after_, reason_);
    return jsonb_build_object('ok', true);
  end if;
  return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, p_id, 'invalid action', 'invalid_request');
exception when invalid_text_representation or numeric_value_out_of_range or check_violation or unique_violation then
  return public.mp_refuse(actor, 'admin_console_changed', 'Configuration', p_view, p_id, 'invalid or duplicate value', 'invalid_request');
end $$;

create function public.staff_admin_job_run(p_job text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'health_job_run', 'System health');
  actor uuid := (authz ->> 'staff')::uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  applied integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if authz ->> 'role' <> 'super_admin' then
    return public.mp_refuse(actor, 'health_job_run', 'System health', 'cron_job', p_job, 'admin only', 'forbidden');
  end if;
  if p_job <> 'apply-config-versions' then
    return public.mp_refuse(actor, 'health_job_run', 'System health', 'cron_job', p_job, 'job not available', 'invalid_request');
  end if;
  if not public.mp_reason_ok(reason_) then
    return public.mp_refuse(actor, 'health_job_run', 'System health', 'cron_job', p_job, 'reason required', 'reason_required');
  end if;
  applied := public.config_apply_due_versions();
  perform public.write_admin_audit(actor, 'health_job_run', 'System health', 'cron_job', p_job,
    null, jsonb_build_object('applied', applied), reason_);
  return jsonb_build_object('ok', true, 'applied', applied);
end $$;

revoke all on function public.staff_admin_console_data(text, text),
  public.staff_admin_console_save(text, text, text, jsonb, text),
  public.staff_template_restore(text, integer, text), public.staff_admin_job_run(text, text) from public, anon;
grant execute on function public.staff_admin_console_data(text, text),
  public.staff_admin_console_save(text, text, text, jsonb, text),
  public.staff_template_restore(text, integer, text), public.staff_admin_job_run(text, text) to authenticated;


-- ============================================================================================
-- Customer help experience (C1–C6).
-- ============================================================================================

create or replace function public.submit_support_request(
  p_kind text, p_topic text, p_message text, p_booking uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  b public.bookings;
  r public.support_requests;
  mail text;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config limit 1;
  if p_kind not in ('contact', 'problem')
     or char_length(btrim(coalesce(p_topic, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_message, ''))) not between 1 and cfg.support_message_max_chars then
    perform public.raise_code('invalid_request', jsonb_build_object('max', cfg.support_message_max_chars));
  end if;
  if p_booking is not null then
    select * into b from public.bookings where id = p_booking;
    if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  end if;
  if (select count(*) from public.support_requests s where s.user_id = me
       and s.created_at > now() - interval '1 hour') >= cfg.support_rate_limit_per_hour then
    perform public.raise_code('rate_limited');
  end if;
  select u.email into mail from auth.users u where u.id = me;
  insert into public.support_requests (user_id, kind, topic, message, booking_id, reply_email)
  values (me, p_kind, btrim(p_topic), btrim(p_message), p_booking, mail) returning * into r;
  return jsonb_build_object('id', r.id, 'publicCode', r.public_code, 'replyBy', r.respond_by);
end $$;

create or replace function public.submit_public_support_request(p_topic text, p_message text, p_email text, p_source text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  r public.support_requests;
  mail text := lower(btrim(coalesce(p_email, '')));
begin
  select * into cfg from public.platform_config limit 1;
  if char_length(btrim(coalesce(p_topic, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_message, ''))) not between 1 and cfg.support_message_max_chars
     or mail !~ '^[^@\s]+@[^@\s]+$' or char_length(mail) > 254
     or char_length(coalesce(p_source, '')) not between 8 and 128 then
    perform public.raise_code('invalid_request', jsonb_build_object('max', cfg.support_message_max_chars));
  end if;
  if (select count(*) from public.support_requests s where s.user_id is null
       and (s.source_hash = p_source or s.reply_email = mail)
       and s.created_at > now() - interval '1 hour') >= cfg.support_public_rate_limit_per_hour
     or (select count(*) from public.support_requests s where s.user_id is null
       and s.created_at > now() - interval '1 hour') >= cfg.support_public_global_per_hour then
    perform public.raise_code('rate_limited');
  end if;
  insert into public.support_requests (user_id, kind, topic, message, reply_email, source_hash)
  values (null, 'contact', btrim(p_topic), btrim(p_message), mail, p_source) returning * into r;
  return jsonb_build_object('id', r.id, 'publicCode', r.public_code, 'replyBy', r.respond_by);
end $$;

create or replace function public.customer_help(p_booking uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  return jsonb_build_object(
    'tickets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'publicCode', s.public_code, 'topic', s.topic, 'kind', s.kind,
        'status', case
          when s.stage in ('resolved', 'closed') then s.stage
          when s.stage like 'waiting%' and s.wait_party in (
            'customer',
            (select case when b.renter_id = s.user_id then 'renter' else 'owner' end
               from public.bookings b where b.id = s.booking_id)
          ) then 'waiting'
          else 'open'
        end,
        'replyBy', case when s.stage like 'waiting%' and s.wait_party in (
          'customer',
          (select case when b.renter_id = s.user_id then 'renter' else 'owner' end
             from public.bookings b where b.id = s.booking_id)
        ) then s.wait_until end,
        'message', s.message, 'createdAt', s.created_at)
        order by s.created_at desc)
      from public.support_requests s
      where s.user_id = me and (p_booking is null or s.booking_id = p_booking)), '[]'::jsonb),
    'disputes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'publicCode', d.public_code, 'bookingCode', b.public_code,
        'subject', d.subject, 'stage', d.stage, 'respondBy', d.respond_by,
        'decision', d.decision, 'decisionReason', d.decision_reason,
        'latestMessage', (select m.body from public.dispute_messages m
                           where m.dispute_id = d.id and not m.internal
                           order by m.created_at desc limit 1),
        'createdAt', d.created_at)
        order by d.created_at desc)
      from public.disputes d join public.bookings b on b.id = d.booking_id
      where (b.renter_id = me or b.owner_id = me)
        and (p_booking is null or d.booking_id = p_booking)), '[]'::jsonb));
end $$;

create or replace function public.my_support_thread(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
  party text;
  customer_status text;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select * into s from public.support_requests where id = p_ticket and user_id = me;
  if s.id is null then return null; end if;

  party := coalesce((select case when b.renter_id = s.user_id then 'renter' else 'owner' end
    from public.bookings b where b.id = s.booking_id), 'customer');
  customer_status := case
    when s.stage in ('resolved', 'closed') then s.stage
    when s.stage like 'waiting%' and s.wait_party in ('customer', party) then 'waiting'
    else 'open'
  end;
  return jsonb_build_object(
    'id', s.id, 'publicCode', s.public_code, 'topic', s.topic, 'kind', s.kind,
    'status', customer_status, 'replyBy', case when customer_status = 'waiting' then s.wait_until end,
    'createdAt', s.created_at, 'bookingId', s.booking_id,
    'bookingCode', (select b.public_code from public.bookings b where b.id = s.booking_id),
    'canReply', true,
    'canAppeal', s.stage = 'resolved' and s.decision is not null and s.appeal is null
      and s.appeal_until > now(),
    'appealUntil', s.appeal_until,
    'canRate', s.resolved_at is not null and not exists (
      select 1 from public.support_surveys v where v.ticket_id = s.id and v.score is not null),
    'hasRated', exists (select 1 from public.support_surveys v where v.ticket_id = s.id and v.score is not null),
    'messages', (select jsonb_agg(m order by m ->> 'at', m ->> 'id') from (
        select jsonb_build_object('id', s.id, 'at', s.created_at, 'from', 'customer', 'author', 'You', 'body', s.message) as m
        union all
        select jsonb_build_object('id', x.id, 'at', x.created_at,
          'from', x.author_role,
          'author', case when x.author_role = 'staff'
                         then coalesce(nullif(nullif(split_part(public.dashboard_person_name(x.author), ' ', 1), ''), 'Member')
                                       || ' from YBuy support', 'YBuy support')
                         else 'You' end,
          'body', x.body)
          from public.support_messages x
         where x.ticket_id = s.id and not x.internal
           and (x.author = me or x.author_role = 'staff' and
             -- Older replies (staff_case_action 'reply') have no to_party: they went to the case's customer.
             (x.to_party is null or x.to_party in ('customer', 'both', party)))) t));
end $$;

create or replace function public.my_support_reply(p_ticket uuid, p_body text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
  r public.support_requests;
  due public.support_requests;
  body_ text := btrim(coalesce(p_body, ''));
  max_chars integer;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select support_message_max_chars into max_chars from public.platform_config limit 1;
  if char_length(body_) not between 1 and coalesce(max_chars, 5000) then
    return jsonb_build_object('ok', false, 'code', 'invalid_message');
  end if;
  select * into s from public.support_requests where id = p_ticket and user_id = me for update;
  if s.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;

  if s.status = 'closed' then
    insert into public.support_requests (user_id, kind, topic, message, booking_id, case_type, category, channel)
    values (me, 'contact', s.topic, body_, s.booking_id, 'support', s.category, 'app')
    returning * into r;
    return jsonb_build_object('ok', true, 'ticketId', r.id, 'publicCode', r.public_code, 'newCase', true);
  end if;

  insert into public.support_messages (ticket_id, author, author_role, channel, body, internal, to_party)
  values (s.id, me, 'customer', 'in_app', body_, false, 'customer');
  if s.stage = 'resolved' then
    due := public.support_set_due(s, now());
  end if;
  update public.support_requests set stage = 'open', last_customer_at = now(),
    respond_by = case when s.stage = 'resolved' then due.respond_by else respond_by end,
    resolve_by = case when s.stage = 'resolved' then due.resolve_by else resolve_by end
   where id = s.id returning * into r;
  if r.assignee is not null and exists (
    select 1 from public.staff_members m where m.user_id = r.assignee and m.status = 'active'
  ) then
    perform public.staff_alert(r.assignee, 'Customer replied to ' || coalesce(r.public_code, 'a case'), r.id);
  end if;
  return jsonb_build_object('ok', true, 'ticketId', r.id, 'publicCode', r.public_code, 'newCase', false);
end $$;

create function public.my_support_appeal(p_ticket uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
  reviewer uuid;
  reason_ text := btrim(coalesce(p_reason, ''));
  original uuid;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if reason_ = '' then return jsonb_build_object('ok', false, 'code', 'reason_required'); end if;
  select * into s from public.support_requests where id = p_ticket and user_id = me for update;
  if s.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if s.stage <> 'resolved' or s.decision is null or s.appeal is not null
     or s.appeal_until is null or s.appeal_until <= now() then
    return jsonb_build_object('ok', false, 'code', 'appeal_unavailable');
  end if;
  original := nullif(s.decision ->> 'by', '')::uuid;
  select m.user_id into reviewer from public.staff_members m
   where m.role = 'admin' and m.status = 'active' and m.user_id is distinct from original
     and public.staff_can_see_case(s, m.user_id)
   order by (select count(*) from public.support_requests x
              where x.assignee = m.user_id and x.status in ('open', 'waiting')), m.user_id
   limit 1;
  if reviewer is null then return jsonb_build_object('ok', false, 'code', 'reviewer_unavailable'); end if;

  update public.support_requests set stage = 'appeal_review', assignee = reviewer,
    appeal = jsonb_build_object('by', me, 'byName', 'You', 'reason', reason_,
      'at', now(), 'reviewer', reviewer)
   where id = s.id;
  perform public.staff_alert(reviewer, 'A customer appealed a decision on ' || coalesce(s.public_code, 'a case'), s.id);
  return jsonb_build_object('ok', true, 'reviewerAssigned', true);
end $$;

create function public.my_support_rate(p_ticket uuid, p_score integer, p_comment text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  s public.support_requests;
  comment_ text := nullif(btrim(coalesce(p_comment, '')), '');
  changed integer;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_score is null or p_score not between 1 and 5 or char_length(coalesce(p_comment, '')) > 1000 then
    return jsonb_build_object('ok', false, 'code', 'invalid_rating');
  end if;
  select * into s from public.support_requests where id = p_ticket and user_id = me for update;
  if s.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if s.resolved_at is null then return jsonb_build_object('ok', false, 'code', 'not_resolved'); end if;

  insert into public.support_surveys (ticket_id, user_id, score, comment, responded_at)
  values (s.id, me, p_score, comment_, now())
  on conflict (ticket_id) do update
    set score = excluded.score, comment = excluded.comment, responded_at = now()
    where public.support_surveys.user_id = me and public.support_surveys.score is null;
  get diagnostics changed = row_count;
  if changed = 0 then return jsonb_build_object('ok', false, 'code', 'already_rated'); end if;
  return jsonb_build_object('ok', true);
end $$;

create function public.my_support_about_you()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  enabled boolean;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select support_about_you into enabled from public.platform_config limit 1;
  return jsonb_build_object('enabled', coalesce(enabled, false),
    'dateOfBirth', case when enabled then (select p.date_of_birth from public.profiles p where p.id = me) end,
    'aboutYou', case when enabled then (select p.about_you from public.profiles p where p.id = me) end);
end $$;

create function public.my_support_about_you_save(p_date_of_birth date, p_about_you text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  enabled boolean;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select support_about_you into enabled from public.platform_config limit 1;
  if not coalesce(enabled, false) then return jsonb_build_object('ok', false, 'code', 'feature_disabled'); end if;
  if p_date_of_birth > current_date or p_about_you not in ('woman', 'man', 'non_binary', 'self_described', 'prefer_not_to_say')
     and p_about_you is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  update public.profiles set date_of_birth = p_date_of_birth, about_you = p_about_you where id = me;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.customer_help(uuid), public.my_support_thread(uuid),
  public.my_support_reply(uuid, text), public.my_support_appeal(uuid, text),
  public.my_support_rate(uuid, integer, text), public.my_support_about_you(),
  public.my_support_about_you_save(date, text) from public, anon;
revoke all on function public.submit_support_request(text, text, text, uuid) from public, anon;
revoke all on function public.submit_public_support_request(text, text, text, text) from public;
grant execute on function public.customer_help(uuid), public.my_support_thread(uuid),
  public.my_support_reply(uuid, text), public.my_support_appeal(uuid, text),
  public.my_support_rate(uuid, integer, text), public.my_support_about_you(),
  public.my_support_about_you_save(date, text) to authenticated;
grant execute on function public.submit_support_request(text, text, text, uuid) to authenticated;
grant execute on function public.submit_public_support_request(text, text, text, text) to anon, authenticated;
