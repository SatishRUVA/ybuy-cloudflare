# Phase 14 independent audit (Dec 11, 2026)

Run by Claude on a clean copy of `feat/phase-14-customer-redesign` at `2fc5e67` (fresh `pnpm install`, Linux),
compared with `origin/main` at `46ec391`. Every number below was measured, not taken from Copilot reports.

## Results

| Check | Branch | main | Verdict |
|---|---|---|---|
| `pnpm q:types` | pass | – | OK |
| `pnpm q:lint` | pass | – | OK |
| `pnpm build:e2e` (production build) | pass | pass | OK |
| Full unit + DB suite (`vitest run`, 165 files) | **1305 / 1306** | – | 1 new failure (H1) |
| Full e2e, desktop (`q:e2e`) | 139 passed, **21 failed** | 134 passed, **20 failed** | 18 failures already on main; **3 new** (E1–E3) |
| Suspicious code (`any`, ts-ignore, eslint-disable, console.log, inline colours) | none added | – | OK |

Size: +8,185 / −525 lines (migrations 2,082, app code 2,212, tests 1,419, docs 730, prototype 1,476).

## New problems introduced by Phase 14

| # | Problem | Where | Fix |
|---|---|---|---|
| H1 | Security test fails: `viewer_has_blocked` is a SECURITY DEFINER function callable by signed-out users and not on the reviewed list. Harmless (returns false for anonymous users) but unreviewed. Never caught because sessions only ran the test files they touched. | `supabase/tests/hardening.test.ts:77`, 14d migration | Add it to the reviewed list with a one-line reason (search, which anonymous users call, needs it). |
| E1 | Home page axe contrast failure on `.tracking-[0.14em]` text. | `e2e/home.spec.ts:156` | Fix the colour/token on that label. |
| E2 | Owner dashboard axe contrast failures on muted text in cards. | `e2e/onboarding.spec.ts:93` | Use the darker muted token on those surfaces (or fix the token). |
| E3 | New safety e2e uses an ambiguous locator (`'Pickup is at noon.'` matches 2 elements). | `e2e/safety.spec.ts:25` | Scope the locator to the thread. Test bug, not app bug. |
| Q1 | **Code structure:** the extension database code is fix-on-fix. Inside one unmerged feature, functions are defined and then rewritten 2–3 times in later files (`confirm_booking_extension` ×3, `release_/respond_booking_extension`, `payout_schedule_booking` patched and later un-patched, `booking_owner_net_cents` ×3 with the uncommitted draft). The final logic is only visible by mentally combining 7 files. | `20270108150000`–`150700` | Consolidate (see plan). Allowed: none of these migrations has been applied to any hosted database. |
| Q2 | Process gap: "run only the files you touched" let cross-cutting tests (security, e2e axe) break unnoticed. | CLAUDE.md working rules | Run the full unit suite at the end of every session; full e2e at each milestone. |

## Problems that already exist on main (not caused by Phase 14)

18 of the 21 e2e failures also fail on `main`: the whole owner-listing wizard spec (11 tests), balance-due Pay now,
owner cancel dialog, location popup, admin portal case, two search distance filters, renter dashboard tabs, and the
home axe test. Phase 14 work was judged against a baseline that was already red. These need their own fix branch.

## What is good

- Types, lint and build are clean; no shortcuts (`any`, ignores, console logs, hard-coded colours) were added.
- 1,305 tests pass, including 33 extension and 12 payout database tests; money logic follows the existing
  patterns (ledger rows, idempotency keys, owner transfers, refunds) and every decision is written down.
- New tables have RLS; new functions are SECURITY DEFINER with fixed search paths and explicit grants.
- Shared UI changes (dialog, toaster) keep the staff portals' behaviour unchanged.
- Runtime function patching is an existing repo convention (44 patches on main), not something Phase 14 invented;
  Phase 14 added 19 and guards them with a regression test.

## Verdict

Do not start Phase 14 over. 14a–14e and 14f-1 are sound and need only H1, E1–E3. The extension work (14f-2a to
14f-2c-a) is functionally tested but structurally messy (Q1); it should be consolidated into a small set of clean
migrations before more is built on it. The main branch's own red e2e suite should be fixed separately so future
work has a green baseline.

## Restart plan (replaces the remaining-sessions order)

| Step | What | Who |
|---|---|---|
| R0 | Delete the uncommitted draft `20270108150700_rental_payment_fixes.sql` (its two fixes move into R1). | **Done Dec 12** |
| R1 | Consolidate the extension database work into clean migrations: one for pricing terms + running late, one for extensions (holds, quotes, approval, payments, payouts) with every function written once in full, including the two 14f-2c-a audit fixes and the in-flight reversal fix. Keep the regression test. Full DB suite must pass. | **Done Dec 12** (see below) |
| R2 | Fix H1, E1, E2, E3. Full unit suite + full e2e: no new failures vs main. | Copilot (small session) |
| R3 | Session 3b (payments app) on top of the clean base. | Copilot |
| R4 | Sessions 4–9 as planned, each ending with the full unit suite. | Copilot |
| R5 | Separate branch from main: fix the 18 pre-existing e2e failures. | Copilot |

## R1 result (Dec 12, 2026)

- `20270108150300_rental_extensions.sql` replaces `rental_changes`, `rental_reservations`, `rental_approval`,
  `rental_payments`. A full catalog comparison (every function body and permission, column, constraint, index,
  trigger, policy, table grant, RLS flag) showed the consolidated file produces an **identical** database.
- `20270108150400_rental_payment_fixes.sql`: rental share reduced by every non-extension refund (pre-Phase-14 rule);
  extension refunds after payout claw back from that extension's transfer only; a failed payout cancels its unsent
  clawbacks (claim_due_transfers already recomputes from refunds, so a still-queued clawback would recover the same
  refund twice — this also applied to rental shares before Phase 14).
- H1 fixed (`viewer_has_blocked` added to the reviewed anonymous list with its reason).
- Full unit + DB suite: **1310 / 1310 passed**; `q:types` and `q:lint` clean.
- Process: CLAUDE.md now requires the full unit suite at the end of every session.
