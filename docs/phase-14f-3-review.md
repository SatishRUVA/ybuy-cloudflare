# Phase 14f-3 review

## Built
- Added a renter pickup checklist before PIN issuance. The renter must check that the item works and either upload condition photos or explicitly skip them; checklist state is local.
- Re-encoded chat photos with `prepareListingPhoto` before upload, removing embedded metadata. Added a unit test that asserts Storage receives the prepared blob.
- Marked `booking-late` Built in the API gap table.

## UI checklist
- [x] Running-late dialog tested at 375px with no horizontal overflow.
- [x] Keyboard opens the dialog, selects an option, and submits; focus remains in the dialog.
- [x] Reduced-motion preference emulated.
- [x] Axe WCAG 2.2 A/AA audit includes contrast checks.
- [x] Dialog buttons and choice labels meet 44px minimum targets.
- [x] Pickup photo input has visible keyboard focus; photo removal controls meet 44px targets.

## Tests
- `pnpm build:e2e` passed.
- `pnpm q:e2e:file e2e/handoff.spec.ts` passed (7 tests).
- `pnpm q:unit:file src/components/messaging/message-thread.test.tsx` passed.
- `pnpm q:types` and `pnpm q:lint` passed.
- `pnpm q:unit` had one timeout in untouched `src/components/portal/marketplace-views.test.tsx` (167/168 files; 1324/1325 tests passed). The isolated file passed (6 tests).

## Decisions and open questions
- No migration was needed. Photos remain optional; skipping is recorded in local UI state. No open questions.
