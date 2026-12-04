// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { computeQuote, quoteAmounts } from "@/lib/quote/engine";
import { QuoteInputsSchema } from "@/lib/quote/schema";

/**
 * Phase 5a auctions on the real migrations (PGlite): bid rules, anti-sniping extension, closing
 * without the job, offers and lapses, payment settling the auction, stock and RLS.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const C = "00000000-0000-4000-8000-0000000000c1";
const NEWBIE = "00000000-0000-4000-8000-0000000000d1";
const LISTING = "40000000-0000-4000-8000-000000000001";
const AUCTION = "50000000-0000-4000-8000-000000000001";

let db: PGlite;
let snapshot: File | Blob;

beforeAll(async () => {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(__dirname, "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_"))
    .sort()) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  snapshot = await seed.dumpDataDir("none");
  await seed.close();
});

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${A}', 'a@example.com', now()),
      ('${B}', 'b@example.com', now()), ('${C}', 'c@example.com', now()),
      ('${NEWBIE}', 'new@example.com', now());
    update public.profiles set first_name = 'Pat', last_name = 'Lee', city = 'Dundee',
      postal_code = '60118', accepted_terms_version = '2026-11' where id <> '${NEWBIE}';
    insert into public.listings (id, owner_id, title, status, approx_area, bidding_enabled, item_value_cents)
      values ('${LISTING}', '${OWNER}', 'Folding tables', 'published', 'Dundee', true, 20000);
    insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('${LISTING}', 500, 1);
    insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
      values ('${LISTING}', 'Near Memorial Park', false);
  `);
});

afterEach(async () => {
  await db.close();
});

async function as(role: "superuser" | "service_role" | "authenticated" | "anon", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  const claims = JSON.stringify(sub ? { role, sub } : { role });
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}

async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await db.query<{ r: T }>(sql, params)).rows[0]!.r;
}

async function sql<T = Record<string, unknown>>(q: string, params: unknown[] = []) {
  await as("superuser");
  return one<T>(q, params);
}

/** Inserts a live auction directly; times are seconds from database now(). */
async function auction(o: { endsIn?: number; cutoffIn?: number; startsIn?: number; start?: number } = {}) {
  await as("superuser");
  await db.query(
    `insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
       starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, $3, '2099-03-10', '2099-03-12', 1, $4,
       now() + make_interval(secs => $5), now() + make_interval(secs => $6),
       now() + make_interval(secs => $6), now() + make_interval(secs => $7))`,
    [AUCTION, LISTING, OWNER, o.start ?? 300, o.startsIn ?? -3600, o.endsIn ?? 3600, o.cutoffIn ?? 86400],
  );
}

type BidResult = { ok: true; state: Record<string, unknown> } | { ok: false; code: string };
async function bid(user: string | null, amount: number): Promise<BidResult> {
  if (user) await as("authenticated", user);
  else await as("anon");
  try {
    return { ok: true, state: await one(`select public.place_bid($1, $2) as r`, [AUCTION, amount]) };
  } catch (err) {
    return { ok: false, code: (err as Error).message.trim() };
  }
}

const code = (r: BidResult) => (r.ok ? "ok" : r.code);

async function endNow() {
  await sql(`update public.auctions set ends_at = now() - interval '1 second',
               original_ends_at = now() - interval '1 second' where id = $1 returning 1 as r`, [AUCTION]);
}

async function closeJob() {
  await as("service_role");
  return one<number>(`select public.close_due_auctions() as r`);
}

async function offersJob() {
  await as("service_role");
  return one<number>(`select public.process_auction_offers() as r`);
}

async function status() {
  return sql<{ status: string; offers: { bidder: string; rank: number; status: string; rate: number }[] }>(
    `select jsonb_build_object('status', a.status, 'offers', coalesce((
       select jsonb_agg(jsonb_build_object('bidder', o.bidder_id, 'rank', o.rank, 'status', o.status,
                                           'rate', o.daily_rate_cents) order by o.rank)
         from public.auction_offers o where o.auction_id = a.id), '[]'::jsonb)) as r
       from public.auctions a where a.id = $1`,
    [AUCTION],
  );
}

/** Makes the pending offer's booking run out of time. */
async function lapseOffer() {
  await sql(
    `update public.bookings set expires_at = now() - interval '1 second'
      where id = (select booking_id from public.auction_offers where auction_id = $1 and status = 'pending')
      returning 1 as r`,
    [AUCTION],
  );
}

