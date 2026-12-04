-- =============================================================================================
-- Phase 13f + 13i database contracts: marketplace lists/actions, support inbox and reviews.
-- Every new RPC is SECURITY DEFINER, calls staff_assert() first, refuses with {ok:false,code},
-- writes admin_audit_log, and returns camelCase JSON. Business numbers come from config tables.
-- No rating, completed amount, ledger row, payout status or auction rule snapshot is edited here.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Configuration. All limits, filters and response targets are server-owned.
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column if not exists admin_contract_page_size integer not null default 100
    check (admin_contract_page_size between 10 and 500),
  add column if not exists admin_dashboard_max_days integer not null default 90
    check (admin_dashboard_max_days between 1 and 365),
  add column if not exists admin_reason_min_chars integer not null default 3
    check (admin_reason_min_chars between 1 and 50),
  add column if not exists admin_reason_max_chars integer not null default 1000
    check (admin_reason_max_chars between 20 and 5000),
  add constraint admin_contract_reason_limits
    check (admin_reason_min_chars <= admin_reason_max_chars);

create table if not exists public.admin_stats_ranges (
  label text primary key,
  days integer not null check (days between 1 and 365),
  sort_order integer not null default 0
);
insert into public.admin_stats_ranges (label, days, sort_order) values
  ('today', 1, 1), ('7d', 7, 2), ('30d', 30, 3), ('90d', 90, 4)
on conflict (label) do nothing;

create table if not exists public.support_priorities (
  name text primary key,
  rank integer not null unique check (rank between 1 and 10),
  response_hours integer not null check (response_hours between 1 and 336)
);
insert into public.support_priorities (name, rank, response_hours) values
  ('low', 1, 24), ('normal', 2, 8), ('high', 3, 1), ('urgent', 4, 1)
on conflict (name) do nothing;

create table if not exists public.support_tags (name text primary key);
insert into public.support_tags (name) values
  ('Booking'), ('Payments'), ('Payouts'), ('Bidding'), ('Handoff'), ('Account'), ('Safety'), ('Bug')
on conflict (name) do nothing;

create table if not exists public.support_channels (name text primary key);
insert into public.support_channels (name) values ('email'), ('in_app'), ('internal')
on conflict (name) do nothing;

create table if not exists public.support_inbox_filters (name text primary key, sort_order integer not null default 0);
insert into public.support_inbox_filters (name, sort_order) values
  ('all', 0), ('all_open', 1), ('mine', 2), ('unassigned', 3), ('overdue', 4),
  ('high_priority', 5), ('waiting', 6), ('resolved', 7)
on conflict (name) do nothing;

create table if not exists public.support_ticket_actions (name text primary key);
insert into public.support_ticket_actions (name) values
  ('assign'), ('escalate'), ('reply'), ('internal_note'), ('tag'), ('resolve')
on conflict (name) do nothing;

create table if not exists public.support_resolve_causes (name text primary key);
insert into public.support_resolve_causes (name) values
  ('answered'), ('changed_booking'), ('refunded'), ('fixed_account'), ('passed_to_engineering')
on conflict (name) do nothing;

create table if not exists public.review_filters (name text primary key);
insert into public.review_filters (name) values ('all'), ('reported'), ('flagged'), ('hidden')
on conflict (name) do nothing;

alter table public.platform_config
  add column if not exists support_escalation_priority text not null default 'urgent'
    references public.support_priorities (name),
  add column if not exists support_recent_bookings integer not null default 5
    check (support_recent_bookings between 1 and 20),
  add column if not exists support_survey_url text,
  add column if not exists review_report_flag_threshold integer not null default 2
    check (review_report_flag_threshold between 1 and 20);

alter table public.admin_stats_ranges enable row level security;
alter table public.support_priorities enable row level security;
alter table public.support_tags enable row level security;
alter table public.support_channels enable row level security;
alter table public.support_inbox_filters enable row level security;
alter table public.support_ticket_actions enable row level security;
alter table public.support_resolve_causes enable row level security;
alter table public.review_filters enable row level security;
revoke all on public.admin_stats_ranges, public.support_priorities, public.support_tags,
  public.support_channels, public.support_inbox_filters, public.support_ticket_actions,
  public.support_resolve_causes, public.review_filters from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Support ticket metadata. The ticket itself stays public.support_requests; customer-facing
-- text lives in support_messages, while internal notes are never readable by the customer.
-- ---------------------------------------------------------------------------------------------
alter table public.support_requests
  drop constraint if exists support_requests_status_check,
  add constraint support_requests_status_check
    check (status in ('open', 'waiting', 'closed', 'resolved')),
  add column if not exists priority text not null default 'normal'
    references public.support_priorities (name),
  add column if not exists tags text[] not null default '{}',
  add column if not exists assignee uuid references auth.users (id) on delete set null,
  add column if not exists waiting_since timestamptz,
  add column if not exists first_reply_at timestamptz,
  add column if not exists responded_at timestamptz,
  add column if not exists respond_by timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists survey_sent_at timestamptz;

update public.support_requests s
   set respond_by = coalesce(s.respond_by, s.created_at + make_interval(hours => p.response_hours))
  from public.support_priorities p
 where p.name = s.priority and s.respond_by is null;

create or replace function public.support_request_defaults()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.priority is null then new.priority := 'normal'; end if;
  if new.respond_by is null then
    select now() + make_interval(hours => p.response_hours) into new.respond_by
      from public.support_priorities p where p.name = new.priority;
  end if;
  return new;
