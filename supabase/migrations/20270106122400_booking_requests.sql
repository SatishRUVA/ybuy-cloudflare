-- Request-to-book lifecycle. Booking mode is snapshotted at checkout so changing a live listing
-- cannot change the payment or response rules for an existing booking.

alter table public.bookings
  add column booking_mode public.booking_mode not null default 'instant';

create table public.booking_requests (
  booking_id uuid primary key references public.bookings (id) on delete cascade,
  renter_id uuid not null references public.profiles (id),
  owner_id uuid not null references public.profiles (id),
  listing_id uuid not null references public.listings (id),
  status text not null default 'checkout'
    check (status in ('checkout', 'pending', 'accepting', 'accepted', 'declined', 'expired', 'capture_failed')),
  payment_intent_id text unique,
  reply_by timestamptz,
  decline_reason text,
  failure_reason text,
  cancel_due boolean not null default false,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'checkout' or payment_intent_id is null),
  check (status not in ('pending', 'accepting', 'accepted', 'capture_failed')
         or payment_intent_id is not null)
);

create unique index booking_requests_one_pending_per_renter_listing
  on public.booking_requests (renter_id, listing_id)
  where status in ('checkout', 'pending', 'accepting');
create index booking_requests_owner_queue_idx
  on public.booking_requests (owner_id, reply_by)
  where status = 'pending';
create index booking_requests_cancel_queue_idx
  on public.booking_requests (created_at)
  where cancel_due and cancelled_at is null;

alter table public.booking_requests enable row level security;
revoke all on public.booking_requests from anon, authenticated;
grant select on public.booking_requests to authenticated;
create policy "booking_requests: parties read" on public.booking_requests
  for select to authenticated using (
    renter_id = (select auth.uid()) or owner_id = (select auth.uid())
  );

