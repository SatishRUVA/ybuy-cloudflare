# Phase 14v-6 review

- Partial V6: renter booking has an activity bar, progress and two-column detail; owner listings use
  a card grid. Missing metrics and complete aggregates are recorded in [API gaps](./api-gaps.md).
- V5: gallery and detail cards updated; Live bids assertion moved to `/bids`, retaining pickup-only
  copy. Search E2E seeds three coincident results and checks separate pins within map bounds.
- Still open: owner booking timeline and earnings, listing management calendar/settings/bookings,
  earnings chart/table/item/tax redesign and complete action-row parity. Existing owner management
  and earnings pages remain functional but do not match the prototype. The map fallback for a
  viewport too crowded to fit all pins remains.
- `.logs/parity/v6/` has four app captures at 375px only; some were taken before hydration finished.
  Prototype capture failed twice (script scope, then ambiguous sign-in selector); 1280px and
  side-by-side comparison remain open. No visual parity is claimed.
- E2E: search 17 passed; auction 8 passed plus the corrected card case on rerun; handoff 4 passed
  plus 4 extension cases on rerun; booking-cancel 2 passed plus owner case on rerun; owner-dashboard
  7, owner-earnings 2, receipt 2 and listing 8 plus 3 corrected cases on rerun passed. The
  original failures were locator ambiguity or an incomplete mock owner row, not flaky retries.
- Production E2E build, `pnpm q:types` and `pnpm q:lint` passed. `pnpm lint:classes`: 82
  findings, exit 1. Full unit suite was stopped after approximately 10 minutes, incomplete.
- UI checklist: status/count animation, 44px targets, loading feedback, dialog motion and
  reduced-motion/contrast checks remain unverified. No dependencies added.