end $$;
drop trigger if exists support_request_defaults on public.support_requests;
create trigger support_request_defaults before insert or update of priority
  on public.support_requests for each row execute function public.support_request_defaults();

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_requests (id) on delete cascade,
  author uuid not null references auth.users (id) on delete restrict,
  author_role text not null check (author_role in ('customer', 'staff')),
  channel text not null references public.support_channels (name),
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  internal boolean not null default false,
  created_at timestamptz not null default now(),
  check (internal = (channel = 'internal'))
);
create index if not exists support_messages_ticket_idx on public.support_messages (ticket_id, created_at);
alter table public.support_messages enable row level security;
revoke all on public.support_messages from anon, authenticated, service_role;
create policy "support_messages: ticket owner reads customer-facing text" on public.support_messages
  for select to authenticated
  using (not internal and exists (select 1 from public.support_requests s
    where s.id = ticket_id and s.user_id = (select auth.uid())));
grant select on public.support_messages to authenticated;

create table if not exists public.support_saved_replies (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  body text not null check (char_length(btrim(body)) between 1 and 3000),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.support_saved_replies enable row level security;
revoke all on public.support_saved_replies from anon, authenticated, service_role;

create table if not exists public.support_surveys (
  id uuid primary key default gen_random_uuid(),
  token uuid not null unique default gen_random_uuid(),
  ticket_id uuid not null unique references public.support_requests (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  score smallint check (score between 1 and 5),
  created_at timestamptz not null default now(),
  sent_at timestamptz not null default now(),
  responded_at timestamptz
);
alter table public.support_surveys enable row level security;
revoke all on public.support_surveys from anon, authenticated, service_role;

insert into public.notification_types (type, label, description, critical, default_email) values
  ('support_survey', 'Support survey', 'A one-tap rating after a ticket is resolved.', false, false)
on conflict (type) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Review moderation metadata. Ratings are never written here. Hidden reviews are unpublished by
-- clearing revealed_at; a guard stops the reveal cron from publishing them again.
-- ---------------------------------------------------------------------------------------------
alter table public.reviews
  add column if not exists hidden boolean not null default false,
  add column if not exists hidden_at timestamptz,
  add column if not exists revealed_before_hide timestamptz,
  add column if not exists flags text[] not null default '{}';
create index if not exists reviews_moderation_idx on public.reviews (hidden, created_at desc);

create or replace function public.review_hidden_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.hidden and not old.hidden and new.revealed_at is null then
    return new;
  end if;
  if new.hidden and new.revealed_at is not null then
    new.revealed_at := old.revealed_at;
  end if;
  return new;
end $$;
drop trigger if exists review_hidden_guard on public.reviews;
create trigger review_hidden_guard before update of hidden, revealed_at
  on public.reviews for each row execute function public.review_hidden_guard();

create table if not exists public.review_reports (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.reviews (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  created_at timestamptz not null default now(),
  unique (review_id, reporter_id)
);
create index if not exists review_reports_review_idx on public.review_reports (review_id);
alter table public.review_reports enable row level security;
revoke all on public.review_reports from anon, authenticated, service_role;

create or replace function public.review_report_flags()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config; n integer;
begin
  select * into cfg from public.platform_config;
  select count(*)::integer into n from public.review_reports where review_id = new.review_id;
  if n >= cfg.review_report_flag_threshold then
    update public.reviews r
       set flags = case when 'multiple_reports' = any (r.flags) then r.flags
                        else r.flags || 'multiple_reports' end
     where r.id = new.review_id;
  end if;
  return new;
end $$;
drop trigger if exists review_report_flags on public.review_reports;
create trigger review_report_flags after insert on public.review_reports
  for each row execute function public.review_report_flags();

-- ---------------------------------------------------------------------------------------------
-- Shared refusal/validation helpers. New names only; existing helpers are reused, not replaced.
-- ---------------------------------------------------------------------------------------------
create or replace function public.mp_refuse(
  p_actor uuid, p_action text, p_module text, p_entity_type text, p_entity_id text,
  p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.write_admin_audit(p_actor, p_action, p_module, p_entity_type, p_entity_id,
    p_reason => p_reason, p_result => 'refused');
  return jsonb_build_object('ok', false, 'code', p_code);
end $$;

create or replace function public.mp_reason_ok(p_reason text)
returns boolean language sql stable security definer set search_path = '' as $$
  select char_length(btrim(coalesce(p_reason, ''))) between
    (select c.admin_reason_min_chars from public.platform_config c limit 1)
    and (select c.admin_reason_max_chars from public.platform_config c limit 1);
$$;

revoke all on function public.mp_refuse(uuid, text, text, text, text, text, text),
  public.mp_reason_ok(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Dashboard: range-scoped aggregate from the 13f daily snapshot table.
-- ---------------------------------------------------------------------------------------------
create or replace function public.admin_daily_stats(p_range text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'dashboard_viewed', 'Dashboard');
  actor uuid := (authz ->> 'staff')::uuid;
  rng public.admin_stats_ranges;
  cfg public.platform_config;
  out jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into rng from public.admin_stats_ranges
   where label = lower(btrim(coalesce(p_range, '')));
  if rng.label is null then
    return public.mp_refuse(actor, 'dashboard_viewed', 'Dashboard', null, null, 'invalid range', 'invalid_range');
  end if;
  select * into cfg from public.platform_config;
  if rng.days > cfg.admin_dashboard_max_days then
    return public.mp_refuse(actor, 'dashboard_viewed', 'Dashboard', null, null, 'range too large', 'invalid_range');
  end if;
  perform public.write_admin_audit(actor, 'dashboard_viewed', 'Dashboard',
    p_new => jsonb_build_object('range', rng.label, 'days', rng.days));
  select jsonb_build_object(
    'ok', true, 'range', rng.label,
    'users', coalesce(sum(s.users), 0)::integer,
    'activeRenters', coalesce(sum(s.active_renters), 0)::integer,
    'activeOwners', coalesce(sum(s.active_owners), 0)::integer,
    'liveListings', coalesce(sum(s.live_listings), 0)::integer,
    'pendingReviews', coalesce(sum(s.pending_reviews), 0)::integer,
    'activeBookings', coalesce(sum(s.active_bookings), 0)::integer,
    'completedBookings', coalesce(sum(s.completed_bookings), 0)::integer,
    'cancelledBookings', coalesce(sum(s.cancelled_bookings), 0)::integer,
    'liveAuctions', coalesce(sum(s.live_auctions), 0)::integer,
    'openDisputes', coalesce(sum(s.open_disputes), 0)::integer,
    'openTickets', coalesce(sum(s.open_tickets), 0)::integer,
    'gmvCents', coalesce(sum(s.gmv_cents), 0)::bigint,
    'revenueCents', coalesce(sum(s.revenue_cents), 0)::bigint,
    'refundsCents', coalesce(sum(s.refunds_cents), 0)::bigint,
    'paymentFailures', coalesce(sum(s.payment_failures), 0)::integer)
    into out
    from public.admin_daily_stats s
   where s.day >= current_date - rng.days + 1;
  return out;
end $$;
revoke all on function public.admin_daily_stats(text) from public, anon;
grant execute on function public.admin_daily_stats(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Marketplace list modules. Exact PostgREST argument names are part of the contract.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_users(p_query text, p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'users_listed', 'Users');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  pattern text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'users_listed', 'Users',
    p_new => jsonb_build_object('query', p_query, 'status', p_status));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'name', x.name, 'emailMasked', x.email_masked, 'phoneMasked', x.phone_masked,
    'status', x.status, 'role', x.role,
    'bookings', (select count(*)::integer from public.bookings b
                  where b.renter_id = x.id or b.owner_id = x.id),
    'listings', (select count(*)::integer from public.listings l where l.owner_id = x.id),
    'spentCents', coalesce((select sum(pay.amount_cents) from public.booking_payments pay
                             join public.bookings b on b.id = pay.booking_id
                            where b.renter_id = x.id and pay.status in ('paid', 'refund_pending')), 0)::bigint,
    'createdAt', x.created_at, 'profileRoute', '/admin/customers/' || x.id::text)
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select p.id,
        btrim(concat_ws(' ', p.first_name, p.last_name)) as name,
        public.staff_mask_email(u.email) as email_masked,
        public.staff_mask_phone(u.phone) as phone_masked,
        coalesce(r.status::text, 'active') as status,
        case when p.owner_enabled_at is not null then 'owner' else 'renter' end as role,
        p.created_at
      from public.profiles p
      join auth.users u on u.id = p.id
      left join public.account_restrictions r on r.user_id = p.id
      where (nullif(btrim(coalesce(p_query, '')), '') is null
             or lower(concat_ws(' ', p.first_name, p.last_name)) like pattern
             or lower(coalesce(u.email, '')) like pattern or coalesce(u.phone, '') like pattern)
        and (nullif(btrim(coalesce(p_status, '')), '') is null
             or coalesce(r.status::text, 'active') = p_status)
      order by p.created_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_users(text, text) from public, anon;
grant execute on function public.staff_users(text, text) to authenticated, service_role;

create or replace function public.staff_owners(p_query text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'owners_listed', 'Owners');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  pattern text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'owners_listed', 'Owners',
    p_new => jsonb_build_object('query', p_query));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'name', x.name, 'emailMasked', x.email_masked,
    'payoutStatus', case when public.owner_payouts_on(x.id) then 'enabled' else 'held' end,
    'heldCents', coalesce((select sum(t.amount_cents) from public.owner_transfers t
                            where t.owner_id = x.id and t.status not in ('transferred', 'cancelled')), 0)::bigint,
    'listings', (select count(*)::integer from public.listings l where l.owner_id = x.id),
    'rentals', (select count(*)::integer from public.bookings b
                 where b.owner_id = x.id and b.status = 'completed'),
    'earningsCents', coalesce((select sum(t.amount_cents) from public.owner_transfers t
                                where t.owner_id = x.id and t.status = 'transferred'), 0)::bigint,
    'feesCents', coalesce((select sum(d.remaining_cents) from public.owner_deductions d
                            where d.owner_id = x.id and d.status = 'open'), 0)::bigint,
    'cancellations', (select count(*)::integer from public.bookings b
                       where b.owner_id = x.id and b.status = 'cancelled'),
    'profileRoute', '/admin/customers/' || x.id::text)
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select p.id, btrim(concat_ws(' ', p.first_name, p.last_name)) as name,
        public.staff_mask_email(u.email) as email_masked, p.created_at
      from public.profiles p
      join auth.users u on u.id = p.id
      where exists (select 1 from public.listings l where l.owner_id = p.id)
        and (nullif(btrim(coalesce(p_query, '')), '') is null
             or lower(concat_ws(' ', p.first_name, p.last_name)) like pattern
             or lower(coalesce(u.email, '')) like pattern)
      order by p.created_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_owners(text) from public, anon;
grant execute on function public.staff_owners(text) to authenticated, service_role;

create or replace function public.staff_listings(p_query text, p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listings_listed', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  pattern text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'listings_listed', 'Listings',
    p_new => jsonb_build_object('query', p_query, 'status', p_status));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'publicCode', x.public_code, 'title', x.title, 'ownerName', x.owner_name,
    'status', x.status, 'priceCents', x.price_cents,
    'reviewValueCents', cfg.new_owner_review_value_cents,
    'itemValueCents', x.item_value_cents, 'createdAt', x.created_at, 'reason', x.reason)
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select l.id, l.public_code, l.title, public.dashboard_person_name(l.owner_id) as owner_name,
        l.status::text as status, l.item_value_cents, l.created_at, l.review_note as reason,
        (select pr.daily_rate_cents from public.listing_pricing pr where pr.listing_id = l.id) as price_cents
      from public.listings l
      where (nullif(btrim(coalesce(p_status, '')), '') is null or l.status::text = p_status)
        and (nullif(btrim(coalesce(p_query, '')), '') is null
             or lower(l.title) like pattern or upper(l.public_code) = upper(btrim(p_query))
             or lower(public.dashboard_person_name(l.owner_id)) like pattern)
      order by l.created_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_listings(text, text) from public, anon;
grant execute on function public.staff_listings(text, text) to authenticated, service_role;

create or replace function public.staff_bookings(p_query text, p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'bookings_listed', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  pattern text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'bookings_listed', 'Bookings',
    p_new => jsonb_build_object('query', p_query, 'status', p_status));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'publicCode', x.public_code, 'renterName', x.renter_name,
    'ownerName', x.owner_name, 'listingTitle', x.listing_title, 'status', x.status,
    'totalCents', x.total_cents, 'holdCents', x.hold_cents, 'startDate', x.start_date,
    'termsVersion', x.terms_version)
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select b.id, b.public_code, public.dashboard_person_name(b.renter_id) as renter_name,
        public.dashboard_person_name(b.owner_id) as owner_name,
        (select l.title from public.listings l where l.id = b.listing_id) as listing_title,
        public.dashboard_booking_status(b) as status,
        b.total_cents, b.hold_cents, b.start_date, b.terms_version, b.created_at
      from public.bookings b
      where (nullif(btrim(coalesce(p_status, '')), '') is null
             or public.dashboard_booking_status(b) = p_status)
        and (nullif(btrim(coalesce(p_query, '')), '') is null
             or upper(b.public_code) = upper(btrim(p_query))
             or lower(public.dashboard_person_name(b.renter_id)) like pattern
             or lower(public.dashboard_person_name(b.owner_id)) like pattern
             or lower(coalesce((select l.title from public.listings l where l.id = b.listing_id), '')) like pattern)
      order by b.created_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_bookings(text, text) from public, anon;
