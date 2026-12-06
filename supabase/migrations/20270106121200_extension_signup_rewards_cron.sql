-- Also handles scheduled flag windows and environment/rollout changes without a browser visit.
select cron.schedule('verified-signup-rewards', '*/5 * * * *',
  'select public.process_pending_signup_rewards()');
