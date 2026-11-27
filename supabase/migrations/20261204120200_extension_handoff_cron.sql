-- Phase 8a jobs, every minute: pg_cron calls the app's cron routes through pg_net.
--   /api/cron/holds     places, renews and releases deposit holds (Stripe) and logs reminders.
--   /api/cron/handoffs  advances booking states, expires reschedules, auto-assigns windows and
--                       sends any refunds those created.
-- Setup (once per project, Supabase SQL editor; values are never committed):
--   select vault.create_secret('https://<your-site>', 'app_base_url');
--   select vault.create_secret('<random 32+ chars>', 'handoff_pin_key');   -- PIN HMAC key
--   (cron_secret already exists from the payments migration)
-- Until the secrets exist the jobs do nothing. PGlite (unit tests) has no pg_cron/pg_net.
create extension if not exists pg_net;
create extension if not exists pgcrypto with schema extensions;

select cron.schedule('handoff-holds', '* * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_base_url') || '/api/cron/holds',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb)
  where exists (select 1 from vault.decrypted_secrets where name = 'app_base_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'cron_secret');
$$);

select cron.schedule('handoff-states', '* * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_base_url') || '/api/cron/handoffs',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb)
  where exists (select 1 from vault.decrypted_secrets where name = 'app_base_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'cron_secret');
$$);
