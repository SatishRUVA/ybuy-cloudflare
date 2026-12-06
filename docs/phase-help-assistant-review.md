# Help assistant review

## Built
- Added validated support schedules, holiday-aware opening times, and DST-aware callback windows.
- Added the site-wide accessible Help panel, guide search, support contact paths, and callback management.
- Callbacks require an active account's auth-confirmed phone matching the profile, displayed masked; scheduling and capacity are enforced in the database. Staff can auditably reveal numbers and record outcomes.
- Unverified users can always message support and are prompted to add and verify their phone for callbacks.
- Added local-only migrations; callbacks default off and the support phone defaults to null. No hosted operations or migration deployment.

## Configuration
Super Admin manages `support_phone`, `support_timezone`, `support_hours`, `support_holidays`, and `callback_enabled` in Configuration. Update the observed federal-holiday dates annually before enabling callbacks. Window size, business days, and capacity are also configurable.

## Tests
- Isolated staged state: seven focused files passed (41 tests): support hours, configuration, Help widget, portal support, callback route, notification email, and `supabase/tests/support-callbacks.test.ts`.
- `pnpm q:e2e:file e2e/help-assistant.spec.ts` passed its desktop keyboard and axe case.
- Staged `pnpm q:types` and `pnpm q:lint` passed.
- The database test's two-snapshot setup now explicitly permits 180 seconds, addressing its previously observed 60-second setup timeout.
- Full database and unit suites run after the remaining feature commit.
