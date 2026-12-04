-- =============================================================================================
-- Phase 13h: customer Help cases and the Admin dispute workspace data.
-- Questions remain support_requests (SP-); money/problem reports become disputes (DP-).
-- Opening a case pauses the owner's payout; resolving it releases the hold only when no other
-- open case remains. No money is moved here: decisions feed the existing refund/approval flow.
-- =============================================================================================

alter table public.platform_config
  add column if not exists dispute_response_hours integer not null default 48
    check (dispute_response_hours between 1 and 336),
  add column if not exists dispute_max_evidence integer not null default 10
    check (dispute_max_evidence between 1 and 20);

create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(),
  public_code text unique,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  opened_by uuid not null references public.profiles (id) on delete restrict,
  side text not null check (side in ('renter', 'owner', 'staff')),
  subject text not null check (char_length(btrim(subject)) between 1 and 120),
  description text not null check (char_length(btrim(description)) between 1 and 10000),
  requested_cents integer check (requested_cents >= 0),
  stage text not null default 'open' check (stage in
    ('open', 'waiting_for_other', 'waiting_for_customer', 'under_review', 'resolved')),
  respond_by timestamptz,
  assignee uuid references auth.users (id) on delete set null,
  decision text check (decision in ('refund_renter', 'charge_renter', 'split', 'no_change')),
  decision_cents integer check (decision_cents >= 0),
  decision_reason text,
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists disputes_stage_idx on public.disputes (stage, created_at desc);
create index if not exists disputes_booking_idx on public.disputes (booking_id, created_at desc);
create unique index if not exists disputes_one_open_per_party
  on public.disputes (booking_id, opened_by) where stage <> 'resolved';

create table if not exists public.dispute_messages (
  id uuid primary key default gen_random_uuid(),
  dispute_id uuid not null references public.disputes (id) on delete restrict,
  author uuid not null references auth.users (id) on delete restrict,
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  internal boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists dispute_messages_dispute_idx on public.dispute_messages (dispute_id, created_at);

drop trigger if exists disputes_public_code on public.disputes;
create trigger disputes_public_code before insert on public.disputes
  for each row execute function public.set_public_code('DP');

alter table public.disputes enable row level security;
alter table public.dispute_messages enable row level security;
revoke all on public.disputes, public.dispute_messages from anon, authenticated;
create policy "disputes: booking parties read" on public.disputes for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                  and (select auth.uid()) in (b.renter_id, b.owner_id)));
create policy "dispute_messages: booking parties read" on public.dispute_messages for select to authenticated
  using (not internal and exists (select 1 from public.disputes d join public.bookings b on b.id = d.booking_id
    where d.id = dispute_id and (select auth.uid()) in (b.renter_id, b.owner_id)));
grant select on public.disputes, public.dispute_messages to authenticated;

-- Private evidence bucket: <booking id>/<file>, readable by the two parties and staff.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dispute-evidence', 'dispute-evidence', false, 5242880,
        array['image/webp', 'image/jpeg', 'image/png', 'application/pdf'])
on conflict (id) do nothing;
drop policy if exists "dispute-evidence: parties read" on storage.objects;
create policy "dispute-evidence: parties read" on storage.objects for select to authenticated
  using (bucket_id = 'dispute-evidence' and public.handoff_photo_folder_party(name));
drop policy if exists "dispute-evidence: parties upload" on storage.objects;
create policy "dispute-evidence: parties upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'dispute-evidence' and public.handoff_photo_folder_party(name));

-- ---------------------------------------------------------------------------------------------
-- Payout hold follows the case, not the browser.
-- ---------------------------------------------------------------------------------------------
create or replace function public.dispute_payout_hold()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.stage <> 'resolved' then
    update public.owner_transfers t
       set status = 'paused', paused_reason = 'dispute', updated_at = now()
     where t.booking_id = new.booking_id
       and t.status in ('accruing', 'scheduled', 'pending')
       and t.stripe_transfer_id is null;
    if not found then
      insert into public.owner_transfers (booking_id, owner_id, kind, source_charge_id,
                                          gross_cents, amount_cents, status, paused_reason, eligible_at)
      select b.id, b.owner_id, 'rental_share', p.charge_id,
             public.booking_owner_net_cents(b), public.booking_owner_net_cents(b),
             'paused', 'dispute', now() + make_interval(hours => c.payout_delay_hours)
        from public.bookings b
        join public.booking_payments p on p.booking_id = b.id
        cross join public.platform_config c
       where b.id = new.booking_id and public.booking_owner_net_cents(b) > 0
      on conflict (booking_id, kind, source_part) do nothing;
    end if;
  elsif tg_op = 'UPDATE' and old.stage <> 'resolved' and new.stage = 'resolved'
        and not exists (select 1 from public.disputes d
                         where d.booking_id = new.booking_id and d.stage <> 'resolved') then
    update public.owner_transfers t
       set status = 'scheduled', paused_reason = null, next_attempt_at = now(), updated_at = now()
     where t.booking_id = new.booking_id and t.status = 'paused' and t.paused_reason = 'dispute';
  end if;
  return new;
