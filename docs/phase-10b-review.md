# Phase 10b review: support, settings, account deletion, legal

## Built
- Migration `20261212120000_support_account_deletion.sql`: `support_requests`, `submit_support_request` (party check, rate limit), cron claim/mark functions, `platform_config.support_email` (+ limits), `profiles.deleted_at`, `account_deletion_blockers`, `my_deletion_blockers`, `delete_my_account`; deleted members have no public profile.
- `/help` (FAQ, contact form, "Report a problem" via `?booking=`), link on both booking views; `/account` (profile, notification prefs link, sign-in methods, Stripe Express link, delete); `/legal/terms` and `/legal/privacy` marked placeholders; footer links fixed.
- Support email delivery added to the email cron (waits until customer emails are drained).

## Tests
- DB: `supabase/tests/support-deletion.test.ts`. Unit: `src/app/api/support/routes.test.ts`.

## Decisions
1. Contact form needs sign-in (no anonymous spam path). Set the address: `update public.platform_config set support_email = '...'`.
2. Deletion keeps messages, bookings and ledger; auth user is renamed, banned, signed out.
3. Sign-in methods are shown, not edited (linking more providers needs Supabase manual-linking config).

## Open
- Legal text needs counsel. Re-signing up with the same Google account after deletion is blocked (see api-gaps).