async function setConfig(set: string) {
  await sql(`update public.platform_config set ${set} returning 1 as r`);
}

describe("bid rules", () => {
  it("first bid at least the starting price, then at least $1/day above the highest", async () => {
    await auction({ start: 300 });
    expect(code(await bid(A, 299))).toBe("too_low");
    expect(code(await bid(A, 300))).toBe("ok");
    expect(code(await bid(B, 399))).toBe("too_low");
    const r = await bid(B, 400);
    expect(r.ok && r.state.highestBidCents).toBe(400);
    expect(r.ok && r.state.minNextBidCents).toBe(500);
  });

  it("allows at most 3 bids per bidder per auction", async () => {
    await auction();
    for (const amount of [300, 400, 500]) expect(code(await bid(A, amount))).toBe("ok");
    expect(code(await bid(A, 600))).toBe("max_bids");
    expect(code(await bid(B, 600))).toBe("ok");
  });

  it("the owner cannot bid on their own auction", async () => {
    await auction();
    expect(code(await bid(OWNER, 300))).toBe("own_auction");
  });

  it("bidders must be signed in and onboarded", async () => {
    await auction();
    // Signed out: place_bid is no longer executable by anon at all (Phase 11a audit).
    expect(code(await bid(null, 300))).toMatch(/^permission denied/);
    expect(code(await bid(NEWBIE, 300))).toBe("not_eligible");
  });

  it("floor (30%) and cap (130%) are off by default and enforced when switched on", async () => {
    await auction({ start: 100 });
    expect(code(await bid(A, 100))).toBe("ok"); // below 30% of $5
    await setConfig("auction_floor_enabled = true, auction_cap_enabled = true, auction_min_increment_cents = 0");
    await sql(`delete from public.bids returning 1 as r`);
    expect(code(await bid(B, 149))).toBe("below_floor");
    expect(code(await bid(B, 651))).toBe("above_cap");
    expect(code(await bid(B, 650))).toBe("ok");
  });

  it("rejects bids before the start and after the end, even if the close job never ran", async () => {
    await auction({ startsIn: 60 });
    expect(code(await bid(A, 300))).toBe("not_started");
    await sql(`update public.auctions set starts_at = now() - interval '1 hour' returning 1 as r`);
    expect(code(await bid(A, 300))).toBe("ok");
    await endNow();
    expect(code(await bid(B, 400))).toBe("ended");
    expect(await status()).toEqual({ status: "open", offers: [] });
  });

  it("placing a bid never charges anything", async () => {
    await auction();
    await bid(A, 300);
    expect(
      await sql(`select jsonb_build_array((select count(*) from public.bookings),
                   (select count(*) from public.booking_payments),
                   (select count(*) from public.checkout_sessions)) as r`),
    ).toEqual([0, 0, 0]);
  });
});

describe("anti-sniping extension", () => {
  async function extendedBy(setup: string) {
    await sql(`update public.auctions set ${setup} where id = $1 returning 1 as r`, [AUCTION]);
    const before = await sql<string>(`select ends_at::text as r from public.auctions where id = $1`, [AUCTION]);
    expect(code(await bid(A, 300))).toBe("ok");
    return sql<number>(
      `select extract(epoch from ends_at - $2::timestamptz)::float8 as r from public.auctions where id = $1`,
      [AUCTION, before],
    );
  }

  it("a bid with 1:59 left extends the end by 2 minutes", async () => {
    await auction();
    expect(await extendedBy("ends_at = now() + interval '119 seconds', original_ends_at = now() + interval '119 seconds'")).toBe(120);
  });

  it("a bid with 2:01 left does not extend", async () => {
    await auction();
    expect(await extendedBy("ends_at = now() + interval '121 seconds', original_ends_at = now() + interval '121 seconds'")).toBe(0);
  });

  it("total extension is capped at 10 minutes", async () => {
    await auction();
    // Already extended 9:50 (original end 530 s ago + 600 s cap = 70 s from now).
    expect(
      await extendedBy("original_ends_at = now() - interval '530 seconds', ends_at = now() + interval '60 seconds'"),
    ).toBe(10);
    expect(
      await sql<number>(`select extract(epoch from ends_at - original_ends_at)::float8 as r from public.auctions`),
    ).toBe(600);
  });

  it("the end never passes the pickup cutoff", async () => {
    await auction();
    expect(
      await extendedBy("ends_at = now() + interval '60 seconds', original_ends_at = now() + interval '60 seconds', pickup_cutoff = now() + interval '90 seconds'"),
    ).toBe(30);
    expect(await sql<boolean>(`select ends_at = pickup_cutoff as r from public.auctions`)).toBe(true);
  });
});

