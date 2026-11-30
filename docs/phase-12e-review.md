# Phase 12e review: wizard, live and bidding screens match the prototype

## Built
- `owner/wizard-ui.tsx`: prototype building blocks on design tokens (card, field, switch row, summary banner, note, slots, pill buttons). `choice.tsx`: segment, option card (check box when multiple), chip, tile.
- `owner/wizard-frame.tsx`: prototype top bar (YBuy, Preview, Save and exit) with the progress strip beneath it, 1120px two-column layout, sticky preview from 900px, bottom-sheet preview below. Used by the wizard, live and bidding screens.
- The site header, footer and mobile tab bar are hidden on those screens (`data-site-header`/`data-site-footer`/`data-mobile-nav` + `body:has([data-wizard-frame])`), as in the prototype.
- Steps, review, live, bidding, calendar (Monday-first, striped blocked days, legend) and preview card restyled. Fixed footer with the reason text. Every number field uses NumberInput. Logic and API calls unchanged.
- Follow-up: photos says "Write another draft" once a draft exists (including a saved one); review shows the full pickup address (street, city, state ZIP) and blocked days like the prototype.
- Tokens: `split` (900px), `xs` (480px), `max-w-wizard`, 4 shadows, `bg-blocked-stripes`.

## Tests
- `e2e/owner-wizard.spec.ts` (labels updated to the prototype copy); `waitForHeader` now also accepts the wizard's own bar. Not run this session (needs `pnpm build:e2e`).
- `pnpm q:types`, `pnpm q:lint` pass.
- Screenshots: `scripts/visual/wizard-vs-prototype.spec.ts` writes `docs/screenshots/wizard-vs-prototype/` (8 screens × 1280/390); regenerate after a build.

## Decisions
- Money shows as `$25` (formatMoney), as in the prototype; inputs keep 2 decimals for cents.
- Inputs keep `--color-input` borders (≥3:1, audit I12). "Place a bid" uses `warning-foreground`.
- Title/description counters stay at the database limits (100/4000), not the prototype's 70/600.
- Photo reordering is "Make cover"; categories have no icons (none in the data); the address keeps its separate fields (the save needs them).

## Open
- "Save and exit" leaves without saving the current step's unsaved edits.
- Review shows "No hours set" for a listing seeded without pickup hours.
- No "N drafts left" line: the server's AI limits aren't returned to the client.
