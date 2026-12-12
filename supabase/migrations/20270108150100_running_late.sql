alter table public.platform_config
  add column running_late_options integer[] not null default array[15, 30, 60, -1]
    check (array_position(running_late_options, null) is null
      and cardinality(array_remove(running_late_options, -1)) > 0
      and 0 < all (array_remove(running_late_options, -1)));

create function public.running_late_options(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  b public.bookings;
  cfg public.platform_config;
begin
  if (select auth.uid()) is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = target;
  if b.id is null or (select auth.uid()) not in (b.renter_id, b.owner_id) then
    perform public.raise_code('booking_not_found');
  end if;
  select * into cfg from public.platform_config;
  return jsonb_build_object(
    'available', b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue'),
    'options', cfg.running_late_options,
    'graceMinutes', cfg.late_fee_grace_minutes,
    'dailyRateBps', cfg.late_fee_daily_rate_bps,
    'maxDays', cfg.late_fee_max_days);
end $$;
revoke all on function public.running_late_options(uuid) from public, anon, service_role;
grant execute on function public.running_late_options(uuid) to authenticated;

create function public.send_running_late(target uuid, p_minutes integer, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  cfg public.platform_config;
  label text;
  recipient uuid;
  result jsonb;
begin
  if (select auth.uid()) is null then perform public.raise_code('unauthorized'); end if;
  select * into b from public.bookings where id = target for update;
  if b.id is null or (select auth.uid()) not in (b.renter_id, b.owner_id) then
    perform public.raise_code('booking_not_found');
  end if;
  if b.status not in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue') then
    perform public.raise_code('not_allowed');
  end if;
  select * into cfg from public.platform_config;
  if p_minutes is null or (p_minutes <> -1 and p_minutes <= 0)
     or array_position(cfg.running_late_options, p_minutes) is null then
    perform public.raise_code('invalid_request');
  end if;
  label := case when p_minutes = -1 then
    (select max(x)::text || '+ minutes' from unnest(cfg.running_late_options) x where x > 0)
    else p_minutes::text || ' minutes' end;
  if label is null then perform public.raise_code('invalid_request'); end if;
  result := public.send_message(target, 'Running ' || label || ' late.' ||
    case when nullif(btrim(p_note), '') is null then '' else ' ' || btrim(p_note) end);
  recipient := case when (select auth.uid()) = b.renter_id then b.owner_id else b.renter_id end;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (recipient, 'booking_update', target,
    jsonb_build_object('event', 'running_late', 'title', 'Running late',
      'body', 'Open your messages for the update.',
      'role', case when recipient = b.owner_id then 'owner' else 'renter' end,
      'listingTitle', (select title from public.listings where id = b.listing_id)));
  return result;
end $$;
revoke all on function public.send_running_late(uuid, integer, text) from public, anon, service_role;
grant execute on function public.send_running_late(uuid, integer, text) to authenticated;