describe("closing and offers", () => {
  it("highest bid wins; the winner gets a pending booking held 60 minutes at the winning rate", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 450);
    await endNow();
    expect(await closeJob()).toBe(1);
    expect(await status()).toMatchObject({ status: "offered", offers: [{ bidder: B, rank: 1, status: "pending", rate: 450 }] });
    const b = await sql<Record<string, unknown>>(
      `select jsonb_build_object('renter', renter_id, 'status', status, 'handoff', handoff,
         'rental', rental_cents, 'fee', service_fee_cents, 'tax', tax_cents, 'total', total_cents,
         'holdMinutes', round(extract(epoch from expires_at - now()) / 60), 'rate', quote #> '{auction,dailyRateCents}') as r
         from public.bookings`,
    );
    // 2 days × 1 unit × $4.50; fee 10% = 90, raised to the $1.50 minimum (Phase 9b); tax 7% on
    // rental + fee (config_values) = 73.5 → 74.
    expect(b).toEqual({ renter: B, status: "pending_payment", handoff: "pickup", rental: 900, fee: 150, tax: 74, total: 1124, holdMinutes: 60, rate: 450 });
  });

  it("the SQL winner quote matches the quote engine at the winning rate", async () => {
    await auction();
    await bid(A, 333);
    await endNow();
    await closeJob();
    await as("superuser");
    const inputs = QuoteInputsSchema.parse(
      await one(`select public.get_quote_inputs($1, '2099-03-10', '2099-03-12') as r`, [LISTING]),
    );
    const q = computeQuote(
      { ...inputs, dailyRateCents: 333, discountTiers: [], unitsAvailable: 1 },
      { listingId: LISTING, startDate: "2099-03-10", endDate: "2099-03-12", quantity: 1, handoff: "pickup" },
      "2099-03-01",
    );
    if (!q.ok) throw new Error("quote failed");
    const { rentalCents, discountCents, serviceFeeCents, taxCents, totalCents, holdCents } = quoteAmounts(q.quote);
    expect(
      await sql(`select jsonb_build_object('rentalCents', rental_cents, 'discountCents', discount_cents,
                   'serviceFeeCents', service_fee_cents, 'taxCents', tax_cents, 'totalCents', total_cents,
                   'holdCents', hold_cents) as r from public.bookings`),
    ).toEqual({ rentalCents, discountCents, serviceFeeCents, taxCents, totalCents, holdCents });
  });

  it("on a tie the earlier bid wins", async () => {
    await setConfig("auction_min_increment_cents = 0");
    await auction();
    expect(code(await bid(A, 500))).toBe("ok");
    expect(code(await bid(B, 500))).toBe("ok");
    await sql(
      `update public.bids
          set placed_at = case bidder_id
            when $1 then '2026-12-04T10:00:01Z'::timestamptz
            when $2 then '2026-12-04T10:00:00Z'::timestamptz end
        returning 1 as r`,
      [A, B],
    );
    await endNow();
    await closeJob();
    expect((await status()).offers).toEqual([{ bidder: B, rank: 1, status: "pending", rate: 500 }]);
  });

  it("orders exact timestamp ties by the lower sequence after amount and placed_at", async () => {
    await setConfig("auction_min_increment_cents = 0");
    await auction();
    expect(code(await bid(A, 500))).toBe("ok");
    expect(code(await bid(B, 500))).toBe("ok");
    const seqs = await sql<Array<{ bidder_id: string; seq: number }>>(
      "select coalesce(jsonb_agg(jsonb_build_object('bidder_id', bidder_id, 'seq', seq) order by seq), '[]'::jsonb) as r from public.bids",
    );
    expect(seqs.map((b) => b.bidder_id)).toEqual([A, B]);
    await sql(`update public.bids set placed_at = '2026-12-04T10:00:00Z' returning 1 as r`);
    await endNow();
    await closeJob();
    expect((await status()).offers[0]?.bidder).toBe(A);
  });

  it("Book now racing the due close results in exactly one offer", async () => {
    await auction();
    const limits = await sql<{ floor: number; cap: number }>(
      `select jsonb_build_object(
                'floor', public.apply_bps(p.daily_rate_cents, c.bid_floor_bps)::int,
                'cap', public.apply_bps(p.daily_rate_cents, c.bid_cap_bps)::int) as r
         from public.listing_pricing p cross join public.platform_config c
        where p.listing_id = $1`,
      [LISTING],
    );
    await sql(
      "update public.auctions set floor_cents = $2, cap_cents = $3 where id = $1 returning 1 as r",
      [AUCTION, limits.floor, limits.cap],
    );
    const bookNow = await bid(A, limits.cap);
    expect(code(bookNow)).toBe("ok");
    expect(bookNow.ok && bookNow.state.bookNow).toBe(true);
    expect(code(await bid(B, limits.cap - 1))).not.toBe("ok");
    expect(await closeJob()).toBe(0);
    expect((await status()).offers).toHaveLength(1);
    expect((await status()).offers[0]).toMatchObject({ bidder: A, status: "pending", rate: limits.cap });
  });

  it("skips a suspended top bidder and offers the next eligible bidder", async () => {
    await auction();
    expect(code(await bid(A, 400))).toBe("ok");
    expect(code(await bid(B, 500))).toBe("ok");
    await endNow();
    await closeJob();
    await sql(
      `insert into public.account_restrictions (user_id, status, reason)
       values ($1, 'suspended', 'test suspension')
       returning 1 as r`,
      [B],
    );
    expect(await offersJob()).toBe(1);
    expect((await status()).offers.map((offer) => [offer.bidder, offer.status])).toEqual([
      [B, "lapsed"],
      [A, "pending"],
    ]);
    expect(
      await sql<number>(
        "select count(*)::int as r from public.auction_events where auction_id = $1 and kind = 'bidder_skipped'",
        [AUCTION],
      ),
    ).toBe(1);
  });

  it("closes lazily on read when the job is late", async () => {
    await auction();
    await bid(A, 300);
    await endNow();
    await as("anon");
    const s = await one<{ phase: string; bids: unknown[] }>(`select public.get_auction_state($1) as r`, [AUCTION]);
    expect(s.phase).toBe("offered");
    expect((await status()).offers).toHaveLength(1);
    expect(await closeJob()).toBe(0);
  });

  it("an unpaid winner times out and the next bidder gets 1 hour, until nobody is left", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 400);
    await bid(C, 500);
    await endNow();
    await closeJob();
    expect(await offersJob()).toBe(0); // still within the hour

    await lapseOffer();
    expect(await offersJob()).toBe(1);
    let s = await status();
    expect(s.status).toBe("offered");
    expect(s.offers.map((o) => [o.bidder, o.status])).toEqual([[C, "lapsed"], [B, "pending"]]);
    expect(
      await sql(`select jsonb_object_agg(renter_id, status) as r from public.bookings`),
    ).toEqual({ [C]: "expired", [B]: "pending_payment" });

    await lapseOffer();
    await offersJob();
    await lapseOffer();
    await offersJob();
    s = await status();
    expect(s.status).toBe("unsold");
    expect(s.offers.map((o) => [o.bidder, o.rank, o.status])).toEqual([
      [C, 1, "lapsed"], [B, 2, "lapsed"], [A, 3, "lapsed"],
    ]);
  });

  it("with offer_next_bidder off, an unpaid winner ends the auction unsold", async () => {
    await setConfig("auction_offer_next_bidder = false");
    await auction();
    await bid(A, 300);
    await bid(B, 400);
    await endNow();
    await closeJob();
    await lapseOffer();
    await offersJob();
    expect(await status()).toMatchObject({ status: "unsold", offers: [{ bidder: B, status: "lapsed" }] });
  });

  it("no eligible bids ends unsold", async () => {
    await auction();
    await bid(A, 300);
    await sql(`update public.bids set eligible = false returning 1 as r`);
    await endNow();
    await closeJob();
    expect(await status()).toEqual({ status: "unsold", offers: [] });
  });

  it("offers stop before the pickup cutoff: a late start must still fit a session, else no offer", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 400);
    await endNow();
    // Cap = cutoff - 15 min margin; latest start = cap - (30 min session + 4).
    await sql(`update public.auctions set pickup_cutoff = now() + interval '90 minutes' returning 1 as r`);
    await closeJob();
    expect(
      await sql<boolean>(`select expires_at = (select pickup_cutoff - interval '49 minutes' from public.auctions) as r
                            from public.auction_offers`),
    ).toBe(true);
    await lapseOffer();
    // 55 - 49 = 6 minutes left to start: under the 10-minute minimum offer.
    await sql(`update public.auctions set pickup_cutoff = now() + interval '55 minutes' returning 1 as r`);
    await offersJob();
    expect(await status()).toMatchObject({ status: "unsold", offers: [{ bidder: B, status: "lapsed" }] });
  });

  it("payment through the Phase 4 flow confirms the booking and marks the auction sold", async () => {
    await auction();
    await bid(A, 300);
    await endNow();
    await closeJob();
    const booking = await sql<{ id: string; total: number }>(
      `select jsonb_build_object('id', id, 'total', total_cents) as r from public.bookings`,
    );
    await as("service_role");
    await db.query(
      `select public.record_checkout_session($1, $2, 'cs_test_a', 'https://checkout.stripe.test/a',
         now() + interval '50 minutes', 0, $3)`,
      [booking.id, A, booking.total],
    );
    const out = await one<{ outcome: string }>(
      `select public.payment_session_completed('cs_test_a', $1, 'pi_a', $2) as r`,
      [booking.id, booking.total],
    );
    expect(out.outcome).toBe("confirmed");
    expect(await status()).toMatchObject({ status: "sold", offers: [{ bidder: A, status: "paid" }] });
    expect(
      await sql(`select jsonb_agg(kind order by id) as r from public.auction_events`),
    ).toEqual(["bid_placed", "closed", "offer_created", "offer_paid", "sold"]);
  });

  it("the auction reserves its stock until it is unsold", async () => {
    await auction();
    const units = () => sql<number>(`select public.listing_units_available($1, '2099-03-10', '2099-03-12') as r`, [LISTING]);
    expect(await units()).toBe(0);
    await bid(A, 300);
    await endNow();
    await closeJob();
    expect(await units()).toBe(0); // the offer booking holds
    await lapseOffer();
    expect(await units()).toBe(0); // lapsed but not processed: the auction still holds
    await offersJob();
    expect(await units()).toBe(1);
  });
});

