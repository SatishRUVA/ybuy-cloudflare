-- =============================================================================================
-- Phase 13c: short public reference numbers on every customer-facing record.
-- The UUID stays the primary key; public_code is a random, unique, case-insensitive search key.
-- Codes are snapshot data: once generated they are never renumbered.
-- =============================================================================================

alter table public.bookings add column if not exists public_code text;
alter table public.bookings add column if not exists terms_version text;
alter table public.booking_payments add column if not exists public_code text;
alter table public.booking_payments add column if not exists card_last4 text
  check (card_last4 is null or card_last4 ~ '^[0-9]{4}$');
alter table public.booking_charges add column if not exists public_code text;
alter table public.payment_refunds add column if not exists public_code text;
alter table public.owner_transfers add column if not exists public_code text;
alter table public.listings add column if not exists public_code text;
alter table public.auctions add column if not exists public_code text;
alter table public.damage_claims add column if not exists public_code text;
alter table public.payment_disputes add column if not exists public_code text;
alter table public.support_requests add column if not exists public_code text;

-- ---------------------------------------------------------------------------------------------
-- Generator
-- ---------------------------------------------------------------------------------------------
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
      or exists (select 1 from public.support_requests where public_code = p_code);
$$;

create or replace function public.new_public_code(p_prefix text)
returns text language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  candidate text;
  i integer;
begin
  if p_prefix !~ '^[A-Z]{2}$' then
    raise exception 'invalid_public_code_prefix';
  end if;
  loop
    candidate := p_prefix || '-';
    for i in 1..6 loop
      candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::integer, 1);
    end loop;
    exit when not public.public_code_used(candidate);
  end loop;
  return candidate;
end;
$$;

create or replace function public.set_public_code()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and (new.public_code is null or btrim(new.public_code) = '') then
    new.public_code := public.new_public_code(tg_argv[0]);
  end if;
  return new;
end;
$$;

create or replace function public.set_booking_terms_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.terms_version is null then
    select terms_version into new.terms_version from public.platform_config limit 1;
  end if;
  return new;
end;
$$;

drop trigger if exists bookings_public_code on public.bookings;
create trigger bookings_public_code before insert on public.bookings
  for each row execute function public.set_public_code('BK');
drop trigger if exists bookings_terms_version on public.bookings;
create trigger bookings_terms_version before insert on public.bookings
  for each row execute function public.set_booking_terms_version();
drop trigger if exists booking_payments_public_code on public.booking_payments;
create trigger booking_payments_public_code before insert on public.booking_payments
  for each row execute function public.set_public_code('RC');
drop trigger if exists booking_charges_public_code on public.booking_charges;
create trigger booking_charges_public_code before insert on public.booking_charges
  for each row execute function public.set_public_code('RC');
drop trigger if exists payment_refunds_public_code on public.payment_refunds;
create trigger payment_refunds_public_code before insert on public.payment_refunds
  for each row execute function public.set_public_code('RF');
drop trigger if exists owner_transfers_public_code on public.owner_transfers;
create trigger owner_transfers_public_code before insert on public.owner_transfers
  for each row execute function public.set_public_code('PO');
drop trigger if exists listings_public_code on public.listings;
create trigger listings_public_code before insert on public.listings
  for each row execute function public.set_public_code('LS');
drop trigger if exists auctions_public_code on public.auctions;
create trigger auctions_public_code before insert on public.auctions
  for each row execute function public.set_public_code('AU');
drop trigger if exists damage_claims_public_code on public.damage_claims;
create trigger damage_claims_public_code before insert on public.damage_claims
  for each row execute function public.set_public_code('CL');
drop trigger if exists payment_disputes_public_code on public.payment_disputes;
create trigger payment_disputes_public_code before insert on public.payment_disputes
  for each row execute function public.set_public_code('DP');
drop trigger if exists support_requests_public_code on public.support_requests;
create trigger support_requests_public_code before insert on public.support_requests
  for each row execute function public.set_public_code('SP');

-- Backfill existing rows before the unique indexes are created.
update public.bookings set public_code = public.new_public_code('BK') where public_code is null;
update public.booking_payments set public_code = public.new_public_code('RC') where public_code is null;
update public.booking_charges set public_code = public.new_public_code('RC') where public_code is null;
update public.payment_refunds set public_code = public.new_public_code('RF') where public_code is null;
update public.owner_transfers set public_code = public.new_public_code('PO') where public_code is null;
update public.listings set public_code = public.new_public_code('LS') where public_code is null;
update public.auctions set public_code = public.new_public_code('AU') where public_code is null;
update public.damage_claims set public_code = public.new_public_code('CL') where public_code is null;
update public.payment_disputes set public_code = public.new_public_code('DP') where public_code is null;
update public.support_requests set public_code = public.new_public_code('SP') where public_code is null;
update public.bookings b set terms_version = c.terms_version
  from public.platform_config c where b.terms_version is null;

