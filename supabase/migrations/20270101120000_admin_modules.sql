-- =============================================================================================
-- Phase 13f: Admin dashboard, list modules and marketplace actions.
-- Every RPC starts with staff_assert(). Lists return masked contact fields; actions reuse the
-- existing privileged business functions by briefly entering a service-role/party claim inside
-- the SECURITY DEFINER wrapper, then restore the original claims. Audit rows record decisions.
-- No rules snapshot, ledger row, completed amount or rating is edited here.
-- =============================================================================================

alter table public.platform_config
  add column if not exists admin_page_size_default integer not null default 20
    check (admin_page_size_default between 5 and 200),
  add column if not exists admin_page_size_max integer not null default 100
    check (admin_page_size_max between 20 and 500),
  add column if not exists admin_stats_retention_days integer not null default 90
    check (admin_stats_retention_days between 30 and 365),
  add constraint admin_page_size_limits check (admin_page_size_default <= admin_page_size_max);

-- ---------------------------------------------------------------------------------------------
-- Claim bridges. Revoked from clients; only SECURITY DEFINER wrappers owned by this migration
-- can call them. The original claim string is returned and restored in an exception handler.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_enter_privileged()
returns text language plpgsql security definer set search_path = '' as $$
declare old text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  return coalesce(old, '');
end $$;

