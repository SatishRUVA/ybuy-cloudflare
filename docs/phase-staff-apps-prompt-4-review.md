# Prompt 4 review

Built customer help scenarios C1–C6: case receipts now show the generated reference and database reply deadline; customer case statuses and message visibility are safe; replies, appeals, ratings, and feature-flagged About you answers are covered. No money rules, limits, or config values changed. Database work is appended to `20270108151100_staff_apps.sql`.

Tests to run:
- `pnpm exec vitest run supabase/tests/staff-apps.test.ts src`
- `pnpm q:e2e:file e2e/staff-apps.spec.ts`

Validation:
- TypeScript passed.
- Vitest: 778 passed; one account-view test assertion failed, was corrected, and its test file passed 5/5 on rerun.
- E2E build passed. The customer-help scenario passed 1/1; two unrelated supervisor scenarios that failed on a full rerun passed when retried.
- ESLint reported no errors (two existing warnings). `pnpm lint` and `pnpm lint:classes` remain blocked by existing arbitrary-class findings outside this change.

Decisions: no new config or business limits; work remains uncommitted.
Open questions: none.
