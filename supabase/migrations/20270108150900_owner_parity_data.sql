-- Phase 14v B1: read-only data for the redesigned owner screens.
-- Every function is caller-scoped (auth.uid()), read-only, and reuses existing money definitions:
--   * booking earnings use the same expressions as owner_earnings_bookings() rows;
--   * paid-out totals use owner_paid_out_cents()'s definition (transferred less reversals).

-- One booking's owner earnings, in the same shape and with the same formulas as an
-- owner_earnings_bookings() row, plus the booking's own price lines for display.
create function public.owner_booking_earnings(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  result jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select jsonb_build_object(
           'bookingId', b.id,
           'rentalCents', b.rental_cents - b.discount_cents,
           'deliveryCents', b.delivery_cents,
           'installationCents', b.installation_cents,
           'grossCents', p.owner_share_cents,
           'refundsCents', coalesce((select sum(r.owner_cents) from public.payment_refunds r where r.booking_id = b.id), 0),
           'extensionCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = b.id and o.kind = 'extension'), 0),
           'lateFeeCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = b.id and (o.kind = 'late_fee' or o.source_part = 'balance_late_fee')), 0),
           'damageCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = b.id and (o.kind = 'damage' or o.source_part = 'balance_damage')), 0),
           'waiverCents', coalesce((select sum(o.gross_cents) from public.owner_transfers o where o.booking_id = b.id and o.kind = 'waiver'), 0),
           'stripeFeesCents', coalesce((select sum(o.stripe_fee_cents) from public.owner_transfers o where o.booking_id = b.id), 0),
           'deductionsCents', coalesce((select sum(o.deducted_cents) from public.owner_transfers o where o.booking_id = b.id), 0),
           'reversedCents', coalesce((select sum(o.reversed_cents) from public.owner_transfers o where o.booking_id = b.id), 0),
           'netCents', case when rs.id is null
                            then public.booking_owner_net_cents(b)
                            else coalesce((select sum(o.amount_cents - o.reversed_cents) from public.owner_transfers o
                                            where o.booking_id = b.id and o.status <> 'cancelled'), 0) end,
           'status', coalesce(rs.status, 'pending'),
           'eligibleAt', rs.eligible_at,
           'transferredAt', rs.transferred_at)
    into result
    from public.bookings b
    join public.booking_payments p on p.booking_id = b.id
    left join public.owner_transfers rs on rs.booking_id = b.id and rs.kind = 'rental_share'
   where b.id = p_booking and b.owner_id = me and p.payment_intent_id is not null
     and public.booking_visible_to_owner(b.quote, b.renter_id);
  return result;
end;
$$;
revoke all on function public.owner_booking_earnings(uuid) from public, anon, authenticated;
grant execute on function public.owner_booking_earnings(uuid) to authenticated;

-- Per-listing numbers for the owner's listing cards.
create function public.owner_listing_metrics()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'listingId', l.id,
             'dailyRateCents', pr.daily_rate_cents,
             'upcomingCount', (select count(*) from public.bookings b
                                where b.listing_id = l.id
                                  and b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review')
                                  and public.booking_visible_to_owner(b.quote, b.renter_id)),
             'paidOutCents', coalesce((select sum(o.amount_cents - o.reversed_cents)
                                         from public.owner_transfers o join public.bookings b on b.id = o.booking_id
                                        where b.listing_id = l.id and o.owner_id = me and o.status = 'transferred'), 0))
             order by l.created_at desc, l.id)
      from public.listings l
      left join public.listing_pricing pr on pr.listing_id = l.id
     where l.owner_id = me and l.status <> 'archived'), '[]'::jsonb);
end;
$$;
revoke all on function public.owner_listing_metrics() from public, anon, authenticated;
grant execute on function public.owner_listing_metrics() to authenticated;

-- One listing's calendar for the owner: bookings, owner-blocked ranges and pending extension requests
-- that overlap [p_from, p_to], plus its booking list.
create function public.owner_listing_calendar(p_listing uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    perform public.raise_code('invalid_range');
  end if;
  if not exists (select 1 from public.listings l where l.id = p_listing and l.owner_id = me) then
    return null;
  end if;
  return jsonb_build_object(
    'bookings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'bookingId', b.id, 'startDate', b.start_date, 'endDate', b.end_date,
               'status', public.dashboard_booking_status(b), 'renterFirstName', pr.first_name,
               'quantity', b.quantity)
               order by b.start_date, b.id)
        from public.bookings b left join public.profiles pr on pr.id = b.renter_id
       where b.listing_id = p_listing
         and b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review', 'completed')
         and public.booking_visible_to_owner(b.quote, b.renter_id)
         and b.start_date <= p_to and b.end_date >= p_from), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
               'bookingId', e.booking_id, 'startDate', e.original_end_date + 1, 'endDate', e.new_end_date)
               order by e.original_end_date, e.id)
        from public.booking_extensions e join public.bookings b on b.id = e.booking_id
       where b.listing_id = p_listing and e.status = 'pending' and e.expires_at > now()
         and e.original_end_date + 1 <= p_to and e.new_end_date >= p_from), '[]'::jsonb),
    'blocked', coalesce((
      select jsonb_agg(jsonb_build_object('startsOn', a.starts_on, 'endsOn', a.ends_on) order by a.starts_on)
        from public.listing_availability a
       where a.listing_id = p_listing and a.kind = 'blocked'
         and a.starts_on <= p_to and a.ends_on >= p_from), '[]'::jsonb));
end;
$$;
revoke all on function public.owner_listing_calendar(uuid, date, date) from public, anon, authenticated;
grant execute on function public.owner_listing_calendar(uuid, date, date) to authenticated;

-- Paid-out history: the last p_months calendar months (profile time zone) and lifetime totals per item,
-- both with owner_paid_out_cents()'s definition (transferred amounts less reversals).
create function public.owner_earnings_history(p_months integer default 6)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  tz text;
  n integer := least(greatest(coalesce(p_months, 6), 1), 24);
  first_month date;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select coalesce(p.time_zone, 'UTC') into tz from public.profiles p where p.id = me;
  if tz is null then raise exception 'profile not found' using errcode = '42501'; end if;
  first_month := (date_trunc('month', (now() at time zone tz)) - make_interval(months => n - 1))::date;
  return jsonb_build_object(
    'timeZone', tz,
    'months', (
      select jsonb_agg(jsonb_build_object(
               'month', to_char(m.month_start, 'YYYY-MM'),
               'paidOutCents', public.owner_paid_out_cents(m.month_start::timestamp at time zone tz,
                                  (m.month_start + interval '1 month')::timestamp at time zone tz))
               order by m.month_start)
        from (select (first_month + make_interval(months => i))::date as month_start
                from generate_series(0, n - 1) i) m),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('listingId', x.listing_id, 'title', x.title,
                                          'paidOutCents', x.cents, 'bookings', x.bookings)
                       order by x.cents desc, x.title)
        from (select b.listing_id, l.title, sum(o.amount_cents - o.reversed_cents)::bigint as cents,
                     count(distinct b.id)::integer as bookings
                from public.owner_transfers o
                join public.bookings b on b.id = o.booking_id
                join public.listings l on l.id = b.listing_id
               where o.owner_id = me and o.status = 'transferred'
               group by b.listing_id, l.title) x), '[]'::jsonb));
end;
$$;
revoke all on function public.owner_earnings_history(integer) from public, anon, authenticated;
grant execute on function public.owner_earnings_history(integer) to authenticated;
