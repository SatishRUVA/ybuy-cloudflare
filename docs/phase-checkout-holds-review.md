# Checkout holds review

## Built
- Documented the requested checkout-hold rules as pending; no payment or inventory behavior has
  been changed.

## Decisions
- Ordinary checkout holds reserve the full order quantity and do not apply to guaranteed auction
  offers. Auction Back and Stripe cancel retain the offer; explicit decline releases it.
- Stripe Checkout remains hosted. Its static deadline uses the listing time zone; YBuy pages show
  the countdown only while a hold exists.

## Remaining
- Implement atomic hold replacement, release, Stripe expiration, auction deadline handling,
  late-payment safety, availability messaging, notifications, and nearby alternatives.
- Add database, unit, and end-to-end coverage, including multi-unit and concurrent requests.
- Run the requested suites and load/concurrency checks. Do not commit the incomplete feature.
