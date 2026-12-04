-- =============================================================================================
-- Phase 13b: scheduled config versions are applied every minute. Kept in its own _extension_ file
-- because the PGlite test harness skips pg_cron migrations.
-- =============================================================================================
create extension if not exists pg_cron;

select cron.unschedule('apply-config-versions')
  from cron.job
 where jobname = 'apply-config-versions';

select cron.schedule('apply-config-versions', '* * * * *',
  $$select public.config_apply_due_versions()$$);
