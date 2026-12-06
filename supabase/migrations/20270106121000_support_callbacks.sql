alter table public.support_requests drop constraint support_requests_kind_check;
alter table public.support_requests add constraint support_requests_kind_check
  check (kind in ('contact', 'problem', 'callback'));
create unique index support_one_open_callback_per_user
  on public.support_requests (user_id)
  where kind = 'callback' and status in ('open', 'waiting');

create table public.support_callbacks (
  ticket_id uuid primary key references public.support_requests (id) on delete cascade,
  phone text check (phone is null or phone ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$'),
  window_start timestamptz not null,
  window_end timestamptz not null check (window_end > window_start),
  outcome text check (outcome in ('called', 'no_answer', 'cancelled')),
  completed_at timestamptz
);
alter table public.support_callbacks enable row level security;
revoke all on public.support_callbacks from public, anon, authenticated;

insert into public.notification_types (type, label, description, critical, default_email)
values ('callback_no_answer', 'Missed support call', 'Choose a new support callback window.', true, true)
on conflict (type) do nothing;

create function public.callback_window_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  result jsonb;
begin
  select * into cfg from public.platform_config limit 1;
  if not cfg.callback_enabled then return '[]'::jsonb; end if;
  with dates as (
    select (now() at time zone cfg.support_timezone)::date + n as day
    from generate_series(0, cfg.callback_business_days * 7 + cardinality(cfg.support_holidays)) n
  ), business_days as (
    select day, cfg.support_hours -> lower(to_char(day, 'FMDay')) as hours
    from dates
    where not (day = any(cfg.support_holidays))
      and jsonb_typeof(cfg.support_hours -> lower(to_char(day, 'FMDay'))) = 'object'
    order by day limit cfg.callback_business_days
  ), local_windows as (
    select day,
      day + (hours ->> 'open')::time + make_interval(mins => n * cfg.callback_window_minutes) as local_start,
      day + (hours ->> 'open')::time + make_interval(mins => (n + 1) * cfg.callback_window_minutes) as local_end
    from business_days
    cross join lateral generate_series(0,
      floor((extract(epoch from ((hours ->> 'close')::time - (hours ->> 'open')::time)) / 60)
            / cfg.callback_window_minutes)::integer - 1) n
  ), windows as (
    select local_start at time zone cfg.support_timezone as starts_at,
           local_end at time zone cfg.support_timezone as ends_at,
           local_start, local_end
    from local_windows
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'start', w.starts_at, 'end', w.ends_at,
    'full', (select count(*) from public.support_callbacks cb
              join public.support_requests r on r.id = cb.ticket_id
              where cb.window_start = w.starts_at and r.status in ('open', 'waiting'))
              >= cfg.callback_slots_per_window
  ) order by w.starts_at), '[]'::jsonb)
  into result from windows w
  where w.starts_at > now()
    and w.starts_at at time zone cfg.support_timezone = w.local_start
    and w.ends_at at time zone cfg.support_timezone = w.local_end
    and w.ends_at - w.starts_at = make_interval(mins => cfg.callback_window_minutes);
  return result;
end $$;
revoke all on function public.callback_window_list() from public, anon, authenticated;

create function public.my_callback_state()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); saved_phone text; current_callback jsonb;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select p.phone into saved_phone from auth.users u join public.profiles p on p.id = u.id
    where u.id = me and u.phone_confirmed_at is not null and p.deleted_at is null
      and p.phone = '+' || regexp_replace(u.phone, '^\+', '');
  select jsonb_build_object('id', r.id, 'publicCode', r.public_code,
    'phoneMasked', '(•••) •••-' || right(cb.phone, 4),
    'start', cb.window_start, 'end', cb.window_end, 'topic', r.topic,
    'bookingId', r.booking_id, 'note', nullif(r.message, 'Callback requested.'))
    into current_callback
    from public.support_requests r join public.support_callbacks cb on cb.ticket_id = r.id
   where r.user_id = me and r.kind = 'callback' and r.status in ('open', 'waiting');
  return jsonb_build_object(
    'phoneMasked', case when saved_phone ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
      then '(•••) •••-' || right(saved_phone, 4) else null end,
    'current', current_callback,
    'windows', public.callback_window_list());
end $$;
revoke all on function public.my_callback_state() from public, anon;
grant execute on function public.my_callback_state() to authenticated;