grant execute on function public.staff_bookings(text, text) to authenticated, service_role;

create or replace function public.staff_auctions(p_query text, p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'auctions_listed', 'Auctions');
  actor uuid := (authz ->> 'staff')::uuid;
  cfg public.platform_config;
  pattern text := '%' || lower(btrim(coalesce(p_query, ''))) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'auctions_listed', 'Auctions',
    p_new => jsonb_build_object('query', p_query, 'status', p_status));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'publicCode', x.public_code, 'listingTitle', x.listing_title,
    'status', x.status, 'floorCents', x.floor_cents, 'capCents', x.cap_cents,
    'currentBidCents', x.current_bid_cents, 'bids', x.bids, 'endsAt', x.ends_at,
    'ruleVersion', x.rule_version)
    order by x.starts_at desc), '[]'::jsonb)
    into items
    from (
      select a.id, a.public_code,
        (select l.title from public.listings l where l.id = a.listing_id) as listing_title,
        a.status::text as status, a.starts_at, a.ends_at,
        coalesce((public.auction_rules(a.id) ->> 'floorCents')::integer, a.starting_price_cents) as floor_cents,
        coalesce((public.auction_rules(a.id) ->> 'capCents')::integer, a.starting_price_cents) as cap_cents,
        (select max(b.amount_cents) from public.bids b where b.auction_id = a.id and b.eligible) as current_bid_cents,
        (select count(*)::integer from public.bids b where b.auction_id = a.id) as bids,
        coalesce(a.rules_snapshot ->> 'version', to_char(a.created_at at time zone 'UTC', 'YYYYMMDD')) as rule_version
      from public.auctions a
      where (nullif(btrim(coalesce(p_status, '')), '') is null or a.status::text = p_status)
        and (nullif(btrim(coalesce(p_query, '')), '') is null
             or upper(a.public_code) = upper(btrim(p_query))
             or lower(coalesce((select l.title from public.listings l where l.id = a.listing_id), '')) like pattern)
      order by a.starts_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_auctions(text, text) from public, anon;
grant execute on function public.staff_auctions(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Marketplace actions. Existing policy functions still make the business decision.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_listing_action(
  p_listing uuid, p_action text, p_reason text, p_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listing_action', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
  old_status text;
  new_status text;
  old_claims text;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing for update;
  if l.id is null or p_action not in ('approve', 'reject', 'suspend', 'restore')
     or not public.mp_reason_ok(p_reason) or nullif(btrim(coalesce(p_code, '')), '') is null then
    return public.mp_refuse(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
      coalesce(p_reason, 'invalid listing action'), 'invalid_request');
  end if;
  old_status := l.status::text;
  if p_action = 'approve' then
    if l.status <> 'pending_review' then
      return public.mp_refuse(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
        p_reason, 'not_pending_review');
    end if;
    old_claims := public.staff_enter_privileged();
    begin
      result := public.approve_listing(p_listing);
    exception when others then
      perform public.staff_exit_claim(old_claims);
      raise;
    end;
    perform public.staff_exit_claim(old_claims);
    new_status := result ->> 'status';
  elsif p_action = 'reject' then
    if l.status <> 'pending_review' then
      return public.mp_refuse(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
        p_reason, 'not_pending_review');
    end if;
    old_claims := public.staff_enter_privileged();
    begin
      result := public.reject_listing(p_listing, btrim(p_reason));
    exception when others then
      perform public.staff_exit_claim(old_claims);
      raise;
    end;
    perform public.staff_exit_claim(old_claims);
    new_status := coalesce(result ->> 'status', 'draft');
  elsif p_action = 'suspend' then
    if l.status in ('suspended', 'archived') then
      return public.mp_refuse(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
        p_reason, 'not_suspendable');
    end if;
    update public.listings
       set status = 'suspended', suspended_from = l.status, review_note = btrim(p_reason)
     where id = p_listing;
    new_status := 'suspended';
  else
    if l.status <> 'suspended' then
      return public.mp_refuse(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
        p_reason, 'not_suspended');
    end if;
    update public.listings
       set status = coalesce(l.suspended_from, 'published'::public.listing_status),
           suspended_from = null, review_note = null
     where id = p_listing;
    select status::text into new_status from public.listings where id = p_listing;
  end if;
  perform public.write_admin_audit(actor, 'listing_action', 'Listings', 'listing', p_listing::text,
    jsonb_build_object('status', old_status), jsonb_build_object('status', new_status), btrim(p_reason));
  return jsonb_build_object('ok', true, 'action', p_action, 'status', new_status, 'code', p_code);
end $$;
revoke all on function public.staff_listing_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_listing_action(uuid, text, text, text) to authenticated, service_role;

create or replace function public.staff_booking_action(
  p_booking uuid, p_action text, p_reason text, p_code text default null,
  p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(p_action in ('cancel', 'no_show'), 'booking_action', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  payload jsonb := coalesce(p_payload, '{}'::jsonb);
  side text;
  start_at timestamptz;
  requested integer;
  old_claims text;
  result jsonb;
  dispute public.disputes;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking;
  if b.id is null or p_action not in ('cancel', 'no_show', 'move_pickup', 'open_dispute')
     or not public.mp_reason_ok(p_reason) or nullif(btrim(coalesce(p_code, '')), '') is null then
    return public.mp_refuse(actor, 'booking_action', 'Bookings', 'booking', p_booking::text,
      coalesce(p_reason, 'invalid booking action'), 'invalid_request');
  end if;
  if p_action = 'cancel' then
    side := coalesce(payload ->> 'side', 'renter');
    result := public.staff_cancel_booking(p_booking, side, btrim(p_reason), btrim(p_code));
  elsif p_action = 'no_show' then
    side := coalesce(payload ->> 'side', 'renter');
    result := public.staff_settle_handoff(p_booking, side, btrim(p_reason), btrim(p_code));
  elsif p_action = 'move_pickup' then
    start_at := nullif(payload ->> 'pickupAt', '')::timestamptz;
    if start_at is null then
      return public.mp_refuse(actor, 'booking_action', 'Bookings', 'booking', p_booking::text,
        p_reason, 'pickup_time_required');
    end if;
    result := public.staff_move_pickup(p_booking, 'pickup', start_at, btrim(p_reason), btrim(p_code));
  else
    requested := nullif(payload ->> 'requestedCents', '')::integer;
    old_claims := public.staff_enter_party(b.renter_id);
    begin
      result := public.open_dispute(p_booking,
        coalesce(nullif(btrim(payload ->> 'subject'), ''), 'Staff-opened case'),
        btrim(p_reason), requested);
    exception when others then
      perform public.staff_exit_claim(old_claims);
      raise;
    end;
    perform public.staff_exit_claim(old_claims);
    select * into dispute from public.disputes where id = (result ->> 'id')::uuid;
  end if;
  perform public.write_admin_audit(actor, 'booking_action', 'Bookings', 'booking', p_booking::text,
    jsonb_build_object('status', b.status::text),
    coalesce(result, '{}'::jsonb) || jsonb_build_object('action', p_action, 'payload', payload),
    btrim(p_reason));
  return coalesce(result, jsonb_build_object('ok', true)) || jsonb_build_object('ok', true, 'action', p_action);
end $$;
revoke all on function public.staff_booking_action(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.staff_booking_action(uuid, text, text, text, jsonb) to authenticated, service_role;

create or replace function public.staff_owner_action(
  p_owner uuid, p_action text, p_reason text, p_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'owner_action', 'Owners');
  actor uuid := (authz ->> 'staff')::uuid;
  old_claims text;
  n integer;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.profiles where id = p_owner)
     or p_action not in ('pause', 're_enable', 'release_cancel_review', 'payout_reminder')
     or not public.mp_reason_ok(p_reason) or nullif(btrim(coalesce(p_code, '')), '') is null then
    return public.mp_refuse(actor, 'owner_action', 'Owners', 'owner', p_owner::text,
      coalesce(p_reason, 'invalid owner action'), 'invalid_request');
  end if;
  if p_action = 'pause' then
    result := public.staff_set_account_status(p_owner, 'suspended', btrim(p_reason));
  elsif p_action = 're_enable' then
    result := public.staff_set_account_status(p_owner, 'active', btrim(p_reason));
  elsif p_action = 'payout_reminder' then
    result := public.staff_queue_email(p_owner, 'payout_setup', btrim(p_reason));
  else
    old_claims := public.staff_enter_privileged();
    begin
      n := public.release_cancel_review(p_owner);
    exception when others then
      perform public.staff_exit_claim(old_claims);
      raise;
    end;
    perform public.staff_exit_claim(old_claims);
    result := jsonb_build_object('listings', n);
  end if;
  if (result ->> 'ok') = 'false' then
    return public.mp_refuse(actor, 'owner_action', 'Owners', 'owner', p_owner::text,
      btrim(p_reason), coalesce(result ->> 'code', 'invalid_request'));
  end if;
  perform public.write_admin_audit(actor, 'owner_action', 'Owners', 'owner', p_owner::text,
    null, result || jsonb_build_object('action', p_action), btrim(p_reason));
  return jsonb_build_object('ok', true, 'action', p_action) || result;
end $$;
revoke all on function public.staff_owner_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_owner_action(uuid, text, text, text) to authenticated, service_role;

-- The later 13f migration replaces this function with the same four-argument signature.
-- PostgreSQL cannot remove parameter defaults via CREATE OR REPLACE, so define the exact
-- no-default contract here. Drop first so a database that already ran an earlier draft is fixed.
drop function if exists public.staff_auction_action(uuid, text, text, text);
create or replace function public.staff_auction_action(
  p_auction uuid, p_action text, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'auction_action', 'Auctions');
  actor uuid := (authz ->> 'staff')::uuid;
  a public.auctions;
  outcome text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into a from public.auctions where id = p_auction for update;
  if a.id is null or p_action not in ('pause', 'resume', 'cancel', 'offer', 'flag')
     or not public.mp_reason_ok(p_reason) or nullif(btrim(coalesce(p_code, '')), '') is null then
    return public.mp_refuse(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
      coalesce(p_reason, 'invalid auction action'), 'invalid_request');
  end if;
  if p_action = 'pause' then
    if a.status not in ('open', 'offered') then
      return public.mp_refuse(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason, 'not_live');
    end if;
    if not exists (select 1 from public.auction_staff_holds
                    where auction_id = p_auction and released_at is null) then
      insert into public.auction_staff_holds (auction_id, created_by, reason)
      values (p_auction, actor, btrim(p_reason));
    end if;
    outcome := 'paused';
  elsif p_action = 'resume' then
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    if not found then
      return public.mp_refuse(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason, 'not_paused');
    end if;
    outcome := 'resumed';
  elsif p_action = 'cancel' then
    if a.status not in ('open', 'offered') then
      return public.mp_refuse(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason, 'not_live');
    end if;
    update public.auctions set status = 'cancelled', closed_at = coalesce(closed_at, now())
     where id = p_auction;
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    outcome := 'cancelled';
  elsif p_action = 'offer' then
    if a.status <> 'open' then
      return public.mp_refuse(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason, 'not_open');
    end if;
    outcome := public.auction_offer_next(a, 1);
  else
    insert into public.listing_review_events (listing_id, action, reason, actor)
    values (a.listing_id, 'flagged', btrim(p_reason), actor::text);
    outcome := 'flagged';
  end if;
  perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
    jsonb_build_object('status', a.status::text), jsonb_build_object('outcome', outcome), btrim(p_reason));
  return jsonb_build_object('ok', true, 'action', p_action, 'outcome', outcome);
end $$;
revoke all on function public.staff_auction_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_auction_action(uuid, text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Support inbox.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_support_inbox(p_filter text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'support_inbox_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  f text := lower(btrim(coalesce(p_filter, '')));
  cfg public.platform_config;
  items jsonb;
  metrics jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.support_inbox_filters where name = f) then
    return public.mp_refuse(actor, 'support_inbox_viewed', 'Support', null, null,
      'invalid filter', 'invalid_filter');
  end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'support_inbox_viewed', 'Support',
    p_new => jsonb_build_object('filter', f));

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'publicCode', x.public_code, 'subject', x.topic,
    'customerName', x.customer_name, 'emailMasked', x.email_masked,
    'status', x.status, 'priority', x.priority, 'tags', to_jsonb(x.tags),
    'assignee', x.assignee, 'waitingSince', x.waiting_since, 'createdAt', x.created_at)
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select s.id, s.public_code, s.topic, s.status, s.priority, s.tags, s.assignee,
        s.waiting_since, s.created_at, public.dashboard_person_name(s.user_id) as customer_name,
        public.staff_mask_email(u.email) as email_masked
      from public.support_requests s
      left join auth.users u on u.id = s.user_id
      where case f
        when 'all' then true
        when 'all_open' then s.status in ('open', 'waiting')
        when 'mine' then s.assignee = actor and s.status not in ('closed', 'resolved')
        when 'unassigned' then s.assignee is null and s.status not in ('closed', 'resolved')
        when 'overdue' then s.respond_by < now() and s.status not in ('closed', 'resolved')
        when 'high_priority' then exists (select 1 from public.support_priorities p
           where p.name = s.priority and p.rank >= (select rank from public.support_priorities where name = 'high'))
        when 'waiting' then s.status = 'waiting' or s.waiting_since is not null
        when 'resolved' then s.status in ('closed', 'resolved')
        else false end
      order by s.created_at desc limit cfg.admin_contract_page_size) x;

  select jsonb_build_object(
    'open', (select count(*)::integer from public.support_requests where status in ('open', 'waiting')),
    'overdue', (select count(*)::integer from public.support_requests
                 where respond_by < now() and status not in ('closed', 'resolved')),
    'avgFirstReplyMins', coalesce((select round(avg(extract(epoch from (first_reply_at - created_at)) / 60))::integer
                                    from public.support_requests where first_reply_at is not null), 0),
    'solvedFirstTime', coalesce((select round(100.0 * count(*) filter (where first_reply_at is not null)
                                              / nullif(count(*), 0), 2)
                                   from public.support_requests where status in ('closed', 'resolved')), 0),
    'satisfaction', coalesce((select round(avg(v.score) * 20, 2) from public.support_surveys v
                               where v.score is not null), 0)) into metrics;
  return jsonb_build_object('ok', true, 'items', items, 'metrics', metrics);
end $$;
revoke all on function public.staff_support_inbox(text) from public, anon;
grant execute on function public.staff_support_inbox(text) to authenticated, service_role;

create or replace function public.staff_ticket_detail(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'ticket_viewed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  s public.support_requests;
  cfg public.platform_config;
  messages jsonb;
  risk jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into s from public.support_requests where id = p_ticket;
  if s.id is null then
    return public.mp_refuse(actor, 'ticket_viewed', 'Support', 'ticket', p_ticket::text,
      'ticket not found', 'not_found');
  end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'ticket_viewed', 'Support', 'ticket', s.id::text);

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'at', m.at, 'author', m.author, 'channel', m.channel, 'body', m.body)
    order by m.at, m.id), '[]'::jsonb)
    into messages
    from (
      select s.id::text as id, s.created_at as at,
        public.dashboard_person_name(s.user_id) as author, 'in_app'::text as channel,
        s.message as body, 0 as sort_key
      union all
      select m.id::text, m.created_at,
        case when m.author_role = 'staff' then public.dashboard_person_name(m.author)
             else public.dashboard_person_name(s.user_id) end,
        m.channel, m.body, 1
      from public.support_messages m where m.ticket_id = s.id) m;

  select to_jsonb(array_remove(array[
    case when exists (select 1 from public.disputes d join public.bookings b on b.id = d.booking_id
                       where (b.renter_id = s.user_id or b.owner_id = s.user_id)
                         and d.stage <> 'resolved') then 'open_dispute' end,
    case when exists (select 1 from public.renter_balances rb
                       where rb.renter_id = s.user_id and rb.status = 'open') then 'unpaid_balance' end,
    (select r.status::text from public.account_restrictions r where r.user_id = s.user_id
      except select 'active' limit 1)
  ], null)) into risk;

  return jsonb_build_object(
    'ticket', jsonb_build_object(
      'id', s.id, 'publicCode', s.public_code, 'subject', s.topic, 'status', s.status,
      'priority', s.priority, 'tags', to_jsonb(s.tags), 'assignee', s.assignee,
      'customerId', s.user_id),
    'messages', messages,
    'customer', jsonb_build_object(
      'id', s.user_id, 'name', public.dashboard_person_name(s.user_id),
      'status', coalesce((select r.status::text from public.account_restrictions r where r.user_id = s.user_id), 'active'),
      'riskFlags', risk,
      'recentBookings', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'publicCode', b.public_code,
          'title', (select l.title from public.listings l where l.id = b.listing_id),
          'status', public.dashboard_booking_status(b)) order by b.created_at desc)
        from (select * from public.bookings where renter_id = s.user_id or owner_id = s.user_id
               order by created_at desc limit cfg.support_recent_bookings) b), '[]'::jsonb),
      'moneySummary', format('Spent $%s · Held $%s',
        round(coalesce((select sum(p.amount_cents) from public.booking_payments p
                         join public.bookings b on b.id = p.booking_id
                        where b.renter_id = s.user_id and p.status in ('paid', 'refund_pending')), 0) / 100.0, 2),
        round(coalesce((select sum(t.amount_cents) from public.owner_transfers t
                         where t.owner_id = s.user_id and t.status in ('accruing', 'paused')), 0) / 100.0, 2)),
      'otherTickets', (select count(*)::integer from public.support_requests x
                        where x.user_id = s.user_id and x.id <> s.id),
      'profileRoute', '/admin/customers/' || s.user_id::text),
    'savedReplies', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body)
                       order by r.title) from public.support_saved_replies r), '[]'::jsonb));
