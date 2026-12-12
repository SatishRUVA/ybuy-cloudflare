-- Extension prices are captured under the same lock as the stock and return-window hold.
alter table public.booking_extensions
  add column rental_cents integer check (rental_cents >= 0),
  add column service_fee_cents integer check (service_fee_cents >= 0),
  add column total_cents integer check (total_cents >= 0),
  add column charge_class text check (charge_class in ('zero', 'waived', 'charge')),
  add column idempotency_key text unique,
  add column approval_required boolean,
  add column approved_at timestamptz,
  add constraint booking_extensions_money_complete check (
    (rental_cents is null and service_fee_cents is null and total_cents is null
      and charge_class is null and idempotency_key is null and approval_required is null)
    or (rental_cents is not null and service_fee_cents is not null and total_cents is not null
      and total_cents = rental_cents + service_fee_cents and charge_class is not null
      and idempotency_key is not null and approval_required is not null)
  );

alter table public.money_ledger drop constraint money_ledger_kind_check;
alter table public.money_ledger add constraint money_ledger_kind_check check (kind in (
  'charge', 'refund', 'stripe_fee', 'hold_capture', 'fee_charge', 'balance_payment', 'transfer',
  'transfer_reversal', 'owner_deduction', 'waiver_payout', 'dispute_withdrawn', 'dispute_reinstated',
  'extension_rental', 'extension_service_fee', 'extension_waiver'
));

-- A zero/waived extension still earns its rental share; the platform funds the waiver.
create or replace function public.booking_owner_net_cents(b public.bookings)
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, p.owner_share_cents - coalesce((select sum(r.owner_cents) from public.payment_refunds r
                                                     where r.booking_id = b.id), 0)
    + coalesce((select sum(e.rental_cents) from public.booking_extensions e
                 where e.booking_id = b.id and e.status = 'confirmed'), 0))::integer
    from public.booking_payments p where p.booking_id = b.id;
$$;

do $$
declare src text; fixed text;
begin
  src := pg_get_functiondef('public.payout_schedule_booking(public.bookings)'::regprocedure);
  fixed := replace(src, '''rental_share'', pay.charge_id, gross, gross',
    '''rental_share'', case when exists (select 1 from public.booking_extensions e where e.booking_id = b.id and e.status = ''confirmed'' and e.charge_class = ''waived'') then null else pay.charge_id end, gross, gross');
  if fixed = src then raise exception 'payout_schedule_booking: extension patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.booking_money_check(uuid)'::regprocedure);
  fixed := replace(src, 'retained := retained + collected - extra + disputed;',
    'retained := retained + collected - extra + disputed;'
    || E'\n    if share.status is distinct from ''cancelled'' and pay.status = ''paid'' then'
    || E'\n      if share.id is null then pending := pending + coalesce((select sum(e.rental_cents) from public.booking_extensions e where e.booking_id = target and e.status = ''confirmed''), 0); end if;'
    || E'\n      retained := retained - coalesce((select sum(e.rental_cents) from public.booking_extensions e where e.booking_id = target and e.status = ''confirmed''), 0);'
    || E'\n    end if;');
  if fixed = src then raise exception 'booking_money_check: extension patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.confirm_booking_extension(uuid)'::regprocedure);
  fixed := replace(src, 'select * into return_leg from public.booking_legs',
    'if e.charge_class is null or e.charge_class = ''charge'' then perform public.raise_code(''extension_payment_required''); end if;'
    || E'\n  if e.approval_required and e.approved_at is null then perform public.raise_code(''extension_approval_required''); end if;\n  '
    || 'select * into return_leg from public.booking_legs');
  fixed := replace(fixed, 'update public.booking_extensions set status = ''confirmed'', resolved_at = now() where id = e.id;',
    'update public.booking_extensions set status = ''confirmed'', resolved_at = now() where id = e.id;'
    || E'\n  if e.charge_class = ''waived'' then'
    || E'\n    perform public.ledger_write(b.id, b.renter_id, ''extension_rental'', ''renter'', e.rental_cents, ''extension_rental:'' || e.id, ''system'');'
    || E'\n    perform public.ledger_write(b.id, b.renter_id, ''extension_service_fee'', ''renter'', e.service_fee_cents, ''extension_service_fee:'' || e.id, ''system'');'
    || E'\n    perform public.ledger_write(b.id, null, ''extension_waiver'', ''platform'', -e.total_cents, ''extension_waiver:'' || e.id, ''system'');'
    || E'\n  end if;');
  if fixed = src or position('extension_payment_required' in fixed) = 0
     or position('extension_waiver' in fixed) = 0 then
    raise exception 'confirm_booking_extension: payment guard not applied';
  end if;
  execute fixed;
