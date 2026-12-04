-- =============================================================================================
-- Phase 13e: customer profile data for the Admin portal.
-- All private reads/writes go through SECURITY DEFINER RPCs: staff_assert runs first, the action is
-- audited, and Reveal / message access additionally require a reason, a confirmation code and a
-- fresh TOTP. The confirmation code is an operator action, not a second factor; AAL2 comes from
-- signed claims. Fields that can identify a person stay masked until Reveal.
-- =============================================================================================

alter table public.platform_config
  add column if not exists device_fingerprint_max_chars integer not null default 256
    check (device_fingerprint_max_chars between 16 and 512),
  add column if not exists device_label_max_chars integer not null default 80
    check (device_label_max_chars between 4 and 200),
  add column if not exists staff_note_max_chars integer not null default 2000
    check (staff_note_max_chars between 20 and 10000),
  add column if not exists staff_timeline_limit integer not null default 200
    check (staff_timeline_limit between 20 and 1000);

-- Stripe fingerprints arrive with webhook payloads. The database only stores opaque tokens.
alter table public.booking_payments
  add column if not exists card_fingerprint text
    check (card_fingerprint is null or length(card_fingerprint) <= 256),
  add column if not exists card_brand text;
alter table public.owner_payout_accounts
  add column if not exists bank_fingerprint text
    check (bank_fingerprint is null or length(bank_fingerprint) <= 256),
  add column if not exists bank_last4 text
    check (bank_last4 is null or bank_last4 ~ '^[0-9]{4}$');

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  public_code text unique,
  user_id uuid not null references public.profiles (id) on delete cascade,
  fingerprint text not null,
  label text,
  user_agent text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (user_id, fingerprint)
);
create index if not exists user_devices_fingerprint_idx on public.user_devices (fingerprint);
drop trigger if exists user_devices_public_code on public.user_devices;
create trigger user_devices_public_code before insert on public.user_devices
  for each row execute function public.set_public_code('DV');

create table if not exists public.user_sign_ins (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  at timestamptz not null default now(),
  ip text,
  user_agent text,
  result text not null default 'ok' check (result in ('ok', 'refused'))
);
create index if not exists user_sign_ins_user_at on public.user_sign_ins (user_id, at desc);

create table if not exists public.staff_customer_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete restrict,
  staff_id uuid not null references auth.users (id) on delete restrict,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists staff_customer_notes_user_idx
  on public.staff_customer_notes (user_id, created_at desc);

create or replace function public.staff_customer_notes_append_only()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'staff_customer_notes is append-only';
end $$;
drop trigger if exists staff_customer_notes_append_only on public.staff_customer_notes;
create trigger staff_customer_notes_append_only
  before update or delete on public.staff_customer_notes
  for each row execute function public.staff_customer_notes_append_only();

alter table public.user_devices enable row level security;
alter table public.user_sign_ins enable row level security;
alter table public.staff_customer_notes enable row level security;
revoke all on public.user_devices, public.user_sign_ins, public.staff_customer_notes
  from anon, authenticated, service_role;
create policy "user_devices: read own" on public.user_devices for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.user_devices to authenticated;

-- Public codes must be globally unique, including the new device records.
create or replace function public.public_code_used(p_code text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.bookings where public_code = p_code)
      or exists (select 1 from public.booking_payments where public_code = p_code)
      or exists (select 1 from public.booking_charges where public_code = p_code)
      or exists (select 1 from public.payment_refunds where public_code = p_code)
      or exists (select 1 from public.owner_transfers where public_code = p_code)
      or exists (select 1 from public.listings where public_code = p_code)
      or exists (select 1 from public.auctions where public_code = p_code)
      or exists (select 1 from public.damage_claims where public_code = p_code)
      or exists (select 1 from public.payment_disputes where public_code = p_code)
      or exists (select 1 from public.support_requests where public_code = p_code)
      or exists (select 1 from public.user_devices where public_code = p_code);