create or replace function public.staff_enter_party(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare old text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', p_user)::text, false);
  return coalesce(old, '');
end $$;

create or replace function public.staff_exit_claim(p_old text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('request.jwt.claims', coalesce(p_old, ''), false);
end $$;

revoke all on function public.staff_enter_privileged() from public, anon, authenticated, service_role;
revoke all on function public.staff_enter_party(uuid) from public, anon, authenticated, service_role;
revoke all on function public.staff_exit_claim(text) from public, anon, authenticated, service_role;

create or replace function public.admin_page_size(p_requested integer)
returns integer language sql stable security definer set search_path = '' as $$
  select least(greatest(coalesce(p_requested, 0), 1),
               (select c.admin_page_size_max from public.platform_config c limit 1));
$$;
revoke all on function public.admin_page_size(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Dashboard: one row per day, refreshed by a cron-callable function. The RPC reads the table.
-- ---------------------------------------------------------------------------------------------
create table if not exists public.admin_daily_stats (
  day date primary key,
  users integer not null default 0,
  active_renters integer not null default 0,
  active_owners integer not null default 0,
  live_listings integer not null default 0,
  pending_reviews integer not null default 0,
  active_bookings integer not null default 0,
  completed_bookings integer not null default 0,
  cancelled_bookings integer not null default 0,
  live_auctions integer not null default 0,
  open_disputes integer not null default 0,
  open_tickets integer not null default 0,
  gmv_cents bigint not null default 0,
  revenue_cents bigint not null default 0,
  refunds_cents bigint not null default 0,
  payment_failures integer not null default 0,
  bookings_by_category jsonb not null default '{}'::jsonb,
  booking_funnel jsonb not null default '{}'::jsonb,
  growth jsonb not null default '{}'::jsonb
);
alter table public.admin_daily_stats enable row level security;
revoke all on public.admin_daily_stats from anon, authenticated, service_role;

create or replace function public.refresh_admin_daily_stats(p_days integer default 90)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  days integer;
  affected integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;
  days := least(greatest(coalesce(p_days, 30), 1), cfg.admin_stats_retention_days);

  with d as (
    select generate_series(current_date - days + 1, current_date, interval '1 day')::date as day
  ), agg as (
    select d.day,
      (select count(*)::integer from public.profiles p where p.created_at::date = d.day) as users,
      (select count(distinct b.renter_id)::integer from public.bookings b
        where b.created_at::date = d.day and b.status not in ('draft', 'pending_payment')) as active_renters,
      (select count(distinct b.owner_id)::integer from public.bookings b
        where b.created_at::date = d.day and b.status not in ('draft', 'pending_payment')) as active_owners,
      (select count(*)::integer from public.listings l
        where l.published_at::date = d.day and l.status in ('published', 'paused', 'suspended')) as live_listings,
      (select count(*)::integer from public.listings l where l.created_at::date = d.day
                                                       and l.status = 'pending_review') as pending_reviews,
      (select count(*)::integer from public.bookings b where b.created_at::date = d.day
                                                        and b.status in ('confirmed', 'ready', 'in_progress', 'return_due')) as active_bookings,
      (select count(*)::integer from public.bookings b where b.completed_at::date = d.day) as completed_bookings,
      (select count(*)::integer from public.bookings b where b.cancelled_at::date = d.day) as cancelled_bookings,
      (select count(*)::integer from public.auctions a where a.starts_at::date <= d.day
                                                         and (a.ends_at::date >= d.day or a.status in ('open', 'offered'))) as live_auctions,
      (select count(*)::integer from public.disputes x where x.created_at::date = d.day and x.stage <> 'resolved') as open_disputes,
      (select count(*)::integer from public.support_requests s where s.created_at::date = d.day and s.status = 'open') as open_tickets,
      coalesce((select sum(p.amount_cents) from public.booking_payments p
                 where p.status = 'paid' and p.paid_at::date = d.day), 0)::bigint as gmv_cents,
      coalesce((select sum(p.platform_share_cents) from public.booking_payments p
                 where p.status = 'paid' and p.paid_at::date = d.day), 0)::bigint as revenue_cents,
      coalesce((select sum(r.amount_cents) from public.payment_refunds r
                 where r.status = 'created' and r.created_at::date = d.day), 0)::bigint as refunds_cents,
      (select count(*)::integer from public.checkout_sessions c where c.status = 'failed'
                                                                and c.created_at::date = d.day) as payment_failures,
      coalesce((select jsonb_object_agg(coalesce(c.name, 'Other'), n)
                  from (select l.category_id, count(*)::integer as n from public.bookings b
                          join public.listings l on l.id = b.listing_id
                         where b.created_at::date = d.day group by l.category_id) x
                  left join public.categories c on c.id = x.category_id), '{}'::jsonb) as bookings_by_category,
      coalesce((select jsonb_object_agg(b.status::text, n)
                  from (select status, count(*)::integer as n from public.bookings
                         where created_at::date = d.day group by status) b), '{}'::jsonb) as booking_funnel,
      jsonb_build_object(
        'newUsers', (select count(*)::integer from public.profiles p where p.created_at::date = d.day),
        'newOwners', (select count(*)::integer from public.profiles p
                       where p.owner_enabled_at::date = d.day)) as growth
    from d
  )
  insert into public.admin_daily_stats (day, users, active_renters, active_owners, live_listings,
    pending_reviews, active_bookings, completed_bookings, cancelled_bookings, live_auctions,
    open_disputes, open_tickets, gmv_cents, revenue_cents, refunds_cents, payment_failures,
    bookings_by_category, booking_funnel, growth)
  select day, users, active_renters, active_owners, live_listings, pending_reviews, active_bookings,
         completed_bookings, cancelled_bookings, live_auctions, open_disputes, open_tickets,
         gmv_cents, revenue_cents, refunds_cents, payment_failures,
         bookings_by_category, booking_funnel, growth
    from agg
  on conflict (day) do update set
    users = excluded.users, active_renters = excluded.active_renters,
    active_owners = excluded.active_owners, live_listings = excluded.live_listings,
    pending_reviews = excluded.pending_reviews, active_bookings = excluded.active_bookings,
    completed_bookings = excluded.completed_bookings, cancelled_bookings = excluded.cancelled_bookings,
    live_auctions = excluded.live_auctions, open_disputes = excluded.open_disputes,
    open_tickets = excluded.open_tickets, gmv_cents = excluded.gmv_cents,
    revenue_cents = excluded.revenue_cents, refunds_cents = excluded.refunds_cents,
    payment_failures = excluded.payment_failures,
    bookings_by_category = excluded.bookings_by_category, booking_funnel = excluded.booking_funnel,
    growth = excluded.growth;
  get diagnostics affected = row_count;
  delete from public.admin_daily_stats where day < current_date - cfg.admin_stats_retention_days;
  return affected;
end $$;
revoke all on function public.refresh_admin_daily_stats(integer) from public, anon, authenticated;

create or replace function public.admin_daily_stats(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'dashboard_viewed', 'Dashboard');
  lim integer;
  rows jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_days);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'dashboard_viewed', 'Dashboard',
    p_new => jsonb_build_object('days', lim));
  select coalesce(jsonb_agg(jsonb_build_object(
    'day', s.day, 'users', s.users, 'activeRenters', s.active_renters, 'activeOwners', s.active_owners,
    'liveListings', s.live_listings, 'pendingReviews', s.pending_reviews,
    'activeBookings', s.active_bookings, 'completedBookings', s.completed_bookings,
    'cancelledBookings', s.cancelled_bookings, 'liveAuctions', s.live_auctions,
    'openDisputes', s.open_disputes, 'openTickets', s.open_tickets,
    'gmvCents', s.gmv_cents, 'revenueCents', s.revenue_cents, 'refundsCents', s.refunds_cents,
    'paymentFailures', s.payment_failures, 'bookingsByCategory', s.bookings_by_category,
    'bookingFunnel', s.booking_funnel, 'growth', s.growth) order by s.day), '[]'::jsonb)
    into rows
    from (select * from public.admin_daily_stats
           where day > current_date - lim order by day) s;
  return jsonb_build_object('ok', true, 'days', rows);
end $$;
revoke all on function public.admin_daily_stats(integer) from public, anon;
grant execute on function public.admin_daily_stats(integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- List modules. One function per module, same paged contract and masked contact fields.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_list_users(
  p_q text default null, p_status text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'users_listed', 'Users');
  lim integer;
  pattern text := '%' || lower(btrim(coalesce(p_q, ''))) || '%';
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'users_listed', 'Users',
    p_new => jsonb_build_object('query', p_q, 'status', p_status));
  select count(*)::integer into total
    from public.profiles p join auth.users u on u.id = p.id
    left join public.account_restrictions r on r.user_id = p.id
   where (p_q is null or lower(p.first_name || ' ' || p.last_name) like pattern
          or lower(u.email) like pattern or u.phone like pattern)
     and (p_status is null or coalesce(r.status::text, 'active') = p_status);
  select coalesce(jsonb_agg(jsonb_build_object(
    'userId', p.id, 'name', btrim(concat_ws(' ', p.first_name, p.last_name)),
    'emailMasked', public.staff_mask_email(u.email), 'phoneMasked', public.staff_mask_phone(u.phone),
    'city', p.city, 'status', coalesce(r.status::text, 'active'),
    'bookings', (select count(*) from public.bookings b where b.renter_id = p.id or b.owner_id = p.id),
    'spentCents', coalesce((select sum(pay.amount_cents) from public.booking_payments pay
                             join public.bookings b on b.id = pay.booking_id
                            where b.renter_id = p.id and pay.status in ('paid', 'refund_pending')), 0),
    'createdAt', p.created_at) order by p.created_at desc), '[]'::jsonb)
    into items
    from (select p.* from public.profiles p join auth.users u on u.id = p.id
            left join public.account_restrictions r on r.user_id = p.id
           where (p_q is null or lower(p.first_name || ' ' || p.last_name) like pattern
                  or lower(u.email) like pattern or u.phone like pattern)
             and (p_status is null or coalesce(r.status::text, 'active') = p_status)
           order by p.created_at desc limit lim offset greatest(coalesce(p_offset, 0), 0)) p
    join auth.users u on u.id = p.id
    left join public.account_restrictions r on r.user_id = p.id;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_list_users(text, text, integer, integer) from public, anon;
grant execute on function public.staff_list_users(text, text, integer, integer) to authenticated, service_role;

create or replace function public.staff_list_owners(
  p_q text default null, p_status text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'owners_listed', 'Owners');
  lim integer;
  pattern text := '%' || lower(btrim(coalesce(p_q, ''))) || '%';
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'owners_listed', 'Owners',
    p_new => jsonb_build_object('query', p_q, 'status', p_status));
  select count(distinct p.id)::integer into total
    from public.profiles p join auth.users u on u.id = p.id
    join public.listings l on l.owner_id = p.id
   where (p_q is null or lower(p.first_name || ' ' || p.last_name) like pattern
          or lower(u.email) like pattern)
     and (p_status is null or p_status =
          case when public.owner_payouts_on(p.id) then 'payouts_on' else 'held' end);
  select coalesce(jsonb_agg(jsonb_build_object(
    'userId', p.id, 'name', btrim(concat_ws(' ', p.first_name, p.last_name)),
    'emailMasked', public.staff_mask_email(u.email),
    'payoutStatus', case when public.owner_payouts_on(p.id) then 'enabled' else 'held' end,
    'heldCents', coalesce((select sum(t.amount_cents) from public.owner_transfers t
                            where t.owner_id = p.id and t.status in ('accruing', 'paused')), 0),
    'listings', (select count(*) from public.listings l where l.owner_id = p.id),
    'rentals', (select count(*) from public.bookings b where b.owner_id = p.id and b.status = 'completed'),
    'earnedCents', coalesce((select sum(t.amount_cents) from public.owner_transfers t
                              where t.owner_id = p.id and t.status = 'transferred'), 0),
    'cancellations', (select count(*) from public.bookings b where b.owner_id = p.id and b.status = 'cancelled'))
    order by p.created_at desc), '[]'::jsonb)
    into items
    from (select distinct p.* from public.profiles p join auth.users u on u.id = p.id
            join public.listings l on l.owner_id = p.id
           where (p_q is null or lower(p.first_name || ' ' || p.last_name) like pattern
                  or lower(u.email) like pattern)
             and (p_status is null or p_status =
                  case when public.owner_payouts_on(p.id) then 'payouts_on' else 'held' end)
           order by p.created_at desc limit lim offset greatest(coalesce(p_offset, 0), 0)) p
    join auth.users u on u.id = p.id;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_list_owners(text, text, integer, integer) from public, anon;
