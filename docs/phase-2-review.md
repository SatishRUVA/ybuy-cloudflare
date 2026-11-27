# Phase 2 review: sign-in and onboarding

Status: **ready for review**. Screenshots: `docs/screenshots/phase-2/`. Setup steps: `docs/auth-setup.md`.

## What was built
| Scope item | Where |
|---|---|
| 1. Google, Facebook, email (**passwordless link + 6-digit code**, recommended); Apple a disabled config option | `src/components/auth/*`, `src/lib/api/auth.ts`, config `auth.providers` |
| 2. Callback + confirm routes, `@supabase/ssr` sessions, protecting middleware with return URL | `src/app/auth/callback`, `src/app/auth/confirm`, `src/middleware.ts` → `src/lib/supabase/middleware.ts`, `src/lib/auth/{routes,redirect}.ts` |
| 3. Fixture user removed. Dev-only mock behind `NEXT_PUBLIC_DEV_MOCK_SESSION=1`, compiled out of production builds | `src/lib/api/viewer.ts`, `scripts/verify-dev-mock-guard.mjs` (`pnpm test:guard`) |
| 4. Account linking: same verified email → same account; unverified duplicate → removed, user told to use their original method | `src/lib/auth/post-sign-in.ts`, `account_email_conflict()`; rule in `docs/auth-setup.md#account-linking` |
| 5. Onboarding (00b) with email verification instead of SMS: name, photo (browser-compressed, 1), city + ZIP, terms + privacy | `src/components/onboarding/*`, `src/lib/images/compress.ts` |
| 6. One profile, renter + owner capability; Renting/Owning switch persisted in `profiles.active_mode` | `ModeSwitch`, user menu, `use-account-mode.ts`; nav "Activity" follows the mode |
| 7. `profiles` + `avatars` migrations with RLS, plus RLS tests | `supabase/migrations/*`, `supabase/tests/rls.test.ts` (PGlite, runs in `pnpm test`), `supabase/tests/database/*.test.sql` (pgTAP) |
| 8. Loading/error/validation states incl. cancelled OAuth, expired/used links, already-used email | `src/lib/auth/errors.ts` (single copy source) + e2e |
| 9. Service-role key server-only (`server-only` guard); all keys from env | `src/lib/env.server.ts`, `src/lib/supabase/admin.ts`, `.env.example` |
| 10. Unit + Playwright (mocked provider round-trip) + axe on every new page | `e2e/auth.spec.ts`, `e2e/onboarding.spec.ts`, `e2e/mock-supabase/server.mjs` |
| 11. Dashboard setup for Google, Meta, Supabase, Cloudflare | `docs/auth-setup.md` |

## Quality gates
| Gate | Result |
|---|---|
| TypeScript strict, ESLint, Prettier, class guard | clean |
| Vitest (incl. 21 RLS tests on real Postgres via PGlite) | 83/83 |
| Playwright at 390 + 1280 (incl. axe on `/sign-in`, `/onboarding`, `/owner`) | 64/64 |
| `pnpm test:guard` (dev mock absent from a prod build made with the flag on) | passes; verified it fails if the guard is removed |
| Lighthouse accessibility `/sign-in`, `/onboarding` (mobile + desktop) | 100 / 100 / 100 / 100 |
| OpenNext build + `wrangler dev` (workerd): protected routes redirect, callback/confirm error paths | passing |
| Worker bundle | 6.9 MiB raw / 1.45 MiB gzip |

## Decisions taken. Please check.
1. **Passwordless email** (link + code) instead of email + password. Reasons and the Resend trade-off
   are in `docs/auth-setup.md#why-passwordless`.
2. **Onboarding follows screen 00b's single-page checklist**, not a multi-step wizard. Required: verified
   email, first + last name, city + ZIP, terms. **Photo is optional ("Recommended")**: the check shows
   as Optional and finishing is allowed without it. Easy to make required if you prefer.
3. **Removed from 00b**: phone/SMS (decision 7), the "name matches government ID" checkbox (no ID
   verification in scope), the short bio (not in your list), and welcome points (decision 13).
4. **"I plan to use YBuy for"** (from 00b) sets the initial mode. "Listing my things" starts in Owning
   mode; owner capability (`owner_enabled_at`) is stamped by the database the first time a user switches
   to Owning. Stripe Connect is not part of onboarding.
5. **Server-stamped fields.** Clients can't write `terms_accepted_at`, `onboarding_completed_at` or
   `owner_enabled_at` (column privileges); a trigger stamps them. Terms acceptance can't be withdrawn.
6. **Provider buttons are text-only** (no Google/Facebook logos drawn); drop in official assets via the
   `icon` prop (see auth-setup §8).
7. **Sign-in story panel** keeps the Stitch copy but drops the stats row (fake rating, "200 pts", and a
   hard-coded "$15.00"), since business values can't be hard-coded.
8. **Reused magic links** show the "expired" message: Supabase reports used and expired links with the
   same code. The copy says each link works once.
9. **Protected links aren't prefetched** (`prefetch={false}`): avoids a session lookup per hover/viewport
   on Workers and avoids caching signed-out redirects. Sign-in/out and onboarding completion do a full
   page load for the same reason.
10. **Dashboards** `/activity` and `/owner` are placeholder pages (Phase 7) so the mode switch and the
    redirects have somewhere real to land.

## Known gaps / follow-ups
- Unread counts are 0 until `GET /me/summary` exists (api-gaps).
- Legal pages and account deletion are missing (needed for Facebook Live mode).
- Mobile Lighthouse performance: `/sign-in` 68, `/onboarding` 76 (throttled). Main cost is supabase-js
  in the first load (~245 kB). Planned: lazy-load the auth client on the sign-in page, then a perf
  pass in Phase 3.
- `wrangler dev` shows `localhost` in middleware redirect URLs (local proxy quirk; production uses the
  real host).
