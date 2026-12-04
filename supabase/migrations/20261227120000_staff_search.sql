-- =============================================================================================
-- Phase 13d: one global search for the staff portals.
-- Contact fields match but are masked in results; Reveal is a later, audited action.
-- Reference-number columns arrive in 13c, so code matching is added when the column exists.
-- =============================================================================================

create or replace function public.staff_mask_email(p_value text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_value is null or btrim(p_value) = '' then null
    when strpos(p_value, '@') = 0 then left(p_value, 1) || '***'
    else left(split_part(p_value, '@', 1), 1) || '***@' || split_part(p_value, '@', 2)
  end;
$$;

create or replace function public.staff_mask_phone(p_value text)
returns text language sql immutable set search_path = '' as $$
  with d as (select regexp_replace(coalesce(p_value, ''), '\D', '', 'g') as digits)
  select case
    when char_length(digits) >= 4 then '•••-•••-' || right(digits, 4)
    when digits <> '' then '••••'
    else null
  end from d;
$$;

create or replace function public.staff_mask_id(p_value text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_value is null or btrim(p_value) = '' then null
    when char_length(p_value) <= 10 then left(p_value, 2) || '…'
    else left(p_value, 6) || '…' || right(p_value, 2)
  end;
$$;

create or replace function public.staff_search(q text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_term text := lower(btrim(coalesce(q, '')));
  v_pattern text := '%' || lower(btrim(coalesce(q, ''))) || '%';
  v_digits text := regexp_replace(lower(btrim(coalesce(q, ''))), '\D', '', 'g');
  v_results jsonb := '[]'::jsonb;
  v_chunk jsonb;
begin
  -- Same first check as every staff RPC; refusals return JSON and commit their audit row.
  declare
    authz jsonb := public.staff_assert(false, 'staff_search', 'Search');
  begin
    if coalesce(authz ->> 'ok', '') <> 'true' then
      return authz;
    end if;
  end;

  if char_length(v_term) < 2 then
    return jsonb_build_object('ok', true, 'results', '[]'::jsonb);
  end if;

  -- People: name, email, any 4+ phone digits, or a UUID fragment.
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

  -- Bookings by id, listing title, renter/owner name.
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

  -- Listings by id or title.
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

  -- Stripe payment and charge ids stay masked in the result.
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

  -- 13c adds public_code to these tables. Search them as soon as each column exists.
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'bookings' and column_name = 'public_code') then
    execute format($sql$
      select coalesce(jsonb_agg(jsonb_build_object(
        'kind', 'booking', 'id', b.id, 'title', coalesce(l.title, 'Booking'),
        'subtitle', b.public_code, 'reference', b.public_code,
        'route', '/admin/bookings/' || b.id, 'masked', false)), '[]'::jsonb)
      from (
        select id::text as id, listing_id, public_code
        from public.bookings where lower(public_code) like $1
        order by created_at desc limit 10
      ) b left join public.listings l on l.id = b.listing_id
    $sql$) into v_chunk using v_pattern;
    v_results := v_results || v_chunk;
  end if;

  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'support_requests' and column_name = 'public_code') then
    execute format($sql$
      select coalesce(jsonb_agg(jsonb_build_object(
        'kind', 'ticket', 'id', s.id, 'title', s.topic,
        'subtitle', s.public_code, 'reference', s.public_code,
        'route', '/admin/support/' || s.id, 'masked', false)), '[]'::jsonb)
      from (
        select id::text as id, topic, public_code
        from public.support_requests where lower(public_code) like $1
        order by created_at desc limit 10
      ) s
    $sql$) into v_chunk using v_pattern;
    v_results := v_results || v_chunk;
  end if;

  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'payment_disputes' and column_name = 'public_code') then
    execute format($sql$
      select coalesce(jsonb_agg(jsonb_build_object(
        'kind', 'dispute', 'id', d.id, 'title', 'Dispute',
        'subtitle', d.public_code, 'reference', d.public_code,
        'route', '/admin/disputes/' || d.id, 'masked', false)), '[]'::jsonb)
      from (
        select id, public_code from public.payment_disputes
        where lower(public_code) like $1 order by created_at desc limit 10
      ) d
    $sql$) into v_chunk using v_pattern;
    v_results := v_results || v_chunk;
  end if;

  return jsonb_build_object('ok', true, 'results', v_results);
end $$;

create index if not exists staff_search_listings_idx on public.listings (created_at desc);
create index if not exists staff_search_bookings_idx on public.bookings (created_at desc);
create index if not exists staff_search_support_idx on public.support_requests (created_at desc);
create index if not exists staff_search_disputes_idx on public.payment_disputes (created_at desc);

revoke all on function public.staff_mask_email(text) from public, anon, authenticated;
revoke all on function public.staff_mask_phone(text) from public, anon, authenticated;
revoke all on function public.staff_mask_id(text) from public, anon, authenticated;
revoke all on function public.staff_search(text) from public, anon;
grant execute on function public.staff_search(text) to authenticated, service_role;