grant execute on function public.staff_list_owners(text, text, integer, integer) to authenticated, service_role;

create or replace function public.staff_list_listings(
  p_status text default null, p_q text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listings_listed', 'Listings');
  lim integer;
  pattern text := '%' || lower(btrim(coalesce(p_q, ''))) || '%';
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'listings_listed', 'Listings');
  select count(*)::integer into total from public.listings l
   where (p_status is null or l.status::text = p_status)
     and (p_q is null or lower(l.title) like pattern or l.public_code = upper(btrim(p_q)));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'publicCode', l.public_code, 'title', l.title, 'status', l.status::text,
    'ownerId', l.owner_id, 'ownerName', public.dashboard_person_name(l.owner_id),
    'itemValueCents', l.item_value_cents, 'priceCents', pr.daily_rate_cents,
    'reason', l.review_note, 'pausedReason', l.paused_reason, 'updatedAt', l.updated_at)
    order by l.updated_at desc), '[]'::jsonb)
    into items
    from (select * from public.listings l
           where (p_status is null or l.status::text = p_status)
             and (p_q is null or lower(l.title) like pattern or l.public_code = upper(btrim(p_q)))
           order by l.updated_at desc limit lim offset greatest(coalesce(p_offset, 0), 0)) l
    left join public.listing_pricing pr on pr.listing_id = l.id;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_list_listings(text, text, integer, integer) from public, anon;
