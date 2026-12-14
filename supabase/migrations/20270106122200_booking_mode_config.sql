alter table public.listings
  add column booking_mode public.booking_mode not null default 'instant';

alter table public.platform_config
  add column booking_request_hours integer not null default 12
    check (booking_request_hours > 0);

alter table public.config_validation
  add column booking_request_hours integer not null default 12
    check (booking_request_hours > 0);
