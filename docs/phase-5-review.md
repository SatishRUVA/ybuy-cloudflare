# Phase 5 review: auctions and live bidding

Status: **done** (5a server, 5a.1 payment window, 5b UI).

## What exists
- **Rules in Postgres**: `place_bid` checks every bid under a row lock against database time. Each bidder gets 3 bids, with a $1 increment, an optional floor and cap, and 2-minute anti-sniping extensions capped at 10 minutes. Auctions close lazily and through pg_cron. The winner gets an offer that lasts 60 minutes, and it passes to the next bidder if unpaid. Auctions keep their stock reserved. Every step is written to `auction_events`.
- **Payment**: the winner (or the next bidder) pays through the Phase 4 Checkout flow at the winning daily rate. Extras are priced by the server before a session exists. Starting payment extends the offer once, never past pickup cutoff minus the margin.
- **Privacy**: bidders appear as "Bidder n" to everyone. Owners see "Bidder n" until payment is confirmed, then the winner's first name and last initial. Unpaid auction bookings are hidden from owners.
- **UI**: `/listings/[id]/bid` stays live through Realtime, with a refetch on reconnect. It uses a server-time countdown, a confirmed bid form, all screen 06 states, a winner pay dialog, and accessible announcements. Homepage and search cards show the live bid and time left.

## Test files to run
- `supabase/tests/auctions.test.ts`, `supabase/tests/bookings.test.ts`, `supabase/tests/payments.test.ts`
- `src/lib/auctions/service.test.ts`, `src/lib/auctions/view.test.ts`, `src/lib/payments/checkout.test.ts`
- `e2e/auction.spec.ts`, `e2e/home.spec.ts`, `e2e/booking.spec.ts`, then `pnpm check` and `pnpm check:e2e` once

## Decisions
1. Owners see "Bidder n" until payment is confirmed, then the winner's first name and last initial.
2. Auctions are pickup-only for now: the UI shows "Pickup only" and the pay routes reject delivery with `pickup_only`. The wizard work is in `api-gaps.md#auction-pickup-only`, and delivery for auctions comes later.
3. With no Checkout Session yet, each pay request applies exactly the extras chosen now, including none, and replaces any extras saved by an earlier failed attempt.
4. Cards poll every 30 s; switch to Realtime if the paid plan allows.
5. Config values (3 bids, $1, 60 min, 15-min margin, 90-min gap) are placeholders and need confirming before launch.

## Still open
- The real-Postgres concurrency run (`pnpm db:concurrency -- --yes --only bids`) and a live Realtime check on a Supabase project.
- An owner route and the wizard step for `create_auction` (Phase 6).
