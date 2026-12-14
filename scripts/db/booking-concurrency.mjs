#!/usr/bin/env node
// Booking concurrency test against a real Postgres (e.g. your Supabase dev project), where each
// request has its own connection, so the listing_pricing row lock in create_booking is really
// contended (PGlite in `pnpm test:db` has one connection and only serialises calls).
//
//   DATABASE_URL=postgresql://postgres:<pw>@db.<ref>.supabase.co:5432/postgres \
//     pnpm db:concurrency -- --yes [--requests 12] [--units 3]
//
// It creates a throwaway owner, renters and a published listing (emails *@concurrency.invalid),
// fires N create_booking calls at once on N connections, each holding its transaction open for
// a moment so the others must wait on the lock, checks that exactly `units` succeed, then
// deletes everything it created. Never point it at production.
//
// Simultaneous bids (Phase 5a): N onboarded bidders place the same bid on one live auction at
// once, each on its own connection with its own JWT claims. place_bid locks the auction row, so
// exactly one bid is accepted and the rest get too_low (the minimum moved up by the increment).
// It then races a configured Book now bid against another bid in the close window; exactly one
// offer must be created regardless of which request gets the auction lock first.
//
//   pnpm db:concurrency -- --yes [--only bookings|bids|pins] [--bidders 8]
//
// Simultaneous PIN attempts (Phase 8a): one ready booking with an authorized hold and an open
// pickup window; the renter issues a PIN, then N owner connections enter it at once.
//   1. N wrong PINs together: verify_handoff_pin locks the leg row, so exactly
//      pin_attempt_limit attempts are counted (no lost increments) and the rest get pin_locked.
//   2. After a fresh PIN, N correct PINs together: exactly one completes the handoff and the
//      rest get pin_used (no replay).
// Needs the Vault secret `handoff_pin_key` (see the _extension_handoff_cron migration).
//   pnpm db:concurrency -- --yes --only pins [--pin-attempts 8]
// Balance Checkout starts contend on the balance row; exactly one receives a creation lease.
//   pnpm db:concurrency -- --yes --only balances
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import pg from "pg";

const { values: opts } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    yes: { type: "boolean", default: false },
    requests: { type: "string", default: "12" },
    units: { type: "string", default: "3" },
    "hold-ms": { type: "string", default: "300" },
    bidders: { type: "string", default: "8" },
    "pin-attempts": { type: "string", default: "8" },
    only: { type: "string" },
  },
});
const REQUESTS = Number(opts.requests);
const UNITS = Number(opts.units);
const HOLD_SECONDS = Number(opts["hold-ms"]) / 1000;
const BIDDERS = Number(opts.bidders);
const PIN_ATTEMPTS = Number(opts["pin-attempts"]);
const RUN_BOOKINGS = !opts.only || opts.only === "bookings";
const RUN_BIDS = !opts.only || opts.only === "bids";
const RUN_PINS = !opts.only || opts.only === "pins";
const RUN_BALANCES = !opts.only || opts.only === "balances";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL (Supabase → Project Settings → Database → connection string).");
  process.exit(2);
}
if (!opts.yes) {
  console.error("This writes and then deletes test rows. Re-run with --yes against a dev database.");
  process.exit(2);
}
if (!(BIDDERS >= 3)) {
  console.error("--bidders must be at least 3 for the Book now race.");
  process.exit(2);
}
if (!(UNITS >= 1 && REQUESTS > UNITS)) {
  console.error("--requests must be greater than --units (>= 1).");
  process.exit(2);
}

const ssl = /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
const pool = new pg.Pool({ connectionString: url, ssl, max: Math.max(REQUESTS, BIDDERS, PIN_ATTEMPTS) + 1 });

const owner = randomUUID();
const renters = Array.from({ length: REQUESTS }, () => randomUUID());
const listing = randomUUID();
const bidders = Array.from({ length: BIDDERS }, () => randomUUID());
const auctionListing = randomUUID();
const auction = randomUUID();
const pinListing = randomUUID();
const balanceListing = randomUUID();
const BID_CENTS = 700;
const start = "2099-06-10";
const end = "2099-06-11";
const amounts = {
  rentalCents: 500,
  discountCents: 0,
  serviceFeeCents: 50,
  deliveryCents: 0,
  installationCents: 0,
  protectionCents: 0,
  taxCents: 39,
  totalCents: 589,
  holdCents: 1500,
};