describe("winner payment with extras", () => {
  const AMOUNTS = (rental: number) => ({
    rentalCents: rental, discountCents: 0, serviceFeeCents: 60, deliveryCents: 0, installationCents: 0,
    protectionCents: 60, taxCents: 46, totalCents: rental + 166, holdCents: 6000,
  });

  async function offered() {
    await auction();
    await bid(A, 300);
    await endNow();
    await closeJob();
    return sql<{ id: string; expires: string }>(
      `select jsonb_build_object('id', id, 'expires', expires_at) as r from public.bookings`,
    );
  }

  async function rebook(amounts: object) {
    await as("service_role");
    try {
      return await one<{ id: string }>(
        `select public.auction_rebook(target => $1, renter => $2, amounts => $3::jsonb,
           quote => '{}'::jsonb, protection => true) as r`,
        [AUCTION, A, JSON.stringify(amounts)],
      );
    } catch (err) {
      return { error: (err as Error).message.trim() };
    }
  }

  it("replaces the booking, keeps the winning rate and the offer's hold", async () => {
    const old = await offered();
    expect(await rebook(AMOUNTS(700))).toEqual({ error: "amount_mismatch" });
    const r = (await rebook(AMOUNTS(600))) as { id: string };
    expect(
      await sql(`select jsonb_build_object('old', (select status from public.bookings where id = $1),
                   'new', (select status from public.bookings where id = $2),
                   'sameHold', (select expires_at from public.bookings where id = $2) = $3::timestamptz,
                   'protection', (select protection from public.booking_extras where booking_id = $2),
                   'offer', (select booking_id from public.auction_offers)) as r`,
        [old.id, r.id, old.expires]),
    ).toEqual({ old: "cancelled", new: "pending_payment", sameHold: true, protection: true, offer: r.id });
  });

  it("extras are locked once payment has started", async () => {
    const old = await offered();
    const total = await sql<number>(`select total_cents as r from public.bookings where id = $1`, [old.id]);
    await as("service_role");
    await db.query(
      `select public.record_checkout_session($1, $2, 'cs_test_b', 'https://x.test', now() + interval '50 minutes', 0, $3)`,
      [old.id, A, total],
    );
    expect(await rebook(AMOUNTS(600))).toEqual({ error: "extras_locked" });
  });
});

