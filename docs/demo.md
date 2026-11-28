# Local demo

`pnpm demo` starts the e2e mock Supabase and mock Stripe (port 55321) and `next dev` (port 3100), seeds demo data, and opens nothing else. Open <http://127.0.0.1:3100>. Ctrl+C stops both. No real keys are needed. Data lives in memory and resets on every start.

Use the **Demo login** panel (bottom left, dev only) to sign in as:

- **Renter**: Riley Renter (`renter@demo.test`)
- **Owner**: Olivia Owner (`owner@demo.test`)

## Renter
1. Sign in as renter. `/activity` shows an upcoming, a pending-payment, an active and two past bookings, plus saved items and an outbid auction.
2. Open the pending "Cordless drill" booking, press **Continue to payment**, then **Pay** on the mock checkout. The signed webhook confirms the booking; **Cancel** returns you unpaid.
3. Or book something new: search, open a listing, pick dates, check out.
4. Open the "Folding tables" booking for handoff and messages; check the bell for notifications.

## Owner
1. Sign in as owner. `/owner` lists published, draft and paused listings, upcoming bookings, a running auction and pending earnings.
2. Pause a listing, open a draft, or start the new-listing wizard.

## Auction
1. Open "Two person kayak" (live auction, $25 top bid, ends in 3 days). Sign in as renter and place a bid of $26 or more.
2. Sign in as owner to see the auction under Owning.

## Notes
- Messages and notifications are one shared set, shown to whoever is signed in.
- The panel and `/dev/demo-login` exist only when `NEXT_PUBLIC_DEMO_MODE=1` in a non-production build. `pnpm test:guard` proves a production build contains neither.