end $$;
revoke all on function public.staff_ticket_detail(uuid) from public, anon;
grant execute on function public.staff_ticket_detail(uuid) to authenticated, service_role;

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
  v_body text;
  v_channel text;
  v_tag text;
  v_assignee uuid;
  super_id uuid;
  v_cause text;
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
    v_assignee := coalesce(nullif(payload ->> 'assignee', '')::uuid, actor);
    update public.support_requests set assignee = v_assignee, waiting_since = null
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
    v_body := nullif(btrim(payload ->> 'body'), '');
    v_channel := coalesce(nullif(payload ->> 'channel', ''), 'in_app');
    if char_length(coalesce(v_body, '')) not between 1 and cfg.support_message_max_chars
       or not exists (select 1 from public.support_channels c
                       where c.name = v_channel and c.name <> 'internal') then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'invalid reply'), 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', v_channel, v_body, false);
    update public.support_requests
       set first_reply_at = coalesce(first_reply_at, now()), responded_at = now(),
           status = 'waiting', waiting_since = now(), respond_by = null
     where id = s.id;
  elsif p_action = 'internal_note' then
    v_body := nullif(btrim(payload ->> 'body'), '');
    if char_length(coalesce(v_body, '')) not between 1 and cfg.support_message_max_chars then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'invalid note'), 'invalid_request');
    end if;
    insert into public.support_messages (ticket_id, author, author_role, channel, body, internal)
    values (s.id, actor, 'staff', 'internal', v_body, true);
  elsif p_action = 'tag' then
    v_tag := nullif(btrim(payload ->> 'tag'), '');
    if not exists (select 1 from public.support_tags t where t.name = v_tag) then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
        coalesce(p_reason, 'unknown tag'), 'invalid_request');
    end if;
    if not (v_tag = any (s.tags)) then
      update public.support_requests set tags = s.tags || v_tag where id = s.id;
    end if;
  else
    v_cause := coalesce(nullif(payload ->> 'cause', ''), nullif(btrim(coalesce(p_code, '')), ''));
    if not exists (select 1 from public.support_resolve_causes c where c.name = v_cause) then
      return public.mp_refuse(actor, 'ticket_action', 'Support', 'ticket', s.id::text,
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

create or replace function public.staff_saved_replies()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'saved_replies_listed', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'saved_replies_listed', 'Support');
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body)
                            order by r.title), '[]'::jsonb)
    into items from public.support_saved_replies r;
  return jsonb_build_object('ok', true, 'items', items);