$$;

-- Internal helper: renter of a payment's booking (used by linked-account checks).
create or replace function public.pay_booking_renter(p_booking uuid)
returns uuid language sql stable set search_path = '' as $$
  select renter_id from public.bookings where id = p_booking;
$$;
revoke all on function public.pay_booking_renter(uuid) from public, anon, authenticated;

-- Reason + confirmation-code guard. The refusal is audited here so callers can return cleanly.
create or replace function public.staff_reason_code_ok(
  p_actor uuid, p_action text, p_module text, p_reason text, p_code text,
  p_entity_id text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if btrim(coalesce(p_code, '')) = ''
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(p_actor, p_action, p_module, 'customer', p_entity_id,
      p_reason => coalesce(p_reason, 'reason and code required'), p_result => 'refused');
    return false;
  end if;
  return true;
end $$;
revoke all on function public.staff_reason_code_ok(uuid, text, text, text, text, text)
  from public, anon, authenticated;

-- Masked overview plus automatic watch signals. No contact detail leaves this function.
create or replace function public.staff_customer_profile(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customer_profile_view', 'Customers');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    perform public.write_admin_audit((authz ->> 'staff')::uuid, 'customer_profile_view', 'Customers',
      p_entity_id => p_user::text, p_reason => 'not_found', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'customer_profile_view', 'Customers',
    'customer', p_user::text, p_reason => 'masked private profile read');
  return jsonb_build_object(
    'ok', true,
    'overview', (
      select jsonb_build_object(
        'userId', p.id, 'name', btrim(concat_ws(' ', p.first_name, p.last_name)),
        'emailMasked', public.staff_mask_email(u.email),
        'phoneMasked', public.staff_mask_phone(u.phone),
        'city', p.city, 'status', coalesce(r.status::text, 'active'),
        'createdAt', p.created_at, 'onboardedAt', p.onboarding_completed_at,
        'ownerEnabledAt', p.owner_enabled_at,
        'payoutStatus', coalesce(a.status_text, 'not_connected'))
      from public.profiles p
      join auth.users u on u.id = p.id
      left join public.account_restrictions r on r.user_id = p.id
      left join (
        select owner_id,
               case when payouts_enabled then 'enabled' else 'held' end as status_text
          from public.owner_payout_accounts
      ) a on a.owner_id = p.id
      where p.id = p_user),
    'signals', coalesce((
      select jsonb_agg(s.signal order by s.at desc) from (
        select jsonb_build_object('kind', 'open_dispute', 'count', count(*)::integer) as signal,
               max(d.created_at) as at
          from public.disputes d join public.bookings b on b.id = d.booking_id
         where (b.renter_id = p_user or b.owner_id = p_user) and d.stage <> 'resolved'
        having count(*) > 0
        union all
        select jsonb_build_object('kind', 'chargeback', 'count', count(*)::integer), max(pd.created_at)
          from public.payment_disputes pd join public.bookings b on b.id = pd.booking_id
         where (b.renter_id = p_user or b.owner_id = p_user) and pd.closed_at is null
        having count(*) > 0
        union all
        select jsonb_build_object('kind', 'unpaid_balance', 'count', count(*)::integer), max(ch.created_at)
          from public.booking_charges ch join public.bookings b on b.id = ch.booking_id
         where (b.renter_id = p_user or b.owner_id = p_user)
           and ch.status in ('failed', 'moved_to_balance')
        having count(*) > 0
        union all
        select jsonb_build_object('kind', 'account_restriction', 'status', r.status::text), r.set_at
          from public.account_restrictions r
         where r.user_id = p_user and r.status <> 'active'
        union all
        select jsonb_build_object('kind', 'payouts_disabled'), a.updated_at
          from public.owner_payout_accounts a
         where a.owner_id = p_user and not a.payouts_enabled
        union all
        select jsonb_build_object('kind', 'cancellation', 'count', count(*)::integer), max(b.created_at)
          from public.bookings b
         where (b.renter_id = p_user or b.owner_id = p_user)
           and b.status = 'cancelled' and b.created_at > now() - interval '60 days'
        having count(*) > 0
        union all
        select jsonb_build_object('kind', 'review_report', 'count', count(*)::integer), max(mr.created_at)
          from public.message_reports mr join public.messages m on m.id = mr.message_id
         where mr.reporter_id = p_user or m.sender_id = p_user
        having count(*) > 0
      ) s), '[]'::jsonb),
    'recentBookings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'publicCode', b.public_code, 'listingTitle', l.title,
        'status', public.dashboard_booking_status(b),
        'role', case when b.renter_id = p_user then 'renter' else 'owner' end,
        'startDate', b.start_date, 'totalCents', b.total_cents, 'createdAt', b.created_at)
        order by b.created_at desc)
      from public.bookings b left join public.listings l on l.id = b.listing_id
      where b.renter_id = p_user or b.owner_id = p_user), '[]'::jsonb),
    'moneySummary', jsonb_build_object(
      'paidCents', coalesce((select sum(pay.amount_cents) from public.booking_payments pay
        join public.bookings b on b.id = pay.booking_id
       where b.renter_id = p_user and pay.status in ('paid', 'refund_pending', 'refunded')), 0),
      'refundedCents', coalesce((select sum(r.amount_cents) from public.payment_refunds r
        join public.bookings b on b.id = r.booking_id
       where b.renter_id = p_user and r.status = 'created'), 0),
      'heldCents', coalesce((select sum(b.hold_cents) from public.bookings b
        where b.renter_id = p_user and b.status in ('confirmed', 'ready', 'in_progress', 'return_due')), 0),
      'ownedCents', coalesce((select sum(t.amount_cents) from public.owner_transfers t
        where t.owner_id = p_user and t.status <> 'cancelled'), 0)),
    'support', jsonb_build_object(
      'tickets', (select count(*) from public.support_requests where user_id = p_user),
      'openTickets', (select count(*) from public.support_requests
                       where user_id = p_user and status = 'open'),
      'disputes', (select count(*) from public.disputes d join public.bookings b on b.id = d.booking_id
                    where b.renter_id = p_user or b.owner_id = p_user),
      'openDisputes', (select count(*) from public.disputes d join public.bookings b on b.id = d.booking_id
                        where (b.renter_id = p_user or b.owner_id = p_user) and d.stage <> 'resolved')),
    'linked', jsonb_build_object(
      'cards', (select count(distinct pay.card_fingerprint) from public.booking_payments pay
                 join public.bookings b on b.id = pay.booking_id
                where b.renter_id = p_user and pay.card_fingerprint is not null),
      'devices', (select count(*) from public.user_devices where user_id = p_user),
      'phoneMatches', (select count(*) from auth.users u join auth.users x on x.phone = u.phone
                         and x.id <> u.id where u.id = p_user and u.phone is not null),
      'bankMatches', (select count(*) from public.owner_payout_accounts a
                        join public.owner_payout_accounts x on x.bank_fingerprint = a.bank_fingerprint
                          and x.owner_id <> a.owner_id
                       where a.owner_id = p_user and a.bank_fingerprint is not null)));
