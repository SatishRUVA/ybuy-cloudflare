# Phone verification review

## Reused
- Existing onboarding phone step, six-digit code screen, 60-second resend and
  three-attempt UI; config-driven skip confirmation and profile reward prompt.
- Existing Supabase phone-change API, US/NANP validation, transactional reward
  ledger, lifetime HMAC claims, auth phone uniqueness and deletion handling.
- Existing callback flow and local SMS test configuration.

## Reconciled
- Phone migrations no longer require callback RPCs; callbacks independently
  require an auth-confirmed phone matching the profile.
- Pending rewards require the same verified phone as the original reservation.
- Hosted real-SMS startup does not apply local Auth config; environment test-OTP
  flags always fail outside loopback, including when another alias is empty.
- Explicit `--config` checks refuse local OTP configuration for hosted targets.

## Decisions
- Rewards-off eligibility is reserved and granted on enablement or the five-minute
  cron, only while both email and the reserved phone remain verified.
- Claims survive deletion; credit is rental-only, never cash or payout.
- No hosted changes. Twilio Verify and the stable Vault HMAC secret must be
  configured separately before hosted launch.

## Tests
- `src/components/onboarding/phone-verification.test.tsx`
- `src/components/account/account-view.test.tsx`
- `src/lib/api/phone.test.ts`
- `src/lib/auth/sms-config.test.ts`
- `supabase/tests/verified-phone-rewards.test.ts`
- `e2e/onboarding.spec.ts`
- Staged: five files / 37 tests, types and lint passed. All seven onboarding
  E2E cases passed across the full run and an isolated long-flow retry with a
  120-second dev budget. No passing cases were rerun.
