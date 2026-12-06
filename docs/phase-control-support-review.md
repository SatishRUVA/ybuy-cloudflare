# Control support review

## Built
- Removed the configuration row cap, added server-side search, and grouped support and callback settings separately.
- Added the gated support editor, live schedule preview, and atomic versioned saves with audit reasons.

## Decisions
- Support settings appear in Support and All groups, not Platform.
- Only changed fields are saved; database validation remains authoritative.
- Playwright and local development use the public Turnstile test key; public Next.js variables are also embedded when an E2E build is created.

## Validation
- `pnpm q:unit:file supabase\tests\control-rewards.test.ts` passed.
- `pnpm q:unit:file src\components\portal\control-views.test.tsx` passed after an initial timeout.
- `pnpm q:unit:file src\components\portal\support-config-view.test.tsx` passed three consecutive runs after narrowing dialog queries.
- `pnpm q:types` passed.
- Feature-only ESLint passed.
- `pnpm q:e2e:file auth.spec.ts -g bounces` failed twice waiting for Turnstile; the isolated dev run still showed loading sign-in options. The existing production E2E build predates the key.

## Open questions
- Signed-in E2E remains unverified; investigate sign-in configuration loading before retrying.
