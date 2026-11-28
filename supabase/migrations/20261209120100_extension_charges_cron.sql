-- Phase 9c: /api/cron/charges every 10 minutes (expire damage claims, capture holds, off-session
-- fee charges and retries). Uses the app_base_url and cron_secret Vault secrets from the Phase 8a
-- cron migration. PGlite (unit tests) has no pg_cron/pg_net.
select cron.schedule('booking-charges', '*/10 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_base_url') || '/api/cron/charges',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb)
  where exists (select 1 from vault.decrypted_secrets where name = 'app_base_url')
    and exists (select 1 from vault.decrypted_secrets where name = 'cron_secret');
$$);
