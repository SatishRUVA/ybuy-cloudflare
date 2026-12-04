-- =============================================================================================
-- Phase 13i corrections: keep the support inbox and review moderation RPCs usable with the
-- final portal contracts. Replaces two functions from 20261231000000_marketplace_support.sql:
-- a shadowed `assignee` variable in ticket assignment and an untyped array append in the
-- review-report flag trigger. No table data or rating value is edited here.
-- =============================================================================================

create or replace function public.review_report_flags()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config; n integer;
begin
  select * into cfg from public.platform_config;
  select count(*)::integer into n from public.review_reports where review_id = new.review_id;
  if n >= cfg.review_report_flag_threshold then
    update public.reviews r
       set flags = case when 'multiple_reports' = any (r.flags) then r.flags
                        else array_append(r.flags, 'multiple_reports'::text) end
     where r.id = new.review_id;
  end if;
  return new;
end $$;

create or replace function public.staff_ticket_action(
  p_ticket uuid, p_action text, p_reason text default null,
  p_code text default null, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'ticket_action', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.support_requests;
  cfg public.platform_config;
  payload jsonb := coalesce(p_payload, '{}'::jsonb);
  body text;
  channel text;
  tag text;
  target_assignee uuid;
  super_id uuid;
  cause text;
  survey_id uuid;
  survey_token uuid;
  notification_id bigint;
  before_state jsonb;
  after_state jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into s from public.support_requests where id = p_ticket for update;
  if s.id is null or not exists (select 1 from public.support_ticket_actions where name = p_action) then
    return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', p_ticket::text,
      coalesce(p_reason, 'invalid ticket action'), 'invalid_request');
  end if;
  if p_action in ('escalate', 'resolve') and (not public.mp_reason_ok(p_reason)
     or nullif(btrim(coalesce(p_code, '')), '') is null) then
    return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', p_ticket::text,
      coalesce(p_reason, 'reason and code required'), 'reason_required');
  end if;
  select * into cfg from public.platform_config;
  before_state := jsonb_build_object('status', s.status, 'priority', s.priority,
    'assignee', s.assignee, 'tags', to_jsonb(s.tags));

  if p_action = 'assign' then
    target_assignee := coalesce(nullif(payload ->> 'assignee', '')::uuid, actor);
    update public.support_requests set assignee = target_assignee, waiting_since = null
     where id = s.id;
  elsif p_action = 'escalate' then
    select sm.user_id into super_id from public.staff_members sm
     where sm.role = 'super_admin' and sm.status = 'active' order by sm.user_id limit 1;
    if super_id is null then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        p_reason, 'no_super_admin');
    end if;
    update public.support_requests
       set assignee = super_id, priority = cfg.support_escalation_priority,
           waiting_since = null, respond_by = now() + make_interval(hours =>
             (select p.response_hours from public.support_priorities p
               where p.name = cfg.support_escalation_priority))
     where id = s.id;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', btrim(p_reason), true);
  elsif p_action = 'reply' then
    body := nullif(btrim(payload ->> 'body'), '');
    channel := coalesce(nullif(payload ->> 'channel', ''), 'in_app');
    if char_length(coalesce(body, '')) not between 1 and cfg.support_message_max_chars
       or not exists (select 1 from public.support_channels c
                       where c.name = channel and c.name <> 'internal') then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'invalid reply'), 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', channel, body, false);
    update public.support_requests
       set first_reply_at = coalesce(first_reply_at, now()), responded_at = now(),
           status = 'waiting', waiting_since = now(), respond_by = null
     where id = s.id;
  elsif p_action = 'internal_note' then
    body := nullif(btrim(payload ->> 'body'), '');
    if char_length(coalesce(body, '')) not between 1 and cfg.support_message_max_chars then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'invalid note'), 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', body, true);
  elsif p_action = 'tag' then
    tag := nullif(btrim(payload ->> 'tag'), '');
    if not exists (select 1 from public.support_tags t where t.name = tag) then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'unknown tag'), 'invalid_request');
    end if;
    if not (tag = any (s.tags)) then
      update public.support_requests set tags = s.tags || tag where id = s.id;
    end if;
  else
    cause := coalesce(nullif(payload ->> 'cause', ''), nullif(btrim(coalesce(p_code, '')), ''));
    if not exists (select 1 from public.support_resolve_causes c where c.name = cause) then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', p_ticket::text,
        p_reason, 'invalid_request');
    end if;
    update public.support_requests
       set status = 'resolved', resolved_at = now(), waiting_since = null, respond_by = null
     where id = s.id and status not in ('closed', 'resolved');
    if found and not exists (select 1 from public.support_surveys v where v.ticket_id = s.id) then
      insert into public.support_surveys (ticket_id, user_id, sent_at)
      values (s.id, s.user_id, now())
      returning id, token into survey_id, survey_token;
      insert into public.notifications (user_id, type, payload)
      values (s.user_id, 'support_survey', jsonb_build_object(
        'title', 'How did we do?', 'body', 'One tap to rate your support experience.',
        'ticketCode', s.public_code, 'surveyToken', survey_token,
        'surveyUrl', cfg.support_survey_url))
      returning id into notification_id;
      insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id, priority)
      values ('notification', 'renter', s.user_id, notification_id, 1);
      update public.support_requests set survey_sent_at = now() where id = s.id;
    end if;
  end if;

  select jsonb_build_object('status', x.status, 'priority', x.priority,
    'assignee', x.assignee, 'tags', to_jsonb(x.tags)) into after_state
    from public.support_requests x where x.id = s.id;
  perform public.write_admin_audit(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
    before_state, after_state || jsonb_build_object('payload', payload),
    coalesce(btrim(p_reason), p_action));
  return jsonb_build_object('ok', true, 'action', p_action, 'id', s.id);
end $$;
revoke all on function public.staff_ticket_action(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.staff_ticket_action(uuid, text, text, text, jsonb) to authenticated, service_role;
