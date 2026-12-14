-- Read receipts belong to the recipient, and photo objects are private to booking parties.
alter table public.messages
  add column read_at timestamptz,
  add column photo_path text;

alter table public.platform_config
  add column message_photo_max_bytes integer not null default 3000000
    check (message_photo_max_bytes between 100000 and 20000000);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select 'message-photos', 'message-photos', false, message_photo_max_bytes,
       array['image/jpeg', 'image/png', 'image/webp']
from public.platform_config;

create function public.sync_message_photo_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update storage.buckets set file_size_limit = new.message_photo_max_bytes where id = 'message-photos';
  return new;
end $$;
revoke all on function public.sync_message_photo_limit() from public, anon, authenticated, service_role;
create trigger sync_message_photo_limit
  after update of message_photo_max_bytes on public.platform_config
  for each row execute function public.sync_message_photo_limit();

create function public.message_photo_party(p_path text, p_write boolean default false)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.bookings b
    where b.id::text = (storage.foldername(p_path))[1]
      and (select auth.uid()) in (b.renter_id, b.owner_id)
      and (not p_write or (
        (storage.foldername(p_path))[2] = (select auth.uid())::text
        and not public.user_pair_is_blocked(b.renter_id, b.owner_id)
        and b.status not in ('draft', 'pending_payment', 'expired')
      ))
  );
$$;
revoke all on function public.message_photo_party(text, boolean) from public, anon, service_role;
grant execute on function public.message_photo_party(text, boolean) to authenticated;

create policy "message-photos: parties read" on storage.objects
  for select to authenticated using (bucket_id = 'message-photos' and public.message_photo_party(name, false));
create policy "message-photos: parties upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'message-photos' and public.message_photo_party(name, true));

create or replace function public.message_json(m public.messages, b public.bookings, me uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id, 'body', m.body, 'redacted', m.redacted, 'createdAt', m.created_at,
    'readAt', m.read_at, 'photoPath', m.photo_path,
    'mine', m.sender_id = me,
    'role', case when m.sender_id = b.renter_id then 'renter' else 'owner' end,
    'senderName', (select p.first_name from public.profiles p where p.id = m.sender_id));
$$;

create function public.send_message_photo(target uuid, p_path text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  result jsonb;
  t record;
  m public.messages;
begin
  select * into t from public.message_thread_open(target);
  if public.user_pair_is_blocked((t.booking).renter_id, (t.booking).owner_id) then
    perform public.raise_code('blocked_pair');
  end if;
  if not public.message_photo_party(p_path, true)
     or (storage.foldername(p_path))[1] <> target::text
     or not exists (select 1 from storage.objects o where o.bucket_id = 'message-photos' and o.name = p_path) then
    perform public.raise_code('invalid_request');
  end if;
  result := public.send_message(target, 'Photo');
  update public.messages set photo_path = p_path where id = (result ->> 'id')::bigint returning * into m;
  return public.message_json(m, t.booking, me);
end $$;
revoke all on function public.send_message_photo(uuid, text) from public, anon, service_role;
grant execute on function public.send_message_photo(uuid, text) to authenticated;

create function public.mark_message_thread_read(p_thread uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  latest bigint;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  if not public.message_thread_party(p_thread) then perform public.raise_code('booking_not_found'); end if;
  select coalesce(max(id), 0) into latest from public.messages where thread_id = p_thread;
  update public.messages set read_at = now()
   where thread_id = p_thread and sender_id <> me and id <= latest and read_at is null;
  insert into public.message_reads (thread_id, user_id, last_read_id) values (p_thread, me, latest)
  on conflict (thread_id, user_id) do update
    set last_read_id = greatest(public.message_reads.last_read_id, excluded.last_read_id);
end $$;
revoke all on function public.mark_message_thread_read(uuid) from public, anon, service_role;
grant execute on function public.mark_message_thread_read(uuid) to authenticated;

create or replace function public.mark_thread_read(target uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  select * into t from public.message_thread_open(target);
  perform public.mark_message_thread_read(t.thread_id);
end $$;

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
    'otherAvatarPath', (select p.avatar_path from public.profiles p where p.id = other_user),
    'blocked', public.user_pair_is_blocked(me, other_user),
    'blockedByViewer', public.viewer_has_blocked(other_user),
    'bookingStatus', (t.booking).status,
    'startDate', (t.booking).start_date,
    'endDate', (t.booking).end_date,
    'listingPhotoPath', (select p.storage_path from public.listing_photos p
                          where p.listing_id = (t.booking).listing_id order by p.position limit 1),
    'photoMaxBytes', (select message_photo_max_bytes from public.platform_config),
    'messageMaxChars', (select message_max_chars from public.platform_config)
  );
end $$;

create or replace function public.list_threads(p_limit integer default 30)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by (r ->> 'lastAt') desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'bookingId', b.id, 'threadId', t.id, 'listingTitle', l.title,
      'otherRole', case when (select auth.uid()) = b.renter_id then 'owner' else 'renter' end,
      'otherUserId', p.id, 'otherName', p.first_name, 'otherAvatarPath', p.avatar_path,
      'blocked', public.user_pair_is_blocked(b.renter_id, b.owner_id),
      'listingPhotoPath', (select ph.storage_path from public.listing_photos ph
                            where ph.listing_id = b.listing_id order by ph.position limit 1),
      'lastAt', t.last_message_at,
      'lastBody', (select x.body from public.messages x where x.thread_id = t.id order by x.id desc limit 1),
      'lastMine', (select x.sender_id = (select auth.uid()) from public.messages x where x.thread_id = t.id order by x.id desc limit 1),
      'unread', (select count(*) from public.messages x where x.thread_id = t.id
                  and x.sender_id <> (select auth.uid())
                  and x.id > coalesce((select r.last_read_id from public.message_reads r
                                        where r.thread_id = t.id and r.user_id = (select auth.uid())), 0))) as r
      from public.message_threads t
      join public.bookings b on b.id = t.booking_id
      join public.listings l on l.id = b.listing_id
      join public.profiles p on p.id = case when (select auth.uid()) = b.renter_id then b.owner_id else b.renter_id end
     where (select auth.uid()) in (b.renter_id, b.owner_id) and t.last_message_at is not null
     order by t.last_message_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) q;
$$;

-- Private Realtime presence is scoped to the two parties, not guessable public channels.
create function public.message_presence_allowed(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.message_threads t join public.bookings b on b.id = t.booking_id
     where p_topic = 'thread:' || t.id::text
       and (select auth.uid()) in (b.renter_id, b.owner_id)
       and not public.user_pair_is_blocked(b.renter_id, b.owner_id)
  );
$$;
revoke all on function public.message_presence_allowed(text) from public, anon, service_role;
grant execute on function public.message_presence_allowed(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'create policy "message presence: parties read" on realtime.messages for select to authenticated using (extension = ''presence'' and public.message_presence_allowed(realtime.topic()))';
    execute 'create policy "message presence: parties write" on realtime.messages for insert to authenticated with check (extension = ''presence'' and public.message_presence_allowed(realtime.topic()))';
  end if;
end $$;