grant execute on function public.staff_list_listings(text, text, integer, integer) to authenticated, service_role;

create or replace function public.staff_list_bookings(
  p_status text default null, p_q text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'bookings_listed', 'Bookings');
  lim integer;
  pattern text := '%' || lower(btrim(coalesce(p_q, ''))) || '%';
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'bookings_listed', 'Bookings');
  select count(*)::integer into total from public.bookings b
   where (p_status is null or public.dashboard_booking_status(b) = p_status)
     and (p_q is null or b.public_code = upper(btrim(p_q))
          or lower((select l.title from public.listings l where l.id = b.listing_id)) like pattern);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id, 'publicCode', b.public_code,
    'renterName', public.dashboard_person_name(b.renter_id),
    'ownerName', public.dashboard_person_name(b.owner_id),
    'listingTitle', (select l.title from public.listings l where l.id = b.listing_id),
    'status', public.dashboard_booking_status(b), 'startDate', b.start_date,
    'totalCents', b.total_cents, 'holdCents', b.hold_cents,
    'paymentStatus', coalesce((select p.status from public.booking_payments p where p.booking_id = b.id), 'unpaid'),
    'agreementVersion', b.terms_version, 'createdAt', b.created_at)
    order by b.created_at desc), '[]'::jsonb)
    into items
    from (select * from public.bookings b
           where (p_status is null or public.dashboard_booking_status(b) = p_status)
             and (p_q is null or b.public_code = upper(btrim(p_q))
                  or lower((select l.title from public.listings l where l.id = b.listing_id)) like pattern)
           order by b.created_at desc limit lim offset greatest(coalesce(p_offset, 0), 0)) b;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_list_bookings(text, text, integer, integer) from public, anon;