create unique index if not exists bookings_public_code_key on public.bookings (public_code);
create unique index if not exists booking_payments_public_code_key on public.booking_payments (public_code);
create unique index if not exists booking_charges_public_code_key on public.booking_charges (public_code);
create unique index if not exists payment_refunds_public_code_key on public.payment_refunds (public_code);
create unique index if not exists owner_transfers_public_code_key on public.owner_transfers (public_code);
create unique index if not exists listings_public_code_key on public.listings (public_code);
create unique index if not exists auctions_public_code_key on public.auctions (public_code);
create unique index if not exists damage_claims_public_code_key on public.damage_claims (public_code);
create unique index if not exists payment_disputes_public_code_key on public.payment_disputes (public_code);
create unique index if not exists support_requests_public_code_key on public.support_requests (public_code);
create index if not exists bookings_public_code_lower_idx on public.bookings (lower(public_code));
create index if not exists support_requests_public_code_lower_idx on public.support_requests (lower(public_code));
create index if not exists payment_disputes_public_code_lower_idx on public.payment_disputes (lower(public_code));

revoke all on function public.public_code_used(text) from public, anon, authenticated;
revoke all on function public.new_public_code(text) from public, anon, authenticated;
revoke all on function public.set_public_code() from public, anon, authenticated;
revoke all on function public.set_booking_terms_version() from public, anon, authenticated;
grant execute on function public.new_public_code(text) to service_role;

-- Keep every existing rate-limit, feature-flag and listing-rule check: the checked wrapper is
-- renamed, and the new entry point only decorates its response with the generated code.
alter function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz) rename to create_booking_checked;

create or replace function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null, delivery_unit text default null,
  delivery_postal_code text default null, drop_off_slot uuid default null, return_slot uuid default null,
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.create_booking_checked(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code, drop_off_slot,
    return_slot, pickup_window, return_window);
  return result || jsonb_build_object('publicCode',
    (select public_code from public.bookings where id = (result ->> 'id')::uuid));
end;
$$;

