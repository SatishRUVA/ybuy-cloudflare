# YBuy: peer-to-peer rental marketplace (web)

Next.js 15 (App Router) · TypeScript strict · Tailwind v4 · Radix/shadcn-style UI · TanStack Query ·
Zod · React Hook Form · Supabase · Vercel (Node runtime) · Vitest · Playwright · pnpm.

Design source: `design/stitch/` (Google Stitch exports + `reference-390.png` / `reference-1280.png`
renders). Treat them as visual reference only. Audit and decisions: `docs/phase-0-audit.md`.

## Setup (WSL 2)

```bash
corepack enable && corepack prepare pnpm@12.23.0 --activate
pnpm install
cp .env.example .env.local   # fill in Supabase vars, see docs/auth-setup.md (payments: docs/payments-setup.md)
# no Supabase yet? NEXT_PUBLIC_DEV_MOCK_SESSION=1 gives a fake signed-in user in `pnpm dev` only
pnpm dev                     # http://localhost:3000, gallery at /dev/ui
```

Clone/keep the repo inside the WSL filesystem (e.g. `~/code/ybuy`), not under `/mnt/d/…`: file watching
and installs are far faster there.

### Local Supabase: Vault secrets for handoff (Phase 8a)

Handoff PINs and the every-minute jobs read three Vault secrets. Without `handoff_pin_key` the PIN
screens fail with `pin_key_missing`; without `app_base_url` and `cron_secret` the jobs (holds, handoff
states, unresolved handoffs) simply do nothing. Create them once per local database (`supabase start`,
then the SQL editor in Studio at http://127.0.0.1:54323, or `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres`).
Values are never committed.

```sql
-- Where pg_net (inside the Supabase container) reaches `pnpm dev` on your machine:
select vault.create_secret('http://host.docker.internal:3000', 'app_base_url');
-- HMAC key for PIN hashes: any random string of 16+ characters.
select vault.create_secret('local-handoff-pin-key-change-me-0123456789', 'handoff_pin_key');
-- Same value as CRON_SECRET in .env.local (the jobs send it as a bearer token):
select vault.create_secret('<your CRON_SECRET>', 'cron_secret');
```

On Linux Docker Engine without Docker Desktop, `host.docker.internal` may not resolve; use the host's
bridge address (often `http://172.17.0.1:3000`) instead. To change a value later:
`select vault.update_secret(id, '<new value>') from vault.secrets where name = 'app_base_url';`. To run the
jobs by hand instead of waiting a minute:
`curl -X POST -H "authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/handoffs` (and `/api/cron/holds`).
Changing `handoff_pin_key` invalidates every PIN issued before; they expire within the hour anyway.

## Scripts

| Command                                                | What it does                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm build` / `pnpm start`               | Next.js                                                                                              |
| `pnpm lint`                                            | ESLint + `scripts/check-classes.mjs` (no arbitrary Tailwind values / raw hex)                        |
| `pnpm typecheck` · `pnpm format` · `pnpm format:check` |                                                                                                      |
| `pnpm test`                                            | Vitest unit tests, incl. row-level-security tests on PGlite (`pnpm test:db` for just those)          |
| `pnpm build:e2e && pnpm test:e2e`                      | Playwright at 390 px and 1280 px against the in-memory Supabase mock (`e2e/mock-supabase`, port **55321** by default so it never collides with a local `supabase start` on 54321; override with `MOCK_SUPABASE_PORT`, and rebuild with a matching URL), with axe |
| `pnpm test:guard`                                      | Proves the dev-only mock session is compiled out of production builds                                |

## Build order (12 phases)

0 audit · 1 foundation and shell · 2 sign-in and onboarding · **3 discovery** (3a data model and
RLS, then search and listing pages) · 4 booking + Stripe redirect · 5 bidding · 6 owner listing
wizard · 7 dashboards · 8 handoff, messaging, notifications · 9 Stripe Connect, payouts, refunds ·
10 reviews, wishlist, requests, support, settings · 11 testing and launch · 12 listing rules v2
(**done**: 12a database, 12b wizard, 12c live screen and bidding, 12d fixes, e2e and seed).

## Rules of the codebase

- **Listing rules** (window, discounts, handoff, bidding, payouts timing): `docs/listing-rules.md`,
  reference UI `public/ybuy-list-item-prototype.html`. Phase 12 is done: plan in `docs/phase-12-plan.md`, reviews in `docs/phase-12*-review.md`.
- **No business logic in the UI.** Prices, fees, tax, holds, availability, bidding state, limits:
  everything comes from typed services in `src/lib/api/*` (Zod-validated). Missing endpoints are stubbed
  and listed in `docs/api-gaps.md`.
- **Fixtures** live only in `src/lib/fixtures` (`TODO-REMOVE`). ESLint blocks importing them outside `src/lib/api`.
- **Tokens only.** Colours, type, radii and shadows are defined in `src/app/globals.css`; Tailwind
  defaults are reset. Need a new value? Add a token.
- **Accessibility.** 44 px targets, visible focus, selection never by colour alone, `role="switch"`
  toggles, labelled fields (`FormField`). axe runs in e2e.
- **Auth.** Supabase via `@supabase/ssr`; the service-role key is server-only (`src/lib/env.server.ts`).
  Database changes go in `supabase/migrations` with RLS and tests in `supabase/tests`. Setup: `docs/auth-setup.md`.
- **Vercel Node runtime.** Middleware (`src/middleware.ts`) runs on Node.js (`runtime: "nodejs"`). Deploy steps: `docs/runbook.md`.