create or replace function public.bookings_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select l.owner_id,
           case when new.quote ? 'auction' then 'instant'::public.booking_mode
                else l.booking_mode end
      into new.owner_id, new.booking_mode
      from public.listings l where l.id = new.listing_id;
    if new.status not in ('draft', 'pending_payment') then
      raise exception 'a booking starts as draft or pending_payment' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if (new.renter_id, new.listing_id, new.owner_id, new.start_date, new.end_date, new.quantity,
      new.handoff, new.currency, new.rental_cents, new.discount_cents, new.service_fee_cents,
      new.delivery_cents, new.installation_cents, new.protection_cents, new.tax_cents,
      new.total_cents, new.hold_cents, new.quote, new.booking_mode, new.created_at)
     is distinct from
     (old.renter_id, old.listing_id, old.owner_id, old.start_date, old.end_date, old.quantity,
      old.handoff, old.currency, old.rental_cents, old.discount_cents, old.service_fee_cents,
      old.delivery_cents, old.installation_cents, old.protection_cents, old.tax_cents,
      old.total_cents, old.hold_cents, old.quote, old.booking_mode, old.created_at) then
    raise exception 'booking terms and amounts cannot change' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'draft' and new.status in ('pending_payment', 'cancelled'))
    or (old.status = 'pending_payment' and new.status in ('requested', 'confirmed', 'expired', 'cancelled'))
    or (old.status = 'requested' and new.status in ('confirmed', 'declined', 'expired', 'cancelled'))
    or (old.status = 'confirmed' and new.status in ('ready', 'no_show', 'cancelled'))
    or (old.status = 'ready' and new.status in ('in_progress', 'confirmed', 'no_show', 'cancelled'))
    or (old.status = 'in_progress' and new.status = 'return_due')
    or (old.status = 'return_due' and new.status in ('overdue', 'owner_review'))
    or (old.status = 'overdue' and new.status in ('owner_review', 'return_due'))
    or (old.status = 'owner_review' and new.status = 'completed')) then
    raise exception 'invalid booking status change % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  if new.status = 'confirmed' and old.status in ('pending_payment', 'requested') then
    new.confirmed_at := coalesce(new.confirmed_at, now());
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    new.cancelled_at := coalesce(new.cancelled_at, now());
  end if;
  if new.status = 'no_show' and old.status <> 'no_show' then
    new.no_show_at := coalesce(new.no_show_at, now());
  end if;
  if new.status = 'completed' and old.status <> 'completed' then
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.booking_holds_stock(s public.booking_status, expires timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select public.booking_is_live(s)
      or (s in ('pending_payment', 'requested') and expires > now());
$$;

create or replace function public.bookings_after_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.log_booking_event(new.id, 'status:' || new.status::text, (select auth.uid()),
                                   jsonb_build_object('from', old.status));
  if new.status = 'confirmed' and old.status in ('pending_payment', 'requested') then
    perform public.booking_create_legs(new);
  end if;
  if new.status in ('completed', 'cancelled', 'no_show', 'expired', 'declined') then
    update public.booking_holds
       set status = 'released', cancel_due = payment_intent_id is not null or status = 'pending', updated_at = now()
     where booking_id = new.id and status in ('pending', 'requires_action', 'authorized');
    update public.handoff_pins p set voided_at = now()
      from public.booking_legs l
     where l.id = p.leg_id and l.booking_id = new.id and p.used_at is null and p.voided_at is null;
    update public.reschedule_proposals set status = 'expired', responded_at = now()
     where booking_id = new.id and status = 'pending';
  end if;
  return null;
end;
$$;

create function public.booking_request_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.booking_mode = 'request' then
    begin
      insert into public.booking_requests (booking_id, renter_id, owner_id, listing_id)
      values (new.id, new.renter_id, new.owner_id, new.listing_id);
    exception when unique_violation then
      raise exception 'request_already_pending' using errcode = 'P0001';
    end;
  end if;
  return new;
end;
$$;
create trigger booking_request_after_insert after insert on public.bookings
  for each row execute function public.booking_request_after_insert();

create function public.booking_request_checkout_closed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('expired', 'cancelled', 'declined')
     and old.status is distinct from new.status then
    update public.booking_requests
       set status = case when new.status = 'expired' then 'expired' else 'declined' end,
           updated_at = now()
     where booking_id = new.id and status = 'checkout';
  end if;
  return null;
end;
$$;
create trigger booking_request_checkout_closed after update of status on public.bookings
  for each row execute function public.booking_request_checkout_closed();

create function public.validate_booking_request_pickup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  pickup_start timestamptz;
  cfg public.platform_config;
  reply_by timestamptz;
begin
  select * into b from public.bookings where id = new.id;
  if b.booking_mode <> 'request' then return null; end if;
  select r.slot_start into pickup_start
    from public.pickup_slot_reservations r where r.booking_id = b.id and r.leg = 'pickup';
  if pickup_start is null then
    select (s.slot_date + s.window_start) at time zone public.listing_tz(b.listing_id)
      into pickup_start
      from public.delivery_slot_reservations r
      join public.delivery_slots s on s.id = r.slot_id
     where r.booking_id = b.id and r.leg = 'drop_off';
  end if;
  if pickup_start is null then
    raise exception 'request_pickup_required' using errcode = 'P0001';
  end if;
  select * into cfg from public.platform_config limit 1;
  reply_by := least(now() + make_interval(hours => cfg.booking_request_hours),
                    pickup_start - make_interval(mins => cfg.same_day_min_lead_minutes));
  if reply_by < now() + interval '1 hour' then
    raise exception 'request_too_soon' using errcode = 'P0001';
  end if;
  return null;
end;
$$;
create constraint trigger booking_request_pickup_required
  after insert on public.bookings deferrable initially deferred
  for each row execute function public.validate_booking_request_pickup();

create or replace function public.expire_stale_bookings(target uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  update public.bookings
     set status = 'expired'
   where status = 'pending_payment' and expires_at <= now()
     and (target is null or listing_id = target);
  get diagnostics n = row_count;
  n := n + public.expire_booking_requests(null, 1000);
  return n;
end;
$$;

create function public.booking_request_place(
  p_booking uuid, p_payment_intent text, p_capture_before timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  r public.booking_requests;
  cfg public.platform_config;
  pickup_start timestamptz;
  deadline timestamptz;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into b from public.bookings where id = p_booking for update;
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if b.id is null or r.booking_id is null or b.booking_mode <> 'request' then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  if r.status = 'pending' and r.payment_intent_id = p_payment_intent then
    return jsonb_build_object('outcome', 'request_placed', 'bookingId', b.id, 'replyBy', r.reply_by);
  end if;
  if r.status <> 'checkout' or b.status <> 'pending_payment' then
    if r.status in ('expired', 'declined') and r.payment_intent_id is null then
      update public.booking_requests set payment_intent_id = p_payment_intent, cancel_due = true,
        updated_at = now() where booking_id = p_booking;
      return jsonb_build_object(
        'outcome', case when r.status = 'expired' then 'request_expired' else 'declined' end,
        'bookingId', b.id, 'paymentIntentId', p_payment_intent,
        'cancelPaymentIntentId', p_payment_intent
      );
    end if;
    return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id);
  end if;
  select * into cfg from public.platform_config limit 1;
  select x.slot_start into pickup_start from public.pickup_slot_reservations x
   where x.booking_id = b.id and x.leg = 'pickup';
  if pickup_start is null then
    select (s.slot_date + s.window_start) at time zone public.listing_tz(b.listing_id)
      into pickup_start
      from public.delivery_slot_reservations x
      join public.delivery_slots s on s.id = x.slot_id
     where x.booking_id = b.id and x.leg = 'drop_off';
  end if;
  if pickup_start is null then
    update public.booking_requests set status = 'expired', payment_intent_id = p_payment_intent,
      failure_reason = 'pickup_required', cancel_due = true, updated_at = now() where booking_id = b.id;
    update public.bookings set status = 'expired' where id = b.id;
    perform public.log_booking_event(b.id, 'booking_request_expired', null,
      jsonb_build_object('reason', 'pickup_required'));
    return jsonb_build_object('outcome', 'request_expired', 'bookingId', b.id,
      'paymentIntentId', p_payment_intent, 'cancelPaymentIntentId', p_payment_intent);
  end if;
  deadline := least(now() + make_interval(hours => cfg.booking_request_hours),
                    pickup_start - make_interval(mins => cfg.same_day_min_lead_minutes));
  if deadline < now() + interval '1 hour' then
    update public.booking_requests set status = 'expired', payment_intent_id = p_payment_intent,
      reply_by = deadline, failure_reason = 'too_soon', cancel_due = true, updated_at = now()
     where booking_id = b.id;
    update public.bookings set status = 'expired' where id = b.id;
    update public.checkout_sessions set status = 'complete', payment_intent_id = p_payment_intent,
      updated_at = now() where booking_id = b.id and status = 'open';
    perform public.log_booking_event(b.id, 'booking_request_expired', null,
      jsonb_build_object('reason', 'too_soon'));
    return jsonb_build_object('outcome', 'request_expired', 'bookingId', b.id,
      'paymentIntentId', p_payment_intent, 'cancelPaymentIntentId', p_payment_intent,
      'failureReason', 'too_soon');
  end if;
  update public.booking_requests set status = 'pending', payment_intent_id = p_payment_intent,
    reply_by = deadline, updated_at = now() where booking_id = b.id;
  update public.bookings set status = 'requested', expires_at = deadline where id = b.id;
  update public.checkout_sessions set status = 'complete', payment_intent_id = p_payment_intent,
    updated_at = now() where booking_id = b.id and status = 'open';
  update public.booking_payments set payment_intent_id = p_payment_intent, updated_at = now()
   where booking_id = b.id and payment_intent_id is null;
  perform public.log_booking_event(b.id, 'booking_request_new', null,
    jsonb_build_object('replyBy', deadline));
  return jsonb_build_object('outcome', 'request_placed', 'bookingId', b.id, 'replyBy', deadline);
end;
$$;

create function public.booking_request_accept_start(p_booking uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  r public.booking_requests;
  me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = p_booking for update;
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if b.id is null or r.booking_id is null or b.owner_id <> me then
    perform public.raise_code('booking_not_found');
  end if;
  if r.status = 'accepted' then return jsonb_build_object('outcome', 'already_accepted'); end if;
  if r.status = 'pending' and r.reply_by <= now() then
    perform public.booking_request_expire_one(p_booking);
    return jsonb_build_object('outcome', 'expired');
  end if;
  if r.status not in ('pending', 'accepting') then
    return jsonb_build_object('outcome', r.status);
  end if;
  update public.booking_requests set status = 'accepting', updated_at = now()
   where booking_id = p_booking and status = 'pending';
  return jsonb_build_object('outcome', 'capture', 'bookingId', b.id,
    'paymentIntentId', r.payment_intent_id, 'amountCents', b.total_cents);
end;
$$;

create function public.booking_request_accept_failed(p_booking uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  r public.booking_requests;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into b from public.bookings where id = p_booking for update;
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if r.status = 'accepted' then return jsonb_build_object('outcome', 'already_accepted'); end if;
  if r.status <> 'accepting' then return jsonb_build_object('outcome', 'already_applied'); end if;
  update public.booking_requests set status = 'capture_failed', failure_reason = left(p_reason, 200),
    cancel_due = payment_intent_id is not null, updated_at = now() where booking_id = p_booking;
  update public.bookings set status = 'cancelled' where id = p_booking and status = 'requested';
  perform public.log_booking_event(p_booking, 'booking_request_capture_failed', null, '{}'::jsonb);
  return jsonb_build_object('outcome', 'capture_failed', 'bookingId', b.id,
    'paymentIntentId', r.payment_intent_id);
end;
$$;

create function public.booking_request_accept_complete(
  p_booking uuid, p_payment_intent text, p_amount_cents integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  r public.booking_requests;
  pay public.booking_payments;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into b from public.bookings where id = p_booking for update;
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if b.id is null or r.booking_id is null or r.payment_intent_id <> p_payment_intent then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  if r.status = 'accepted' then return jsonb_build_object('outcome', 'already_applied'); end if;
  if r.status <> 'accepting' or b.status <> 'requested' then
    return jsonb_build_object('outcome', 'booking_not_pending');
  end if;
  pay := public.ensure_booking_payment(b);
  if p_amount_cents <> pay.amount_cents then
    raise exception 'amount_mismatch' using errcode = 'P0001';
  end if;
  update public.booking_payments set status = 'paid', payment_intent_id = p_payment_intent,
    paid_at = now(), updated_at = now() where booking_id = p_booking;
  update public.booking_requests set status = 'accepted', cancel_due = false, updated_at = now()
   where booking_id = p_booking;
  update public.bookings set status = 'confirmed' where id = p_booking;
  insert into public.notification_emails (booking_id, kind, recipient_role)
  values (p_booking, 'booking_confirmed', 'renter'), (p_booking, 'booking_confirmed', 'owner')
  on conflict do nothing;
  perform public.log_booking_event(p_booking, 'booking_request_accepted', null, '{}'::jsonb);
  return jsonb_build_object('outcome', 'confirmed', 'bookingId', p_booking);
end;
$$;

create function public.booking_request_decline(p_booking uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  r public.booking_requests;
  me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = p_booking for update;
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if b.id is null or r.booking_id is null or b.owner_id <> me then
    perform public.raise_code('booking_not_found');
  end if;
  if r.status = 'pending' and r.reply_by <= now() then
    perform public.booking_request_expire_one(p_booking);
    return jsonb_build_object('outcome', 'expired');
  end if;
  if r.status <> 'pending' then return jsonb_build_object('outcome', r.status); end if;
  update public.booking_requests set status = 'declined', decline_reason = nullif(left(btrim(p_reason), 500), ''),
    cancel_due = payment_intent_id is not null, updated_at = now() where booking_id = p_booking;
  update public.bookings set status = 'declined' where id = p_booking;
  perform public.log_booking_event(p_booking, 'booking_request_declined', me,
    jsonb_build_object('reason', nullif(left(btrim(p_reason), 500), '')));
  return jsonb_build_object('outcome', 'declined', 'paymentIntentId', r.payment_intent_id);
end;
$$;

create function public.booking_request_expire_one(p_booking uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  r public.booking_requests;
begin
  select * into r from public.booking_requests where booking_id = p_booking for update;
  if r.status <> 'pending' or r.reply_by > now() then return false; end if;
  update public.booking_requests set status = 'expired', cancel_due = true, updated_at = now()
   where booking_id = p_booking;
  update public.bookings set status = 'expired' where id = p_booking and status = 'requested';
  perform public.log_booking_event(p_booking, 'booking_request_expired', null, '{}'::jsonb);
  return true;
end;
$$;

create function public.expire_booking_requests(p_booking uuid default null, p_limit integer default 100)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  row record;
  n integer := 0;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  for row in
    select booking_id from public.booking_requests
     where status = 'pending' and reply_by <= now()
       and (p_booking is null or booking_id = p_booking)
     order by reply_by limit greatest(1, least(p_limit, 1000))
     for update skip locked
  loop
    if public.booking_request_expire_one(row.booking_id) then n := n + 1; end if;
  end loop;
  return n;
end;
$$;

create function public.booking_request_cancelled(p_payment_intent text, p_booking uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.booking_requests;
  b public.bookings;
  next_status text;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into r from public.booking_requests
   where payment_intent_id = p_payment_intent
      or (booking_id = p_booking and status = 'checkout')
   for update;
  if r.booking_id is null then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  select * into b from public.bookings where id = r.booking_id for update;
  if r.status = 'checkout' then
    next_status := case when b.status = 'expired' then 'expired' else 'declined' end;
    update public.booking_requests set status = next_status, payment_intent_id = p_payment_intent,
      cancelled_at = now(), updated_at = now() where booking_id = r.booking_id;
  elsif r.status in ('pending', 'accepting') then
    next_status := case when r.reply_by <= now() then 'expired' else 'declined' end;
    update public.booking_requests set status = next_status, cancel_due = false,
      cancelled_at = now(), updated_at = now() where booking_id = r.booking_id;
  else
    return jsonb_build_object('outcome', 'ignored');
  end if;
  update public.bookings set status = next_status::public.booking_status
   where id = r.booking_id and status = 'requested';
  perform public.log_booking_event(r.booking_id,
    case when next_status = 'expired' then 'booking_request_expired' else 'booking_request_declined' end,
    null, jsonb_build_object('reason', 'payment_intent_canceled'));
  return jsonb_build_object('outcome', next_status, 'bookingId', r.booking_id);
end;
$$;

create function public.booking_request_cancel_candidates(p_limit integer default 50)
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'bookingId', r.booking_id, 'paymentIntentId', r.payment_intent_id)), '[]'::jsonb)
    from (
      select booking_id, payment_intent_id from public.booking_requests
       where cancel_due and cancelled_at is null and payment_intent_id is not null
       order by created_at limit greatest(1, least(p_limit, 200))
    ) r;
$$;

create function public.booking_request_cancel_recorded(p_booking uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.booking_requests set cancel_due = false, cancelled_at = now(), updated_at = now()
   where booking_id = p_booking and cancel_due;
end;
$$;

create function public.dashboard_owner_booking_requests(p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'serverNow', now(),
    'items', coalesce((
    select jsonb_agg(x.item order by x.reply_by, x.created_at)
      from (
      select r.reply_by, r.created_at, jsonb_build_object(
      'bookingId', b.id,
      'listingId', b.listing_id,
      'listingTitle', l.title,
      'photoPath', public.dashboard_first_photo(b.listing_id),
      'renterFirstName', coalesce(nullif(btrim(p.first_name), ''), 'Renter'),
      'renterRatingAverage', rs.avg_rating,
      'renterRatingCount', coalesce(rs.review_count, 0),
      'startDate', b.start_date,
      'endDate', b.end_date,
      'quantity', b.quantity,
      'totalCents', b.total_cents,
      'replyBy', r.reply_by
    ) as item
    from public.booking_requests r
    join public.bookings b on b.id = r.booking_id
    join public.listings l on l.id = r.listing_id
    join public.profiles p on p.id = r.renter_id
    left join public.rating_stats rs on rs.subject_kind = 'renter' and rs.subject_id = r.renter_id
    where r.owner_id = me and r.status = 'pending' and r.reply_by > now()
    order by r.reply_by, r.created_at limit greatest(1, least(p_limit, 100))
    ) x
    ), '[]'::jsonb)
  );
end;
$$;

create function public.listing_save_booking_mode(
  target uuid, p_booking_mode public.booking_mode, p_expected_updated_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.listings;
  token timestamptz;
begin
  l := public.owner_listing_for_write(target, p_expected_updated_at);
  if p_booking_mode is null then perform public.raise_code('invalid_booking_mode'); end if;
  update public.listings set booking_mode = p_booking_mode where id = target;
  token := public.listing_touch(target, l.wizard_step);
  return jsonb_build_object('updatedAt', token);
end;
$$;

create or replace function public.apply_stripe_event(
  p_event_id text, p_type text, p_created timestamptz, p_session_id text, p_booking uuid,
  p_payment_intent text, p_amount_cents integer, p_payment_status text,
  p_capture_before timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.stripe_events (id, type, stripe_created_at, booking_id)
  values (p_event_id, p_type, p_created, p_booking)
  on conflict (id) do nothing;
  if not found then return jsonb_build_object('outcome', 'duplicate'); end if;

  result := case
    when p_type = 'payment_intent.amount_capturable_updated'
         and p_payment_status = 'requires_capture'
         and exists (select 1 from public.booking_requests r where r.payment_intent_id = p_payment_intent
                     or r.booking_id = p_booking) then
      public.booking_request_place(p_booking, p_payment_intent, p_capture_before)
    when p_type = 'payment_intent.succeeded'
         and exists (select 1 from public.booking_requests r where r.payment_intent_id = p_payment_intent) then
      public.booking_request_accept_complete(p_booking, p_payment_intent, p_amount_cents)
    when p_type = 'payment_intent.canceled'
         and exists (select 1 from public.booking_requests r
                      where r.payment_intent_id = p_payment_intent or r.booking_id = p_booking) then
      public.booking_request_cancelled(p_payment_intent, p_booking)
    when p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
      case when p_payment_status in ('paid', 'no_payment_required')
           then public.payment_session_completed(p_session_id, p_booking, p_payment_intent, p_amount_cents)
           else jsonb_build_object('outcome', 'awaiting_payment') end
    when p_type in ('checkout.session.expired', 'checkout.session.async_payment_failed')
         and exists (select 1 from public.renter_balances r
                      where r.checkout_session_id = p_session_id and r.status = 'open') then
      public.balance_checkout_closed(p_session_id)
    when p_type = 'checkout.session.expired' then
      public.payment_session_closed(p_session_id, p_booking, 'expired')
    when p_type = 'checkout.session.async_payment_failed' then
      public.payment_session_closed(p_session_id, p_booking, 'failed')
    when p_type in ('payment_intent.amount_capturable_updated', 'payment_intent.requires_action',
                    'payment_intent.payment_failed', 'payment_intent.canceled') then
      public.apply_hold_event(p_type, p_payment_intent, p_amount_cents, p_capture_before)
    else jsonb_build_object('outcome', 'ignored') end;

  update public.stripe_events set outcome = result ->> 'outcome' where id = p_event_id;
  return result;
end;
$$;

create or replace function public.dashboard_booking_status(b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case when b.status in ('pending_payment', 'requested') and b.expires_at <= now() then 'expired'
              else b.status::text end;
$$;

create or replace function public.dashboard_booking_tab(b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when b.status = 'draft' then null
    when b.status in ('pending_payment', 'requested') and b.expires_at > now() then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date < b.start_date then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date <= b.last_day then 'active'
    when b.status in ('in_progress', 'return_due', 'overdue', 'owner_review', 'unresolved') then 'active'
    else 'past' end;
$$;

create or replace function public.dashboard_next_action(b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when b.status = 'requested' then 'none'
    when public.dashboard_booking_tab(b) = 'upcoming' and b.status = 'pending_payment' then 'continue_payment'
    when b.needs_windows_at is not null and b.status in ('confirmed', 'ready') then 'choose_windows'
    when b.status = 'unresolved' then 'resolve_handoff'
    when b.status = 'overdue' then 'return_overdue'
    when b.status = 'owner_review' then 'none'
    when public.dashboard_booking_tab(b) = 'upcoming' then 'prepare_handoff'
    when public.dashboard_booking_tab(b) = 'active' then 'return_item'
    else 'none' end;
$$;

do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.checkout_context(uuid,uuid)'::regprocedure);
  fixed := replace(src, '''id'', b.id, ''status'', b.status, ''expiresAt'', b.expires_at,',
    '''id'', b.id, ''status'', b.status, ''bookingMode'', b.booking_mode, ''expiresAt'', b.expires_at,');
  if fixed = src then raise exception 'checkout_context: booking mode not added'; end if;
  execute fixed;

  src := pg_get_functiondef('public.get_booking_payment_status(uuid)'::regprocedure);
  fixed := replace(src, '''id'', b.id, ''publicCode'', b.public_code,',
    '''serverNow'', now(), ''id'', b.id, ''publicCode'', b.public_code,');
  if fixed = src then raise exception 'get_booking_payment_status: server time not added'; end if;
  src := fixed;
  fixed := replace(src, '''expiresAt'', b.expires_at,',
    '''expiresAt'', b.expires_at, ''bookingRequest'', (select jsonb_build_object(''status'', r.status, ''replyBy'', r.reply_by, ''failureReason'', r.failure_reason, ''ownerFirstName'', (select p.first_name from public.profiles p where p.id = b.owner_id)) from public.booking_requests r where r.booking_id = b.id),');
  if fixed = src then raise exception 'get_booking_payment_status: request status not added'; end if;
  execute fixed;

  src := pg_get_functiondef('public.listing_lock_facts(uuid)'::regprocedure);
  fixed := replace(src, 'b.status = ''pending_payment''',
    'b.status in (''pending_payment'', ''requested'')');
  if fixed = src then raise exception 'listing_lock_facts: request holds not included'; end if;
  execute fixed;
end $$;

insert into public.notification_types (type, label, description, critical, default_email)
values ('booking_request', 'Booking requests', 'Requests to book and their outcomes.', true, true)
on conflict (type) do nothing;

insert into public.notification_event_map (event_kind, type, audience, title, body) values
  ('booking_request_new', 'booking_request', 'owner', 'New booking request', 'A renter is waiting for your response.'),
  ('booking_request_declined', 'booking_request', 'renter', 'Your request was declined', 'Your card authorization is being released.'),
  ('booking_request_expired', 'booking_request', 'renter', 'Your request expired', 'The response deadline passed and your card authorization is being released.'),
  ('booking_request_capture_failed', 'booking_request', 'renter', 'Booking could not be confirmed', 'Your card was not charged. Please try another listing.')
on conflict (event_kind) do update set type = excluded.type, audience = excluded.audience,
  title = excluded.title, body = excluded.body;

revoke execute on function public.booking_request_after_insert() from public, anon, authenticated, service_role;
revoke execute on function public.booking_request_checkout_closed() from public, anon, authenticated, service_role;
revoke execute on function public.validate_booking_request_pickup() from public, anon, authenticated, service_role;
revoke execute on function public.booking_request_place(uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.booking_request_accept_start(uuid) from public, anon;
revoke execute on function public.booking_request_accept_failed(uuid, text) from public, anon, authenticated;
revoke execute on function public.booking_request_accept_complete(uuid, text, integer) from public, anon, authenticated;
revoke execute on function public.booking_request_decline(uuid, text) from public, anon;
revoke execute on function public.booking_request_expire_one(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.expire_booking_requests(uuid, integer) from public, anon, authenticated;
revoke execute on function public.booking_request_cancelled(text, uuid) from public, anon, authenticated;
revoke execute on function public.booking_request_cancel_candidates(integer) from public, anon, authenticated;
revoke execute on function public.booking_request_cancel_recorded(uuid) from public, anon, authenticated;
revoke execute on function public.dashboard_owner_booking_requests(integer) from public, anon;
grant execute on function public.dashboard_owner_booking_requests(integer) to authenticated;
grant execute on function public.booking_request_place(uuid, text, timestamptz) to service_role;
grant execute on function public.booking_request_accept_start(uuid) to authenticated;
grant execute on function public.booking_request_accept_failed(uuid, text) to service_role;
grant execute on function public.booking_request_accept_complete(uuid, text, integer) to service_role;
grant execute on function public.booking_request_decline(uuid, text) to authenticated;
grant execute on function public.expire_booking_requests(uuid, integer) to service_role;
grant execute on function public.booking_request_cancelled(text, uuid) to service_role;
grant execute on function public.booking_request_cancel_candidates(integer) to service_role;
grant execute on function public.booking_request_cancel_recorded(uuid) to service_role;
revoke execute on function public.listing_save_booking_mode(uuid, public.booking_mode, timestamptz)
  from public, anon;
grant execute on function public.listing_save_booking_mode(uuid, public.booking_mode, timestamptz)
  to authenticated;
