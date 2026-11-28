# Phase 9c review: late fees, hold settlement, damage claims, damage waiver

## Built
- Migration `20261209120000_late_fees_damage_claims.sql` (+ `_extension_charges_cron.sql`): 9c config, `booking_charges`, the late fee on return, settlement (hold captured once, the rest off-session), the fee payer, owner items per source (`source_part`, `awaiting_fee`), `damage_claims` + evidence (private `claim-evidence` bucket), the waiver and shortfall alert, the early-return hook, and the extended money check.
- 9b fixes: the database refuses protection when the item value is at or below the deductible. Every refund records its tax, and old rows were backfilled.
- Code: `src/lib/payments/charges.ts`, `/api/cron/charges`, damage-claim routes, charge/hold confirm routes, the `/bookings/[id]/confirm/[kind]` page, the claim form and card, and the charges note.

## Tests to run
- DB: `late-fees`, `damage-claims`, `damage-waiver`, plus additions in `tax-refunds`, `protection-offer`, `early-return`. Re-run: `handoff`, `payments`, `auctions`, `listing-detail` (fixtures updated), `holds`, `no-show-refunds`, `money-ledger`, `payouts`.
- Unit: `charges.test.ts`, `cron/charges/route.test.ts`, `damage-claim/routes.test.ts`, `stripe/webhook/route.test.ts`, `legs/routes.test.ts`
- E2e (not run, needs a build): `damage-claim.spec.ts`

## Decisions for you
1. Bank confirmation uses Stripe's hosted 3-D Secure page, not Stripe.js. That needs no new dependency or publishable key.
2. The off-session key is `charge:<id>:<attempt>`. Stripe would replay a declined result for the same key.
3. `report_damage` is now internal: filing goes through `file_damage_claim`.
4. Bookings with no declared item value use the hold amount as the claim cap.
5. A `requires_action` charge isn't retried automatically.
6. Dashboard labels for claims and charges aren't built.

## Open questions
None.