describe("payment window", () => {
  async function offeredTo(winner: string, runnerUp?: string) {
    await auction();
    if (runnerUp) await bid(runnerUp, 300);
    await bid(winner, 400);
    await endNow();
    await closeJob();
    return sql<{ id: string; total: number }>(
      `select jsonb_build_object('id', booking_id, 'total', (select total_cents from public.bookings b where b.id = booking_id)) as r
         from public.auction_offers where status = 'pending'`,
    );
  }

  /** Calls auction_start_payment for a session ending `sessionSecs` from now. */
  async function start(bookingId: string, renter: string, sessionSecs = 1830) {
    await as("service_role");
    try {
      return await one<{ expiresAt: string; paymentStartedAt: string }>(
        `select public.auction_start_payment($1, $2, now() + make_interval(secs => $3)) as r`,
        [bookingId, renter, sessionSecs],
      );
    } catch (err) {
      return { error: (err as Error).message.trim() };
    }
  }

  const holdMinutesLeft = () =>
    sql<{ booking: number; offer: number }>(
      `select jsonb_build_object(
         'booking', round(extract(epoch from b.expires_at - now()) / 30) / 2,
         'offer', round(extract(epoch from o.expires_at - now()) / 30) / 2) as r
         from public.auction_offers o join public.bookings b on b.id = o.booking_id where o.status = 'pending'`,
    );

  it("payment can start with 3 minutes left; offer and hold extend to the session end (+2 min grace)", async () => {
    const b = await offeredTo(A);
    await sql(`update public.bookings set expires_at = now() + interval '3 minutes' returning 1 as r`);
    await sql(`update public.auction_offers set expires_at = now() + interval '3 minutes' returning 1 as r`);
    const r = await start(b.id, A);
    expect(r).toMatchObject({ paymentStartedAt: expect.any(String) });
    expect(await holdMinutesLeft()).toEqual({ booking: 32.5, offer: 32.5 }); // 30.5 + 2
    expect(await sql(`select jsonb_agg(kind order by id) as r from public.auction_events`)).toContain(
      "payment_started",
    );

    // Once a session is open, its time is fixed: no further extension.
    await as("service_role");
    await db.query(
      `select public.record_checkout_session($1, $2, 'cs_test_w', 'https://x.test', now() + interval '1830 seconds', 0, $3)`,
      [b.id, A, b.total],
    );
    await start(b.id, A, 1900);
    expect(await holdMinutesLeft()).toEqual({ booking: 32.5, offer: 32.5 });

    await as("authenticated", A);
    const s = await one<{ viewer: { offer: { finishPaymentBy: string | null } } }>(
      `select public.get_auction_state($1) as r`,
      [AUCTION],
    );
    expect(s.viewer.offer.finishPaymentBy).not.toBeNull();
    const status = await one<{ auction: { finishPaymentBy: string | null } }>(
      `select public.get_booking_payment_status($1) as r`,
      [b.id],
    );
    expect(status.auction.finishPaymentBy).toBe(s.viewer.offer.finishPaymentBy);
  });

  it("extends at most once per offer: a retry after Stripe failed reuses the first deadline", async () => {
    const b = await offeredTo(A);
    await sql(`update public.bookings set expires_at = now() + interval '3 minutes' returning 1 as r`);
    await sql(`update public.auction_offers set expires_at = now() + interval '3 minutes' returning 1 as r`);
    const first = await start(b.id, A);
    expect(await holdMinutesLeft()).toEqual({ booking: 32.5, offer: 32.5 });

    // Stripe failed (no session recorded); a retry with a slightly earlier end reuses the deadline.
    expect(await start(b.id, A, 1800)).toEqual(first);
    // Later (deadline 20 min away), a retry's 30-min session is refused, not extended.
    await sql(`update public.bookings set expires_at = now() + interval '20 minutes' returning 1 as r`);
    await sql(`update public.auction_offers set expires_at = now() + interval '20 minutes' returning 1 as r`);
    expect(await start(b.id, A)).toEqual({ error: "hold_ending" });
    expect(await holdMinutesLeft()).toEqual({ booking: 20, offer: 20 });
    expect(
      await sql(`select count(*)::int as r from public.auction_events where kind = 'payment_started'`),
    ).toBe(1);
  });

  it("never extends past the pickup cutoff minus the margin, and rejects expired or foreign offers", async () => {
    const b = await offeredTo(A);
    // Cap = cutoff - 15 min = 30 min from now; a 30.5-min session + 2 doesn't fit.
    await sql(`update public.auctions set pickup_cutoff = now() + interval '45 minutes' returning 1 as r`);
    expect(await start(b.id, A)).toEqual({ error: "hold_ending" });
    expect(await start(b.id, B)).toEqual({ error: "no_offer" });
    expect(await start(b.id, A, 60)).toEqual({ error: "invalid_request" });
    await lapseOffer();
    expect(await start(b.id, A)).toEqual({ error: "offer_expired" });
  });

  it("an expired session releases the booking and the offer moves to the next bidder", async () => {
    const b = await offeredTo(A, B);
    await start(b.id, A);
    await as("service_role");
    await db.query(
      `select public.record_checkout_session($1, $2, 'cs_test_x', 'https://x.test', now() + interval '1830 seconds', 0, $3)`,
      [b.id, A, b.total],
    );
    await db.query(`select public.payment_session_closed('cs_test_x', $1, 'expired')`, [b.id]);
    expect(await offersJob()).toBe(1);
    expect((await status()).offers.map((o) => [o.bidder, o.status])).toEqual([[A, "lapsed"], [B, "pending"]]);
  });

  it("owners see only 'Bidder n' until payment is confirmed, then first name + last initial", async () => {
    const b = await offeredTo(A, B);
    const ownerView = async () => {
      await as("authenticated", OWNER);
      return {
        bookings: (await db.query(`select renter_id from public.bookings`)).rows,
        winner: (await one<{ winner: unknown }>(`select public.get_auction_state($1) as r`, [AUCTION])).winner,
      };
    };
    expect(await ownerView()).toEqual({
      bookings: [],
      winner: { label: "Bidder 2", offerStatus: "pending", firstName: null, lastInitial: null },
    });
    await as("authenticated", B);
    expect((await one<{ winner: unknown }>(`select public.get_auction_state($1) as r`, [AUCTION])).winner).toBeNull();

    await as("service_role");
    await db.query(
      `select public.record_checkout_session($1, $2, 'cs_test_o', 'https://x.test', now() + interval '1830 seconds', 0, $3)`,
      [b.id, A, b.total],
    );
    await db.query(`select public.payment_session_completed('cs_test_o', $1, 'pi_o', $2)`, [b.id, b.total]);
    expect(await ownerView()).toEqual({
      bookings: [{ renter_id: A }],
      winner: { label: "Bidder 2", offerStatus: "paid", firstName: "Pat", lastInitial: "L" },
    });
  });
});

