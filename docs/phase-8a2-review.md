# Phase 8a part 2 review: handoff UI

Status: built. Typecheck and lint: see the final report. DB tests pass for `unresolved-handoffs`, `no-show-refunds`, `dashboards`, `handoff`.

## Built
- **Windows:** `PickupWindowPicker` on the review page and auction pay dialog (self legs only; hidden when the owner set no hours). Wizard handoff step has pickup hours and time zone. "Needs windows" card on `/bookings/[id]` plus an `/activity` banner and card pill.
- **Handoff panel** (`components/handoff`, both roles on `/bookings/[id]`): On my way, arrived, PIN show (QR) and enter (typed or `BarcodeDetector` scan), no-PIN fallback, condition photos, accept/flag with countdown, installation confirm, no-show, reschedule, early return, overdue, owner review, damage. Owners get `/bookings/[id]` as a handoff-only view.
- **Dashboards:** new states, next actions and badges (migration `20261205120100`).
- **Unresolved:** `advance_unresolved_handoffs` (cron) reminds at +6h, sets `unresolved` at +48h, releases the hold, moves no money. Both are config keys. Manual steps are in api-gaps `unresolved-handoff`.
- **No-show money tests added:** delivery and installation refunds, owner-missed return fee, hold release on owner no-show.
- README: Vault secrets for local Supabase. `qrcode-generator` added.

## Decisions
- Unresolved keeps stock and allows support transitions to no_show, confirmed, return_due, cancelled.
- Photo limits and the server clock ride on `GET /api/bookings/:id/handoff`.

## Open
- `/bookings/[id]/hold` (Stripe.js confirmation) not built (api-gaps `hold-confirm-page`).
- Delivery-leg reschedule uses delivery slots; untested in e2e.
- Mock covers the renter pickup flow only.
