# Phase 13j review — control center database contracts

## Built
`supabase/migrations/20261231000200_control_rewards.sql` adds `staff_config_rows(p_group)` (dynamic `platform_config` rows joined to `config_versions` for version/changedBy/changedAt/group), `staff_staff_list()`, `staff_audit(p_module,p_limit)` (pending approval requests appear as `approval_pending` rows for module `approvals`), `staff_health()` (real cron-job, webhook, email-queue, checkout-session and config-version tables; no Vault values) and browser-safe `staff_run_config_versions()` for Run now. It recreates `staff_set_role_status(p_user,p_role,p_status,p_reason)` and `staff_set_refund_limit(p_user,p_limit,p_daily,p_reason)` with the portal's exact argument names and regrants execution. All are SECURITY DEFINER, call `staff_assert()` first, audit with `write_admin_audit()` and return camelCase JSON. Config engine functions are untouched.

## Test
`supabase/tests/control-rewards.test.ts` — run `pnpm q:unit:file supabase/tests/control-rewards.test.ts` (7 passed). Covers admin refusal, self-change refusal, config rows/versions, approvals in audit and health derivation.

## Decisions
Config/staff/audit/health reads are Super Admin only. Config grouping is presentation-only; values stay in config tables. Health exposes job names/counts only, never secrets.

## Open questions
- The legacy `admin-foundation.test.ts` expectation was updated to `staff_self_change`; it passes with the new contract.
- pg_cron is absent in PGlite, so the cron health item reports `unavailable` there.
