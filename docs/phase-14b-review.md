# Phase 14b review

- Built customer-only Motion presets, reduced-motion handling, route transitions, navigation indicators, dialog sheets, animated toasts, listing-card hover/photo motion, and press feedback.
- Kept customer motion isolated from `/admin`, `/control`, and `/data-portal`; no API endpoints were added, so Phase 14 API-gap rows remain unchanged.
- Tests: `pnpm q:unit:file src/components/help/help-assistant.test.tsx` passed (9 tests); `pnpm q:types` passed; `pnpm q:lint` passed after fixing one toast-action lint error.
- Optional `node scripts/check-classes.mjs` reports existing arbitrary-value classes across the repository; toast positioning was changed to a CSS class instead of arbitrary Tailwind values.
- Decision: customer dialogs use the shared responsive sheet/card presentation, while the existing direct-Radix location prompt retains its current behavior.
- Open questions: none for 14b.
