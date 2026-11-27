-- Phase 8b: one message thread per booking, in-app notifications, preferences, and the critical
-- email events. Rules live in SECURITY DEFINER functions (auth.uid(), now()); clients only read
-- through RLS (for Realtime) and write through the functions below.

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column message_rate_limit_per_minute integer not null default 10 check (message_rate_limit_per_minute between 1 and 120),
  add column message_max_chars integer not null default 2000 check (message_max_chars between 50 and 10000),
  add column handoff_reminder_hours integer not null default 24 check (handoff_reminder_hours between 1 and 168);

-- ---------------------------------------------------------------------------------------------
-- Messaging
-- ---------------------------------------------------------------------------------------------
create table public.message_threads (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz
);

create table public.messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.message_threads (id) on delete cascade,
  sender_id uuid not null references public.profiles (id),
  body text not null check (char_length(body) between 1 and 10000),
  redacted boolean not null default false,
  created_at timestamptz not null default now()
);
create index messages_thread_idx on public.messages (thread_id, id);
create index messages_sender_recent_idx on public.messages (sender_id, created_at);

create table public.message_reads (
  thread_id uuid not null references public.message_threads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  last_read_id bigint not null default 0,
  primary key (thread_id, user_id)
);

create table public.message_reports (
  id bigint generated always as identity primary key,
  message_id bigint not null references public.messages (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (char_length(reason) between 1 and 1000),
  created_at timestamptz not null default now(),
  unique (message_id, reporter_id)
);

-- ---------------------------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------------------------
create table public.notification_types (
  type text primary key check (type ~ '^[a-z_]{3,40}$'),
  label text not null,
  description text not null,
  critical boolean not null default false,
  default_in_app boolean not null default true,
  default_email boolean not null default false,
  check (not default_email or critical)
);

-- Booking event → notification: who gets it and the copy. `other` = the party who did not act
-- (both when the system acted).
create table public.notification_event_map (
  event_kind text primary key,
  type text not null references public.notification_types (type),
  audience text not null check (audience in ('renter', 'owner', 'both', 'other')),
  title text not null,
  body text not null
);

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null references public.notification_types (type),
  booking_id uuid references public.bookings (id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, id desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

-- Only non-critical types appear here; critical types ignore preferences.
create table public.notification_preferences (
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null references public.notification_types (type),
  in_app boolean not null,
  primary key (user_id, type)
);

insert into public.notification_types (type, label, description, critical, default_email) values
  ('hold_needs_action', 'Security hold needs you', 'Your bank needs a confirmation before handoff.', true, true),
  ('handoff_reminder', 'Handoff reminder', 'The day before a pickup or return window.', true, true),
  ('no_show', 'No-show outcomes', 'A handoff was marked as missed.', true, true),
  ('damage_reported', 'Damage reported', 'The owner reported damage after the return.', true, true),
  ('booking_cancelled', 'Booking cancelled or refunded', 'A booking was cancelled.', true, true),
  ('return_overdue', 'Return overdue', 'An item has not come back on time.', true, true),
  ('booking_update', 'Booking updates', 'Confirmed, ready, in progress, returned, completed.', false, false),
  ('handoff_progress', 'Handoff progress', 'On the way, arrived, handoff done.', false, false),
  ('reschedule', 'Reschedules and early returns', 'Requests and answers about windows.', false, false),
  ('hold_problem', 'Security hold problems', 'A hold failed, could not be renewed or was lost.', false, false),
  ('windows', 'Windows and unresolved handoffs', 'Auto-assigned or missed windows and open problems.', false, false);

insert into public.notification_event_map (event_kind, type, audience, title, body) values
  ('hold_requires_action', 'hold_needs_action', 'renter', 'Confirm your security hold', 'Your bank needs you to confirm the hold before handoff.'),
  ('hold_reminder', 'hold_needs_action', 'renter', 'Reminder: confirm your security hold', 'Without the hold there is no handoff PIN.'),
  ('handoff_reminder', 'handoff_reminder', 'both', 'Handoff coming up', 'A handoff window opens within a day. Check the time and place.'),
  ('no_show', 'no_show', 'both', 'Handoff marked as a no-show', 'Open the booking to see what happens next.'),
  ('condition:damage', 'damage_reported', 'other', 'Damage reported', 'Damage was reported on this booking. Open it for the details.'),
  ('status:cancelled', 'booking_cancelled', 'other', 'Booking cancelled', 'This booking was cancelled. Refunds follow the booking terms.'),
  ('status:overdue', 'return_overdue', 'both', 'Return is overdue', 'The return window has passed. Return the item as soon as you can.'),
  ('overdue_reminder', 'return_overdue', 'renter', 'Reminder: return is overdue', 'Please return the item.'),
  ('status:confirmed', 'booking_update', 'both', 'Booking confirmed', 'Payment received and the dates are booked.'),
  ('status:ready', 'booking_update', 'both', 'Ready for handoff', 'The security hold is in place.'),
  ('status:in_progress', 'booking_update', 'both', 'Rental in progress', 'The item has been handed over.'),
  ('status:return_due', 'booking_update', 'both', 'Return window open', 'It is time to return the item.'),
  ('status:owner_review', 'booking_update', 'both', 'Item returned', 'The owner is checking the item.'),
  ('status:completed', 'booking_update', 'both', 'Booking completed', 'All done. Thanks for using YBuy.'),
  ('on_my_way', 'handoff_progress', 'other', 'On the way', 'The other person is heading to the handoff.'),
  ('arrived', 'handoff_progress', 'other', 'Arrived', 'The other person has arrived for the handoff.'),
  ('leg_completed', 'handoff_progress', 'both', 'Handoff complete', 'This handoff is done.'),
  ('reschedule_proposed', 'reschedule', 'other', 'New window proposed', 'Answer the request before it expires.'),
  ('reschedule_accepted', 'reschedule', 'other', 'New window accepted', 'The window was changed.'),
  ('reschedule_declined', 'reschedule', 'other', 'New window declined', 'The original window stands.'),
  ('early_return_requested', 'reschedule', 'other', 'Early return requested', 'Open the booking to respond.'),
  ('early_return_accepted', 'reschedule', 'other', 'Early return recorded', 'The item is being returned early.'),
  ('hold_failed', 'hold_problem', 'renter', 'Security hold failed', 'Open the booking to fix the hold.'),
  ('hold_payment_failed', 'hold_problem', 'renter', 'Security hold failed', 'Open the booking to fix the hold.'),
  ('hold_lost', 'hold_problem', 'both', 'Security hold lost', 'The hold is no longer in place.'),
  ('hold_renewal_failed', 'hold_problem', 'both', 'Security hold could not be renewed', 'Open the booking for next steps.'),
  ('hold_deadline_missed', 'hold_problem', 'both', 'Hold deadline missed', 'The hold was not confirmed in time.'),
  ('windows_autoassigned', 'windows', 'both', 'Windows assigned', 'We assigned the first open pickup and return windows.'),
  ('windows_unassignable', 'windows', 'both', 'No open window', 'We could not find an open window. Open the booking.'),
  ('leg_missed', 'windows', 'both', 'Window missed', 'Neither of you checked in. Pick a new window.'),
  ('owner_missed_return', 'windows', 'renter', 'Return pickup missed', 'Choose a new return window. You will not be charged extra days.'),
  ('handoff_unresolved', 'windows', 'both', 'Handoff unresolved', 'Support will follow up. Open the booking.');

-- Booking events never fail because of a notification problem.
create function public.notify_from_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  m public.notification_event_map;
  t public.notification_types;
  b public.bookings;
  title text;
  rcpt record;
  nid bigint;
begin
  select * into m from public.notification_event_map where event_kind = new.kind;
  if m.event_kind is null then return new; end if;
  select * into t from public.notification_types where type = m.type;
  select * into b from public.bookings where id = new.booking_id;
  if b.id is null then return new; end if;
  select l.title into title from public.listings l where l.id = b.listing_id;

  for rcpt in
    select u.id as user_id, u.role from (values (b.renter_id, 'renter'), (b.owner_id, 'owner')) as u(id, role)
     where case m.audience
             when 'both' then true
             when 'renter' then u.role = 'renter'
             when 'owner' then u.role = 'owner'
             else new.actor_id is null or u.id <> new.actor_id end
  loop
    if not t.critical and not coalesce(
         (select p.in_app from public.notification_preferences p where p.user_id = rcpt.user_id and p.type = t.type),
         t.default_in_app) then
      continue;
    end if;
    insert into public.notifications (user_id, type, booking_id, payload)
    values (rcpt.user_id, t.type, b.id, jsonb_build_object(
      'event', new.kind, 'title', m.title, 'body', m.body, 'listingTitle', title, 'role', rcpt.role))
    returning id into nid;
    if t.critical then
      insert into public.notification_emails (booking_id, kind, recipient_role, recipient_id, notification_id)
      values (b.id, 'notification', rcpt.role, rcpt.user_id, nid);
    end if;
  end loop;
  return new;
exception when others then
  raise warning 'notify_from_event failed for event %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Critical emails ride the existing notification_emails quota (Resend free tier)
-- ---------------------------------------------------------------------------------------------
alter table public.notification_emails
  add column notification_id bigint references public.notifications (id) on delete cascade,
  drop constraint notification_emails_kind_check,
  add constraint notification_emails_kind_check
    check (kind in ('booking_confirmed', 'payment_refunded', 'payouts_disabled', 'notification')),
  drop constraint notification_emails_booking_id_kind_recipient_role_key;
create unique index notification_emails_booking_kind_key
  on public.notification_emails (booking_id, kind, recipient_role) where kind <> 'notification';
create unique index notification_emails_notification_key
  on public.notification_emails (notification_id) where notification_id is not null;

create trigger booking_events_notify after insert on public.booking_events
  for each row execute function public.notify_from_event();

create or replace function public.claim_notification_emails(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  allowance integer;
  claimed jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;
  allowance := greatest(0, least(
    p_limit,
    cfg.email_daily_limit - (select count(*) from public.notification_emails e
                              where e.status in ('sending', 'sent')
                                and coalesce(e.sent_at, e.claimed_at) >= date_trunc('day', now()))::integer,
    cfg.email_monthly_limit - (select count(*) from public.notification_emails e
                                where e.status in ('sending', 'sent')
                                  and coalesce(e.sent_at, e.claimed_at) >= date_trunc('month', now()))::integer));
  if allowance = 0 then
    return '[]'::jsonb;
  end if;

  with picked as (
    select e.id from public.notification_emails e
     where e.status = 'pending'
        or (e.status = 'failed' and e.attempts < 5)
        or (e.status = 'sending' and e.claimed_at < now() - interval '10 minutes')
     order by e.created_at
     limit allowance
     for update skip locked
  ), upd as (
    update public.notification_emails e
       set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
      from picked where e.id = picked.id
    returning e.*
  )
  select coalesce(jsonb_agg(case
           when u.kind = 'notification' then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date, 'endDate', b.end_date,
             'title', n.payload ->> 'title', 'body', n.payload ->> 'body', 'notificationType', n.type)
           when u.booking_id is null then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'pausedListings', (select count(*) from public.listings x
                                 where x.owner_id = u.recipient_id and x.status = 'paused'
                                   and x.paused_reason = 'payouts_disabled'))
           else jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date,
             'endDate', b.end_date, 'quantity', b.quantity, 'handoff', b.handoff,
             'totalCents', b.total_cents, 'ownerShareCents', public.booking_owner_share_cents(b),
             'refundCents', (select r.amount_cents from public.payment_refunds r
                              where r.booking_id = b.id order by r.created_at desc limit 1)) end
         order by u.created_at), '[]'::jsonb)
    into claimed
    from upd u
    left join public.bookings b on b.id = u.booking_id
    left join public.listings l on l.id = b.listing_id
    left join public.notifications n on n.id = u.notification_id
    join public.profiles p on p.id = coalesce(u.recipient_id,
      case when u.recipient_role = 'renter' then b.renter_id else b.owner_id end)
    join auth.users au on au.id = p.id;
  return claimed;