describe("live bidding support", () => {
  it("each bid touches the auction row, so one Realtime subscription hears it", async () => {
    await auction();
    await sql(`update public.auctions set updated_at = now() - interval '1 hour' returning 1 as r`);
    await bid(A, 300);
    expect(
      await sql(`select (updated_at > now() - interval '1 minute') as r from public.auctions`),
    ).toBe(true);
  });

  it("listing_auctions summarises the current auction for anyone, without bidder data", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 450);
    await as("anon");
    const r = await one<{ serverNow: string; auctions: Record<string, unknown>[] }>(
      `select public.listing_auctions(array[$1]::uuid[]) as r`,
      [LISTING],
    );
    expect(r.serverNow).toEqual(expect.any(String));
    expect(r.auctions).toEqual([
      {
        listingId: LISTING,
        auctionId: AUCTION,
        phase: "live",
        startingPriceCents: 300,
        highestBidCents: 450,
        bidCount: 2,
        startsAt: expect.any(String),
        endsAt: expect.any(String),
      },
    ]);
    await sql(`update public.listings set status = 'draft' returning 1 as r`);
    await as("anon");
    expect(
      (await one<{ auctions: unknown[] }>(`select public.listing_auctions(array[$1]::uuid[]) as r`, [LISTING]))
        .auctions,
    ).toEqual([]);
  });

  it("viewer.offer.rank tells the winner (1) from a bidder the offer passed to (2+)", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 400);
    await endNow();
    await closeJob();
    await as("authenticated", B);
    const won = await one<{ viewer: { offer: { rank: number } } }>(`select public.get_auction_state($1) as r`, [AUCTION]);
    expect(won.viewer.offer.rank).toBe(1);
    await lapseOffer();
    await offersJob();
    await as("authenticated", A);
    const passed = await one<{ viewer: { offer: { rank: number; status: string } } }>(
      `select public.get_auction_state($1) as r`,
      [AUCTION],
    );
    expect(passed.viewer.offer).toMatchObject({ rank: 2, status: "pending" });
  });
});