end;
$$;
drop trigger if exists disputes_payout_hold on public.disputes;
create trigger disputes_payout_hold after insert or update of stage on public.disputes
  for each row execute function public.dispute_payout_hold();

-- ---------------------------------------------------------------------------------------------
-- Customer RPCs
-- ---------------------------------------------------------------------------------------------
create or replace function public.open_dispute(
  p_booking uuid, p_subject text, p_description text, p_requested_cents integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  cfg public.platform_config;
  d public.disputes;
  side text;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  if char_length(btrim(coalesce(p_subject, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_description, ''))) not between 1 and cfg.support_message_max_chars
     or p_requested_cents is not null and p_requested_cents < 0 then
    perform public.raise_code('invalid_request');
  end if;
  select * into b from public.bookings where id = p_booking;
  if b.id is null or me not in (b.renter_id, b.owner_id) then
    perform public.raise_code('booking_not_found');
  end if;
  if b.status not in ('confirmed', 'completed') then
    perform public.raise_code('booking_not_eligible');
  end if;
  if exists (select 1 from public.disputes x
              where x.booking_id = p_booking and x.opened_by = me and x.stage <> 'resolved') then
    perform public.raise_code('dispute_exists');
  end if;
  side := case when me = b.renter_id then 'renter' else 'owner' end;
  insert into public.disputes (booking_id, opened_by, side, subject, description,
                               requested_cents, respond_by)
  values (p_booking, me, side, btrim(p_subject), btrim(p_description), p_requested_cents,
          now() + make_interval(hours => cfg.dispute_response_hours))
  returning * into d;
  insert into public.dispute_messages (dispute_id, author, body)
  values (d.id, me, btrim(p_description));
  return jsonb_build_object('id', d.id, 'publicCode', d.public_code, 'stage', d.stage,
                            'respondBy', d.respond_by);
end;
$$;

create or replace function public.reply_dispute(
  p_dispute uuid, p_body text, p_attachments jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  d public.disputes;
  b public.bookings;
  cfg public.platform_config;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  if char_length(btrim(coalesce(p_body, ''))) not between 1 and cfg.support_message_max_chars
     or coalesce(jsonb_array_length(p_attachments), 0) > cfg.dispute_max_evidence then
    perform public.raise_code('invalid_request');
  end if;
  select x.* into d from public.disputes x where x.id = p_dispute for update;
  select * into b from public.bookings where id = d.booking_id;
  if d.id is null or b.id is null or me not in (b.renter_id, b.owner_id) then
    perform public.raise_code('dispute_not_found');
  end if;
  if d.stage = 'resolved' then perform public.raise_code('dispute_closed'); end if;
  insert into public.dispute_messages (dispute_id, author, body, attachments)
  values (d.id, me, btrim(p_body), coalesce(p_attachments, '[]'::jsonb));
  update public.disputes
     set stage = 'waiting_for_other',
         respond_by = now() + make_interval(hours => cfg.dispute_response_hours),
         updated_at = now()
   where id = d.id;
  return jsonb_build_object('id', d.id, 'publicCode', d.public_code, 'stage', 'waiting_for_other');
end;
$$;

create or replace function public.customer_help(p_booking uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  return jsonb_build_object(
    'tickets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'publicCode', s.public_code, 'topic', s.topic, 'kind', s.kind,
        'status', s.status, 'message', s.message, 'createdAt', s.created_at)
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
end;
$$;

revoke all on function public.open_dispute(uuid, text, text, integer) from public, anon;
revoke all on function public.reply_dispute(uuid, text, jsonb) from public, anon;
revoke all on function public.customer_help(uuid) from public, anon;
grant execute on function public.open_dispute(uuid, text, text, integer) to authenticated;
grant execute on function public.reply_dispute(uuid, text, jsonb) to authenticated;
grant execute on function public.customer_help(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Staff read/act RPCs. Contact fields stay masked; opening messages is audited in 13i.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_disputes(p_stage text default 'all')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare authz jsonb := public.staff_assert(false, 'disputes_list', 'Disputes');
begin
  if coalesce(authz ->> 'ok', '') <> 'true' then return authz; end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'publicCode', d.public_code, 'bookingId', d.booking_id,
      'bookingCode', b.public_code, 'listingTitle', l.title,
      'subject', d.subject, 'stage', d.stage, 'side', d.side,
      'requestedCents', d.requested_cents, 'respondBy', d.respond_by,
      'openedBy', d.opened_by,
      'openedByName', public.dashboard_person_name(d.opened_by),
      'emailMasked', public.staff_mask_email(u.email),
      'assignee', d.assignee, 'decision', d.decision, 'decisionCents', d.decision_cents,
      'createdAt', d.created_at)
      order by d.created_at desc)
    from public.disputes d
    join public.bookings b on b.id = d.booking_id
    left join public.listings l on l.id = b.listing_id
    left join auth.users u on u.id = d.opened_by
    where p_stage = 'all' or d.stage = p_stage), '[]'::jsonb));
