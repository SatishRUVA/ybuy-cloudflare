# Staff audit volatility review

## Built

- Marked audited staff read RPCs volatile so PostgREST permits their audit writes.
- Preserved function bodies, permissions, MFA and audit behavior.
- Added a regression checking audited functions' volatility.

## Tests

- `pnpm q:unit:file supabase\tests\control-rewards.test.ts`
- `pnpm q:types`
- `pnpm q:lint`
- Local PostgreSQL reproduced the read-only error; a rolled-back migration test
  verified successful configuration access, MFA refusal and their audit records.

## Decisions and open questions

- The configuration RPC matches the reported failure, but the live failing request
  has not been independently identified.
- Both the preceding JPEG storage migration and the volatility migration were
  applied to ReYbuy after approval; a dry run confirms it is up to date.
- Verify live sign-in and the approved AI model change after deployment.
