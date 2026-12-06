# Phase 13n review — pricing and pickup form cleanup

## Built

- Removed the daily-price placeholder while keeping the optional configured suggestion action.
- Removed strike-through original totals from the weekly and monthly rental previews.
- Removed manual ZIP entry and require a Google address selection for pickup.
- Made suggested neighborhood and pickup-area fields read-only and removed their edit controls.
- Updated the listing rules documentation.

## Test files

- `pnpm q:unit:file src\\components\\owner\\step-pricing.test.tsx`
- `pnpm q:unit:file src\\components\\owner\\step-handoff.test.tsx`

## Decisions and open questions

- ZIP and public location values come from the selected address suggestion.
- None.