end;
$$;

create or replace function public.staff_dispute_act(
  p_dispute uuid, p_action text, p_note text default null,
  p_assignee uuid default null, p_decision text default null, p_decision_cents integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(p_action in ('decide', 'close'), 'dispute_action', 'Disputes');
  d public.disputes;
  s public.staff_members;
  request_id uuid;
  actor uuid;
begin
  if coalesce(authz ->> 'ok', '') <> 'true' then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  select * into d from public.disputes where id = p_dispute for update;
  if d.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into s from public.staff_members where user_id = actor;

  if p_action = 'assign' then
    update public.disputes set assignee = p_assignee, updated_at = now() where id = d.id;
  elsif p_action = 'request_response' then
    if nullif(btrim(coalesce(p_note, '')), '') is null then
      perform public.write_admin_audit(actor, 'dispute_action', 'Disputes', 'dispute', d.id::text,
        p_reason => 'reason required', p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'reason_required');
    end if;
    insert into public.dispute_messages (dispute_id, author, body, internal)
    values (d.id, actor, btrim(p_note), true);
    update public.disputes set stage = 'waiting_for_customer',
      respond_by = now() + make_interval(hours =>
        (select dispute_response_hours from public.platform_config)), updated_at = now() where id = d.id;
  elsif p_action = 'decide' then
    if p_decision not in ('refund_renter', 'charge_renter', 'split', 'no_change')
       or nullif(btrim(coalesce(p_note, '')), '') is null
       or coalesce(p_decision_cents, 0) < 0 then
      perform public.write_admin_audit(actor, 'dispute_action', 'Disputes', 'dispute', d.id::text,
        p_reason => 'invalid decision', p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'invalid_decision');
    end if;
    if coalesce(p_decision_cents, 0) > coalesce(s.refund_limit_cents, 2147483647) then
      insert into public.approval_requests (kind, entity_type, entity_id, requested_cents,
                                            requested_by, reason)
      values ('dispute_payout', 'dispute', d.id::text, p_decision_cents, actor, btrim(p_note))
      returning id into request_id;
      update public.disputes set stage = 'under_review', decision = p_decision,
        decision_cents = p_decision_cents, decision_reason = btrim(p_note),
        assignee = coalesce(d.assignee, actor), updated_at = now() where id = d.id;
      perform public.write_admin_audit(actor, 'dispute_decision_approval_requested', 'Disputes',
        'dispute', d.id::text, p_previous => jsonb_build_object('stage', d.stage),
        p_new => jsonb_build_object('stage', 'under_review', 'requestId', request_id),
        p_reason => btrim(p_note));
      return jsonb_build_object('ok', true, 'needsApproval', true, 'requestId', request_id);
    end if;
    update public.disputes set stage = 'resolved', decision = p_decision,
      decision_cents = p_decision_cents, decision_reason = btrim(p_note),
      decided_by = actor, decided_at = now(), respond_by = null,
      assignee = coalesce(d.assignee, actor), updated_at = now() where id = d.id;
  elsif p_action = 'close' then
    update public.disputes set stage = 'resolved', decided_by = actor, decided_at = now(),
      respond_by = null, updated_at = now() where id = d.id;
  else
    return jsonb_build_object('ok', false, 'code', 'invalid_action');
  end if;

  perform public.write_admin_audit(actor, 'dispute_action', 'Disputes', 'dispute', d.id::text,
    p_previous => jsonb_build_object('stage', d.stage),
    p_new => jsonb_build_object('stage', p_action, 'note', p_note), p_reason => p_note);
  return jsonb_build_object('ok', true, 'id', d.id, 'publicCode', d.public_code);
end;
$$;

revoke all on function public.staff_disputes(text) from public, anon, authenticated;
revoke all on function public.staff_dispute_act(uuid, text, text, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.staff_disputes(text) to authenticated, service_role;
grant execute on function public.staff_dispute_act(uuid, text, text, uuid, text, integer) to authenticated, service_role;