end;
$$;

-- Day-before reminder: one event per leg once its window is inside handoff_reminder_hours.
create function public.log_handoff_reminders()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  l record;
  n integer := 0;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;
  for l in
    select g.booking_id, g.leg from public.booking_legs g
      join public.bookings b on b.id = g.booking_id
     where g.status = 'scheduled' and g.window_start > now()
       and g.window_start <= now() + make_interval(hours => cfg.handoff_reminder_hours)
       and b.status in ('confirmed', 'ready', 'in_progress', 'return_due')
       and not exists (select 1 from public.booking_events e where e.booking_id = g.booking_id
                        and e.kind = 'handoff_reminder' and e.data ->> 'leg' = g.leg::text)
  loop
    perform public.log_booking_event(l.booking_id, 'handoff_reminder', null, jsonb_build_object('leg', l.leg));
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Message functions
-- ---------------------------------------------------------------------------------------------
create function public.message_thread_party(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.message_threads t join public.bookings b on b.id = t.booking_id
                  where t.id = target and (select auth.uid()) in (b.renter_id, b.owner_id));
$$;

-- Thread for a booking the caller is on (created on first use); null when not messageable.
create function public.message_thread_open(target uuid)
returns table (thread_id uuid, booking public.bookings)
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  tid uuid;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings x where x.id = target;
  if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  if b.status in ('draft', 'pending_payment', 'expired') then perform public.raise_code('thread_closed'); end if;
  insert into public.message_threads (booking_id) values (b.id) on conflict (booking_id) do nothing;
  select t.id into tid from public.message_threads t where t.booking_id = b.id;
  return query select tid, b;