end $$;
revoke all on function public.staff_customer_profile(uuid) from public, anon, authenticated;
grant execute on function public.staff_customer_profile(uuid) to authenticated, service_role;

-- Timeline: every customer-visible event, capped by config. UUIDs stay out of the payload.
create or replace function public.staff_customer_timeline(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customer_timeline_view', 'Customers');
  lim integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'customer_timeline_view', 'Customers',
    'customer', p_user::text, p_reason => 'private timeline read');
  select staff_timeline_limit into lim from public.platform_config limit 1;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(e.event order by e.at desc) from (
      select b.created_at as at, jsonb_build_object('kind', 'booking', 'at', b.created_at,
        'id', b.id, 'publicCode', b.public_code, 'status', b.status::text) as event
        from public.bookings b where b.renter_id = p_user or b.owner_id = p_user
      union all
      select pay.created_at, jsonb_build_object('kind', 'payment', 'at', pay.created_at,
        'id', pay.payment_intent_id, 'publicCode', pay.public_code, 'status', pay.status,
        'amountCents', pay.amount_cents)
        from public.booking_payments pay join public.bookings b on b.id = pay.booking_id
       where b.renter_id = p_user or b.owner_id = p_user
      union all
      select r.created_at, jsonb_build_object('kind', 'refund', 'at', r.created_at,
        'id', r.payment_intent_id, 'publicCode', r.public_code,
        'amountCents', r.amount_cents, 'status', r.status)
        from public.payment_refunds r join public.bookings b on b.id = r.booking_id
       where b.renter_id = p_user or b.owner_id = p_user
      union all
      select s.created_at, jsonb_build_object('kind', 'ticket', 'at', s.created_at,
        'id', s.id, 'publicCode', s.public_code, 'topic', s.topic)
        from public.support_requests s where s.user_id = p_user
      union all
      select d.created_at, jsonb_build_object('kind', 'dispute', 'at', d.created_at,
        'id', d.id, 'publicCode', d.public_code, 'stage', d.stage)
        from public.disputes d join public.bookings b on b.id = d.booking_id
       where b.renter_id = p_user or b.owner_id = p_user
      union all
      select rv.created_at, jsonb_build_object('kind', 'review', 'at', rv.created_at,
        'id', rv.id, 'rating', rv.rating, 'role', rv.subject_role)
        from public.reviews rv where rv.author_id = p_user or rv.subject_id = p_user
      union all
      select s.at, jsonb_build_object('kind', 'sign_in', 'at', s.at, 'ip', s.ip, 'result', s.result)
        from public.user_sign_ins s where s.user_id = p_user
      union all
      select d.first_seen_at, jsonb_build_object('kind', 'device', 'at', d.first_seen_at,
        'id', d.id, 'publicCode', d.public_code, 'label', d.label)
        from public.user_devices d where d.user_id = p_user
    ) e order by e.at desc limit lim), '[]'::jsonb));
