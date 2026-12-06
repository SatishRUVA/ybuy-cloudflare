create function public.valid_support_hours(p_hours jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_hours) <> 'object' then false else
    not exists (
      select 1 from jsonb_each(p_hours) d
      where d.key not in ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
         or (d.value <> 'null'::jsonb and (
           jsonb_typeof(d.value) <> 'object'
           or coalesce(d.value ->> 'open', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
           or coalesce(d.value ->> 'close', '') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
           or d.value ->> 'open' >= d.value ->> 'close'
         ))
    ) end;
$$;

create function public.valid_support_timezone(p_timezone text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone);
$$;

alter table public.profiles
  add column if not exists phone text check (phone is null or phone ~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$');
update public.profiles p set phone = '+' || regexp_replace(u.phone, '^\+', '')
  from auth.users u where u.id = p.id and u.phone_confirmed_at is not null
    and p.deleted_at is null and u.phone ~ '^\+?1[2-9][0-9]{2}[2-9][0-9]{6}$';

create function public.clear_deleted_profile_phone()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.deleted_at is not null then new.phone := null; end if;
  return new;
end $$;
create trigger profiles_clear_deleted_phone before update of deleted_at on public.profiles
  for each row execute function public.clear_deleted_profile_phone();

alter table public.platform_config
  add column support_phone text check (support_phone is null or support_phone ~ '^\+[1-9][0-9]{1,14}$'),
  add column support_timezone text not null default 'America/Chicago' check (public.valid_support_timezone(support_timezone)),
  add column support_hours jsonb not null default '{"monday":{"open":"09:00","close":"17:00"},"tuesday":{"open":"09:00","close":"17:00"},"wednesday":{"open":"09:00","close":"17:00"},"thursday":{"open":"09:00","close":"17:00"},"friday":{"open":"09:00","close":"17:00"},"saturday":null,"sunday":null}'::jsonb
    check (public.valid_support_hours(support_hours)),
  add column support_holidays date[] not null default array[
    '2026-01-01','2026-01-19','2026-02-16','2026-05-25','2026-06-19','2026-07-03',
    '2026-09-07','2026-10-12','2026-11-11','2026-11-26','2026-12-25',
    '2027-01-01','2027-01-18','2027-02-15','2027-05-31','2027-06-18','2027-07-05',
    '2027-09-06','2027-10-11','2027-11-11','2027-11-25','2027-12-24','2027-12-31'
  ]::date[],
  add column callback_enabled boolean not null default false,
  add column callback_slots_per_window integer not null default 4 check (callback_slots_per_window between 1 and 100),
  add column callback_window_minutes integer not null default 120 check (callback_window_minutes between 1 and 1440),
  add column callback_business_days integer not null default 2 check (callback_business_days between 1 and 30);

alter table public.config_validation
  add column support_phone text check (support_phone is null or support_phone ~ '^\+[1-9][0-9]{1,14}$'),
  add column support_timezone text not null default 'America/Chicago' check (public.valid_support_timezone(support_timezone)),
  add column support_hours jsonb not null default '{}'::jsonb check (public.valid_support_hours(support_hours)),
  add column support_holidays date[] not null default '{}'::date[],
  add column callback_enabled boolean not null default false,
  add column callback_slots_per_window integer not null default 4 check (callback_slots_per_window between 1 and 100),
  add column callback_window_minutes integer not null default 120 check (callback_window_minutes between 1 and 1440),
  add column callback_business_days integer not null default 2 check (callback_business_days between 1 and 30);

do $$
declare src text; updated text;
begin
  src := pg_get_functiondef('public.get_app_config()'::regprocedure);
  updated := replace(src, '''places'', jsonb_build_object',
    '''support'', jsonb_build_object(''phone'', c.support_phone, ''timezone'', c.support_timezone, '
    || '''hours'', c.support_hours, ''holidays'', to_jsonb(c.support_holidays), '
    || '''callbackEnabled'', c.callback_enabled, ''slotsPerWindow'', c.callback_slots_per_window, '
    || '''windowMinutes'', c.callback_window_minutes, ''businessDays'', c.callback_business_days), '
    || '''places'', jsonb_build_object');
  if updated = src then raise exception 'get_app_config: support config not added'; end if;
  execute updated;
end $$;