describe("create_auction", () => {
  // create_auction is internal (callable only from listing_save_bidding), so run it as the table
  // owner with the caller's JWT claims; auth.uid() still identifies the user.
  async function create(user: string) {
    await as("superuser");
    await db.exec(`select set_config('request.jwt.claims', '{"role":"authenticated","sub":"${user}"}', false);`);
    return one(
      `select public.create_auction($1, '2099-03-10', '2099-03-12', 1, 300, now(),
         now() + interval '1 day', now() + interval '2 days') as r`,
      [LISTING],
    ).then(
      (r) => ({ ok: true, r }),
      (e: Error) => ({ ok: false, code: e.message.trim() }),
    );
  }

  it("only the owner of a published listing with bidding on can start one", async () => {
    expect(await create(A)).toEqual({ ok: false, code: "listing_not_found" });
    await sql(`update public.listings set bidding_enabled = false returning 1 as r`);
    expect(await create(OWNER)).toEqual({ ok: false, code: "bidding_disabled" });
    await sql(`update public.listings set bidding_enabled = true returning 1 as r`);
    expect(await create(OWNER)).toMatchObject({ ok: true, r: { phase: "live", startingPriceCents: 300 } });
  });

  it("the auction must end at least 90 minutes (config) before the pickup cutoff", async () => {
    const make = async (cutoffMinutesAfterEnd: number) => {
      await as("superuser");
      await db.exec(`select set_config('request.jwt.claims', '{"role":"authenticated","sub":"${OWNER}"}', false);`);
      return one(
        `select public.create_auction($1, '2099-03-10', '2099-03-12', 1, 300, now(), now() + interval '1 day',
           now() + interval '1 day' + make_interval(mins => $2)) as r`,
        [LISTING, cutoffMinutesAfterEnd],
      ).then(
        () => "ok",
        (e: Error) => e.message.trim(),
      );
    };
    expect(await make(89)).toBe("invalid_times");
    expect(await make(90)).toBe("ok");
  });
});

