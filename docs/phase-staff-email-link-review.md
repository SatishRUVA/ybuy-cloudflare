# Staff email-link sign-in review

## Built

- Staff email links return to the correct portal and continue to authenticator verification.
- Token-hash links are verified before MFA; role checks and sign-in audit remain required.
- The email screen also supports existing one-time codes.
- Added Google sign-in for staff when enabled in app configuration; MFA and role checks remain.
- Kept staff OAuth callbacks on the sign-in page until the browser exchanges the code.

## Tests

- `pnpm q:unit:file src\components\portal\staff-sign-in-form.test.tsx`
- `pnpm q:unit:file src\lib\api\staff-auth.test.ts`
- `pnpm q:unit:file src\lib\supabase\middleware.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and open questions

- Default Supabase links require the requesting browser; token-hash templates support another browser.
- The hosted sign-in fix was deployed, but the live email-link retry hit Supabase's two-email-per-hour limit.
- The hosted AI model still needs its approved configuration change and an end-to-end retry.
- Source changes remain uncommitted; a later Git deployment can replace the deployed fix.
- Google OAuth requires the staff member's existing account and an allowed callback URL.