end $$;
revoke all on function public.staff_saved_replies() from public, anon;
grant execute on function public.staff_saved_replies() to authenticated, service_role;

create or replace function public.staff_saved_reply_upsert(p_id uuid, p_title text, p_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'saved_reply_upserted', 'Support');
  actor uuid := (authz ->> 'staff')::uuid;
  rid uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    return public.mp_refuse(actor, 'saved_reply_upserted', 'Support',
      'saved_reply', coalesce(p_id::text, 'new'), 'super admin required', 'super_required');
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_body, ''))) not between 1 and 3000 then
    return public.mp_refuse(actor, 'saved_reply_upserted', 'Support',
      'saved_reply', coalesce(p_id::text, 'new'), 'invalid saved reply', 'invalid_request');
  end if;
  if p_id is null then
    insert into public.support_saved_replies (title, body, created_by, updated_by)
    values (btrim(p_title), btrim(p_body), actor, actor) returning id into rid;
  else
    update public.support_saved_replies
       set title = btrim(p_title), body = btrim(p_body), updated_by = actor, updated_at = now()
     where id = p_id returning id into rid;
    if rid is null then
      return public.mp_refuse(actor, 'saved_reply_upserted', 'Support',
        'saved_reply', p_id::text, 'not found', 'not_found');
    end if;
  end if;
  perform public.write_admin_audit(actor, 'saved_reply_upserted', 'Support', 'saved_reply', rid::text,
    null, jsonb_build_object('title', btrim(p_title)));
  return jsonb_build_object('ok', true, 'id', rid);
