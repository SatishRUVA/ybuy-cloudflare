# Phase 14m review

## Changes and decisions
- Receipt test expects `/owner/become`, matching session 7.
- Replaced the listed arbitrary classes with equivalent tokens, standard utilities,
  or named utilities. Confetti resolves the same six colours from CSS tokens.
- `lint:classes`: **82** findings (93 before; main baseline supplied as 87).
  It still exits 1 for the remaining findings; no unrelated cleanup.
- Hydration passed alone, then failed after search in one worker. Development
  reproduced a listing-page diff under `ListingReport`: client sign-in `<a>`
  versus server `<div dir="ltr" data-orientation="horizontal">`. Root cause
  remains unresolved; only that test is `fixme`, with this evidence.
- Address autocomplete and Places files have no changes in `git log -p main..HEAD`.
  The booking view's only change is a price-summary colour token. Left the
  address failure unchanged. **Main runtime is unverified**: its isolated
  comparison build failed on cross-drive dependency-junction resolution; moving
  the worktree also failed. No claim that the test fails on main.

## Validation
- `pnpm q:types`, `pnpm q:lint`, `pnpm build:e2e`: passed.
- `pnpm q:unit`: 174 files, 1,350 tests passed.
- `pnpm q:e2e:file receipt.spec.ts home.spec.ts booking.spec.ts messaging.spec.ts search.spec.ts`:
  109 passed, 1 failed (booking Google attribution), 1 fixme.
- Responsive route checks passed at 375/1280. Temporary computed-style checks
  matched replacements at 375; at 1280 only Tailwind's extra transparent shadow
  layers differed from the raw shadow string. Effective shadow unchanged.
  Diagnostic files/worktree removed.
- No new motion, actions, dialogs, dependencies, or business rules.
  Reduced-motion behavior unchanged; no dedicated retest.

Open: hydration root cause and runnable main address comparison.
