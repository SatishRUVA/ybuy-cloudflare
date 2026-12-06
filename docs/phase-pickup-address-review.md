# Pickup address review

## Built

- Removed the delivery-window hint while retaining the window preview.
- Address selection fills hidden address details and editable-on-request public
  neighborhood and pickup area; manual address correction remains available.
- Parallelized caller identification with configuration loading and fixed
  autocomplete searches and stale detail responses after an edit.

## Tests

- `pnpm q:unit:file src\components\owner\step-handoff.test.tsx`
- `pnpm q:unit:file src\components\ui\address-autocomplete.test.tsx`
- `pnpm q:unit:file src\app\api\places\routes.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and open questions

- Production autocomplete measured 1.7 seconds cold and 0.4 seconds warm before
  deployment, versus 1.0 seconds on the first request and 0.46 seconds warm after
  deployment; these small samples exclude the configured 250 ms debounce.
- The handoff test initially lacked the Radix `ResizeObserver` stub; it passed
  after adding the existing test convention.
- Current UI requires a Google selection with read-only public location fields;
  the manual-address database path remains for compatibility. Booking address
  display/schema now handle the database's nullable city/state.
- Isolated staged address cases, autocomplete, API routes and database listing
  tests passed. Window-removal assertions belong to the later handoff feature
  and are excluded from this commit. Staged types/lint passed after restoring
  missing dependencies and disabling validation-time dependency auto-sync.
