# Phase 13k review — rewards database contracts

## Built
`supabase/migrations/20261231000200_control_rewards.sql` adds `reward_balances`, append-only `reward_ledger` and `reward_campaigns` (all `if not exists`), plus config-backed reward columns mirrored into `config_validation`. `reward_award`, `reward_redeem`, `staff_reward_hold` and `staff_rewards` return camelCase JSON; every write checks `flag_enabled('rewards_enabled', p_user)`, audits with `write_admin_audit()` and records a ledger row. Point cost comes from `value_of_100_points_cents` (default 100 cents per 100 points). Holds require fresh re-auth, Super Admin role, reason and code; redemption is self-service or staff-assisted. Campaign cost and summary totals are computed from the ledger/config, not hardcoded in the UI.

## Test
`supabase/tests/control-rewards.test.ts` — run `pnpm q:unit:file supabase/tests/control-rewards.test.ts` (7 passed). Covers the flag-gate refusal, audited award, config-priced redemption, reason/code hold, reward list/summary and campaign cost.

## Decisions
Internal signup/referral jobs may call award/redeem as `service_role`; browser awards require staff AAL2. The ledger is immutable, so no balance is edited without a corresponding row.

## Open questions
- `reward_multiplier_bps` and `reward_expiry_days` are exposed as config but not yet applied by an expiry/multiplier job.
- No campaign rows are seeded and no point-release RPC was requested; both remain product decisions.