revoke all on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb, boolean, boolean,
  public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Read models used by the main site. Existing functions keep their shape; new fields are additive.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_renter_booking_detail(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
  l public.listings;
  pay public.booking_payments;
  ex public.booking_extras;
  h public.listing_handoff;
  addr public.listing_private_address;
  paid boolean;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select * into b from public.bookings x where x.id = target and x.renter_id = me and x.status <> 'draft';
  if b.id is null then return null; end if;
  select * into l from public.listings x where x.id = b.listing_id;
  select * into pay from public.booking_payments x where x.booking_id = b.id;
  select * into ex from public.booking_extras x where x.booking_id = b.id;
  select * into h from public.listing_handoff x where x.listing_id = b.listing_id;
  paid := b.status = 'confirmed' and pay.status = 'paid';
  if paid and b.handoff = 'pickup' then
    select * into addr from public.listing_private_address x where x.listing_id = b.listing_id;
  end if;
  return jsonb_build_object(
    'id', b.id, 'publicCode', b.public_code, 'termsVersion', b.terms_version,
    'cardLast4', pay.card_last4,
    'listingId', b.listing_id, 'listingTitle', l.title,
    'photoPath', public.dashboard_first_photo(b.listing_id),
    'ownerName', public.dashboard_person_name(b.owner_id),
    'status', public.dashboard_booking_status(b),
    'paymentStatus', coalesce(pay.status, 'unpaid'),
    'expiresAt', b.expires_at, 'confirmedAt', b.confirmed_at,
    'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
    'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id),
    'isAuction', b.quote ? 'auction',
    'nextAction', public.dashboard_next_action(b),
    'breakdown', jsonb_build_object(
      'rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
      'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents,
      'installationCents', b.installation_cents, 'protectionCents', b.protection_cents,
      'taxCents', b.tax_cents, 'totalCents', b.total_cents),
    'holdCents', b.hold_cents,
    'extras', jsonb_build_object(
      'protection', coalesce(ex.protection, false), 'installation', coalesce(ex.installation, false),
      'deliveryType', ex.delivery_type),
    'pickup', case when b.handoff = 'pickup' then jsonb_build_object(
      'area', h.pickup_area,
      'addressVisible', paid,
      'address', case when paid and addr.listing_id is not null then jsonb_build_object(
        'street', addr.street_address, 'unit', addr.unit, 'city', addr.city,
        'region', addr.region, 'postalCode', addr.postal_code) end) end,
    'deliveryAddress', case when ex.delivery_street is not null then jsonb_build_object(
      'street', ex.delivery_street, 'unit', ex.delivery_unit, 'postalCode', ex.delivery_postal_code) end);
end;
$$;

create or replace function public.get_booking_payment_status(target uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', b.id, 'publicCode', b.public_code, 'cardLast4', p.card_last4,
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
    'totalCents', b.total_cents,
    'auction', (select jsonb_build_object(
                  'id', o.auction_id,
                  'finishPaymentBy', (select max(cs.expires_at) from public.checkout_sessions cs
                                       where cs.booking_id = b.id and cs.status = 'open'
                                         and o.payment_started_at is not null))
                  from public.auction_offers o where o.booking_id = b.id))
  from public.bookings b
  join public.listings l on l.id = b.listing_id
  left join public.booking_payments p on p.booking_id = b.id
  where b.id = target and b.renter_id = (select auth.uid());
$$;

create or replace function public.dashboard_renter_bookings(p_tab text, p_limit integer default 10, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_tab is null or p_tab not in ('upcoming', 'active', 'past') then
    raise exception 'invalid_tab' using errcode = 'P0001';
  end if;
  with mine as (
    select b.* from public.bookings b
     where b.renter_id = me and public.dashboard_booking_tab(b) = p_tab
  ), page as (
    select * from mine
     order by case when p_tab = 'past' then null else start_date end asc nulls last,
              start_date desc, created_at desc
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'publicCode', b.public_code, 'cardLast4', p.card_last4,
        'listingId', b.listing_id, 'listingTitle', l.title,
        'photoPath', public.dashboard_first_photo(b.listing_id),
        'status', public.dashboard_booking_status(b),
        'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
        'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id),
        'totalCents', b.total_cents, 'expiresAt', b.expires_at,
        'paymentStatus', coalesce(p.status, 'unpaid'),
        'isAuction', b.quote ? 'auction',
        'nextAction', public.dashboard_next_action(b))
        order by case when p_tab = 'past' then null else b.start_date end asc nulls last,
                 b.start_date desc, b.created_at desc)
        from page b
        join public.listings l on l.id = b.listing_id
        left join public.booking_payments p on p.booking_id = b.id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create or replace function public.dashboard_owner_listings(p_limit integer default 10, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (select l.* from public.listings l where l.owner_id = me),
  page as (
    select * from mine order by (status = 'archived'), updated_at desc, id limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'publicCode', l.public_code, 'title', l.title, 'status', l.status,
        'photoPath', public.dashboard_first_photo(l.id),
        'pausedReason', l.paused_reason, 'reviewNote', l.review_note,
        'biddingEnabled', l.bidding_enabled, 'updatedAt', l.updated_at)
        order by (l.status = 'archived'), l.updated_at desc, l.id)
        from page l), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create or replace function public.dashboard_owner_bookings(p_limit integer default 10, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (
    select b.* from public.bookings b
     where b.owner_id = me and public.booking_visible_to_owner(b.quote, b.renter_id)
       and public.dashboard_booking_status(b) in ('pending_payment', 'confirmed', 'cancelled')
  ), page as (
    select * from mine
     order by (last_day < current_date),
              case when last_day >= current_date then start_date end asc,
              start_date desc, id
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'publicCode', b.public_code, 'listingId', b.listing_id, 'listingTitle', l.title,
        'renterName', public.dashboard_person_name(b.renter_id),
        'status', public.dashboard_booking_status(b),
        'startDate', b.start_date, 'endDate', b.end_date, 'quantity', b.quantity,
        'handoff', b.handoff, 'windows', public.dashboard_booking_windows(b.id))
        order by (b.last_day < current_date),
                 case when b.last_day >= current_date then b.start_date end asc,
                 b.start_date desc, b.id)
        from page b join public.listings l on l.id = b.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

