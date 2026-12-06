# Dev phone OTP review

## Built
- Shared exact-project allowlist for startup/config SMS guards and the phone UI; `NODE_ENV` does not grant exceptions. Production `xwmnfnhnnxxaarbfkqrp` and lookalike hosts remain blocked.
- Dev-only phone-step instructions and normalization for the three configured fictional numbers.
- New migration accepts those numbers only with the dev Vault marker, preserves active-account uniqueness, and never awards or reserves signup credit for test phones.

## Decisions
- Chose RPC eligibility exclusion, not reliance on `rewards_enabled=false`. Test numbers cannot earn deferred credit after rewards are enabled.
- Real-US validation and lifetime HMAC reward claims remain unchanged. Production receives no dev marker.
- Deployment uses committed changes only; booking-mode and unrelated working changes remain excluded. The local Auth config is never pushed.

## Test files
- `src/lib/auth/sms-config.test.ts`
- `src/lib/api/phone.test.ts`
- `src/components/onboarding/phone-verification.test.tsx`
- `supabase/tests/verified-phone-rewards.test.ts`
- Staged types and lint.
- Isolated staged state passed 50 tests across the four files, types, and lint. A test-only `NODE_ENV` literal typing error was corrected; passing tests were not rerun.

## Deployment
- Pending staged validation, Vault prerequisites, committed migrations, disposable-email hook, Vercel deployment, and live email verification.
