# Phase 13a review — admin foundation

## Built
- `supabase/migrations/20261225120000_admin_foundation.sql`: `staff_members` (admin/super_admin, config-backed refund limits, no deletes), `staff_sign_in_history`, insert-only `admin_audit_log` (refusals included, headers captured), `approval_requests`, `account_restrictions` and `account_status`, listing `suspended` status with stored prior status and owner-visible reason, and immutable `auctions.rules_snapshot` with `auction_rules()`.
- `staff_assert()` runs first in every staff RPC: active staff, signed `aal='aal2'`, optional fresh `amr[totp].timestamp` inside `staff_reauth_minutes`. Refusals return `{ok:false,code}` so their audit row commits; exceptions would roll it back.
- Guardrails: no self access/limit changes, never the last active Super Admin, Super Admin unlimited, over-limit refunds create approval requests (no money movement), only a re-authenticated Super Admin decides another admin's request, ban/limit/reason requirements, and disabled staff lose sessions.
- `seed_super_admin(email)` is service-role only and idempotent; `scripts/seed/super-admin.mjs` (`pnpm seed:superadmin`) plus `SUPER_ADMIN_EMAIL` in `.env.example`. Config defaults and rule defaults are exposed through `get_app_config()`.
- `supabase/tests/admin-foundation.test.ts`: 17 passing DB tests.

## Test files
- `pnpm q:unit:file supabase/tests/admin-foundation.test.ts` — 17 passed.
- `pnpm q:types`, `pnpm q:lint` — run once at handoff.

## Decisions
- AAL/re-auth use signed Supabase JWT claims, not client flags. No Stripe calls exist in 13a; 13g wires approved refunds to real Stripe calls.
- Audit rows are never directly writable, even by service_role; staff read only their own rows, Super Admins read all.
- `get_app_config()` exposes only rule defaults; internal security helpers are revoked from anon/authenticated.
- Listing normalization was updated so a suspended listing keeps its reason and prior status.

## Open questions
- Auth UI must require TOTP re-auth before sensitive RPCs in 13b; the DB only trusts signed claims.
- Confirm items (photo limits, delivery fee max) stay in 13j.
