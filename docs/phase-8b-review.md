# Phase 8b review: messaging and notifications

Typecheck passes. ESLint passes. `lint:classes` reports 7 problems, none in 8b files (the one 8b hit, `max-h-[60vh]`, is fixed).

## Built
- **Migration** `20261206120000_messaging_notifications.sql` (+ `_extension_` Realtime publication):
  - Messaging: threads (one per booking, opened on first use), messages, reads, reports.
  - Notifications: types, event map, notifications, preferences.
  - Critical emails reuse `notification_emails`, so the Resend daily/monthly quota applies.
  - New config columns: `message_rate_limit_per_minute`, `message_max_chars`, `handoff_reminder_hours`.
- **Notifications** come from a trigger on `booking_events`, driven by `notification_event_map` (who, copy). Critical types email once per recipient: hold needs action, handoff reminder, no-show, damage, cancelled, overdue. Preferences control in-app for non-critical types only.
- **Routes:** bookings/:id/messages (GET, POST), messages/:id/report, me/summary, me/notifications (GET, PATCH), me/notification-preferences (GET, PUT).
- **UI:** `/messages` inbox, `/bookings/[id]/messages` (Realtime), `/notifications` with preferences, header counts (summary + Realtime), "Message" links on both booking views.
- The handoffs cron now logs day-before reminders and sends emails.

## Tests to run
- `supabase/tests/messaging.test.ts`, `supabase/tests/notifications.test.ts` (12 pass)
- `src/lib/messaging/redact.test.ts`, `src/app/api/me/summary/route.test.ts`, `src/app/api/cron/handoffs/route.test.ts` (pass)

## Decisions for you
- Preferences live on `/notifications`; there is no account page yet.
- Phone redaction matches 10-digit North American formats only (see phase-8-review).
- Threads are open for any booking past `pending_payment`, including after completion.
- Messages don't create notification rows; they count only in the Messages badge.

## Open
- E2e specs were added in the finish pass.
- No message-report review UI; reports are rows for support.
- Realtime and email delivery are untested against a live project.