end;
$$;

create function public.redact_phone_numbers(body text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(body, '\+?\d(?:[\s().\-]*\d){6,}', '[phone hidden]', 'g');
$$;

create function public.message_json(m public.messages, b public.bookings, me uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id, 'body', m.body, 'redacted', m.redacted, 'createdAt', m.created_at,
    'mine', m.sender_id = me,
    'role', case when m.sender_id = b.renter_id then 'renter' else 'owner' end,
    'senderName', (select p.first_name from public.profiles p where p.id = m.sender_id));
$$;

create function public.send_message(target uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  t record;
  clean text;
  hidden text;
  m public.messages;
begin
  select * into t from public.message_thread_open(target);
  select * into cfg from public.platform_config;
  clean := btrim(coalesce(p_body, ''));
  if clean = '' or char_length(clean) > cfg.message_max_chars then
    perform public.raise_code('invalid_message', jsonb_build_object('max', cfg.message_max_chars));
  end if;
  if (select count(*) from public.messages x where x.sender_id = me
       and x.created_at > now() - interval '1 minute') >= cfg.message_rate_limit_per_minute then
    perform public.raise_code('rate_limited');
  end if;
  hidden := public.redact_phone_numbers(clean);
  insert into public.messages (thread_id, sender_id, body, redacted)
  values (t.thread_id, me, hidden, hidden <> clean) returning * into m;
  update public.message_threads set last_message_at = m.created_at where id = t.thread_id;
  insert into public.message_reads (thread_id, user_id, last_read_id) values (t.thread_id, me, m.id)
  on conflict (thread_id, user_id) do update set last_read_id = greatest(public.message_reads.last_read_id, m.id);
  return public.message_json(m, t.booking, me);
end;
$$;

create function public.list_messages(target uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  t record;
  lim integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  rows jsonb;
  total integer;
begin
  select * into t from public.message_thread_open(target);
  select count(*)::integer into total from public.messages x
   where x.thread_id = t.thread_id and (p_before is null or x.id < p_before);
  select coalesce(jsonb_agg(public.message_json(s, t.booking, me) order by s.id), '[]'::jsonb) into rows
    from (select * from public.messages x where x.thread_id = t.thread_id
                and (p_before is null or x.id < p_before) order by x.id desc limit lim) s;
  return jsonb_build_object(
    'threadId', t.thread_id,
    'viewerRole', case when me = (t.booking).renter_id then 'renter' else 'owner' end,
    'otherRole', case when me = (t.booking).renter_id then 'owner' else 'renter' end,
    'otherName', (select p.first_name from public.profiles p
                   where p.id = case when me = (t.booking).renter_id then (t.booking).owner_id else (t.booking).renter_id end),
    'listingTitle', (select l.title from public.listings l where l.id = (t.booking).listing_id),
    'messages', rows,
    'hasMore', total > lim);
end;
$$;

create function public.mark_thread_read(target uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  t record;
begin
  select * into t from public.message_thread_open(target);
  insert into public.message_reads (thread_id, user_id, last_read_id)
  values (t.thread_id, me, coalesce((select max(x.id) from public.messages x where x.thread_id = t.thread_id), 0))
  on conflict (thread_id, user_id) do update
    set last_read_id = greatest(public.message_reads.last_read_id, excluded.last_read_id);
end;
$$;

create function public.report_message(p_message bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  m public.messages;
  reason text := btrim(coalesce(p_reason, ''));
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into m from public.messages x where x.id = p_message;
  if m.id is null or not public.message_thread_party(m.thread_id) then perform public.raise_code('message_not_found'); end if;
  if m.sender_id = me then perform public.raise_code('own_message'); end if;
  if reason = '' or char_length(reason) > 1000 then perform public.raise_code('invalid_request'); end if;
  insert into public.message_reports (message_id, reporter_id, reason) values (m.id, me, reason)
  on conflict (message_id, reporter_id) do nothing;
end;
$$;

-- Inbox: the caller's threads, newest first.
create function public.list_threads(p_limit integer default 30)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by (r ->> 'lastAt') desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'bookingId', b.id, 'listingTitle', l.title,
      'otherRole', case when (select auth.uid()) = b.renter_id then 'owner' else 'renter' end,
      'lastAt', t.last_message_at,
      'lastBody', (select x.body from public.messages x where x.thread_id = t.id order by x.id desc limit 1),
      'unread', (select count(*) from public.messages x where x.thread_id = t.id
                  and x.sender_id <> (select auth.uid())
                  and x.id > coalesce((select r.last_read_id from public.message_reads r
                                        where r.thread_id = t.id and r.user_id = (select auth.uid())), 0))) as r
      from public.message_threads t
      join public.bookings b on b.id = t.booking_id
      join public.listings l on l.id = b.listing_id
     where (select auth.uid()) in (b.renter_id, b.owner_id) and t.last_message_at is not null
     order by t.last_message_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) q;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notification functions
-- ---------------------------------------------------------------------------------------------
create function public.get_viewer_unread()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'messages', (select count(*) from public.messages x
                  join public.message_threads t on t.id = x.thread_id
                  join public.bookings b on b.id = t.booking_id
                 where (select auth.uid()) in (b.renter_id, b.owner_id)
                   and x.sender_id <> (select auth.uid())
                   and x.id > coalesce((select r.last_read_id from public.message_reads r
                                         where r.thread_id = t.id and r.user_id = (select auth.uid())), 0)),
    'notifications', (select count(*) from public.notifications n
                       where n.user_id = (select auth.uid()) and n.read_at is null));
$$;

create function public.list_notifications(p_limit integer default 30, p_before bigint default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
      'id', q.id, 'type', q.type, 'bookingId', q.booking_id, 'title', q.payload ->> 'title',
      'body', q.payload ->> 'body', 'listingTitle', q.payload ->> 'listingTitle',
      'readAt', q.read_at, 'createdAt', q.created_at) order by q.id desc), '[]'::jsonb))
    from (select * from public.notifications n where n.user_id = (select auth.uid())
                 and (p_before is null or n.id < p_before)
                order by n.id desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) q;
