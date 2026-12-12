-- Pending extensions hold inventory and the proposed return window until expiry.
alter table public.platform_config
  add column extension_hold_minutes integer not null default 60
    check (extension_hold_minutes between 1 and 10080);

create table public.booking_extensions (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  original_end_date date not null,
  new_end_date date not null check (new_end_date > original_end_date),
  pickup_slot_start timestamptz,
  delivery_slot_id uuid references public.delivery_slots (id) on delete restrict,
  window_start timestamptz not null,
  window_end timestamptz not null check (window_end > window_start),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'released', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check ((pickup_slot_start is null) <> (delivery_slot_id is null))
);
create unique index booking_extensions_pending_idx on public.booking_extensions (booking_id) where status = 'pending';
create index booking_extensions_delivery_idx on public.booking_extensions (delivery_slot_id) where status = 'pending';
alter table public.booking_extensions enable row level security;
revoke all on public.booking_extensions from public, anon, authenticated, service_role;
grant select on public.booking_extensions to authenticated;
create policy "booking_extensions: parties read" on public.booking_extensions for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id
                 and (b.renter_id = (select auth.uid()) or b.owner_id = (select auth.uid()))));

create function public.booking_reserved_last_day(b public.bookings)
returns date language sql stable security definer set search_path = '' as $$
  select greatest(coalesce(b.stock_last_day, b.last_day),
    coalesce((select public.rental_last_day(b.start_date, e.new_end_date)
                from public.booking_extensions e
               where e.booking_id = b.id and e.status = 'pending' and e.expires_at > now()),
             coalesce(b.stock_last_day, b.last_day)));
$$;

create or replace function public.pickup_slot_used(target uuid, p_start timestamptz, p_exclude uuid default null)
returns integer language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.pickup_slot_reservations r
            join public.bookings b on b.id = r.booking_id
           where r.listing_id = target and r.slot_start = p_start
             and public.booking_holds_stock(b.status, b.expires_at)
             and r.booking_id is distinct from p_exclude)
        + (select count(*) from public.booking_extensions e
            join public.bookings b on b.id = e.booking_id
           where b.listing_id = target and e.pickup_slot_start = p_start
             and e.status = 'pending' and e.expires_at > now()
             and public.booking_holds_stock(b.status, b.expires_at)
             and b.id is distinct from p_exclude))::integer;
$$;

create function public.delivery_slot_used(p_slot uuid, p_exclude uuid default null)
returns integer language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.delivery_slot_reservations r
            join public.bookings b on b.id = r.booking_id
           where r.slot_id = p_slot and r.booking_id is distinct from p_exclude
             and public.booking_holds_stock(b.status, b.expires_at))
        + (select count(*) from public.booking_extensions e
            join public.bookings b on b.id = e.booking_id
           where e.delivery_slot_id = p_slot and e.booking_id is distinct from p_exclude
             and e.status = 'pending' and e.expires_at > now()
             and public.booking_holds_stock(b.status, b.expires_at)))::integer;
$$;

