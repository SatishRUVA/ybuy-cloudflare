# Phase 14 R2 review

## Built

- E1/E2 (axe colour-contrast on the home hero and owner dashboard): the colours were not the problem. The scan ran
  while the Phase 14b entrance animations were mid-fade, so text was measured at partial opacity. `e2e/a11y.ts` now
  finishes finite animations before scanning (looping ones are left alone). No component or palette change.
  This also fixes the pre-existing `e2e/location-popup.spec.ts` and `e2e/shell.spec.ts` home axe failures.
- E3: the safety E2E assertion targets the exact text inside the rendered message.

## Validation

- `pnpm build:e2e`; `e2e/home.spec.ts`, `e2e/onboarding.spec.ts`, `e2e/safety.spec.ts`, `e2e/shell.spec.ts`,
  `e2e/location-popup.spec.ts`: 37 passed.
- `pnpm q:types` and `pnpm q:lint`: passed.

## Decisions and open questions

- Accessibility scans measure the settled page. Animations themselves still respect reduced motion.
- An earlier attempt changed the hero badge to `text-selected-foreground` (same colour value as `text-primary`) and
  the owner stat labels to full foreground; both were reverted because they didn't address the cause.