create or replace function public.dashboard_owner_auctions(p_limit integer default 10, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  off integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  with mine as (select a.* from public.auctions a where a.owner_id = me),
  page as (
    select * from mine
     order by (status in ('open', 'offered')) desc,
              case when status in ('open', 'offered') then ends_at end asc, ends_at desc, id
     limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'auctionId', a.id, 'publicCode', a.public_code, 'listingId', a.listing_id, 'listingTitle', l.title,
        'phase', case when a.status <> 'open' then a.status::text
                      when now() < a.starts_at then 'scheduled'
                      when now() < a.ends_at then 'live' else 'ended' end,
        'startingPriceCents', a.starting_price_cents,
        'currentBidCents', (select max(x.amount_cents) from public.bids x
                             where x.auction_id = a.id and x.eligible),
        'bidCount', (select count(*) from public.bids x where x.auction_id = a.id and x.eligible),
        'startsAt', a.starts_at, 'endsAt', a.ends_at)
        order by (a.status in ('open', 'offered')) desc,
                 case when a.status = 'open' then a.ends_at end asc, a.ends_at desc, a.id)
        from page a join public.listings l on l.id = a.listing_id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- Emails carry the customer-facing number, never the UUID as the primary reference.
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
     order by e.priority, e.created_at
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
             'bookingId', b.id, 'bookingCode', b.public_code, 'termsVersion', b.terms_version,
             'cardLast4', pay.card_last4,
             'listingTitle', l.title, 'startDate', b.start_date, 'endDate', b.end_date,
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
end;
$$;