create function public.request_callback(
  p_start timestamptz, p_topic text, p_booking uuid default null,
  p_note text default null, p_ticket uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  cfg public.platform_config;
  chosen jsonb;
  callback_phone text;
  ticket public.support_requests;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config limit 1;
  if not cfg.callback_enabled then perform public.raise_code('invalid_request'); end if;
  if char_length(btrim(coalesce(p_topic, ''))) not between 1 and 120
     or char_length(coalesce(p_note, '')) > cfg.support_message_max_chars then
    perform public.raise_code('invalid_request');
  end if;
  if p_booking is not null and not exists (
    select 1 from public.bookings b where b.id = p_booking and me in (b.renter_id, b.owner_id)
  ) then perform public.raise_code('booking_not_found'); end if;
  perform pg_advisory_xact_lock(hashtextextended('callback-user:' || me::text, 0));
  if p_ticket is not null then
    select * into ticket from public.support_requests r
      where r.id = p_ticket and r.user_id = me and r.kind = 'callback'
        and r.status in ('open', 'waiting') for update;
    if ticket.id is null then perform public.raise_code('invalid_request'); end if;
  elsif exists (select 1 from public.support_requests r
                 where r.user_id = me and r.kind = 'callback' and r.status in ('open', 'waiting')) then
    perform public.raise_code('rate_limited');
  end if;
  select p.phone into callback_phone from auth.users u join public.profiles p on p.id = u.id
    where u.id = me and u.phone_confirmed_at is not null and p.deleted_at is null
      and p.phone = '+' || regexp_replace(u.phone, '^\+', '');
  if callback_phone is null or callback_phone !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$' then
    perform public.raise_code('invalid_request');
  end if;
  if p_start is null then perform public.raise_code('invalid_request'); end if;
  perform pg_advisory_xact_lock(hashtextextended('callback-window:' || extract(epoch from p_start)::text, 0));
  select w into chosen from jsonb_array_elements(public.callback_window_list()) w
   where (w ->> 'start')::timestamptz = p_start;
  if chosen is null then perform public.raise_code('invalid_request'); end if;
  if (select count(*) from public.support_callbacks cb
      join public.support_requests r on r.id = cb.ticket_id
      where cb.window_start = p_start and r.status in ('open', 'waiting')
        and (p_ticket is null or r.id <> p_ticket)) >= cfg.callback_slots_per_window then
    perform public.raise_code('rate_limited');
  end if;
  if p_ticket is null then
    insert into public.support_requests (user_id, kind, topic, message, booking_id)
    values (me, 'callback', btrim(p_topic), coalesce(nullif(btrim(p_note), ''), 'Callback requested.'), p_booking)
    returning * into ticket;
    insert into public.support_callbacks (ticket_id, phone, window_start, window_end)
    values (ticket.id, callback_phone, p_start, (chosen ->> 'end')::timestamptz);
  else
    update public.support_requests set topic = btrim(p_topic), booking_id = p_booking,
      message = coalesce(nullif(btrim(p_note), ''), 'Callback requested.')
      where id = ticket.id;
    update public.support_callbacks set phone = callback_phone, window_start = p_start,
      window_end = (chosen ->> 'end')::timestamptz where ticket_id = ticket.id;
  end if;
  return jsonb_build_object('id', ticket.id, 'publicCode', ticket.public_code,
    'phoneMasked', '(•••) •••-' || right(callback_phone, 4), 'start', p_start, 'end', chosen ->> 'end');
end $$;
revoke all on function public.request_callback(timestamptz, text, uuid, text, uuid) from public, anon;
grant execute on function public.request_callback(timestamptz, text, uuid, text, uuid) to authenticated;

create function public.cancel_callback(p_ticket uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); ticket public.support_requests;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  perform pg_advisory_xact_lock(hashtextextended('callback-user:' || me::text, 0));
  select * into ticket from public.support_requests r where r.id = p_ticket
    and r.user_id = me and r.kind = 'callback' and r.status in ('open', 'waiting') for update;
  if ticket.id is null then perform public.raise_code('invalid_request'); end if;
  update public.support_requests set status = 'closed', resolved_at = now() where id = p_ticket;
  update public.support_callbacks set phone = null, outcome = 'cancelled', completed_at = now() where ticket_id = p_ticket;
  return jsonb_build_object('id', p_ticket);
end $$;
revoke all on function public.cancel_callback(uuid) from public, anon;
grant execute on function public.cancel_callback(uuid) to authenticated;

create function public.staff_callback_queue()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'callback_queue_viewed', 'Support');
  actor uuid;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  perform public.write_admin_audit(actor, 'callback_queue_viewed', 'Support');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'publicCode', r.public_code, 'topic', r.topic,
    'customerName', public.dashboard_person_name(r.user_id),
    'start', cb.window_start, 'end', cb.window_end, 'overdue', cb.window_end < now()
  ) order by cb.window_start, r.id), '[]'::jsonb) into items
  from public.support_callbacks cb join public.support_requests r on r.id = cb.ticket_id
  where r.status in ('open', 'waiting');
  return jsonb_build_object('ok', true, 'items', items);
