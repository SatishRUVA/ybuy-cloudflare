# Phase 12e follow-up review: price is a hint, not a prefill

## Built
- `step-pricing.tsx`: the daily-price field starts empty for a new listing; a saved price still loads. The config-driven suggestion remains as a banner with a "Use $X" button, so the owner chooses it.
- `step-pricing.test.tsx`: asserts the empty field, the $5 hint (4% of $100 with the $5 minimum), that "Use $5" fills 5.00, and that a saved price loads.

## Tests
- `pnpm q:unit:file src/components/owner/step-pricing.test.tsx` — 2 passed.
- `pnpm q:types`, `pnpm q:lint` pass.

## Decisions
- Suggestion values still come from `platform_config.suggested_rate_bps` and `suggested_rate_min_cents`; no price is hardcoded in the component.
- No server change: owners submit the price, and the database validates and stores it.

## Open
- None.