-- Card last four comes from the charge webhook payload and is used for receipts and staff search.
create or replace function public.apply_stripe_money_event(p_event_id text, p_type text, p_created timestamptz, p_object jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  pay public.booking_payments;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.stripe_events (id, type, stripe_created_at) values (p_event_id, p_type, p_created)
  on conflict (id) do nothing;
  if not found then return jsonb_build_object('outcome', 'duplicate'); end if;

  if p_object ->> 'card_last4' ~ '^[0-9]{4}$' and p_object ->> 'payment_intent' is not null then
    update public.booking_payments
       set card_last4 = p_object ->> 'card_last4', updated_at = now()
     where payment_intent_id = p_object ->> 'payment_intent';
  end if;

  if p_type in ('transfer.created', 'transfer.updated', 'transfer.reversed') then
    result := public.apply_transfer_event(p_type, p_object);
  elsif p_type in ('refund.created', 'refund.updated', 'refund.failed') then
    result := public.apply_refund_event(p_type, p_object);
  elsif p_type in ('charge.succeeded', 'charge.updated', 'charge.captured') then
    result := public.record_charge_fee(p_object ->> 'payment_intent', p_object ->> 'id',
                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'payment_intent.succeeded' then
    result := public.apply_charge_intent_event(p_object);
  elsif p_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
    result := public.apply_balance_payment(p_object, 'webhook');
  elsif p_type like 'charge.dispute.%' then
    result := public.apply_dispute_event(p_type, p_object);
  elsif p_type = 'charge.refunded' then
    select * into pay from public.booking_payments p where p.payment_intent_id = p_object ->> 'payment_intent';
    if pay.booking_id is not null
       and (p_object ->> 'amount_refunded')::integer > (select coalesce(sum(r.amount_cents), 0)
                                                         from public.payment_refunds r
                                                        where r.payment_intent_id = pay.payment_intent_id
                                                          and r.status <> 'failed') then
      perform public.ops_alert('refund_mismatch', p_event_id, pay.booking_id,
                               jsonb_build_object('amountRefunded', (p_object ->> 'amount_refunded')::integer));
      result := jsonb_build_object('outcome', 'flagged', 'bookingId', pay.booking_id);
    else
      result := jsonb_build_object('outcome', 'ignored');
    end if;
  else
    result := jsonb_build_object('outcome', 'ignored');
  end if;
  update public.stripe_events set outcome = result ->> 'outcome', booking_id = (result ->> 'bookingId')::uuid
   where id = p_event_id;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Staff search: the 13d base search plus every reference number and card last four.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_search_base(q text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_term text := lower(btrim(coalesce(q, '')));
  v_pattern text := '%' || lower(btrim(coalesce(q, ''))) || '%';
  v_digits text := regexp_replace(lower(btrim(coalesce(q, ''))), '\D', '', 'g');
  v_results jsonb := '[]'::jsonb;
  v_chunk jsonb;
begin
  if char_length(v_term) < 2 then
    return jsonb_build_object('ok', true, 'results', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'customer', 'id', c.id, 'title', c.title,
    'subtitle', coalesce(public.staff_mask_email(c.email), public.staff_mask_phone(c.phone), 'No contact details'),
    'emailMasked', public.staff_mask_email(c.email),
    'phoneMasked', public.staff_mask_phone(c.phone),
    'reference', null, 'route', '/admin/customers/' || c.id, 'masked', true)), '[]'::jsonb)
  into v_chunk
  from (
    select p.id::text as id,
           nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') as title,
           u.email, u.phone
    from public.profiles p
    join auth.users u on u.id = p.id
    where lower(concat_ws(' ', p.first_name, p.last_name)) like v_pattern
       or lower(coalesce(u.email, '')) like v_pattern
       or (char_length(v_digits) >= 4
           and regexp_replace(coalesce(u.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
       or (char_length(v_term) >= 8 and p.id::text like v_pattern)
    order by p.id
    limit 10
  ) c;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'booking', 'id', b.id, 'title', b.title,
    'subtitle', b.subtitle, 'reference', null,
    'route', '/admin/bookings/' || b.id, 'masked', false)), '[]'::jsonb)
  into v_chunk
  from (
    select b.id::text as id, coalesce(l.title, 'Booking') as title,
           concat_ws(' · ', b.status::text, to_char(b.start_date, 'Mon DD')) as subtitle
    from public.bookings b
    left join public.listings l on l.id = b.listing_id
    where lower(coalesce(l.title, '')) like v_pattern
       or b.id::text like v_pattern
       or exists (select 1 from public.profiles p
                  where p.id in (b.renter_id, b.owner_id)
                    and lower(concat_ws(' ', p.first_name, p.last_name)) like v_pattern)
    order by b.created_at desc
    limit 10
  ) b;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'listing', 'id', l.id, 'title', l.title,
    'subtitle', coalesce(l.status::text, ''), 'reference', null,
    'route', '/admin/listings/' || l.id, 'masked', false)), '[]'::jsonb)
  into v_chunk
  from (
    select id::text as id, title, status::text as status
    from public.listings
    where lower(title) like v_pattern or id::text like v_pattern
    order by created_at desc
    limit 10
  ) l;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'payment', 'id', p.id, 'title', 'Payment',
    'subtitle', public.staff_mask_id(p.payment_intent_id),
    'reference', null, 'route', '/admin/transactions/' || p.id, 'masked', true)), '[]'::jsonb)
  into v_chunk
  from (
    select booking_id::text as id, payment_intent_id
    from public.booking_payments
    where lower(coalesce(payment_intent_id, '')) like v_pattern
       or lower(coalesce(charge_id, '')) like v_pattern
    order by booking_id
    limit 10
  ) p;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'refund', 'id', r.id, 'title', 'Refund',
    'subtitle', public.staff_mask_id(r.stripe_refund_id),
    'reference', null, 'route', '/admin/refunds/' || r.id, 'masked', true)), '[]'::jsonb)
  into v_chunk
  from (
    select id::text as id, stripe_refund_id
    from public.payment_refunds
    where lower(coalesce(stripe_refund_id, '')) like v_pattern
       or lower(coalesce(payment_intent_id, '')) like v_pattern
    order by created_at desc
    limit 10
  ) r;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'payout', 'id', o.id, 'title', 'Owner payout account',
    'subtitle', public.staff_mask_id(o.stripe_account_id),
    'reference', null, 'route', '/admin/payouts/' || o.id, 'masked', true)), '[]'::jsonb)
  into v_chunk
  from (
    select owner_id::text as id, stripe_account_id
    from public.owner_payout_accounts
    where lower(stripe_account_id) like v_pattern
    order by owner_id
    limit 10
  ) o;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'dispute', 'id', d.id, 'title', 'Dispute',
    'subtitle', coalesce(d.reason, d.status), 'reference', null,
    'route', '/admin/disputes/' || d.id, 'masked', false)), '[]'::jsonb)
  into v_chunk
  from (
    select id, reason, status
    from public.payment_disputes
    where lower(id) like v_pattern
       or lower(coalesce(payment_intent_id, '')) like v_pattern
       or lower(coalesce(charge_id, '')) like v_pattern
    order by created_at desc
    limit 10
  ) d;
  v_results := v_results || v_chunk;

  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', 'ticket', 'id', s.id, 'title', s.topic,
    'subtitle', s.status, 'reference', null,
    'route', '/admin/support/' || s.id, 'masked', false)), '[]'::jsonb)
  into v_chunk
  from (
    select id::text as id, topic, status
    from public.support_requests
    where lower(topic) like v_pattern or id::text like v_pattern
    order by created_at desc
    limit 10
  ) s;
  v_results := v_results || v_chunk;

  return jsonb_build_object('ok', true, 'results', v_results);
