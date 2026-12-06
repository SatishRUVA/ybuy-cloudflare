# Phone MFA review

## Cause
- Live Auth returned HTTP 401 `insufficient_aal`: an account with enrolled MFA cannot update its phone from an email-only AAL1 session. The generic phone error hid this requirement.

## Built
- Added an existing-authenticator step when phone request/verification requires MFA, with focused input, explicit errors, and retry after successful session elevation.
- SMS attempts remain separate from authenticator errors.
- Hid the dev SMS hint during MFA and clarified that the authenticator-app code is required; `000000` is only the subsequent SMS test code.
- Reused the staff challenge-and-verify operation through a shared helper, preserving the staff API export.
- No factor enrollment/removal, MFA bypass, database migrations, or actual-production changes.

## Test files
- `src/lib/api/phone.test.ts`
- `src/components/onboarding/phone-verification.test.tsx`
- `src/lib/api/staff-auth.test.ts`
- Staged types and lint.
- Isolated staged state passed all 33 tests, types, and lint. A test-only import lint error was corrected without rerunning passing tests.

## Deployment
- The initial MFA fix is live. Confirmed the authenticator step replaces the generic error. The user tried the SMS test code as TOTP; MFA correctly refused it. Clarification redeployment and real authenticator completion remain pending.