end $$;
revoke all on function public.staff_customer_timeline(uuid) from public, anon, authenticated;
grant execute on function public.staff_customer_timeline(uuid) to authenticated, service_role;

-- Accounts sharing a device, card, phone or payout bank. Every matched value is masked.
create or replace function public.staff_customer_linked(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare authz jsonb := public.staff_assert(false, 'customer_linked_view', 'Customers');
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'customer_linked_view', 'Customers',
    'customer', p_user::text, p_reason => 'linked-account read');
  return jsonb_build_object('ok', true, 'links', coalesce((
    select jsonb_agg(l.link order by l.at desc) from (
      select jsonb_build_object('kind', 'device', 'matchedOn', public.staff_mask_id(d.fingerprint),
        'userId', x.user_id, 'name', public.dashboard_person_name(x.user_id),
        'publicCode', x.public_code, 'at', x.last_seen_at) as link, x.last_seen_at as at
        from public.user_devices d
        join public.user_devices x on x.fingerprint = d.fingerprint and x.user_id <> d.user_id
       where d.user_id = p_user
      union all
      select jsonb_build_object('kind', 'card', 'matchedOn', public.staff_mask_id(pay.card_fingerprint),
        'userId', ob.renter_id, 'name', public.dashboard_person_name(ob.renter_id),
        'publicCode', pay.public_code, 'at', pay.created_at), pay.created_at
        from public.booking_payments pay
        join public.bookings b on b.id = pay.booking_id
        join public.booking_payments other on other.card_fingerprint = pay.card_fingerprint
        join public.bookings ob on ob.id = other.booking_id
       where b.renter_id = p_user and ob.renter_id <> p_user
         and pay.card_fingerprint is not null
      union all
      select jsonb_build_object('kind', 'phone', 'matchedOn', public.staff_mask_phone(u.phone),
        'userId', x.id, 'name', public.dashboard_person_name(x.id), 'publicCode', null,
        'at', u.updated_at), u.updated_at
        from auth.users u join auth.users x on x.phone = u.phone and x.id <> u.id
       where u.id = p_user and u.phone is not null
      union all
      select jsonb_build_object('kind', 'bank', 'matchedOn', public.staff_mask_id(a.bank_fingerprint),
        'userId', x.owner_id, 'name', public.dashboard_person_name(x.owner_id), 'publicCode', null,
        'at', a.updated_at), a.updated_at
        from public.owner_payout_accounts a
        join public.owner_payout_accounts x on x.bank_fingerprint = a.bank_fingerprint
          and x.owner_id <> a.owner_id
       where a.owner_id = p_user and a.bank_fingerprint is not null
    ) l), '[]'::jsonb));