end;
$$;

create or replace function public.staff_search_codes(p_pattern text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_results jsonb := '[]'::jsonb;
begin
  with matches as (
    select 'booking' as kind, b.id::text as id, coalesce(l.title, 'Booking') as title,
           b.public_code as reference, '/admin/bookings/' || b.id as route, b.created_at
      from public.bookings b left join public.listings l on l.id = b.listing_id
     where lower(b.public_code) like p_pattern
    union all
    select 'listing', l.id::text, l.title, l.public_code, '/admin/listings/' || l.id, l.created_at
      from public.listings l where lower(l.public_code) like p_pattern
    union all
    select 'auction', a.id::text, coalesce(l.title, 'Auction'), a.public_code,
           '/admin/auctions/' || a.id, a.created_at
      from public.auctions a left join public.listings l on l.id = a.listing_id
     where lower(a.public_code) like p_pattern
    union all
    select 'payment', p.booking_id::text, 'Receipt', p.public_code,
           '/admin/transactions/' || p.booking_id, p.created_at
      from public.booking_payments p where lower(p.public_code) like p_pattern
    union all
    select 'payment', c.booking_id::text, 'Charge receipt', c.public_code,
           '/admin/transactions/' || c.booking_id, c.created_at
      from public.booking_charges c where lower(c.public_code) like p_pattern
    union all
    select 'refund', r.id::text, 'Refund', r.public_code, '/admin/refunds/' || r.id, r.created_at
      from public.payment_refunds r where lower(r.public_code) like p_pattern
    union all
    select 'payout', o.id::text, 'Payout', o.public_code, '/admin/payouts/' || o.id, o.created_at
      from public.owner_transfers o where lower(o.public_code) like p_pattern
    union all
    select 'dispute', c.id::text, 'Damage claim', c.public_code, '/admin/disputes/' || c.id, c.created_at
      from public.damage_claims c where lower(c.public_code) like p_pattern
    union all
    select 'dispute', d.id, 'Chargeback', d.public_code, '/admin/disputes/' || d.id, d.created_at
      from public.payment_disputes d where lower(d.public_code) like p_pattern
    union all
    select 'ticket', s.id::text, s.topic, s.public_code, '/admin/support/' || s.id, s.created_at
      from public.support_requests s where lower(s.public_code) like p_pattern
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', kind, 'id', id, 'title', title, 'subtitle', reference,
    'reference', reference, 'route', route, 'masked', false) order by created_at desc), '[]'::jsonb)
  into v_results from (select * from matches order by created_at desc limit 20) m;
  return v_results;
end;
$$;

create or replace function public.staff_search(q text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'staff_search', 'Search');
  base jsonb;
  v_pattern text := '%' || lower(btrim(coalesce(q, ''))) || '%';
  v_digits text := regexp_replace(lower(btrim(coalesce(q, ''))), '\D', '', 'g');
  extra jsonb := '[]'::jsonb;
begin
  if coalesce(authz ->> 'ok', '') <> 'true' then return authz; end if;
  if char_length(lower(btrim(coalesce(q, '')))) < 2 then
    return jsonb_build_object('ok', true, 'results', '[]'::jsonb);
  end if;
  base := public.staff_search_base(q);
  if coalesce(base ->> 'ok', '') <> 'true' then return base; end if;
  extra := public.staff_search_codes(v_pattern);
  if char_length(v_digits) = 4 then
    extra := extra || coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', 'payment', 'id', p.booking_id, 'title', 'Receipt',
        'subtitle', 'Card •••• ' || p.card_last4, 'reference', p.public_code,
        'route', '/admin/transactions/' || p.booking_id, 'masked', false))
      from public.booking_payments p where p.card_last4 = v_digits), '[]'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'results', coalesce((
    select jsonb_agg(distinct value) from jsonb_array_elements(
      coalesce(base -> 'results', '[]'::jsonb) || extra)), '[]'::jsonb));
end;
$$;

revoke all on function public.staff_search_base(text) from public, anon, authenticated;
revoke all on function public.staff_search_codes(text) from public, anon, authenticated;
revoke all on function public.staff_search(text) from public, anon;
grant execute on function public.staff_search(text) to authenticated, service_role;