end $$;
revoke all on function public.staff_saved_reply_upsert(uuid, text, text) from public, anon;
grant execute on function public.staff_saved_reply_upsert(uuid, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Reviews and reports. Only moderation state changes; rating values are never written.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_reviews(p_filter text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'reviews_listed', 'Reviews');
  actor uuid := (authz ->> 'staff')::uuid;
  f text := lower(btrim(coalesce(p_filter, 'all')));
  cfg public.platform_config;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.review_filters where name = f) then
    return public.mp_refuse(actor, 'reviews_listed', 'Reviews', null, null,
      'invalid filter', 'invalid_filter');
  end if;
  select * into cfg from public.platform_config;
  perform public.write_admin_audit(actor, 'reviews_listed', 'Reviews',
    p_new => jsonb_build_object('filter', f));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'bookingCode', x.booking_code, 'listingTitle', x.listing_title,
    'authorName', x.author_name, 'subjectName', x.subject_name, 'subjectRole', x.subject_role,
    'rating', x.rating, 'body', x.body, 'createdAt', x.created_at,
    'hidden', x.hidden, 'reports', x.reports, 'flags', to_jsonb(x.flags))
    order by x.created_at desc), '[]'::jsonb)
    into items
    from (
      select r.id, b.public_code as booking_code, l.title as listing_title,
        public.dashboard_person_name(r.author_id) as author_name,
        public.dashboard_person_name(r.subject_id) as subject_name,
        r.subject_role, r.rating, r.body, r.created_at, r.hidden, r.flags,
        (select count(*)::integer from public.review_reports rp where rp.review_id = r.id) as reports
      from public.reviews r
      join public.bookings b on b.id = r.booking_id
      left join public.listings l on l.id = r.listing_id
      where case f
        when 'all' then true
        when 'reported' then exists (select 1 from public.review_reports rp where rp.review_id = r.id)
        when 'flagged' then coalesce(array_length(r.flags, 1), 0) > 0
        when 'hidden' then r.hidden
        else false end
      order by r.created_at desc limit cfg.admin_contract_page_size) x;
  return jsonb_build_object('ok', true, 'items', items, 'total', jsonb_array_length(items));
