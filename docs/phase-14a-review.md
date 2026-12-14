# Phase 14a review — marketplace tokens

## Built

- Replaced the customer-facing forest-green palette with the light marketplace palette; added coral `accent-fill` and semantic text-color tokens.
- Updated the logo tile and listing CTA to use coral, and refreshed the `/dev/ui` token gallery.
- Applied 12–16px shared radii and neutral soft shadows. Existing staff palettes, radii, and shadows remain scoped to `data-portal`.
- Switched semantic status and error copy to accessible text variants.

## Tests

- No focused test files changed.
- `pnpm q:types` — passed.
- `pnpm q:lint` — passed.

## Decisions and open questions

- Inter remains the typeface. Native color controls are forced to light mode to match the customer palette.
- No open questions for 14a.
- Set the browser theme color and confetti colors to the marketplace palette.
