# Phase 14v-3b review

- Blocked before implementation: the earnings page has separate Upcoming, Scheduled, On hold and Paid out buckets, but no definition of "earned" or the date on which those amounts are earned. Its last-30-days figure is explicitly paid out, based on transferred amounts less reversals. Treating it as earnings would exclude earnings awaiting payout.
- Decision needed: define which earnings buckets and date determine calendar-month earnings, including held and unpaid earnings. No activity-overview RPC, API, UI or gap-row changes were made.
- Tests to run after implementation: the new PGlite activity-overview test and touched Activity e2e specs, preceded by `pnpm build:e2e`; then `pnpm q:types`, `pnpm q:lint` and `pnpm lint:classes`. Capture populated prototype/app parity at 375 and 1280 pixels.
- This session: `pnpm q:types` and `pnpm q:lint` passed; `pnpm lint:classes` reported 82 existing findings. No build, screenshots or behavior tests ran because implementation is blocked.
- UI checklist: no UI changed; populated states, retry, target sizes, motion and accessibility remain unverified. Claims shortcut still opens Help.
