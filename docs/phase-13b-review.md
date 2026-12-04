# Phase 13b review — config engine and feature flags

Built `config_versions` with immediate/scheduled apply, cancellation, revert-as-new-version and one-active-version-per-key. `platform_config` remains the app read model; new columns are `environment` and `service_fee_max_cents`. `config_validate()` mirrors table constraints and validates floor < Book now, review value < max item value, min fee <= max fee and per-refund <= daily. Super Admin RPCs (`config_set`, `config_revert`, `config_cancel_scheduled`, `config_history`) use 13a AAL2 + fresh-code checks and append audit rows; refusals are audited too. `config_apply_due_versions()` is called by the new `_extension_` pg_cron job (tests call it directly because PGlite skips cron files).

Added `feature_flags` and `flag_enabled(key,user)` with environment, rollout %, window and emergency off. Existing features default on: auctions, delivery, insurance, AI draft, Places; rewards/referral default off. Database checks now gate bidding/payment, booking delivery, quote inputs, protection, AI draft, Places and planned rewards/referral entry points. Emergency off needs AAL2 + reason but no fresh code; normal flag changes do.

Added `src/lib/supabase/rpc.ts` (`callStaffRpc`, `StaffRpcError`) and tests. Every future staff RPC call must use it.

Decisions: rollout uses a stable key+user hash; flags are never client-authoritative; config/flag tables have no client write grants.

Tests: `pnpm q:unit:file supabase/tests/config-engine.test.ts` (6 passed), `pnpm q:unit:file src/lib/supabase/rpc.test.ts` (4 passed), `pnpm q:types`, `pnpm q:lint` (clean).

Open: apply 13a/13b migrations to hosted Supabase; admin/control UI is 13d.
