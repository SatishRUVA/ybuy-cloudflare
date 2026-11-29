-- Phase 12a: listing window jobs every hour (Supabase pg_cron). Queues the "closes soon" notice
-- and email listing_close_reminder_days before closes_on, then closes listings whose window has
-- ended. Bookings never depend on it: create_booking checks the window itself.
-- Kept in an _extension_ migration because PGlite (unit tests) has no pg_cron.
create extension if not exists pg_cron;

select cron.schedule('listing-window-jobs', '5 * * * *', $$select public.listing_window_jobs()$$);