end $$;

-- Price from the booking snapshot, never the listing's current price or discounts.
create function public.extension_quote_locked(b public.bookings, p_new_end date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  first_end date;
  previous integer;
  rental integer;
  fee integer;
  amounts jsonb;
  mode public.booking_mode;
  cfg public.platform_config;
begin
  select coalesce(min(e.original_end_date), b.end_date), coalesce(sum(e.rental_cents), 0)::integer
    into first_end, previous from public.booking_extensions e
   where e.booking_id = b.id and e.status = 'confirmed';
  select * into strict cfg from public.platform_config;
  select l.booking_mode into strict mode from public.listings l where l.id = b.listing_id;
  rental := public.extension_rental_cents(b, first_end, p_new_end, previous);
  fee := case when rental = 0 then 0
              else greatest(public.apply_bps(rental, cfg.service_fee_bps), cfg.service_fee_min_cents) end;
  amounts := public.extension_charge_amounts(rental, fee);
  return amounts || jsonb_build_object(
    'extraDays', p_new_end - b.end_date,
    'totalCents', rental + fee,
    'chargeClass', case when rental + fee = 0 then 'zero'
                        when (amounts ->> 'waivedCents')::integer > 0 then 'waived' else 'charge' end,
    'approvalRequired', mode = 'request');
end $$;

create function public.quote_booking_extension(p_booking uuid, p_new_end date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  leg public.booking_legs;
  tz text;
  windows jsonb;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  select * into leg from public.booking_legs x where x.booking_id = b.id and x.leg = 'return';
  if leg.id is null or leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  tz := public.listing_tz(b.listing_id);
  if leg.mode = 'self' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'start', g.slot_start, 'end', g.slot_end, 'deliverySlotId', null,
      'full', public.pickup_slot_used(b.listing_id, g.slot_start) >= g.capacity,
      'sameTime', (g.slot_start at time zone tz)::time = (leg.window_start at time zone tz)::time
    ) order by g.slot_start), '[]'::jsonb) into windows
      from public.listing_pickup_grid(b.listing_id, p_new_end) g where g.slot_start > now();
  else
    select coalesce(jsonb_agg(jsonb_build_object(
      'start', (s.slot_date + s.window_start) at time zone tz,
      'end', (s.slot_date + s.window_end) at time zone tz,
      'deliverySlotId', s.id, 'full', public.delivery_slot_used(s.id) >= s.capacity,
      'sameTime', s.window_start = (leg.window_start at time zone tz)::time
    ) order by s.window_start), '[]'::jsonb) into windows
      from public.delivery_slots s where s.listing_id = b.listing_id and s.slot_date = p_new_end
        and (s.slot_date + s.window_start) at time zone tz > now();
  end if;
  return public.extension_quote_locked(b, p_new_end)
    || jsonb_build_object('windows', windows, 'timezone', tz, 'newEndDate', p_new_end);
end $$;

-- Supersedes the unpriced 14f-2a reservation RPC for clients.
revoke execute on function public.request_booking_extension(uuid, date, timestamptz, uuid)
  from authenticated;

