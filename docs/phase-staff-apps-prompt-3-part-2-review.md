# Staff apps Prompt 3 part 2 review

## Built

- Added Admin marketplace, moderation, categories, promotions, demographics, roles, switches, health, privacy, messages and activity screens.
- Added template version history and restore-as-new-version, plus category ID-check thresholds on the overview.
- Moderation reads listing decisions from `listing_review_events`; all changes remain uncommitted.

## Tests

- `pnpm exec tsc --noEmit -p .` passed.
- `pnpm exec vitest run supabase/tests/staff-apps.test.ts supabase/tests/listing-rules-v2.test.ts` passed: 82 tests.
- `pnpm build:e2e` passed; the focused Admin E2E scenario passed.
- ESLint reported no errors. `pnpm lint` and `pnpm lint:classes` remain blocked by 81 existing arbitrary classes in unrelated files.

## Decisions and open questions

- The discount ceiling stays at the configured value (up to 99%, set by migration 20270103120000_discount_max_99); the Admin form accepts 1–99%. The prototype's 90% was sample data.
- The Reviews tab shows the latest 200 listing review events. The schema has no photo-review hold status, so the Photos tab remains empty until such data exists.
