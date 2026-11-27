# Phase 3c review: listing detail + quotes (screen 03)

Status: **done** (fixes applied 2026-11-26). Tests: quote route, metadata, SQL (PGlite), Playwright listing + search (both viewports, axe).

## Built
- `POST /api/quote`: zod-strict input; facts from `get_quote_inputs`; money in `src/lib/quote/engine.ts` (rounding rules documented there). 400/404/409/502/503.
- `/listings/[id]`: gallery, owner card, tabs, booking card (live quote, "Pickup Mar 10 · Return Mar 11 · 1 day", mobile sticky bar), loading/error/not-found, unavailable-dates and sold-out states. `/book/[listingId]/review` placeholder.
- SEO: **ISR** (1 h) via OpenNext R2 + regional cache. Static generation can't cover user-created listings; client-loaded data gives crawlers an empty page. ISR serves full HTML from cache for almost no CPU, and prices stay live through the quote endpoint. Title, description, canonical, OG image, Product JSON-LD.

## Day counting
Days = return date − pickup date, minimum 1 (same-day = 1). The item is out from pickup up to, not including, return, so a block starting on the return date doesn't conflict (`rental_last_day()`, used by quotes and search).

## Worked examples
$5.00/day; config: fee 10%, tax 7% on rental + fee (delivery untaxed), tiers 5% (3+ days) / 10% (7+), trip fee $15, hold $15 (never in total). Halves round up.

| | 1 day pickup | 7 days pickup | 3 units, 1 day, delivery |
|---|---|---|---|
| Rental | $5.00 | $35.00 | $15.00 |
| Discount | none | −$3.50 | none |
| Service fee | $0.50 | $3.15 | $1.50 |
| Delivery | none | none | from $15.00 |
| Tax (base) | $0.39 ($5.50) | $2.43 ($34.65) | $1.16 ($16.50) |
| **Total** | **$5.89** | **$37.08** | **$32.66** |

## Config (migration `…170100_config_values.sql`)
Photos 1–4 (gallery shows up to 4, capped by config), 3 MB each after browser compression (target ~1 MB, `prepareListingPhoto`), ≥ 320 px; max trip fee $25; value tiers $1,000 / $5,000. Tax flagged in `api-gaps.md#tax`.

## Open questions
- Create the `ybuy-inc-cache` R2 bucket before deploy; `cf:build` not run here.
- `listing_units_available` ignores bookings until Phase 4.
- On-demand revalidation when owners edit (Phase 6).