grant execute on function public.staff_list_bookings(text, text, integer, integer) to authenticated, service_role;

create or replace function public.staff_list_auctions(
  p_status text default null, p_q text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'auctions_listed', 'Auctions');
  lim integer;
  pattern text := '%' || lower(btrim(coalesce(p_q, ''))) || '%';
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'auctions_listed', 'Auctions');
  select count(*)::integer into total from public.auctions a
   where (p_status is null or a.status::text = p_status)
     and (p_q is null or a.public_code = upper(btrim(p_q))
          or lower((select l.title from public.listings l where l.id = a.listing_id)) like pattern);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'publicCode', a.public_code, 'status', a.status::text,
    'listingTitle', (select l.title from public.listings l where l.id = a.listing_id),
    'ownerName', public.dashboard_person_name(a.owner_id),
    'rules', public.auction_rules(a.id), 'bidCount', (select count(*) from public.bids b where b.auction_id = a.id),
    'startsAt', a.starts_at, 'endsAt', a.ends_at,
    'paused', exists (select 1 from public.auction_staff_holds h
                       where h.auction_id = a.id and h.released_at is null))
    order by a.starts_at desc), '[]'::jsonb)
    into items
    from (select * from public.auctions a
           where (p_status is null or a.status::text = p_status)
             and (p_q is null or a.public_code = upper(btrim(p_q))
                  or lower((select l.title from public.listings l where l.id = a.listing_id)) like pattern)
           order by a.starts_at desc limit lim offset greatest(coalesce(p_offset, 0), 0)) a;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_list_auctions(text, text, integer, integer) from public, anon;
