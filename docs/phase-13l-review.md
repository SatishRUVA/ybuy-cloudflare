# Phase 13l review — e2e mock and portal flows

## Built
- `e2e/mock-supabase/server.mjs`: `state.portal` plus `portalRpc()` stand-ins for every Admin/Control RPC; `/__mock/portal` seeds tickets, disputes, rewards, approvals and config. Mock filters now use the portal's snake_case values (`all_open`, `high_priority`, `flagged`); over-limit dispute/refund decisions create audit-visible approval requests. Private evidence uploads accept `dispute-evidence`.
- `scripts/demo/seed.mjs`: demo staff (`admin@demo.test`, `superadmin@demo.test`) and Phase 13 portal records; refund limits come from seed/config.
- `e2e/helpers.ts`: `signInStaff()` walks email code → six-digit TOTP and checks the requested portal role.
- `e2e/portal.spec.ts`: Admin sign-in and dispute assignment, Control sign-in/config/flags plus same-session Admin access, and customer Help/dispute visibility.

## Test files
- `pnpm build:e2e` — passed.
- `pnpm q:e2e:file e2e/portal.spec.ts` (desktop project) — 3 passed after scoping the Control heading assertion to `main`.
- `node --check e2e/mock-supabase/server.mjs`, `node --check scripts/demo/seed.mjs` — passed.

## Decisions
The mock deliberately accepts any six-digit TOTP; the real database enforces AAL2 and fresh re-auth. No Stripe success is simulated. Portal actions stay in `portalRpc` except `staff_me`, `staff_search` and `staff_record_sign_in`.

## Open questions
- Hosted Supabase still needs all Phase 13 migrations and seeded staff accounts before live portal sign-in works.