$$;

-- Null ids = mark everything read.
create function public.mark_notifications_read(p_ids bigint[] default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  n integer;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  update public.notifications set read_at = now()
   where user_id = me and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics n = row_count;
  return n;
end;
$$;

create function public.get_notification_preferences()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'type', t.type, 'label', t.label, 'description', t.description, 'critical', t.critical,
      'inApp', t.critical or coalesce(p.in_app, t.default_in_app),
      'email', t.critical) order by t.critical desc, t.label), '[]'::jsonb)
    from public.notification_types t
    left join public.notification_preferences p on p.type = t.type and p.user_id = me);
end;
$$;

create function public.set_notification_preference(p_type text, p_in_app boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  t public.notification_types;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into t from public.notification_types where type = p_type;
  if t.type is null then perform public.raise_code('invalid_request'); end if;
  if t.critical then perform public.raise_code('critical_locked'); end if;
  insert into public.notification_preferences (user_id, type, in_app) values (me, t.type, p_in_app)
  on conflict (user_id, type) do update set in_app = excluded.in_app;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------------------------
alter table public.message_threads enable row level security;
alter table public.messages enable row level security;
alter table public.message_reads enable row level security;
alter table public.message_reports enable row level security;
alter table public.notification_types enable row level security;
alter table public.notification_event_map enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_preferences enable row level security;
revoke all on public.message_threads, public.messages, public.message_reads, public.message_reports,
  public.notification_types, public.notification_event_map, public.notifications,
  public.notification_preferences from anon, authenticated;

create policy "message_threads: parties read" on public.message_threads
  for select to authenticated using (public.is_booking_party(booking_id));
create policy "messages: parties read" on public.messages
  for select to authenticated using (public.message_thread_party(thread_id));
create policy "notifications: own read" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "notification_types: read" on public.notification_types
  for select to authenticated using (true);
grant select on public.message_threads, public.messages, public.notifications, public.notification_types
  to authenticated;

do $$
declare
  f text;
  internal text[] := array[
    'notify_from_event()', 'message_thread_open(uuid)', 'redact_phone_numbers(text)',
    'message_json(public.messages,public.bookings,uuid)'];
  service text[] := array['log_handoff_reminders()'];
  client text[] := array[
    'send_message(uuid,text)', 'list_messages(uuid,bigint,integer)', 'mark_thread_read(uuid)',
    'report_message(bigint,text)', 'list_threads(integer)', 'get_viewer_unread()',
    'list_notifications(integer,bigint)', 'mark_notifications_read(bigint[])',
    'get_notification_preferences()', 'set_notification_preference(text,boolean)'];
begin
  foreach f in array internal || service || client loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array service loop
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array client loop
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end;
$$;
revoke execute on function public.message_thread_party(uuid) from public, anon;
grant execute on function public.message_thread_party(uuid) to authenticated;
