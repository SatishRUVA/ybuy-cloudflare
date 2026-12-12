# Phase 14j payment-return fix review

- The renter sees a confirming status after Checkout. The page polls the extension and refreshes the
  booking every two seconds, stopping when the pending extension closes or after 30 seconds; a timeout
  asks the renter to check again or contact Support. Only the webhook confirms payment.
- `src/components/booking/extension-panel.test.tsx`: cadence, terminal state and 30-second timeout pass.
- `pnpm build:e2e` and `pnpm q:e2e:file handoff.spec.ts`: 8 passed without a paid-extension reload.
  The build was repeated after the deadline-boundary adjustment; the component tests cover that change.
- `pnpm q:unit`: 173 files, 1,343 tests passed. `pnpm q:types` and `pnpm q:lint` passed.
- The pending-extension endpoint does not distinguish success from failure; the refreshed booking is
  authoritative and the page does not announce payment success from the redirect.

## UI checklist

- [x] Status changes use the existing banner pattern; no new animation.
- [x] No new action, dialog, dependency or touch target.
- [x] Confirming status is announced; timeout and request errors are visible.
- [ ] Manual reduced-motion and keyboard checks were not repeated for this status-only change.
