# Phase time-display review

**Built**
- `src/lib/time/format.ts`: formatTime/Date/DateTime/Range/Relative/Utc, `tz` + `showZone` (`true`/`"auto"`), IANA validation, profile → listing → America/Chicago fallback. `useViewerTimeZone` (null during SSR).
- `<LocalTime>` (SSR shows labelled UTC, client switches to the viewer zone, no hydration warnings) and `<AdminTime>` (local + zone, UTC tooltip; CSV copy exports UTC ISO). All admin portal tables/audit logs use it.
- Handoff windows/deadlines, bids, payments, requests, reviews, disputes and help callbacks migrated; hard-coded "CT" removed.
- Migration `20270106122000_profile_time_zone.sql`: `profiles.time_zone`, `set_my_time_zone` (saves the browser zone when it differs, IANA-validated), email payloads gain `timeZone`, `listingTimeZone`, `holdExpiresAt`; handoff/delivery window payloads gain the listing `timezone`. `getViewer` reports the zone at most once per browser session (sessionStorage).
- Emails: refund prints the hold end in the recipient zone + abbreviation; ops/support print desk time + exact UTC.

**Tests**: `src/lib/time/format.test.ts`, `src/components/ui/local-time.test.tsx`, `src/lib/notifications/email.test.ts`.

**Grep audit (remaining direct formatting, acceptable)**
- `YYYY-MM-DD` calendar dates formatted in UTC (listing-card, owner/*, booking-card, format-range, booking/format, calendar, date-range-picker, blocked-calendar, listings/[id], email `longDate` via `formatCalendarDate`): dates have no zone.
- `support-hours.ts`: schedule maths, not display. `localTodayIso`/pickers: client "today". Footer year. `toLocaleString()` on a count.

**Decisions**: Stripe `custom_text` is not used anywhere, so nothing to change.

**Open questions**
- Owner handoff hours / delivery windows (`HH:MI`) show the listing abbreviation when the viewer is elsewhere (`formatWindow`, `<ListingWindow>`, `<HandoffSummary>`); the e2e mock doesn't send `timezone` yet, so it shows none there.
- Migration not run against a database in this session (local Supabase was down).
