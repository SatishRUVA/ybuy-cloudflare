-- Times (docs/listing-rules.md): server-rendered text (emails, Stripe, notifications) is shown in
-- the recipient's own zone. The browser saves it once, on sign-in or onboarding, if missing.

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

-- Sets the caller's zone only when it is missing; an invalid name is ignored (returns false).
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
   where id = auth.uid() and time_zone is null and deleted_at is null;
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
