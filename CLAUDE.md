# YBuy

Peer-to-peer rental marketplace. One account can rent and own.
Next.js 15.5 (pinned) + TypeScript strict + Tailwind v4 tokens + Radix/cva components in src/components/ui.
Supabase (Auth, Postgres + PostGIS, Realtime, Storage, pg_cron). Stripe Checkout (cards only) + Connect Express. Cloudflare Workers via OpenNext. pnpm.
Dev: Claude Code on Windows (PowerShell). Local Supabase on Podman via `pnpm supabase`. WSL only for `pnpm cf:build`. E2E mock Supabase on port 55321.

## Rules
- The database and server decide prices, fees, tax, holds, bids, availability, refunds, transfers and PINs. Business rules are enforced in the database, not only in app code. The UI only formats.
- Money: integer cents, server-side only, idempotent Stripe calls, every movement recorded in money_ledger. Bookings are confirmed by webhooks, never by browser redirects.
- Never hardcode prices, fees, limits, categories or statuses. Read from config tables or services.
- Components never import from src/lib/fixtures. Never expose the service-role key to the browser.
- Never edit a migration that has been applied to any hosted database; add a new migration.
- Do not touch /design.
- One account, two capabilities (renter, owner). The Renting/Owning switch changes UI only, never permissions.
- Users cannot book their own listings or bid on their own auctions. Ratings are kept per role. Owners can publish without payout setup; Stripe Connect setup is required before the first payout, and earnings are held until then.
- Sign-in: Google and email only. Facebook and Apple stay disabled via config.
- Listing, availability, handoff and bidding rules live in docs/listing-rules.md; the reference UI is public/ybuy-list-item-prototype.html. Never show owners internal value tiers or limits.
- Customer-site redesign: plan in docs/phase-14-plan.md; reference UI is public/ybuy-customer-prototype.html (palette, motion, copy and layouts). Business values still come from the server.
- Phase 14 decisions, working rules and per-session answers: docs/phase-14-decisions.md (read before every Phase 14 session; don't re-ask what it answers).
- UI and motion rules: docs/ui-motion-rules.md (UX laws, motion timing, allowed patterns, button states). Apply them to every customer screen; staff portals use its restrained column.
- Bidding is opened only on live listings, never in the wizard. Auctions are pickup-only.
- Address entry uses the shared AddressAutocomplete component; the Google key is server-only.

## Working rules (token budget)
- One phase or sub-phase per session. Read the latest docs/phase-*-review.md instead of re-exploring the repo. Do not re-read unchanged files.
- If the same problem fails twice, stop and report.
- Progress updates: one line. Final report: under 150 words, decisions and test files only.
- End of every phase or sub-phase: write docs/phase-<id>-review.md (under 250 words): what was built, test files to run, decisions, open questions.

## Tests and output
- End of every session or sub-phase: run the FULL unit suite once (`pnpm q:unit`); cross-cutting tests (security, money checks) only run there.
- While working: run only the test file for the code you changed: `pnpm q:unit:file <path>`, `pnpm q:e2e:file <spec>` (desktop project only), `pnpm q:types`, `pnpm q:lint`.
- E2E always runs against a production build: `pnpm build:e2e`, then `pnpm q:e2e:file <spec>`; rebuild after src changes. Never start `next dev` or your own mock server for tests. A build/compile timeout is not a test failure.
- At the end: run `pnpm q:types` and `pnpm q:lint` once. Do not run `pnpm check`, `pnpm check:e2e`, next build, Lighthouse or screenshots unless the prompt asks; the user runs `pnpm check` / `pnpm check:e2e` (the full unit suite above is the one exception).
- Never run `pnpm test`, `pnpm lint` or `pnpm test:e2e` directly. Never print or re-read full logs; read only the failing lines from .logs/*.log.
- Do not re-run a passing test. A flaky test that passes on rerun: note it in the review doc and move on.

## Compact instructions
Keep decisions, files changed, failing tests and errors. Drop full logs and file contents already on disk.