async function setup() {
  const c = await pool.connect();
  try {
    await c.query("begin");
    for (const id of [owner, ...renters]) {
      await c.query(
        `insert into auth.users (id, email) values ($1, $2)`,
        [id, `${id}@concurrency.invalid`],
      );
    }
    await c.query(
      `insert into public.listings (id, owner_id, title, status, approx_area)
       values ($1, $2, 'Concurrency test item', 'published', 'Test')`,
      [listing, owner],
    );
    await c.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, $2)",
      [listing, UNITS],
    );
    await c.query(
      `insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
       values ($1, 'Test', false)`,
      [listing],
    );
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

async function cleanup() {
  const c = await pool.connect();
  try {
    const listings = [listing, auctionListing, pinListing, balanceListing];
    // Auctions first (cascades bids, offers and events), then holds and payments (restrict),
    // then bookings (cascades legs, PINs, events), then the users.
    await c.query("delete from public.auctions where listing_id = any($1::uuid[])", [listings]);
    await c.query("delete from public.renter_balances where booking_id in (select id from public.bookings where listing_id = $1)", [balanceListing]);
    await c.query("delete from public.booking_charges where booking_id in (select id from public.bookings where listing_id = $1)", [balanceListing]);
    for (const t of ["booking_holds", "booking_payments"]) {
      await c.query(
        `delete from public.${t} where booking_id in (select id from public.bookings where listing_id = any($1::uuid[]))`,
        [listings],
      );
    }
    await c.query("delete from public.bookings where listing_id = any($1::uuid[])", [listings]);
    // Cascades to profiles, the listings and their child rows.
    await c.query("delete from auth.users where id = any($1::uuid[])", [[owner, ...renters, ...bidders]]);
  } finally {
    c.release();
  }
}

