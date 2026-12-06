# Phone reward moment review

## Built
- Forward migration gives verified dev test phones ordinary transactional signup rewards and lifetime claims. Added a private, authenticated ledger receipt; active-phone uniqueness is unchanged.
- Removed the test-OTP startup restriction, retaining exact-dev test hints and fictional-number validation.
- Added config-driven points chip, receipt-gated celebration, focused Continue, one polite announcement, lightweight confetti, and reduced-motion fade.
- Header/account counters share authoritative, user-scoped balances; reward-status retries never resend successful SMS verification. Existing awards do not replay.
- Included the pending MFA/SMS hint clarification.

## Decisions
- Local only: no hosted migrations, settings, deployment, or Git push.
- No rewards-enabling migration. After the next dev deploy, Super Admin enables `rewards_enabled` at `/control/flags`; the exact checklist is in [auth setup](./auth-setup.md).
- Disabled rewards preserve eligibility. Deleted-account phone reuse verifies without another reward; active duplicates are refused.

## Validation
- Focused tests: `verified-phone-rewards.test.ts`, `phone-verification.test.tsx`, `reward-celebration.test.tsx`, `points-balance.test.tsx`, `account-view.test.tsx`, `phone.test.ts`, `rewards.test.ts`, `sms-config.test.ts`.
- Desktop `e2e/onboarding.spec.ts`: phone verification, reward moment and reduced motion.
- Isolated staged types/lint and focused validation pending.

## Open questions
- None. Hosted dev rewards remain unchanged until the documented manual step.
