# Local demo

`pnpm demo` starts the e2e mock Supabase and mock Stripe (port 55321) and `next dev` (port 3100), seeds demo data, and opens nothing else. Open <http://localhost:3100>. Ctrl+C stops both. No real keys are needed. Data lives in memory and resets on every start.

Use the **Demo login** panel (bottom left, dev only) to sign in as:

- **Renter**: Riley Renter (`renter@demo.test`)
- **Owner**: Olivia Owner (`owner@demo.test`)

## Staff

- **Admin**: `admin@demo.test` at <http://localhost:3100/admin/sign-in>
- **Super Admin**: `superadmin@demo.test` at <http://localhost:3100/control/sign-in>

Each flow prefills its demo email. Read the one-time code from `/__mock/last-email?to=<email>`; in the mock, any six-digit authenticator code completes TOTP. A Super Admin reaches `/admin` from the Control shell with the same session; staff roles are separate from customer accounts.

## Renter
1. Sign in as renter. `/activity` shows an upcoming, a pending-payment, an active and two past bookings, plus saved items and an outbid auction.
2. Open the pending "Cordless drill" booking, press **Continue to payment**, then **Pay** on the mock checkout. The signed webhook confirms the booking; **Cancel** returns you unpaid.
3. Or book something new: search, open a listing, pick dates, check out. "Hedge trimmer" shows "Available from" (opens next month); "Vintage canoe" is closed and unavailable.
4. Open the "Folding tables" booking for handoff and messages; check the bell for notifications.

## Owner
1. Sign in as owner. Olivia has not set up payouts: `/owner` shows a "waiting for you" banner, live listings (one opens next month), a closed listing, a draft, a paused one, upcoming bookings and a running auction.
2. Press **Reopen** on "Old canoe" (one tap, same window length). Pause a listing, open a draft, or start the new-listing wizard (6 steps; publishing needs no payouts) and land on the live screen.
3. From a live listing, **Open dates for bids** shows the bidding screen.

## Auction
1. Open "Two person kayak" (dates open for bids, $25/day top bid, Book now $58.50/day, pickup only, closes in 3 days). Sign in as renter and place a bid of $26 or more, or use **Book now**.
2. Sign in as owner to see the auction under Owning.

## Notes
- Messages and notifications are one shared set, shown to whoever is signed in.
- The panel and `/dev/demo-login` exist only when `NEXT_PUBLIC_DEMO_MODE=1` in a non-production build. `pnpm test:guard` proves a production build contains neither.