-- Update every existing stock and delivery-capacity reader without changing its other rules.
do $$
declare src text; fixed text; signature text;
begin
  foreach signature in array array[
    'public.listing_units_available(uuid,date,date)',
    'public.listing_unavailable_days(uuid,integer,date,date)',
    'public.lock_rental_extension(uuid,date)'
  ] loop
    src := pg_get_functiondef(signature::regprocedure);
    fixed := replace(src, 'coalesce(b.stock_last_day, b.last_day)', 'public.booking_reserved_last_day(b)');
    fixed := replace(fixed, 'coalesce(ob.stock_last_day, ob.last_day)', 'public.booking_reserved_last_day(ob)');
    if fixed = src then raise exception '%: stock patch not applied', signature; end if;
    execute fixed;
  end loop;

  src := pg_get_functiondef('public.get_delivery_slots(uuid,date,date)'::regprocedure);
  fixed := replace(src, $old$(select count(*) from public.delivery_slot_reservations r
                      join public.bookings b on b.id = r.booking_id
                     where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))$old$,
                       'public.delivery_slot_used(s.id)');
  if fixed = src then raise exception 'get_delivery_slots: capacity patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.create_booking_unchecked(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)'::regprocedure);
  fixed := replace(src, $old$(select count(*) from public.delivery_slot_reservations r
          join public.bookings b on b.id = r.booking_id
         where r.slot_id = s.id and public.booking_holds_stock(b.status, b.expires_at))$old$,
                       'public.delivery_slot_used(s.id)');
  if fixed = src then raise exception 'create_booking_unchecked: capacity patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.respond_reschedule(uuid,boolean)'::regprocedure);
  fixed := replace(src, $old$(select count(*) from public.delivery_slot_reservations r join public.bookings x on x.id = r.booking_id
         where r.slot_id = s.id and r.booking_id <> b.id and public.booking_holds_stock(x.status, x.expires_at))$old$,
                       'public.delivery_slot_used(s.id, b.id)');
  if fixed = src then raise exception 'respond_reschedule: capacity patch not applied'; end if;
  execute fixed;

  -- The only permitted date change corresponds to the extension being confirmed in this transaction.
  src := pg_get_functiondef('public.bookings_before_write()'::regprocedure);
  fixed := replace(src, 'new.start_date, new.end_date, new.quantity', 'new.start_date, new.quantity');
  fixed := replace(fixed, 'old.start_date, old.end_date, old.quantity', 'old.start_date, old.quantity');
  fixed := replace(fixed, E'  if new.status is distinct from old.status and not (',
    E'  if new.end_date is distinct from old.end_date and not exists (\n'
    || E'    select 1 from public.booking_extensions e where e.booking_id = old.id\n'
    || E'      and e.status = ''confirmed'' and e.original_end_date = old.end_date and e.new_end_date = new.end_date\n'
    || E'  ) then raise exception ''booking terms and amounts cannot change'' using errcode = ''check_violation''; end if;\n\n'
    || E'  if new.status is distinct from old.status and not (');
  if fixed = src or position('new.start_date, new.end_date, new.quantity' in fixed) > 0
     or position('e.original_end_date = old.end_date' in fixed) = 0 then
    raise exception 'bookings_before_write: extension patch not applied';
  end if;
  execute fixed;
end $$;

create function public.request_booking_extension(
  p_booking uuid, p_new_end date, p_pickup_slot timestamptz default null, p_delivery_slot uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  return_leg public.booking_legs;
  s public.delivery_slots;
  e public.booking_extensions;
  ws timestamptz;
  we timestamptz;
  expiry timestamptz;
begin
  b := public.lock_rental_extension(p_booking, p_new_end);
  update public.booking_extensions set status = 'expired', resolved_at = now()
   where booking_id = b.id and status = 'pending' and expires_at <= now();
  select * into e from public.booking_extensions where booking_id = b.id and status = 'pending';
  if e.id is not null then
    if e.new_end_date = p_new_end and e.pickup_slot_start is not distinct from p_pickup_slot
       and e.delivery_slot_id is not distinct from p_delivery_slot then
      return jsonb_build_object('id', e.id, 'expiresAt', e.expires_at);
    end if;
    perform public.raise_code('extension_pending');
  end if;
  select * into return_leg from public.booking_legs where booking_id = b.id and leg = 'return' for update;
  if return_leg.id is null or return_leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  if return_leg.mode = 'self' then
    if p_delivery_slot is not null then perform public.raise_code('invalid_request'); end if;
    we := public.pickup_slot_check(b.listing_id, p_pickup_slot, p_new_end);
    ws := p_pickup_slot;
  else
    if p_pickup_slot is not null or p_delivery_slot is null then perform public.raise_code('invalid_request'); end if;
    select * into s from public.delivery_slots where id = p_delivery_slot for update;
    if s.id is null or s.listing_id <> b.listing_id or s.slot_date <> p_new_end then
      perform public.raise_code('slot_invalid');
    end if;
    ws := (s.slot_date + s.window_start) at time zone public.listing_tz(b.listing_id);
    we := (s.slot_date + s.window_end) at time zone public.listing_tz(b.listing_id);
    if ws <= now() then perform public.raise_code('slot_invalid'); end if;
    if public.delivery_slot_used(s.id) >= s.capacity then perform public.raise_code('slot_full'); end if;
  end if;
  select least(now() + make_interval(mins => c.extension_hold_minutes), ws,
               b.end_date::timestamp at time zone public.listing_tz(b.listing_id))
    into strict expiry from public.platform_config c;
  insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, delivery_slot_id, window_start, window_end, expires_at)
  values (b.id, b.end_date, p_new_end, p_pickup_slot, p_delivery_slot, ws, we, expiry)
  returning * into e;
  return jsonb_build_object('id', e.id, 'expiresAt', e.expires_at);