end $$;
revoke all on function public.staff_callback_queue() from public, anon;
grant execute on function public.staff_callback_queue() to authenticated, service_role;

create function public.staff_callback_reveal(p_ticket uuid, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'callback_reveal', 'Support');
  actor uuid;
  phone text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  if not public.staff_reason_code_ok(actor, 'callback_reveal', 'Support', p_reason, p_code, p_ticket::text) then
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;
  select cb.phone into phone from public.support_callbacks cb
    join public.support_requests r on r.id = cb.ticket_id
    where cb.ticket_id = p_ticket and r.status in ('open', 'waiting');
  if phone is null then
    return public.mp_refuse(actor, 'callback_reveal', 'Support', 'ticket', p_ticket::text,
      p_reason, 'not_found');
  end if;
  perform public.write_admin_audit(actor, 'callback_reveal', 'Support', 'ticket', p_ticket::text,
    null, jsonb_build_object('codeVerified', true), btrim(p_reason));
  return jsonb_build_object('ok', true, 'phone', phone);
end $$;
revoke all on function public.staff_callback_reveal(uuid, text, text) from public, anon;
grant execute on function public.staff_callback_reveal(uuid, text, text) to authenticated, service_role;

create function public.staff_callback_action(p_ticket uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'callback_action', 'Support');
  actor uuid;
  ticket public.support_requests;
  notification_id bigint;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  if p_action not in ('called', 'no_answer', 'cancelled') then
    return public.mp_refuse(actor, 'callback_action', 'Support', 'ticket', p_ticket::text,
      'invalid action', 'invalid_request');
  end if;
  select * into ticket from public.support_requests r where r.id = p_ticket
    and r.kind = 'callback' and r.status in ('open', 'waiting') for update;
  if ticket.id is null then
    return public.mp_refuse(actor, 'callback_action', 'Support', 'ticket', p_ticket::text,
      'callback not open', 'not_found');
  end if;
  update public.support_requests set status = 'closed', resolved_at = now() where id = ticket.id;
  update public.support_callbacks set phone = null, outcome = p_action, completed_at = now() where ticket_id = ticket.id;
  if p_action = 'no_answer' then
    insert into public.notifications (user_id, type, payload)
    values (ticket.user_id, 'callback_no_answer', jsonb_build_object(
      'title', 'We missed you', 'body', 'We could not reach you. Visit Help to request a new callback window.'))
    returning id into notification_id;
    insert into public.notification_emails (kind, recipient_role, recipient_id, notification_id, priority)
    values ('notification', 'renter', ticket.user_id, notification_id, 1);
  end if;
  perform public.write_admin_audit(actor, 'callback_action', 'Support', 'ticket', ticket.id::text,
    null, jsonb_build_object('outcome', p_action), p_action);
  return jsonb_build_object('ok', true, 'id', ticket.id);
end $$;
revoke all on function public.staff_callback_action(uuid, text) from public, anon;
grant execute on function public.staff_callback_action(uuid, text) to authenticated, service_role;

create function public.clear_deleted_callback_phones()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    update public.support_requests set status = 'closed', resolved_at = now()
      where user_id = new.id and kind = 'callback' and status in ('open', 'waiting');
    update public.support_callbacks set phone = null, outcome = coalesce(outcome, 'cancelled'),
      completed_at = coalesce(completed_at, now())
      where ticket_id in (select id from public.support_requests where user_id = new.id and kind = 'callback');
  end if;
  return new;
end $$;
create trigger profiles_clear_callback_phones after update of deleted_at on public.profiles
  for each row execute function public.clear_deleted_callback_phones();

create function public.sync_open_callback_phone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.phone is not distinct from old.phone then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('callback-user:' || new.id::text, 0));
  if new.phone is null then
    update public.support_requests set status = 'closed', resolved_at = now()
      where user_id = new.id and kind = 'callback' and status in ('open', 'waiting');
    update public.support_callbacks set phone = null, outcome = 'cancelled', completed_at = now()
      where ticket_id in (select id from public.support_requests
        where user_id = new.id and kind = 'callback' and status = 'closed')
        and outcome is null;
  else
    update public.support_callbacks set phone = new.phone
      where ticket_id in (select id from public.support_requests
        where user_id = new.id and kind = 'callback' and status in ('open', 'waiting'));
  end if;
  return new;
end $$;
create trigger profiles_sync_callback_phone after update of phone on public.profiles
  for each row execute function public.sync_open_callback_phone();
