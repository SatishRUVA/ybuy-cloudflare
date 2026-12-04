# Phase 13e review — customer profile

## Built
- `supabase/migrations/20261230120000_customer_profile.sql`: config-backed device/note/timeline limits; `user_devices`, `user_sign_ins`, append-only `staff_customer_notes`; card/bank fingerprint columns on existing payment tables; device codes added to `public_code_used()`.
- RPCs: `staff_customer_profile`, `staff_customer_timeline`, `staff_customer_linked`, `staff_reveal`, `staff_open_messages`, `staff_add_note`, `staff_queue_email`, `record_user_device`. All staff reads/writes call `staff_assert()` first and audit masked reads, raw reveals, message opens and refusals.
- Profile returns camelCase JSON with `overview`, automatic `signals`, `recentBookings`, `moneySummary`, `support` and `linked`. Reveal and message access require a reason, a confirmation code and fresh TOTP. Emails are queued only; no provider call or key is in the database.
- UI: `src/app/admin/customers/[id]/page.tsx` and `src/components/portal/customer-profile-view.tsx` render the profile, timeline, linked accounts, notes and audited reveal/message/email actions behind `GatedPortalPage`.

## Test files
- `pnpm q:unit:file supabase/tests/customer-profile.test.ts` — 7 passed.
- `pnpm q:unit:file src/components/portal/customer-profile-view.test.tsx` — 4 passed.

## Decisions
- AAL2/re-auth use signed JWT claims (`aal`, `amr[].timestamp`); the confirmation code is an audited operator action, not a second factor.
- `claim_notification_emails()` was replaced to carry the four staff kinds while preserving existing payloads and `extra_emails_since` slack.
- Linked accounts match opaque fingerprints/phone; every matched value is masked unless explicitly revealed.

## Open questions
- Client sign-in still needs to call `record_user_device()`; the profile screen already supplies the confirmation-code field on Reveal/message actions.
