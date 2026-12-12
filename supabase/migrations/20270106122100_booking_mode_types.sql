create type public.booking_mode as enum ('instant', 'request');

alter type public.booking_status add value if not exists 'requested';
alter type public.booking_status add value if not exists 'declined';