grant execute on function public.staff_list_auctions(text, text, integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Listing review actions. Approve/reject reuse the privileged functions with their triggers
-- and review events; the wrapper supplies staff audit and clean refusals.
-- ---------------------------------------------------------------------------------------------
alter table public.listing_review_events drop constraint if exists listing_review_events_action_check;
alter table public.listing_review_events add constraint listing_review_events_action_check
  check (action in ('approved', 'rejected', 'paused_cancel_review', 'released_cancel_review',
                    'flagged', 'removed'));
alter table public.auction_events drop constraint if exists auction_events_kind_check;
alter table public.auction_events add constraint auction_events_kind_check
  check (kind in ('created', 'bid_placed', 'extended', 'closed', 'offer_created', 'offer_lapsed',
                  'payment_started', 'offer_paid', 'sold', 'unsold', 'cancelled'));

create or replace function public.staff_approve_listing(p_listing uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listing_approved', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
  old_claims text;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing;
  if l.id is null or l.status <> 'pending_review' then
    perform public.write_admin_audit(actor, 'listing_approved', 'Listings', 'listing', p_listing::text,
      p_reason => 'not_pending_review', p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_pending_review');
  end if;
  old_claims := public.staff_enter_privileged();
  begin
    result := public.approve_listing(p_listing);
  exception when others then
    perform public.staff_exit_claim(old_claims);
    raise;
  end;
  perform public.staff_exit_claim(old_claims);
  perform public.write_admin_audit(actor, 'listing_approved', 'Listings', 'listing', p_listing::text,
    jsonb_build_object('status', 'pending_review'),
    jsonb_build_object('status', result ->> 'status'), p_reason);
  return jsonb_build_object('ok', true, 'status', result ->> 'status');
end $$;
revoke all on function public.staff_approve_listing(uuid, text) from public, anon;
grant execute on function public.staff_approve_listing(uuid, text) to authenticated, service_role;

create or replace function public.staff_reject_listing(p_listing uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listing_rejected', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
  old_claims text;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing;
  if l.id is null or l.status <> 'pending_review'
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'listing_rejected', 'Listings', 'listing', p_listing::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_rejection');
  end if;
  old_claims := public.staff_enter_privileged();
  begin
    result := public.reject_listing(p_listing, btrim(p_reason));
  exception when others then
    perform public.staff_exit_claim(old_claims);
    raise;
  end;
  perform public.staff_exit_claim(old_claims);
  perform public.write_admin_audit(actor, 'listing_rejected', 'Listings', 'listing', p_listing::text,
    jsonb_build_object('status', 'pending_review'), jsonb_build_object('status', 'draft'), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'draft', 'reviewNote', btrim(p_reason));
end $$;
revoke all on function public.staff_reject_listing(uuid, text) from public, anon;
grant execute on function public.staff_reject_listing(uuid, text) to authenticated, service_role;

create or replace function public.staff_remove_listing(p_listing uuid, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'listing_removed', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
  l public.listings;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into l from public.listings where id = p_listing for update;
  if l.id is null or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'listing_removed', 'Listings', 'listing', p_listing::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  update public.listings
     set status = 'archived', suspended_from = null, paused_reason = null, review_note = btrim(p_reason)
   where id = p_listing;
  insert into public.listing_review_events (listing_id, action, reason, actor)
  values (p_listing, 'removed', btrim(p_reason), actor::text);
  perform public.write_admin_audit(actor, 'listing_removed', 'Listings', 'listing', p_listing::text,
    jsonb_build_object('status', l.status), jsonb_build_object('status', 'archived'), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'archived');
end $$;
revoke all on function public.staff_remove_listing(uuid, text, text) from public, anon;
grant execute on function public.staff_remove_listing(uuid, text, text) to authenticated, service_role;

create or replace function public.staff_flag_listing(p_listing uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'listing_flagged', 'Listings');
  actor uuid := (authz ->> 'staff')::uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.listings where id = p_listing)
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'listing_flagged', 'Listings', 'listing', p_listing::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  insert into public.listing_review_events (listing_id, action, reason, actor)
  values (p_listing, 'flagged', btrim(p_reason), actor::text);
  perform public.write_admin_audit(actor, 'listing_flagged', 'Listings', 'listing', p_listing::text,
    null, jsonb_build_object('flagged', true), btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.staff_flag_listing(uuid, text) from public, anon;
grant execute on function public.staff_flag_listing(uuid, text) to authenticated, service_role;

-- Owners: release the cancel-review pause created by the cancellation policy.
create or replace function public.staff_release_cancel_review(p_owner uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'cancel_review_released', 'Owners');
  actor uuid := (authz ->> 'staff')::uuid;
  old_claims text;
  n integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.profiles where id = p_owner)
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'cancel_review_released', 'Owners', 'owner', p_owner::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  old_claims := public.staff_enter_privileged();
  begin
    n := public.release_cancel_review(p_owner);
  exception when others then
    perform public.staff_exit_claim(old_claims);
    raise;
  end;
  perform public.staff_exit_claim(old_claims);
  perform public.write_admin_audit(actor, 'cancel_review_released', 'Owners', 'owner', p_owner::text,
    null, jsonb_build_object('listings', n), btrim(p_reason));
  return jsonb_build_object('ok', true, 'listings', n);
end $$;
revoke all on function public.staff_release_cancel_review(uuid, text) from public, anon;
grant execute on function public.staff_release_cancel_review(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Bookings: cancel per policy, settle an unresolved handoff, move a pickup/return window.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_cancel_booking(
  p_booking uuid, p_by text, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'booking_cancelled', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  party uuid;
  tier text;
  old_claims text;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or p_by not in ('renter', 'owner')
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'booking_cancelled', 'Bookings', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  party := case when p_by = 'renter' then b.renter_id else b.owner_id end;
  if b.status in ('draft', 'pending_payment') then
    update public.bookings set status = 'cancelled' where id = b.id;
    result := jsonb_build_object('status', 'cancelled', 'tier', 'unpaid', 'refundCents', 0);
  elsif b.status in ('confirmed', 'ready')
        and exists (select 1 from public.booking_payments p where p.booking_id = b.id and p.status = 'paid')
        and not exists (select 1 from public.booking_legs l where l.booking_id = b.id
                                                             and l.leg = 'pickup' and l.status = 'completed') then
    tier := public.booking_cancel_terms(b, p_by) ->> 'tier';
    old_claims := public.staff_enter_party(party);
    begin
      result := public.booking_cancel_paid(b.id, btrim(p_reason), tier);
    exception when others then
      perform public.staff_exit_claim(old_claims);
      raise;
    end;
    perform public.staff_exit_claim(old_claims);
  else
    perform public.write_admin_audit(actor, 'booking_cancelled', 'Bookings', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_cancellable');
  end if;
  perform public.write_admin_audit(actor, 'booking_cancelled', 'Bookings', 'booking', p_booking::text,
    jsonb_build_object('status', b.status), jsonb_build_object('status', 'cancelled', 'by', p_by), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'cancelled', 'tier', result ->> 'tier',
                            'refundCents', coalesce((result ->> 'refundCents')::integer, 0));
end $$;
revoke all on function public.staff_cancel_booking(uuid, text, text, text) from public, anon;
grant execute on function public.staff_cancel_booking(uuid, text, text, text) to authenticated, service_role;

create or replace function public.staff_settle_handoff(
  p_booking uuid, p_party text, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'handoff_settled', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.status <> 'unresolved' or p_party not in ('renter', 'owner')
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'handoff_settled', 'Bookings', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  result := public.booking_mark_no_show(b, p_party, actor);
  perform public.write_admin_audit(actor, 'handoff_settled', 'Bookings', 'booking', p_booking::text,
    jsonb_build_object('status', 'unresolved'), result, btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'no_show', 'party', p_party,
                            'refundCents', coalesce((result ->> 'refundCents')::integer, 0));
end $$;
revoke all on function public.staff_settle_handoff(uuid, text, text, text) from public, anon;
grant execute on function public.staff_settle_handoff(uuid, text, text, text) to authenticated, service_role;

create or replace function public.staff_move_pickup(
  p_booking uuid, p_leg text, p_start timestamptz, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'pickup_moved', 'Bookings');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  lg public.booking_legs;
  before_start timestamptz;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if p_leg not in ('pickup', 'return') then
    perform public.write_admin_audit(actor, 'pickup_moved', 'Bookings', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select * into b from public.bookings where id = p_booking;
  select * into lg from public.booking_legs where booking_id = p_booking and leg = p_leg::public.handoff_leg;
  if b.id is null or lg.id is null or p_start is null
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'pickup_moved', 'Bookings', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  before_start := lg.window_start;
  perform public.booking_set_window(b, lg.leg, p_start, p_start::date);
  perform public.write_admin_audit(actor, 'pickup_moved', 'Bookings', 'booking', p_booking::text,
    jsonb_build_object('leg', p_leg, 'windowStart', before_start),
    jsonb_build_object('leg', p_leg, 'windowStart', p_start), btrim(p_reason));
  return jsonb_build_object('ok', true, 'leg', p_leg, 'windowStart', p_start);
end $$;
revoke all on function public.staff_move_pickup(uuid, text, timestamptz, text, text) from public, anon;
grant execute on function public.staff_move_pickup(uuid, text, timestamptz, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Auctions: staff pause is a separate hold checked by a trigger on new bids. Rules are never
-- edited; cancel and offer-to-next reuse status transitions and the existing auction functions.
-- ---------------------------------------------------------------------------------------------
create table if not exists public.auction_staff_holds (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions (id) on delete cascade,
  created_by uuid not null references auth.users (id) on delete restrict,
  reason text not null,
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by uuid references auth.users (id) on delete set null
);
create unique index if not exists auction_staff_holds_one_active
  on public.auction_staff_holds (auction_id) where released_at is null;
alter table public.auction_staff_holds enable row level security;
revoke all on public.auction_staff_holds from anon, authenticated, service_role;

create or replace function public.auction_staff_pause_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.auction_staff_holds
              where auction_id = new.auction_id and released_at is null) then
    raise exception 'auction paused by staff' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists auction_staff_pause_guard on public.bids;
create trigger auction_staff_pause_guard before insert on public.bids
  for each row execute function public.auction_staff_pause_guard();

create or replace function public.staff_auction_action(
  p_auction uuid, p_action text, p_reason text, p_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'auction_action', 'Auctions');
  actor uuid := (authz ->> 'staff')::uuid;
  a public.auctions;
  hold_id uuid;
  outcome text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into a from public.auctions where id = p_auction for update;
  if a.id is null or p_action not in ('pause', 'resume', 'cancel', 'offer_next')
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_action = 'pause' then
    if a.status not in ('open', 'offered') then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_live');
    end if;
    insert into public.auction_staff_holds (auction_id, created_by, reason)
    values (p_auction, actor, btrim(p_reason)) returning id into hold_id;
    outcome := 'paused';
  elsif p_action = 'resume' then
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    if not found then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_paused');
    end if;
    outcome := 'resumed';
  elsif p_action = 'cancel' then
    if a.status not in ('open', 'offered') then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_live');
    end if;
    update public.auctions
       set status = 'cancelled', closed_at = coalesce(closed_at, now())
     where id = p_auction;
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    perform public.log_auction_event(p_auction, 'cancelled', actor, jsonb_build_object('reason', btrim(p_reason)));
    outcome := 'cancelled';
  else
    if a.status <> 'open' then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_open');
    end if;
    outcome := public.auction_offer_next(a, 1);
  end if;
  perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
    jsonb_build_object('status', a.status), jsonb_build_object('outcome', outcome), btrim(p_reason));
  return jsonb_build_object('ok', true, 'outcome', outcome);
end $$;
revoke all on function public.staff_auction_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_auction_action(uuid, text, text, text) to authenticated, service_role;