async function runBalances() {
  const c = await pool.connect();
  let balanceId;
  try {
    await c.query("begin");
    await c.query("insert into public.listings (id, owner_id, title, status, approx_area) values ($1, $2, 'Balance concurrency item', 'published', 'Test')", [balanceListing, owner]);
    await c.query("insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 1)", [balanceListing]);
    await c.query("insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled) values ($1, 'Test', false)", [balanceListing]);
    const booking = (await c.query(
      `select (public.create_booking(renter => $1, target => $2, start_date => $3::date,
         end_date => $4::date, quantity => 1, handoff => 'pickup', amounts => $5::jsonb,
         quote => '{"concurrencyTest":true}'::jsonb, protection => false, installation => false,
         delivery_type => null, delivery_street => null, delivery_unit => null, delivery_postal_code => null,
         drop_off_slot => null, return_slot => null, pickup_window => null, return_window => null,
         p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) ->> 'id') as id`,
      [renters[0], balanceListing, start, end, JSON.stringify(amounts)],
    )).rows[0].id;
    const charge = (await c.query(
      "insert into public.booking_charges (booking_id, kind, amount_cents) values ($1, 'late_fee', 500) returning id",
      [booking],
    )).rows[0].id;
    balanceId = (await c.query(
      `insert into public.renter_balances (renter_id, booking_id, booking_charge_id, owner_id, kind, amount_cents, remaining_cents)
       values ($1, $2, $3, $4, 'late_fee', 500, 500) returning id`,
      [renters[0], booking, charge, owner],
    )).rows[0].id;
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
  const clients = await Promise.all([pool.connect(), pool.connect()]);
  try {
    const attempts = await Promise.all(clients.map(async (client) => {
      await client.query("begin");
      try {
        const result = (await client.query("select public.balance_checkout_start($1, $2) as r", [balanceId, renters[0]])).rows[0].r;
        await client.query("select pg_sleep($1)", [HOLD_SECONDS]);
        await client.query("commit");
        return result;
      } catch (err) {
        await client.query("rollback");
        throw err;
      }
    }));
    const creators = attempts.filter((a) => a.checkoutAttempt === 1);
    const waiting = attempts.filter((a) => a.outcome === "in_progress");
    console.log(`Balance Checkout race: ${creators.length} creation lease, ${waiting.length} in progress`);
    return creators.length === 1 && waiting.length === 1;
  } finally {
    clients.forEach((client) => client.release());
  }
}

async function attempt(client, renter) {
  const t0 = performance.now();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select public.create_booking(renter => $1, target => $2, start_date => $3::date,
         end_date => $4::date, quantity => 1, handoff => 'pickup', amounts => $5::jsonb,
         quote => '{"concurrencyTest":true}'::jsonb, protection => false, installation => false,
         delivery_type => null, delivery_street => null, delivery_unit => null, delivery_postal_code => null,
         drop_off_slot => null, return_slot => null, pickup_window => null, return_window => null,
         p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) as b`,
      [renter, listing, start, end, JSON.stringify(amounts)],
    );
    // Keep the transaction (and the row lock) open so the other requests have to wait.
    await client.query("select pg_sleep($1)", [HOLD_SECONDS]);
    await client.query("commit");
    return { ok: true, id: rows[0].b.id, ms: performance.now() - t0 };
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    return { ok: false, error: String(err.message), ms: performance.now() - t0 };
  }
}

async function setupAuction() {
  const c = await pool.connect();
  try {
    await c.query("begin");
    for (const id of bidders) {
      await c.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())", [
        id,
        `${id}@concurrency.invalid`,
      ]);
      // Completes onboarding (the profile trigger stamps onboarding_completed_at).
      await c.query(
        `update public.profiles set first_name = 'Bid', last_name = 'Test', city = 'Test',
           postal_code = '60118', accepted_terms_version = 'concurrency' where id = $1`,
        [id],
      );
    }
    await c.query(
      `insert into public.listings (id, owner_id, title, status, approx_area, bidding_enabled)
       values ($1, $2, 'Concurrency auction item', 'published', 'Test', true)`,
      [auctionListing, owner],
    );
    await c.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 1)",
      [auctionListing],
    );
    await c.query(
      `insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
       values ($1, 'Test', false)`,
      [auctionListing],
    );
    await c.query(
      `insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
         starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
       values ($1, $2, $3, '2099-07-10', '2099-07-11', 1, 300, now() - interval '1 minute',
         now() + interval '1 hour', now() + interval '1 hour', now() + interval '1 day')`,
      [auction, auctionListing, owner],
    );
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

async function bidAttempt(client, bidder, amount = BID_CENTS) {
  const t0 = performance.now();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: bidder }),
    ]);
    await client.query("select public.place_bid($1, $2)", [auction, amount]);
    // Keep the auction row locked so the other bidders have to wait.
    await client.query("select pg_sleep($1)", [HOLD_SECONDS]);
    await client.query("commit");
    return { ok: true, ms: performance.now() - t0 };
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    return { ok: false, error: String(err.message), ms: performance.now() - t0 };
  }
}

async function runBids() {
  await setupAuction();
  const clients = await Promise.all(bidders.map(() => pool.connect()));
  const results = await Promise.all(clients.map((c, i) => bidAttempt(c, bidders[i])));
  clients.forEach((c) => c.release());
  const won = results.filter((r) => r.ok);
  const unexpected = results.filter((r) => !r.ok && !/too_low/.test(r.error));
  const { rows } = await pool.query(
    "select count(*)::int as n from public.bids where auction_id = $1",
    [auction],
  );
  const slowest = Math.max(...results.map((r) => r.ms));
  console.log(`bidders ${BIDDERS}: accepted ${won.length}, rejected ${BIDDERS - won.length}, bids stored ${rows[0].n}`);
  if (won.length !== 1 || rows[0].n !== 1 || unexpected.length > 0) {
    console.error("FAIL: simultaneous bids not serialised", unexpected.map((r) => r.error));
    return false;
  }
  if (slowest < HOLD_SECONDS * 1000 * 0.9) {
    console.error("FAIL: bids did not wait on the auction lock; were they really concurrent?");
    return false;
  }
  console.log("PASS: one bid accepted, the rest got too_low.");

  const { rows: setupRows } = await pool.query(
    `select coalesce(max(b.amount_cents), a.starting_price_cents)::int as highest,
            c.bid_increment_cents as increment,
            c.auction_extension_window_seconds as extension_window,
            greatest(a.starting_price_cents, public.apply_bps(p.daily_rate_cents, c.bid_floor_bps))::int as floor
       from public.auctions a
       join public.listing_pricing p on p.listing_id = a.listing_id
       cross join public.platform_config c
       left join public.bids b on b.auction_id = a.id and b.eligible
      where a.id = $1
      group by a.id, c.bid_increment_cents, c.auction_extension_window_seconds,
               c.bid_floor_bps, p.daily_rate_cents`,
    [auction],
  );
  const { highest, increment, floor } = setupRows[0];
  const regularBidCents = highest + increment;
  const cap = highest + increment * 2;
  await pool.query(
    `update public.auctions
        set floor_cents = $2, cap_cents = $3,
            ends_at = now() + make_interval(secs => $4 / 2.0),
            original_ends_at = now() + make_interval(secs => $4 / 2.0)
      where id = $1`,
    [auction, floor, cap, setupRows[0].extension_window],
  );
  const { rows: topRows } = await pool.query(
    "select bidder_id from public.bids where auction_id = $1 and eligible order by amount_cents desc, placed_at, seq limit 1",
    [auction],
  );
  const topBidder = topRows[0].bidder_id;
  const bookNowBidder = bidders.find((id) => id !== topBidder);
  const atCloseBidder = bidders.find((id) => id !== topBidder && id !== bookNowBidder);
  const raceClients = await Promise.all([pool.connect(), pool.connect()]);
  const [bookNow, atClose] = await Promise.all([
    bidAttempt(raceClients[0], bookNowBidder, cap),
    bidAttempt(raceClients[1], atCloseBidder, regularBidCents),
  ]);
  raceClients.forEach((c) => c.release());
  const { rows: outcome } = await pool.query(
    `select a.status, count(o.id)::int as offers
       from public.auctions a left join public.auction_offers o on o.auction_id = a.id
      where a.id = $1 group by a.id`,
    [auction],
  );
  const result = outcome[0];
  console.log(
    `Book now vs close-window bid: Book now ${bookNow.ok ? "accepted" : bookNow.error}, ` +
      `bid ${atClose.ok ? "accepted" : atClose.error}, ` +
      `offers ${result.offers}, status ${result.status}`,
  );
  if (!bookNow.ok) {
    console.error("FAIL: Book now did not win the concurrent auction race");
    return false;
  }
  if ((!atClose.ok && !/ended/.test(atClose.error)) ||
      result.offers !== 1 || result.status !== "offered") {
    console.error("FAIL: Book now / close-window race did not produce exactly one offer");
    return false;
  }
  console.log("PASS: concurrent Book now / close-window bids produced exactly one winner offer.");
  return true;
  return true;
}

async function runBookings() {
  await setup();
  // Open every connection first, then fire all requests together.
  const clients = await Promise.all(renters.map(() => pool.connect()));
  const results = await Promise.all(clients.map((c, i) => attempt(c, renters[i])));
  clients.forEach((c) => c.release());

  const won = results.filter((r) => r.ok);
  const lost = results.filter((r) => !r.ok);
  const { rows } = await pool.query(
    `select coalesce(sum(quantity), 0)::int as held from public.bookings
      where listing_id = $1 and status = 'pending_payment'`,
    [listing],
  );
  const slowest = Math.max(...results.map((r) => r.ms));
  console.log(`requests ${REQUESTS}, units ${UNITS}`);
  console.log(`succeeded ${won.length}, rejected ${lost.length}, units held ${rows[0].held}`);
  console.log(`slowest request ${slowest.toFixed(0)} ms (lock waits show up here)`);

  const unexpected = lost.filter((r) => !/insufficient_quantity/.test(r.error));
  if (won.length !== UNITS || rows[0].held !== UNITS || unexpected.length > 0) {
    failed = true;
    console.error("FAIL: overbooking or unexpected errors", unexpected.map((r) => r.error));
  } else if (slowest < HOLD_SECONDS * 1000 * UNITS * 0.9) {
    failed = true;
    console.error("FAIL: requests did not wait on the lock; were they really concurrent?");
  } else {
    console.log("PASS: exactly the available units were booked; the rest got insufficient_quantity.");
  }
}

async function asUser(sub, sql, params) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub }),
    ]);
    const { rows } = await client.query(sql, params);
    await client.query("commit");
    return rows[0];
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function setupPinBooking() {
  const renter = renters[0];
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(
      `insert into public.listings (id, owner_id, title, status, approx_area, timezone)
       values ($1, $2, 'Concurrency PIN item', 'published', 'Test', 'UTC')`,
      [pinListing, owner],
    );
    await c.query("insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 1)", [
      pinListing,
    ]);
    await c.query(
      "insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled) values ($1, 'Test', false)",
      [pinListing],
    );
    const { rows } = await c.query(
      `select (public.create_booking(renter => $1, target => $2, start_date => '2099-08-10', end_date => '2099-08-11',
         quantity => 1, handoff => 'pickup', amounts => $3::jsonb,
         quote => '{"concurrencyTest":true}'::jsonb, protection => false, installation => false,
         delivery_type => null, delivery_street => null, delivery_unit => null, delivery_postal_code => null,
         drop_off_slot => null, return_slot => null, pickup_window => null, return_window => null,
         p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) ->> 'id') as id`,
      [renter, pinListing, JSON.stringify(amounts)],
    );
    const booking = rows[0].id;
    await c.query(
      `insert into public.booking_payments (booking_id, amount_cents, owner_share_cents, platform_share_cents, status, paid_at)
       select id, total_cents, total_cents, 0, 'paid', now() from public.bookings where id = $1`,
      [booking],
    );
    await c.query("update public.bookings set status = 'confirmed' where id = $1", [booking]);
    // A zero hold stands in for an authorized Stripe hold (no Stripe call in this test).
    await c.query(
      "insert into public.booking_holds (booking_id, seq, amount_cents, status, authorized_at) values ($1, 1, 0, 'authorized', now())",
      [booking],
    );
    await c.query("update public.bookings set status = 'ready' where id = $1", [booking]);
    await c.query(
      `update public.booking_legs set window_start = now() - interval '5 minutes', window_end = now() + interval '1 hour'
        where booking_id = $1 and leg = 'pickup'`,
      [booking],
    );
    const { rows: legs } = await c.query(
      "select id from public.booking_legs where booking_id = $1 and leg = 'pickup'",
      [booking],
    );
    await c.query("commit");
    return { leg: legs[0].id, renter };
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

async function pinAttempt(client, leg, pin) {
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: owner }),
    ]);
    const { rows } = await client.query("select public.verify_handoff_pin($1, $2) as r", [leg, pin]);
    // Keep the leg row locked so the other attempts have to wait.
    await client.query("select pg_sleep($1)", [HOLD_SECONDS]);
    await client.query("commit");
    return rows[0].r.ok ? "ok" : rows[0].r.error;
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    return String(err.message);
  }
}

async function runPins() {
  const { leg, renter } = await setupPinBooking();
  const issue = async () => (await asUser(renter, "select public.issue_handoff_pin($1) as r", [leg])).r;
  const { rows: cfg } = await pool.query("select pin_attempt_limit as n from public.platform_config");
  const limit = cfg[0].n;
  const fire = async (pin) => {
    const clients = await Promise.all(Array.from({ length: PIN_ATTEMPTS }, () => pool.connect()));
    const out = await Promise.all(clients.map((c) => pinAttempt(c, leg, pin)));
    clients.forEach((c) => c.release());
    return out;
  };

  const first = await issue();
  const wrong = first.pin === "000000" ? "111111" : "000000";
  const wrongResults = await fire(wrong);
  const { rows: pins } = await pool.query(
    "select attempts from public.handoff_pins where leg_id = $1 and voided_at is null and used_at is null",
    [leg],
  );
  const counted = pins[0].attempts;
  const tally = {};
  for (const r of wrongResults) tally[r] = (tally[r] ?? 0) + 1;
  console.log(`wrong PINs ${PIN_ATTEMPTS}: attempts stored ${counted} (limit ${limit})`, tally);
  let ok = counted === Math.min(limit, PIN_ATTEMPTS);

  const second = await issue();
  const rightResults = await fire(second.pin);
  const wins = rightResults.filter((r) => r === "ok").length;
  const unexpected = rightResults.filter((r) => r !== "ok" && !/pin_used/.test(r));
  console.log(`correct PINs ${PIN_ATTEMPTS}: completed ${wins}`, unexpected);
  ok = ok && wins === 1 && unexpected.length === 0;
  console.log(ok ? "PASS: PIN attempts serialised; one handoff, no lost attempts." : "FAIL: PIN attempts not serialised");
  return ok;
}

let failed = false;
try {
  if (RUN_BOOKINGS) await runBookings();
  else await setup(); // the auction and PIN tests reuse the owner and renters
  if (RUN_BIDS && !(await runBids())) failed = true;
  if (RUN_PINS && !(await runPins())) failed = true;
  if (RUN_BALANCES && !(await runBalances())) failed = true;
} catch (err) {
  failed = true;
  console.error("ERROR", err);
} finally {
  await cleanup().catch((err) => console.error("cleanup failed (remove *@concurrency.invalid users)", err));
  await pool.end();
}
process.exit(failed ? 1 : 0);
