# YBuy

Next.js 15.5 (pinned) + TypeScript strict + Tailwind v4 tokens + Radix/cva components in src/components/ui.
Supabase (Auth, Postgres + PostGIS, Realtime, Storage). Stripe Checkout + Connect. Cloudflare Workers via OpenNext. pnpm. Develop in WSL 2.

Commands: pnpm dev | pnpm test | pnpm test:e2e | pnpm test:guard | pnpm lint | pnpm typecheck

## Rules
- The server decides prices, fees, tax, holds, bids, availability and PINs. The UI only formats.
- Never hardcode prices, fees, categories, limits or statuses in components. Read from config tables or services.
- Components never import from src/lib/fixtures.
- Never expose the service-role key to the browser.
- Do not touch /design.
- Context for each phase is in docs/phase-*-review.md. Read the latest one instead of re-exploring the repo.
- One account, two capabilities (renter, owner). The Renting/Owning switch changes UI only, never permissions.
- Server rules: users cannot book their own listings or bid on their own auctions. Ratings are kept per role. Renter payments and owner payouts are separate flows. Owners must finish Stripe Connect onboarding before a listing is published (drafts allowed).

## Working rules (token budget)
- One phase or sub-phase per session.
- While working, run only related tests. Full suite, Lighthouse and screenshots once at the end of a phase.
- Do not re-read unchanged files.
- If the same problem fails twice, stop and report.
- Progress updates: one line. Final report: under 300 words.
- At the end of every phase or sub-phase, write docs/phase-<id>-review.md (under 300 words): what was built, files changed, decisions, open questions.

## Quiet commands (use these, not the verbose ones)
- `pnpm check`: types, lint, unit, guard, class check. One line per step; full logs in .logs/<step>.log. Run once before finishing.
- `pnpm check:e2e`: e2e build + Playwright, summary only. Run once at end of a phase.
- While working: `pnpm q:types`, `pnpm q:lint`, `pnpm q:unit:file <path>`, `pnpm q:e2e:file <spec>`.
- Never run `pnpm test`, `pnpm lint` or `pnpm test:e2e` directly. On failure, read only the failing excerpt or grep .logs/*.log; never cat a whole log.
- Do not paste or re-read build output; only report PASS/FAIL and the first error lines.

## Test and build output (token budget)
- Never print full test, lint or build output. Use the q:* scripts or pnpm check, which print summaries; read .logs/*.log only for a specific failure, and only the relevant lines.
- While working: run only the test file for the code you changed (q:unit:file, q:e2e:file), desktop project only.
- Do not run next build or the full e2e suite during a phase. Run pnpm check and pnpm check:e2e once, at the end.
- Do not re-run a passing suite. After a fix, re-run only the failing test.
- A flaky test that passes on rerun: note it in the review doc, don't investigate further.
- Do not run Lighthouse or screenshots unless the prompt asks.

## Compact instructions
Keep decisions, files changed, failing tests and errors. Drop full logs and file contents already on disk.