-- =============================================================================================
-- Phase 4b: Stripe Checkout payments.
--
-- Charge model: the renter pays the platform account (Stripe Checkout, test mode first). Each
-- booking records the owner's share (rental after discount + delivery + installation) for a
-- later Connect transfer (Phase 9, `transfer_group = booking_<id>`); the platform keeps the
-- service fee, protection and tax.
--
-- Timing: a booking holds stock for platform_config.booking_hold_minutes (35). Its Checkout
-- Session expires after checkout_session_minutes (30, Stripe's minimum) and must end before the
-- hold does, so a session that is still payable always has its dates held. Payment events are
-- applied here in one transaction each, so a Stripe retry after a failure re-applies cleanly.
--
-- Only the service role (API routes, webhook, reconciliation) calls these functions. A renter can
-- read the status of their own booking through get_booking_payment_status().
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column checkout_session_minutes integer not null default 30
    check (checkout_session_minutes between 30 and 1440),
  -- Resend free tier: 100 emails/day, 3,000/month.
  add column email_daily_limit integer not null default 100 check (email_daily_limit >= 0),
  add column email_monthly_limit integer not null default 3000 check (email_monthly_limit >= 0);
alter table public.platform_config alter column booking_hold_minutes set default 35;
update public.platform_config set booking_hold_minutes = 35;
-- The session (rounded up to the next minute by the server) must end before the hold.
alter table public.platform_config add constraint platform_config_hold_outlasts_checkout
  check (booking_hold_minutes >= checkout_session_minutes + 2);

comment on column public.platform_config.checkout_session_minutes is
  'Stripe Checkout Session lifetime (Stripe allows 30 min to 24 h). Must end before the booking hold.';

-- ---------------------------------------------------------------------------------------------
-- Tables (service role only, except booking_payments which renter and owner may read)
-- ---------------------------------------------------------------------------------------------
create table public.payment_customers (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  stripe_customer_id text not null unique check (stripe_customer_id ~ '^cus_'),
  created_at timestamptz not null default now()
);

create table public.booking_payments (
  booking_id uuid primary key references public.bookings (id) on delete restrict,
  currency text not null default 'usd' check (currency = 'usd'),
  amount_cents integer not null check (amount_cents > 0),
  owner_share_cents integer not null check (owner_share_cents >= 0),
  platform_share_cents integer not null check (platform_share_cents >= 0),
  status text not null default 'unpaid'
    check (status in ('unpaid', 'paid', 'refund_pending', 'refunded')),
  payment_intent_id text unique,
  paid_at timestamptz,
  -- Phase 9 (Connect): 'awaiting_connect' until the owner's share is transferred.
  transfer_status text not null default 'awaiting_connect'
    check (transfer_status in ('awaiting_connect', 'not_due', 'transferred')),
  transfer_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (owner_share_cents + platform_share_cents = amount_cents)
);

create table public.checkout_sessions (
  id text primary key check (id ~ '^cs_'),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  attempt integer not null check (attempt >= 0),
  status text not null default 'open' check (status in ('open', 'complete', 'expired', 'failed')),
  url text,
  expires_at timestamptz not null,
  amount_cents integer not null check (amount_cents > 0),
  payment_intent_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (booking_id, attempt)
);
-- One active session per booking.
create unique index checkout_sessions_one_open_idx on public.checkout_sessions (booking_id)
  where status = 'open';

create table public.payment_refunds (
  payment_intent_id text primary key,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'created', 'failed')),
  stripe_refund_id text unique,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payment_refunds_open_idx on public.payment_refunds (created_at)
  where status in ('pending', 'failed');

-- Processed Stripe webhook events (idempotency).
create table public.stripe_events (
  id text primary key,
  type text not null,
  stripe_created_at timestamptz not null,
  booking_id uuid,
  outcome text,
  received_at timestamptz not null default now()
);

