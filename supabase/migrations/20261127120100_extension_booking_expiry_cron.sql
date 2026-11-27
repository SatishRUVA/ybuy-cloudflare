-- Expire unpaid bookings every minute (Supabase pg_cron). Reads already ignore holds past
-- expires_at, so this only tidies statuses; it is not needed for correctness.
-- Kept in an _extension_ migration because PGlite (unit tests) has no pg_cron.
create extension if not exists pg_cron;

select cron.schedule('expire-stale-bookings', '* * * * *', $$select public.expire_stale_bookings()$$);
