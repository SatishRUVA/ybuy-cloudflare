-- Keep existing messages readable, while the message-insert trigger still refuses blocked pairs.
create or replace function public.list_messages(target uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  t record;
  other_user uuid;
begin
  select * into t from public.message_thread_open(target);
  other_user := case when me = (t.booking).renter_id then (t.booking).owner_id else (t.booking).renter_id end;
  return public.list_messages_unchecked(target, p_before, p_limit) || jsonb_build_object(
    'otherUserId', other_user,
    'blocked', public.user_pair_is_blocked(me, other_user),
    'blockedByViewer', public.viewer_has_blocked(other_user)
  );
end $$;

-- This preview is also used after blocking, so customers can see which bookings stay open.
create function public.blocked_pair_bookings(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  if p_user is null or p_user = me then perform public.raise_code('invalid_request'); end if;
  if not exists (select 1 from public.profiles p where p.id = p_user) then
    perform public.raise_code('profile_not_found');
  end if;
  return jsonb_build_object(
    'blockedByViewer', public.viewer_has_blocked(p_user),
    'bookings', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'listingTitle', l.title)
                       order by b.start_date, b.id)
        from public.bookings b join public.listings l on l.id = b.listing_id
       where ((b.renter_id = me and b.owner_id = p_user)
           or (b.renter_id = p_user and b.owner_id = me))
         and (b.status in ('confirmed', 'ready', 'in_progress', 'return_due', 'overdue', 'owner_review', 'unresolved')
           or (b.status = 'pending_payment' and b.expires_at > now()))
    ), '[]'::jsonb)
  );
end $$;
revoke all on function public.blocked_pair_bookings(uuid) from public, anon, service_role;
grant execute on function public.blocked_pair_bookings(uuid) to authenticated;

create or replace function public.block_user(p_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  perform public.blocked_pair_bookings(p_user);
  insert into public.user_blocks (blocker_id, blocked_id)
  values (me, p_user) on conflict do nothing;
  return jsonb_build_object('ok', true) || public.blocked_pair_bookings(p_user);
end $$;

alter table public.platform_config
  add column safety_report_details_max_chars integer not null default 1000
    check (safety_report_details_max_chars between 1 and 1000);

alter function public.report_user(text, text, text, text) rename to report_user_unchecked;
revoke all on function public.report_user_unchecked(text, text, text, text)
  from public, anon, authenticated, service_role;
create function public.report_user(
  p_target_type text, p_target_id text, p_reason text, p_details text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare max_chars integer;
begin
  select safety_report_details_max_chars into max_chars from public.platform_config;
  if char_length(coalesce(p_details, '')) > max_chars then
    perform public.raise_code('invalid_request', jsonb_build_object('max', max_chars));
  end if;
  return public.report_user_unchecked(p_target_type, p_target_id, p_reason, p_details);
end $$;
revoke all on function public.report_user(text, text, text, text) from public, anon, service_role;
grant execute on function public.report_user(text, text, text, text) to authenticated;
