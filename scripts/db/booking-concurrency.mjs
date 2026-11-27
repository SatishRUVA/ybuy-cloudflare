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
//
//   pnpm db:concurrency -- --yes [--only bookings|bids] [--bidders 8]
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
    only: { type: "string" },
  },
});
const REQUESTS = Number(opts.requests);
const UNITS = Number(opts.units);
const HOLD_SECONDS = Number(opts["hold-ms"]) / 1000;
const BIDDERS = Number(opts.bidders);
const RUN_BOOKINGS = opts.only !== "bids";
const RUN_BIDS = opts.only !== "bookings";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL (Supabase → Project Settings → Database → connection string).");
  process.exit(2);
}
if (!opts.yes) {
  console.error("This writes and then deletes test rows. Re-run with --yes against a dev database.");
  process.exit(2);
}
if (!(BIDDERS >= 2)) {
  console.error("--bidders must be at least 2.");
  process.exit(2);
}
if (!(UNITS >= 1 && REQUESTS > UNITS)) {
  console.error("--requests must be greater than --units (>= 1).");
  process.exit(2);
}

const ssl = /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
const pool = new pg.Pool({ connectionString: url, ssl, max: Math.max(REQUESTS, BIDDERS) + 1 });

const owner = randomUUID();
const renters = Array.from({ length: REQUESTS }, () => randomUUID());
const listing = randomUUID();
const bidders = Array.from({ length: BIDDERS }, () => randomUUID());
const auctionListing = randomUUID();
const auction = randomUUID();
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
    // Auctions first (cascades bids, offers and events), then bookings, then the users.
    await c.query("delete from public.auctions where listing_id = any($1::uuid[])", [[listing, auctionListing]]);
    await c.query("delete from public.bookings where listing_id = any($1::uuid[])", [[listing, auctionListing]]);
    // Cascades to profiles, the listings and their child rows.
    await c.query("delete from auth.users where id = any($1::uuid[])", [[owner, ...renters, ...bidders]]);
  } finally {
    c.release();
  }
}

async function attempt(client, renter) {
  const t0 = performance.now();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select public.create_booking(renter => $1, target => $2, start_date => $3::date,
         end_date => $4::date, quantity => 1, handoff => 'pickup', amounts => $5::jsonb,
         quote => '{"concurrencyTest":true}'::jsonb) as b`,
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

async function bidAttempt(client, bidder) {
  const t0 = performance.now();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: bidder }),
    ]);
    await client.query("select public.place_bid($1, $2)", [auction, BID_CENTS]);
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

let failed = false;
try {
  if (RUN_BOOKINGS) await runBookings();
  else await setup(); // the auction test reuses the owner
  if (RUN_BIDS && !(await runBids())) failed = true;
} catch (err) {
  failed = true;
  console.error("ERROR", err);
} finally {
  await cleanup().catch((err) => console.error("cleanup failed (remove *@concurrency.invalid users)", err));
  await pool.end();
}
process.exit(failed ? 1 : 0);
