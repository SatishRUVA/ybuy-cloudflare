# Phase 14f-3 review

## Built
- Added a renter pickup checklist before PIN issuance: 1) check the item works, 2) check it matches the owner's condition photos, 3) give the PIN. The PIN stays hidden until 1 and 2 are ticked; checklist state is local.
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
- No migration was needed. No open questions.

## Audit fix (Dec 12, 2026)
- The first version let the renter upload "condition photos" in step 2, but nothing passed those paths to the server,
  so they were stored but never attached to the booking (the renter would believe the condition was recorded).
  Before pickup only the owner can record condition (`pickup_condition`); the renter's photos belong to the
  accept/flag step right after pickup (`respond_condition`). Step 2 is now "check it matches the owner's condition
  photos", with a note to message the owner if something is wrong and that photos can be added right after pickup.
  The decisions doc (§5 Session 4) has been corrected.
- Validation: q:types, q:lint, `e2e/handoff.spec.ts` + `e2e/messaging.spec.ts` 11 passed.