create function public.submit_booking_extension(
  p_booking uuid, p_new_end date, p_pickup_slot timestamptz, p_delivery_slot uuid, p_expected_total integer
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  e public.booking_extensions;
  quote jsonb;
  reservation jsonb;
  expiry timestamptz;
  cfg public.platform_config;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  quote := public.extension_quote_locked(b, p_new_end);
  if p_expected_total is null or p_expected_total <> (quote ->> 'totalCents')::integer then
    perform public.raise_code('price_changed');
  end if;
  if quote ->> 'chargeClass' = 'charge' then perform public.raise_code('extension_payment_unavailable'); end if;
  reservation := public.request_booking_extension(p_booking, p_new_end, p_pickup_slot, p_delivery_slot);
  select * into e from public.booking_extensions where id = (reservation ->> 'id')::uuid for update;
  if e.charge_class is not null then
    if e.total_cents <> p_expected_total then perform public.raise_code('price_changed'); end if;
    return jsonb_build_object('id', e.id, 'status', e.status, 'expiresAt', e.expires_at);
  end if;
  select * into strict cfg from public.platform_config;
  expiry := case when (quote ->> 'approvalRequired')::boolean
    then least(now() + make_interval(hours => cfg.booking_request_hours), e.window_start,
               b.end_date::timestamp at time zone public.listing_tz(b.listing_id))
    else e.expires_at end;
  update public.booking_extensions set rental_cents = (quote ->> 'rentalCents')::integer,
    service_fee_cents = (quote ->> 'serviceFeeCents')::integer,
    total_cents = (quote ->> 'totalCents')::integer, charge_class = quote ->> 'chargeClass',
    idempotency_key = 'extension:' || e.id, approval_required = (quote ->> 'approvalRequired')::boolean,
    expires_at = expiry where id = e.id returning * into e;
  if e.approval_required then
    insert into public.notifications (user_id, type, booking_id, payload)
    values (b.owner_id, 'booking_update', b.id,
      jsonb_build_object('event', 'extension_requested', 'extensionId', e.id, 'endDate', e.new_end_date,
        'title', 'Extension requested', 'body', 'Open the booking to approve or decline.',
        'role', 'owner', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
    return jsonb_build_object('id', e.id, 'status', 'pending', 'expiresAt', e.expires_at);
  end if;
  return public.confirm_booking_extension(e.id);
end $$;

create function public.respond_booking_extension(p_booking uuid, p_extension uuid, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.booking_extensions;
  b public.bookings;
  result jsonb;
begin
  select * into e from public.booking_extensions where id = p_extension;
  select * into b from public.bookings where id = e.booking_id;
  if b.id is null or b.id <> p_booking or b.owner_id is distinct from (select auth.uid()) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status <> 'pending' or e.expires_at <= now() or not coalesce(e.approval_required, false) then
    perform public.raise_code('extension_closed');
  end if;
  if p_approve is null then perform public.raise_code('invalid_request'); end if;
  if not p_approve then
    result := public.release_booking_extension(e.id);
  else
    update public.booking_extensions set approved_at = now() where id = e.id;
    result := public.confirm_booking_extension(e.id);
  end if;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (b.renter_id, 'booking_update', b.id,
    jsonb_build_object('event', case when p_approve then 'extension_approved' else 'extension_declined' end,
      'extensionId', e.id, 'endDate', e.new_end_date,
      'title', case when p_approve then 'Extension approved' else 'Extension declined' end,
      'body', case when p_approve then 'Your return date has changed.' else 'Your original return date stays the same.' end,
      'role', 'renter', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
  return result;
end $$;

create function public.pending_booking_extension(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bookings; e public.booking_extensions;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null or (select auth.uid()) is null
     or (select auth.uid()) not in (b.renter_id, b.owner_id) then
    perform public.raise_code('booking_not_found');
  end if;
  select * into e from public.booking_extensions where booking_id = b.id
    and status = 'pending' and expires_at > now() and charge_class is not null;
  if e.id is null then return null; end if;
  return jsonb_build_object('id', e.id, 'newEndDate', e.new_end_date, 'expiresAt', e.expires_at,
    'totalCents', e.total_cents, 'chargeClass', e.charge_class, 'approvalRequired', e.approval_required);
end $$;

revoke all on function public.extension_quote_locked(public.bookings, date),
  public.quote_booking_extension(uuid, date),
  public.submit_booking_extension(uuid, date, timestamptz, uuid, integer),
  public.respond_booking_extension(uuid, uuid, boolean), public.pending_booking_extension(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.quote_booking_extension(uuid, date),
  public.submit_booking_extension(uuid, date, timestamptz, uuid, integer),
  public.respond_booking_extension(uuid, uuid, boolean), public.pending_booking_extension(uuid) to authenticated;