describe("create_auction access", () => {
  it("authenticated and anon cannot call it directly", async () => {
    for (const [role, sub] of [["authenticated", OWNER], ["anon", undefined]] as const) {
      await as(role, sub);
      await expect(
        db.query(
          `select public.create_auction($1, '2099-03-10', '2099-03-12', 1, 300, now(),
             now() + interval '1 day', now() + interval '2 days')`,
          [LISTING],
        ),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe("RLS", () => {
  it("anyone reads auction state and amounts with anonymised bidders; bidders read only their own bids", async () => {
    await auction();
    await bid(A, 300);
    await bid(B, 400);
    await as("anon");
    expect((await db.query(`select id from public.auctions`)).rows).toHaveLength(1);
    const rows = (await db.query<{ label: string; amount: number; mine: boolean }>(
      `select bidder_label as label, amount_cents as amount, is_mine as mine
         from public.auction_bids_public order by amount_cents`,
    )).rows;
    expect(rows).toEqual([
      { label: "Bidder 1", amount: 300, mine: null },
      { label: "Bidder 2", amount: 400, mine: null },
    ]);
    await expect(db.query(`select * from public.bids`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`select * from public.auction_events`)).rejects.toThrow(/permission denied/);

    await as("authenticated", A);
    expect((await db.query(`select amount_cents from public.bids`)).rows).toEqual([{ amount_cents: 300 }]);
    const state = await one<{ bids: { label: string; mine: boolean }[] }>(`select public.get_auction_state($1) as r`, [AUCTION]);
    expect(state.bids.map((b) => [b.label, b.mine])).toEqual([["Bidder 2", false], ["Bidder 1", true]]);
    expect(JSON.stringify(state)).not.toContain(B);
  });

  it("nobody writes bids or auction state directly", async () => {
    await auction();
    for (const [role, sub] of [["authenticated", A], ["authenticated", OWNER], ["anon", undefined]] as const) {
      await as(role, sub);
      await expect(
        db.query(`insert into public.bids (auction_id, bidder_id, amount_cents) values ($1, $2, 999)`, [AUCTION, A]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query(`update public.auctions set ends_at = ends_at + interval '1 day'`),
      ).rejects.toThrow(/permission denied/);
    }
    await as("authenticated", A);
    await expect(db.query(`select public.close_due_auctions()`)).rejects.toThrow(/permission denied/);
  });
});
