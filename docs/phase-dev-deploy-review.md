# Dev deployment review

## Live
- Deployed committed application `5b9056b` to [YBuy](https://ybuy-cloudflare.vercel.app), backed only by dev Supabase `pchowdsutookdorsprec`. Actual production `xwmnfnhnnxxaarbfkqrp` was untouched.
- Applied migrations 1208-1213. Provisioned a generated, stable phone HMAC key in Vault without exposing it, plus the dev-only OTP marker.
- Enabled the disposable-email hook; email codes are six digits and SMS resend is 60 seconds. The checked-in local Auth config was never pushed.
- Configured the explicit dev test-OTP flag and permitted Cloudflare test site key in Vercel Production/Preview. Supabase CAPTCHA enforcement remains off.

## Verification
- Vercel reports READY; home returns HTTP 200.
- User completed the live email round-trip in the browser. Confirmed authenticated account UI and a dev-project session cookie, with no production-project cookie.
- Confirmed the live phone test hint, dev test-number normalization, reward ineligibility, HMAC readiness, and signup cron.
- Prior full suites: 589 database tests and 1,204 unit tests passed. New focused tests: 50 tests; hosted uniqueness regression: 14 database tests. Staged and final worktree types/lint passed.

## Decisions and remaining
- Test phones never claim or earn signup credit, even if rewards are enabled.
- Before real CAPTCHA enforcement, replace the test widget key with a real key and configure its matching secret; test keys are for dev only.
- Manual deployment only; no Git push. Booking-mode and unrelated working changes remain uncommitted and undeployed.
