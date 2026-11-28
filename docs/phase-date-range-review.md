# Date-range calendar review

**Built**
- `src/lib/dates/range.ts`: pure range logic (selection, disabled reasons, length = return − pickup, min 1 like the quote).
- `src/components/ui/calendar.tsx`: shared one-month grid (arrows, Sun–Sat, roving keyboard, Page Up/Down, 44px days, token colours).
- `src/components/ui/date-range-picker.tsx`: trigger ("Fri, Dec 18 - Fri, Dec 25" + "7 days"), popover from md up, bottom sheet below, Clear/Done.
- Used in booking card, review page, search filters, hero. Owner `BlockedCalendar` restyled on the same grid; still single-day toggle.

**Tests to run**
- `pnpm q:unit:file src/lib/dates/range.test.ts` (passes), `src/components/owner/blocked-calendar.test.ts`.
- e2e: `e2e/listing.spec.ts`, `home.spec.ts`, `search.spec.ts`, `owner-wizard.spec.ts` (new `pickRange` helper in `e2e/helpers.ts`).

**Decisions**
- Blocked days and max length come from the server (`blockedRanges`, `maxRentalDays`). There is no server minimum, so `minDays` is supported but unused.
- Disabled range days use `aria-disabled` so a tap shows why (e.g. range spans an unavailable day).
- A range commits when the second day is clicked; Done only closes.
- Hero's "choose both dates" error can no longer occur; its e2e check was removed.

**Open**
- e2e was not verified here: Playwright serves a stale `next start` build. Rebuild, then run the specs above.
- Review-page date change updates URL via `replaceState` and resets delivery slots.

## Availability follow-up
- Migration `20261216120000_listing_unavailable_days.sql`: `listing_unavailable_days(target, qty, from, to)` counts confirmed bookings, unexpired holds, auction reservations and owner blocks; a day is unavailable when fewer than `qty` units are free.
- `GET /api/listings/:id/availability?qty=`; `useAvailability` refetches on open and when quantity changes. Used by booking card and review page.
- The return day may be unavailable (rental ends the day before, as in the quote); labelled "return only".
- Tests: `supabase/tests/bookings.test.ts` (new describe), `src/app/api/listings/[id]/availability/route.test.ts`, `range.test.ts`. Mock server returns owner blocks only.
