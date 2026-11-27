-- Payment reconciliation every 5 minutes: pg_cron calls the app's cron route through pg_net.
-- Setup (once per project, Supabase SQL editor; values are never committed):
--   select vault.create_secret('https://<your-site>/api/cron/reconcile-payments', 'reconcile_payments_url');
--   select vault.create_secret('<CRON_SECRET>', 'cron_secret');
-- Until both secrets exist the job does nothing. Kept in an _extension_ migration because PGlite
-- (unit tests) has no pg_cron/pg_net.
create extension if not exists pg_net;

select cron.schedule('reconcile-payments', '*/5 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'reconcile_payments_url'),
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb)
  where exists (select 1 from vault.decrypted_secrets where name = 'reconcile_payments_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'cron_secret');
$$);