end $$;
revoke all on function public.staff_customer_linked(uuid) from public, anon, authenticated;
grant execute on function public.staff_customer_linked(uuid) to authenticated, service_role;

-- Reveal: the only read that returns raw contact / payment identifiers.
create or replace function public.staff_reveal(
  p_user uuid, p_kind text, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'customer_reveal', 'Customers');
  actor uuid;
  detail jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  if p_kind not in ('contact', 'card', 'bank') then
    perform public.write_admin_audit(actor, 'customer_reveal', 'Customers', 'customer', p_user::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_kind');
  end if;
  if not public.staff_reason_code_ok(actor, 'customer_reveal', 'Customers', p_reason, p_code, p_user::text) then
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;
  if p_kind = 'contact' then
    select jsonb_build_object('email', u.email, 'phone', u.phone) into detail
      from auth.users u where u.id = p_user;
  elsif p_kind = 'card' then
    select jsonb_build_object('cardLast4', pay.card_last4, 'brand', pay.card_brand,
      'fingerprint', public.staff_mask_id(pay.card_fingerprint), 'receiptCode', pay.public_code) into detail
      from public.booking_payments pay join public.bookings b on b.id = pay.booking_id
     where b.renter_id = p_user and (pay.card_last4 is not null or pay.card_fingerprint is not null)
     order by pay.created_at desc limit 1;
  else
    select jsonb_build_object('bankLast4', a.bank_last4,
      'accountId', public.staff_mask_id(a.stripe_account_id),
      'fingerprint', public.staff_mask_id(a.bank_fingerprint)) into detail
      from public.owner_payout_accounts a where a.owner_id = p_user;
  end if;
  if detail is null then
    perform public.write_admin_audit(actor, 'customer_reveal', 'Customers', 'customer', p_user::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  perform public.write_admin_audit(actor, 'customer_reveal', 'Customers', 'customer', p_user::text,
    null, jsonb_build_object('kind', p_kind, 'codeVerified', true), btrim(p_reason));
  return jsonb_build_object('ok', true, 'kind', p_kind, 'detail', detail);
end $$;
revoke all on function public.staff_reveal(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.staff_reveal(uuid, text, text, text) to authenticated, service_role;

-- Private renter/owner messages are readable only with a logged reason, code and fresh TOTP.
create or replace function public.staff_open_messages(
  p_user uuid, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'customer_messages_opened', 'Customers');
  actor uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  actor := (authz ->> 'staff')::uuid;
  if not public.staff_reason_code_ok(actor, 'customer_messages_opened', 'Customers',
                                     p_reason, p_code, p_user::text) then
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;
  perform public.write_admin_audit(actor, 'customer_messages_opened', 'Customers', 'customer', p_user::text,
    null, jsonb_build_object('codeVerified', true), btrim(p_reason));
  return jsonb_build_object('ok', true, 'threads', coalesce((
    select jsonb_agg(x.thread order by x.at desc nulls last) from (
      select jsonb_build_object(
        'bookingId', b.id, 'bookingCode', b.public_code,
        'messages', coalesce((
          select jsonb_agg(jsonb_build_object('id', m.id, 'senderId', m.sender_id,
                                             'body', m.body, 'createdAt', m.created_at)
                           order by m.id)
            from public.messages m where m.thread_id = t.id), '[]'::jsonb)
      ) as thread, t.last_message_at as at
        from public.message_threads t join public.bookings b on b.id = t.booking_id
       where b.renter_id = p_user or b.owner_id = p_user
    ) x), '[]'::jsonb));
end $$;
revoke all on function public.staff_open_messages(uuid, text, text) from public, anon, authenticated;
grant execute on function public.staff_open_messages(uuid, text, text) to authenticated, service_role;

-- Append-only staff notes.
create or replace function public.staff_add_note(p_user uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'customer_note_added', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  note_id uuid;
  at timestamptz;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config limit 1;
  if not exists (select 1 from public.profiles where id = p_user)
     or char_length(btrim(coalesce(p_body, ''))) not between 3 and cfg.staff_note_max_chars then
    perform public.write_admin_audit(actor, 'customer_note_added', 'Customers', 'customer', p_user::text,
      p_reason => 'invalid note', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_note');
  end if;
  insert into public.staff_customer_notes (user_id, staff_id, body)
  values (p_user, actor, btrim(p_body)) returning id, created_at into note_id, at;
  perform public.write_admin_audit(actor, 'customer_note_added', 'Customers', 'customer', p_user::text,
    null, jsonb_build_object('noteId', note_id), btrim(p_body));
  return jsonb_build_object('ok', true, 'id', note_id, 'createdAt', at);
end $$;
revoke all on function public.staff_add_note(uuid, text) from public, anon, authenticated;
grant execute on function public.staff_add_note(uuid, text) to authenticated, service_role;

-- Called by the client at sign-in. No service key, no raw IP stored beyond the event row.
create or replace function public.record_user_device(
  p_fingerprint text, p_label text, p_user_agent text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  code text;
  at timestamptz;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config limit 1;
  if char_length(btrim(coalesce(p_fingerprint, ''))) not between 16 and cfg.device_fingerprint_max_chars
     or char_length(btrim(coalesce(p_label, ''))) not between 1 and cfg.device_label_max_chars then
    perform public.raise_code('invalid_device');
  end if;
  insert into public.user_devices (user_id, fingerprint, label, user_agent)
  values (me, btrim(p_fingerprint), btrim(p_label), p_user_agent)
  on conflict (user_id, fingerprint) do update set last_seen_at = now(),
    label = excluded.label, user_agent = excluded.user_agent
  returning public_code, first_seen_at into code, at;
  insert into public.user_sign_ins (user_id, ip, user_agent)
  values (me, headers ->> 'x-forwarded-for', p_user_agent);
  return jsonb_build_object('ok', true, 'publicCode', code, 'firstSeenAt', at);
end $$;
revoke all on function public.record_user_device(text, text, text) from public, anon;
grant execute on function public.record_user_device(text, text, text) to authenticated;

-- Quick action: queue a transactional email. No provider call or key lives in the database.
alter table public.notification_emails drop constraint if exists notification_emails_kind_check;
alter table public.notification_emails add constraint notification_emails_kind_check
  check (kind in ('booking_confirmed', 'payment_refunded', 'payouts_disabled', 'notification',
                  'receipt', 'verification', 'sign_in', 'payout_setup'));
alter table public.notification_emails add column if not exists payload jsonb not null default '{}'::jsonb;

create or replace function public.staff_queue_email(
  p_user uuid, p_kind text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'email_queued', 'Customers');
  actor uuid := (authz ->> 'staff')::uuid;
  eid uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if p_kind not in ('receipt', 'verification', 'sign_in', 'payout_setup')
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or not exists (select 1 from public.profiles where id = p_user) then
    perform public.write_admin_audit(actor, 'email_queued', 'Customers', 'customer', p_user::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  insert into public.notification_emails (recipient_id, recipient_role, kind, payload)
  values (p_user, 'renter', p_kind, jsonb_build_object('reason', btrim(p_reason), 'queuedBy', actor))
  returning id into eid;
  perform public.write_admin_audit(actor, 'email_queued', 'Customers', 'notification_email', eid::text,
    null, jsonb_build_object('kind', p_kind, 'userId', p_user), btrim(p_reason));
  return jsonb_build_object('ok', true, 'id', eid, 'kind', p_kind);
end $$;
revoke all on function public.staff_queue_email(uuid, text, text) from public, anon, authenticated;
grant execute on function public.staff_queue_email(uuid, text, text) to authenticated, service_role;

-- The customer claim gains the staff kinds without changing existing payloads or email slack.
create or replace function public.claim_notification_emails(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
    cfg.email_daily_limit - public.extra_emails_since(date_trunc('day', now()))
      - (select count(*) from public.notification_emails e
          where e.status in ('sending', 'sent')
            and coalesce(e.sent_at, e.claimed_at) >= date_trunc('day', now()))::integer,
    cfg.email_monthly_limit - public.extra_emails_since(date_trunc('month', now()))
      - (select count(*) from public.notification_emails e
          where e.status in ('sending', 'sent')
            and coalesce(e.sent_at, e.claimed_at) >= date_trunc('month', now()))::integer));
  if allowance = 0 then return '[]'::jsonb; end if;

  with picked as (
    select e.id from public.notification_emails e
     where e.status = 'pending'
        or (e.status = 'failed' and e.attempts < 5)
        or (e.status = 'sending' and e.claimed_at < now() - interval '10 minutes')
     order by e.priority, e.created_at
     limit allowance for update skip locked
  ), upd as (
    update public.notification_emails e set status = 'sending', claimed_at = now(),
      attempts = e.attempts + 1
      from picked where e.id = picked.id returning e.*
  )
  select coalesce(jsonb_agg(case
           when u.kind = 'notification' then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'bookingCode', b.public_code, 'termsVersion', b.terms_version,
             'cardLast4', pay.card_last4,
             'listingTitle', l.title, 'startDate', b.start_date, 'endDate', b.end_date,
             'title', n.payload ->> 'title', 'body', n.payload ->> 'body',
             'notificationType', n.type)
           when u.kind in ('receipt', 'verification', 'sign_in', 'payout_setup') then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name, 'reason', u.payload ->> 'reason')
           when u.booking_id is null then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'pausedListings', (select count(*) from public.listings x
                                 where x.owner_id = u.recipient_id and x.status = 'paused'
                                   and x.paused_reason = 'payouts_disabled'))
           else jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'bookingCode', b.public_code, 'termsVersion', b.terms_version,
             'cardLast4', pay.card_last4,
             'listingTitle', l.title, 'startDate', b.start_date, 'endDate', b.end_date,
             'quantity', b.quantity, 'handoff', b.handoff,
             'totalCents', b.total_cents, 'ownerShareCents', public.booking_owner_share_cents(b),
             'refundCents', (select r.amount_cents from public.payment_refunds r
                              where r.booking_id = b.id order by r.created_at desc limit 1)) end
         order by u.priority, u.created_at), '[]'::jsonb)
    into claimed
    from upd u
    left join public.bookings b on b.id = u.booking_id
    left join public.listings l on l.id = b.listing_id
    left join public.booking_payments pay on pay.booking_id = b.id
    left join public.notifications n on n.id = u.notification_id
    join public.profiles p on p.id = coalesce(u.recipient_id,
      case when u.recipient_role = 'renter' then b.renter_id else b.owner_id end)
    join auth.users au on au.id = p.id;
  return claimed;
end $$;