end $$;

-- Payment and approval orchestration, not the renter, is responsible for confirmation.
create function public.confirm_booking_extension(p_extension uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.booking_extensions;
  b public.bookings;
  return_leg public.booking_legs;
begin
  select * into e from public.booking_extensions where id = p_extension;
  if e.id is null then perform public.raise_code('extension_not_found'); end if;
  select * into b from public.bookings where id = e.booking_id;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = e.booking_id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status = 'confirmed' then return jsonb_build_object('id', e.id, 'status', e.status); end if;
  if e.status <> 'pending' or e.expires_at <= now() or b.end_date <> e.original_end_date
     or public.listing_today(b.listing_id) >= b.end_date
     or b.status not in ('confirmed', 'ready', 'in_progress') then
    perform public.raise_code('extension_closed');
  end if;
  select * into return_leg from public.booking_legs where booking_id = b.id and leg = 'return' for update;
  if return_leg.id is null or return_leg.status <> 'scheduled' then perform public.raise_code('not_allowed'); end if;
  if e.pickup_slot_start is not null then
    update public.pickup_slot_reservations set slot_start = e.pickup_slot_start
     where booking_id = b.id and leg = 'return';
    if not found then
      insert into public.pickup_slot_reservations (booking_id, listing_id, slot_start, leg)
      values (b.id, b.listing_id, e.pickup_slot_start, 'return');
    end if;
  else
    perform 1 from public.delivery_slots where id = e.delivery_slot_id for update;
    update public.delivery_slot_reservations set slot_id = e.delivery_slot_id
     where booking_id = b.id and leg = 'return_pickup';
    if not found then perform public.raise_code('slot_invalid'); end if;
  end if;
  update public.booking_extensions set status = 'confirmed', resolved_at = now() where id = e.id;
  update public.bookings set end_date = e.new_end_date, stock_last_day = null where id = b.id;
  update public.booking_legs set window_start = e.window_start, window_end = e.window_end, updated_at = now()
   where id = return_leg.id;
  update public.handoff_pins set voided_at = now()
   where leg_id = return_leg.id and used_at is null and voided_at is null;
  update public.reschedule_proposals set status = 'expired', responded_at = now()
   where leg_id = return_leg.id and status = 'pending';
  return jsonb_build_object('id', e.id, 'status', 'confirmed');
end $$;

create function public.release_booking_extension(p_extension uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.booking_extensions;
  b public.bookings;
  me uuid := (select auth.uid());
begin
  select * into e from public.booking_extensions where id = p_extension;
  if e.id is null then perform public.raise_code('extension_not_found'); end if;
  select * into b from public.bookings where id = e.booking_id;
  if not public.is_privileged_caller() and (me is null or me not in (b.renter_id, b.owner_id)) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status = 'pending' then
    update public.booking_extensions set status = case when e.expires_at <= now() then 'expired' else 'released' end,
      resolved_at = now() where id = e.id returning * into e;
  end if;
  return jsonb_build_object('id', e.id, 'status', e.status);
end $$;

revoke all on function public.booking_reserved_last_day(public.bookings),
  public.delivery_slot_used(uuid, uuid), public.request_booking_extension(uuid, date, timestamptz, uuid),
  public.confirm_booking_extension(uuid), public.release_booking_extension(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.request_booking_extension(uuid, date, timestamptz, uuid),
  public.release_booking_extension(uuid) to authenticated;
grant execute on function public.confirm_booking_extension(uuid),
  public.release_booking_extension(uuid) to service_role;
