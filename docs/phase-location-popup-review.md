# Phase: location-declined popup — review

**Built:** "Where should we look?" popup (`location-prompt.tsx`) matching `public/ybuy-location-declined-prototype.html`. It is a card at 600px and wider, and a bottom sheet below that. Also: the `LocationProvider` context, `/api/location` (GET/POST/DELETE), a shared `LocationPicker`, the header location chip and card, a filters Location field, account "Clear recent places", and the privacy sentence. Migration `20270102120000_location_recent_places.sql` adds the config defaults, `profiles.recent_places`, and the remember/merge/clear RPCs. The global `::selection` green is removed.

**Tests:** `src/lib/location/places.test.ts`, `supabase/tests/recent-places.test.ts`, `e2e/location-popup.spec.ts`, `e2e/home.spec.ts`.

**Decisions:** No popup for signed-in visitors. People see city names only, never ZIPs. A typed ZIP or a GPS fix is named via Google Text Search (`fetchZipCity`); if the lookup fails, the ZIP is shown. GPS feeds Recent only. With no fallback place, the popup can't be dismissed. Closing fades out, or slides down on phones.

**Open:**
- In `e2e/search.spec.ts`, the distance tests fail because their scoped option lookup misses the portalled list. These are pre-existing edits.
- The heart test is flaky.
- In `hardening.test.ts`, four flag and referral functions are unreviewed for anon.