end $$;
revoke all on function public.staff_reviews(text) from public, anon;
grant execute on function public.staff_reviews(text) to authenticated, service_role;

create or replace function public.staff_review_action(
  p_review uuid, p_action text, p_reason text, p_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'review_action', 'Reviews');
  actor uuid := (authz ->> 'staff')::uuid;
  r public.reviews;
  reports integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into r from public.reviews where id = p_review for update;
  if r.id is null or p_action not in ('hide', 'keep', 'dismiss_report')
     or not public.mp_reason_ok(p_reason) or nullif(btrim(coalesce(p_code, '')), '') is null then
    return public.mp_refuse(actor, 'review_action', 'Reviews', 'review', p_review::text,
      coalesce(p_reason, 'invalid review action'), 'invalid_request');
  end if;
  select count(*)::integer into reports from public.review_reports where review_id = r.id;
  if p_action = 'hide' then
    if r.hidden then
      return public.mp_refuse(actor, 'review_action', 'Reviews', 'review', r.id::text,
        p_reason, 'already_hidden');
    end if;
    update public.reviews
       set hidden = true, hidden_at = now(), revealed_before_hide = revealed_at, revealed_at = null
     where id = r.id;
  elsif p_action = 'keep' then
    if not r.hidden then
      return public.mp_refuse(actor, 'review_action', 'Reviews', 'review', r.id::text,
        p_reason, 'not_hidden');
    end if;
    update public.reviews
       set hidden = false, hidden_at = null,
           revealed_at = coalesce(revealed_before_hide, now()), revealed_before_hide = null
     where id = r.id;
  else
    if reports = 0 then
      return public.mp_refuse(actor, 'review_action', 'Reviews', 'review', r.id::text,
        p_reason, 'no_reports');
    end if;
    delete from public.review_reports where review_id = r.id;
    update public.reviews set flags = array_remove(flags, 'multiple_reports') where id = r.id;
  end if;
  -- refresh_rating_stats only counts revealed reviews; hidden rows stay unpublished by the guard.
  if r.subject_role = 'owner' then
    perform public.refresh_rating_stats('owner', r.subject_id);
    perform public.refresh_rating_stats('listing', r.listing_id);
  else
    perform public.refresh_rating_stats('renter', r.subject_id);
  end if;
  perform public.write_admin_audit(actor, 'review_action', 'Reviews', 'review', r.id::text,
    jsonb_build_object('hidden', r.hidden, 'reports', reports),
    jsonb_build_object('action', p_action), btrim(p_reason));
  return jsonb_build_object('ok', true, 'action', p_action, 'id', r.id);
end $$;
revoke all on function public.staff_review_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_review_action(uuid, text, text, text) to authenticated, service_role;