create table public.notification_emails (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  kind text not null check (kind in ('booking_confirmed', 'payment_refunded')),
  recipient_role text not null check (recipient_role in ('renter', 'owner')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts integer not null default 0,
  claimed_at timestamptz,
  provider_message_id text,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (booking_id, kind, recipient_role)
);
create index notification_emails_queue_idx on public.notification_emails (created_at)
  where status in ('pending', 'sending', 'failed');
create index notification_emails_sent_idx on public.notification_emails (sent_at)
  where status in ('sending', 'sent');

alter table public.payment_customers enable row level security;
alter table public.booking_payments enable row level security;
alter table public.checkout_sessions enable row level security;
alter table public.payment_refunds enable row level security;
alter table public.stripe_events enable row level security;
alter table public.notification_emails enable row level security;
revoke all on public.payment_customers, public.booking_payments, public.checkout_sessions,
  public.payment_refunds, public.stripe_events, public.notification_emails from anon, authenticated;

create policy "booking_payments: renter or owner read" on public.booking_payments
  for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                   and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));
grant select on public.booking_payments to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- The owner's share of a booking: what the owner provides (rental after discount, delivery,
-- installation). Service fee, protection and tax stay with the platform.
create function public.booking_owner_share_cents(b public.bookings)
returns integer
language sql
immutable
set search_path = ''
as $$
  select b.rental_cents - b.discount_cents + b.delivery_cents + b.installation_cents;
$$;

create function public.ensure_booking_payment(b public.bookings)
returns public.booking_payments
language plpgsql
security definer
set search_path = ''
as $$
declare
  pay public.booking_payments;
  owner_share integer := public.booking_owner_share_cents(b);
begin
  insert into public.booking_payments (booking_id, currency, amount_cents, owner_share_cents,
                                       platform_share_cents)
  values (b.id, b.currency, b.total_cents, owner_share, b.total_cents - owner_share)
  on conflict (booking_id) do nothing;
  select * into pay from public.booking_payments p where p.booking_id = b.id for update;
  return pay;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Checkout: context, customer, session record
