-- Times (docs/listing-rules.md): server-rendered text (emails, Stripe, notifications) is shown in
-- the recipient's own zone. The browser reports its zone once per session; a change is saved.

create function public.valid_iana_timezone(p_timezone text)
returns boolean language sql stable set search_path = '' as $$
  select p_timezone is not null
     and (p_timezone = 'UTC' or (
       p_timezone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)+$'
       and p_timezone !~ '^(posix|right|Etc)/'))
     and exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone);
$$;

alter table public.profiles
  add column time_zone text check (time_zone is null or public.valid_iana_timezone(time_zone));

-- Saves the caller's browser zone when it differs from the stored one; an invalid name is ignored.
create function public.set_my_time_zone(p_time_zone text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  changed integer;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if not public.valid_iana_timezone(p_time_zone) then return false; end if;
  update public.profiles set time_zone = p_time_zone
   where id = auth.uid() and time_zone is distinct from p_time_zone and deleted_at is null;
  get diagnostics changed = row_count;
  return changed > 0;
end $$;
revoke all on function public.set_my_time_zone(text) from public, anon;
grant execute on function public.set_my_time_zone(text) to authenticated;

-- Email payloads gain the recipient's and the listing's zones (and the hold end for refunds),
-- so the app can print times with an abbreviation. Existing keys are unchanged.
do $$
declare src text; updated text;
begin
  src := pg_get_functiondef('public.claim_notification_emails(integer)'::regprocedure);
  updated := replace(src, '''to'', au.email, ''firstName'', p.first_name,',
    '''to'', au.email, ''firstName'', p.first_name, ''timeZone'', p.time_zone, ''listingTimeZone'', l.timezone,');
  updated := replace(updated, '''quantity'', b.quantity, ''handoff'', b.handoff,',
    '''quantity'', b.quantity, ''handoff'', b.handoff, ''holdExpiresAt'', b.expires_at,');
  if updated = src or position('holdExpiresAt' in updated) = 0 then
    raise exception 'claim_notification_emails: time zones not added';
  end if;
  execute updated;
end $$;

-- Handoff windows are wall-clock times in the listing's zone; send the zone so the UI can show its
-- abbreviation to viewers elsewhere.
do $$
declare src text; updated text;
begin
  src := pg_get_functiondef('public.dashboard_booking_windows(uuid)'::regprocedure);
  updated := replace(src, '''end'', to_char(s.window_end, ''HH24:MI''))',
    '''end'', to_char(s.window_end, ''HH24:MI''), ''timezone'', public.listing_tz(s.listing_id))');
  if updated = src then raise exception 'dashboard_booking_windows: timezone not added'; end if;
  execute updated;

  src := pg_get_functiondef('public.get_delivery_slots(uuid, date, date)'::regprocedure);
  updated := replace(src, '''windowEnd'', to_char(s.window_end, ''HH24:MI''),',
    '''windowEnd'', to_char(s.window_end, ''HH24:MI''), ''timezone'', public.listing_tz(target),');
  if updated = src then raise exception 'get_delivery_slots: timezone not added'; end if;
  execute updated;
end $$;
