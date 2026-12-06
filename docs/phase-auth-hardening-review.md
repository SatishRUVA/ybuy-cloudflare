# Auth hardening review

## Built
- Turnstile protects renter, owner, and staff email-code/link requests; tokens are reset after use.
- A Supabase Before User Created hook blocks maintained disposable domains for new accounts.
- Updated the sign-in email copy and mocked Turnstile in E2E.

## Decisions
- OAuth initiation has no CAPTCHA; providers handle their own bot protection.
- Enable CAPTCHA and the database hook in Supabase Dashboard before launch; see auth setup.
- Local Supabase uses Cloudflare's public test keys. Existing accounts can still sign in.
- Refresh the pinned domain list by generating a new migration, never by editing an applied one.

## Tests
- Six staged unit/database files passed (46 tests): auth API, staff auth, error
  mapping, Turnstile widget, staff sign-in form and disposable-email hook.
- Staged `q:types` and `q:lint` passed.
- `e2e/auth.spec.ts`: 21 cases passed in the full run; the remaining signed-in
  redirect case passed in isolation after correcting the dev harness's origin.
  No passing cases were rerun.

## Validation decisions
- Next's `NextURL` normalizes loopback IPs to `localhost`. The isolated dev
  harness consistently uses localhost for browser, app and OAuth origins so
  middleware redirects cannot strand host-scoped session cookies.
- Root-URL assertions now use Playwright's configured base URL. No production
  middleware change was needed; the ineffective trial change was removed.
- The harness warms the search route before readiness to avoid cold dev RSC
  navigation stalls.

## Remaining
- Enable CAPTCHA and the signup hook in the appropriate hosted dashboard
  before launch. No hosted configuration or migration was changed here.