-- ---------------------------------------------------------------------------------------------
create function public.checkout_context(target uuid, renter uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings;
  s public.checkout_sessions;
  cfg public.platform_config;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.bookings x set status = 'expired'
   where x.id = target and x.status = 'pending_payment' and x.expires_at <= now();
  select * into b from public.bookings x where x.id = target and x.renter_id = renter;
  if b.id is null then
    raise exception 'booking_not_found' using errcode = 'P0001';
  end if;
  select * into cfg from public.platform_config;
  select * into s from public.checkout_sessions x where x.booking_id = target and x.status = 'open';
  return jsonb_build_object(
    'booking', jsonb_build_object(
      'id', b.id, 'status', b.status, 'expiresAt', b.expires_at, 'listingId', b.listing_id,
      'listingTitle', (select l.title from public.listings l where l.id = b.listing_id),
      'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
      'handoff', b.handoff, 'currency', b.currency,
      'amounts', jsonb_build_object(
        'rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
        'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents,
        'installationCents', b.installation_cents, 'protectionCents', b.protection_cents,
        'taxCents', b.tax_cents, 'totalCents', b.total_cents, 'holdCents', b.hold_cents)),
    'openSession', case when s.id is null then null
                        else jsonb_build_object('id', s.id, 'url', s.url, 'expiresAt', s.expires_at) end,
    'attempt', (select count(*) from public.checkout_sessions x where x.booking_id = target),
    'customerId', (select c.stripe_customer_id from public.payment_customers c where c.user_id = renter),
    'renterEmail', (select u.email from auth.users u where u.id = renter),
    'sessionMinutes', cfg.checkout_session_minutes);
end;
$$;

create function public.save_payment_customer(renter uuid, customer_id text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.payment_customers (user_id, stripe_customer_id)
  values (renter, customer_id)
  on conflict (user_id) do nothing;
$$;

create function public.record_checkout_session(
  target uuid, renter uuid, p_session_id text, p_url text, p_expires_at timestamptz,
  p_attempt integer, p_amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bookings;
  pay public.booking_payments;
  s public.checkout_sessions;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into b from public.bookings x where x.id = target and x.renter_id = renter for update;
  if b.id is null then
    raise exception 'booking_not_found' using errcode = 'P0001';
  end if;
  if p_amount_cents <> b.total_cents then
    raise exception 'amount_mismatch' using errcode = 'P0001';
  end if;
  pay := public.ensure_booking_payment(b);
  insert into public.checkout_sessions (id, booking_id, attempt, url, expires_at, amount_cents)
  values (p_session_id, target, p_attempt, p_url, p_expires_at, p_amount_cents)
  on conflict (id) do nothing;
  select * into s from public.checkout_sessions x where x.id = p_session_id;
  return jsonb_build_object('id', s.id, 'url', s.url, 'expiresAt', s.expires_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Payment results. Order-independent: a confirmed booking is never released, and a payment for a
-- booking that no longer holds its dates becomes a refund.
-- ---------------------------------------------------------------------------------------------
create function public.payment_session_completed(
  p_session_id text, p_booking uuid, p_payment_intent text, p_amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
  b public.bookings;
  pay public.booking_payments;
  reason text;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Trust our own session record over the event's metadata.
  select coalesce((select cs.booking_id from public.checkout_sessions cs where cs.id = p_session_id),
                  p_booking) into target;
  select * into b from public.bookings x where x.id = target for update;
  if b.id is null or p_payment_intent is null then
    return jsonb_build_object('outcome', 'ignored');
  end if;

  update public.checkout_sessions
     set status = 'complete', payment_intent_id = p_payment_intent, updated_at = now()
   where id = p_session_id;
  pay := public.ensure_booking_payment(b);

  -- Same payment seen again (webhook retry, reconciliation).
  if (pay.payment_intent_id = p_payment_intent and pay.status <> 'unpaid')
     or exists (select 1 from public.payment_refunds r where r.payment_intent_id = p_payment_intent) then
    return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id,
                              'bookingStatus', b.status, 'paymentStatus', pay.status);
  end if;

  if b.status = 'pending_payment' and b.expires_at > now() and pay.status = 'unpaid'
     and p_amount_cents = pay.amount_cents then
    update public.bookings set status = 'confirmed' where id = b.id;
    update public.booking_payments
       set status = 'paid', payment_intent_id = p_payment_intent, paid_at = now(), updated_at = now()
     where booking_id = b.id;
    insert into public.notification_emails (booking_id, kind, recipient_role)
    values (b.id, 'booking_confirmed', 'renter'), (b.id, 'booking_confirmed', 'owner')
    on conflict do nothing;
    return jsonb_build_object('outcome', 'confirmed', 'bookingId', b.id);
  end if;

  -- Paid, but the booking no longer holds its dates (or was already paid, or the amount differs).
  reason := case
    when p_amount_cents <> pay.amount_cents then 'amount_mismatch'
    when pay.status <> 'unpaid' then 'duplicate_payment'
    else 'booking_not_pending' end;
  if b.status = 'pending_payment' then
    update public.bookings set status = 'expired' where id = b.id;
  end if;
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason)
  values (p_payment_intent, b.id, p_amount_cents, reason)
  on conflict do nothing;
  if pay.status = 'unpaid' then
    update public.booking_payments
       set status = 'refund_pending', payment_intent_id = p_payment_intent,
           transfer_status = 'not_due', updated_at = now()
     where booking_id = b.id;
  end if;
  insert into public.notification_emails (booking_id, kind, recipient_role)
  values (b.id, 'payment_refunded', 'renter')
  on conflict do nothing;
  return jsonb_build_object('outcome', 'refund_required', 'bookingId', b.id, 'reason', reason,
                            'paymentIntentId', p_payment_intent, 'amountCents', p_amount_cents);
end;
$$;

-- Session expired (or its async payment failed): release the dates unless the booking is paid
-- or another session is still open.
create function public.payment_session_closed(p_session_id text, p_booking uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
  b public.bookings;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_reason not in ('expired', 'failed') then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  select coalesce((select cs.booking_id from public.checkout_sessions cs where cs.id = p_session_id),
                  p_booking) into target;
  select * into b from public.bookings x where x.id = target for update;
  if b.id is null then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  update public.checkout_sessions
     set status = p_reason, updated_at = now()
   where id = p_session_id and status = 'open';

  if b.status = 'pending_payment'
     and not exists (select 1 from public.checkout_sessions cs
                      where cs.booking_id = b.id and cs.status = 'open')
     and not exists (select 1 from public.booking_payments p
                      where p.booking_id = b.id and p.status <> 'unpaid') then
    update public.bookings set status = 'expired' where id = b.id;
    return jsonb_build_object('outcome', 'released', 'bookingId', b.id);
  end if;
  return jsonb_build_object('outcome', 'ignored', 'bookingId', b.id, 'bookingStatus', b.status);
end;
$$;

-- Webhook entry point: records the event id and applies it in the same transaction, so a
-- duplicate is a no-op and a failed attempt leaves nothing behind for Stripe's retry.
create function public.apply_stripe_event(
  p_event_id text, p_type text, p_created timestamptz, p_session_id text, p_booking uuid,
  p_payment_intent text, p_amount_cents integer, p_payment_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.stripe_events (id, type, stripe_created_at, booking_id)
  values (p_event_id, p_type, p_created, p_booking)
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  result := case
    when p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
      case when p_payment_status in ('paid', 'no_payment_required')
           then public.payment_session_completed(p_session_id, p_booking, p_payment_intent, p_amount_cents)
           else jsonb_build_object('outcome', 'awaiting_payment') end
    when p_type = 'checkout.session.expired' then
      public.payment_session_closed(p_session_id, p_booking, 'expired')
    when p_type = 'checkout.session.async_payment_failed' then
      public.payment_session_closed(p_session_id, p_booking, 'failed')
    else jsonb_build_object('outcome', 'ignored') end;

  update public.stripe_events set outcome = result ->> 'outcome' where id = p_event_id;
  return result;
end;
$$;

create function public.record_refund_result(
  p_payment_intent text, p_refund_id text, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.payment_refunds;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.payment_refunds
     set status = case when p_ok then 'created' else 'failed' end,
         stripe_refund_id = coalesce(p_refund_id, stripe_refund_id),
         attempts = attempts + 1, last_error = case when p_ok then null else left(p_error, 500) end,
         updated_at = now()
   where payment_intent_id = p_payment_intent
  returning * into r;
  if p_ok and r.booking_id is not null then
    update public.booking_payments
       set status = 'refunded', updated_at = now()
     where booking_id = r.booking_id and payment_intent_id = p_payment_intent
       and status = 'refund_pending';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reconciliation (missed webhooks, sessions left open, refunds to retry)
-- ---------------------------------------------------------------------------------------------
create function public.payment_reconcile_candidates(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public.expire_stale_bookings();
  return jsonb_build_object(
    -- Still waiting for payment: ask Stripe whether the session completed or expired.
    'pending', coalesce((select jsonb_agg(jsonb_build_object('bookingId', x.booking_id, 'sessionId', x.id))
                           from (select cs.booking_id, cs.id from public.checkout_sessions cs
                                   join public.bookings b on b.id = cs.booking_id
                                  where cs.status = 'open' and b.status = 'pending_payment'
                                    and cs.created_at < now() - interval '2 minutes'
                                  order by cs.created_at limit p_limit) x), '[]'::jsonb),
    -- Booking cancelled or expired while its session is still open: expire the session.
    'stale', coalesce((select jsonb_agg(jsonb_build_object('bookingId', x.booking_id, 'sessionId', x.id))
                         from (select cs.booking_id, cs.id from public.checkout_sessions cs
                                 join public.bookings b on b.id = cs.booking_id
                                where cs.status = 'open' and b.status <> 'pending_payment'
                                order by cs.created_at limit p_limit) x), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('paymentIntentId', x.payment_intent_id,
                                                             'bookingId', x.booking_id,
                                                             'amountCents', x.amount_cents))
                           from (select r.* from public.payment_refunds r
                                  where r.status = 'pending' or (r.status = 'failed' and r.attempts < 5)
                                  order by r.created_at limit p_limit) x), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Email queue. Claims pending emails up to the remaining daily and monthly quota; claimed rows
-- left in 'sending' for 10 minutes (crashed sender) are claimed again.
-- ---------------------------------------------------------------------------------------------
create function public.claim_notification_emails(p_limit integer default 20)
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
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
           'to', au.email, 'firstName', p.first_name,
           'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date,
           'endDate', b.end_date, 'quantity', b.quantity, 'handoff', b.handoff,
           'totalCents', b.total_cents, 'ownerShareCents', public.booking_owner_share_cents(b),
           'refundCents', (select r.amount_cents from public.payment_refunds r
                            where r.booking_id = b.id order by r.created_at desc limit 1))
         order by u.created_at), '[]'::jsonb)
    into claimed
    from upd u
    join public.bookings b on b.id = u.booking_id
    join public.listings l on l.id = b.listing_id
    join public.profiles p on p.id = case when u.recipient_role = 'renter' then b.renter_id else b.owner_id end
    join auth.users au on au.id = p.id;
  return claimed;
end;
$$;

create function public.mark_notification_email(p_id uuid, p_sent boolean, p_provider_id text default null,
                                               p_error text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notification_emails
     set status = case when p_sent then 'sent' else 'failed' end,
         sent_at = case when p_sent then now() else null end,
         provider_message_id = coalesce(p_provider_id, provider_message_id),
         last_error = case when p_sent then null else left(p_error, 500) end
   where id = p_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- Renter view of a booking's payment state (success / cancel pages poll this).
-- ---------------------------------------------------------------------------------------------
create function public.get_booking_payment_status(target uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id,
    'status', case when b.status = 'pending_payment' and b.expires_at <= now() then 'expired'
                   else b.status::text end,
    'expiresAt', b.expires_at,
    'paymentStatus', coalesce(p.status, 'unpaid'),
    'sessionOpen', exists (select 1 from public.checkout_sessions cs
                            where cs.booking_id = b.id and cs.status = 'open'
                              and cs.expires_at > now()),
    'listingId', b.listing_id,
    'listingTitle', l.title,
    'startDate', b.start_date,
    'endDate', b.end_date,
    'quantity', b.quantity,
    'handoff', b.handoff,
    'totalCents', b.total_cents)
  from public.bookings b
  join public.listings l on l.id = b.listing_id
  left join public.booking_payments p on p.booking_id = b.id
  where b.id = target and b.renter_id = (select auth.uid());
$$;

-- ---------------------------------------------------------------------------------------------
-- Function access
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.booking_owner_share_cents(public.bookings) from public, anon, authenticated;
revoke execute on function public.ensure_booking_payment(public.bookings) from public, anon, authenticated;
revoke execute on function public.checkout_context(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.save_payment_customer(uuid, text) from public, anon, authenticated;
revoke execute on function public.record_checkout_session(uuid, uuid, text, text, timestamptz, integer, integer)
  from public, anon, authenticated;
revoke execute on function public.payment_session_completed(text, uuid, text, integer) from public, anon, authenticated;
revoke execute on function public.payment_session_closed(text, uuid, text) from public, anon, authenticated;
revoke execute on function public.apply_stripe_event(text, text, timestamptz, text, uuid, text, integer, text)
  from public, anon, authenticated;
revoke execute on function public.record_refund_result(text, text, boolean, text) from public, anon, authenticated;
revoke execute on function public.payment_reconcile_candidates(integer) from public, anon, authenticated;
revoke execute on function public.claim_notification_emails(integer) from public, anon, authenticated;
revoke execute on function public.mark_notification_email(uuid, boolean, text, text) from public, anon, authenticated;
revoke execute on function public.get_booking_payment_status(uuid) from public, anon;

grant execute on function public.checkout_context(uuid, uuid) to service_role;
grant execute on function public.save_payment_customer(uuid, text) to service_role;
grant execute on function public.record_checkout_session(uuid, uuid, text, text, timestamptz, integer, integer)
  to service_role;
grant execute on function public.payment_session_completed(text, uuid, text, integer) to service_role;
grant execute on function public.payment_session_closed(text, uuid, text) to service_role;
grant execute on function public.apply_stripe_event(text, text, timestamptz, text, uuid, text, integer, text)
  to service_role;
grant execute on function public.record_refund_result(text, text, boolean, text) to service_role;
grant execute on function public.payment_reconcile_candidates(integer) to service_role;
grant execute on function public.claim_notification_emails(integer) to service_role;
grant execute on function public.mark_notification_email(uuid, boolean, text, text) to service_role;
grant execute on function public.get_booking_payment_status(uuid) to authenticated;
