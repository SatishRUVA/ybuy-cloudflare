// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Phase 7 dashboard functions on the real migrations (PGlite): each returns only the caller's
 * rows, owners see only their listings' bookings (renter as "First L."), and the exact pickup
 * address stays hidden until the booking is confirmed and paid.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const LISTING = "40000000-0000-4000-8000-000000000001";
const OTHER_LISTING = "40000000-0000-4000-8000-000000000002";
const DRAFT = "40000000-0000-4000-8000-000000000003";
const AUCTION = "60000000-0000-4000-8000-000000000001";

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

async function as(role: "superuser" | "anon" | "authenticated", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  const claims = JSON.stringify(sub ? { role, sub } : { role });
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}

async function call<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ data: T }>(`select ${sql} as data`, params);
  return res.rows[0]!.data;
}

type Page = { total: number; items: Record<string, unknown>[] };

/** Inserts a booking as superuser; `paid` also records a paid payment. Dates are far from today. */
async function seedBooking(o: {
  id: string;
  renter?: string;
  listing?: string;
  start: string;
  end: string;
  status?: "pending_payment" | "confirmed" | "cancelled";
  expires?: string;
  paid?: boolean;
  handoff?: "pickup" | "delivery";
}) {
  const status = o.status ?? "confirmed";
  await db.query(
    `insert into public.bookings (id, renter_id, listing_id, start_date, end_date, quantity, handoff,
       status, rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
     values ($1, $2, $3, $4, $5, 1, $6, 'pending_payment', 500, 50, 39, 589, 1500,
       '{"snapshot":true}'::jsonb, $7::timestamptz)`,
    [
      o.id,
      o.renter ?? RENTER,
      o.listing ?? LISTING,
      o.start,
      o.end,
      o.handoff ?? "pickup",
      o.expires ?? "2099-01-01T00:00:00Z",
    ],
  );
  if (status !== "pending_payment") {
    await db.query("update public.bookings set status = $2 where id = $1", [o.id, status]);
  }
  if (o.paid) {
    await db.query(
      `insert into public.booking_payments (booking_id, amount_cents, owner_share_cents,
         platform_share_cents, status, paid_at) values ($1, 589, 500, 89, 'paid', now())`,
      [o.id],
    );
  }
}

const B_UP = "70000000-0000-4000-8000-000000000001";
const B_PENDING = "70000000-0000-4000-8000-000000000002";
const B_PAST = "70000000-0000-4000-8000-000000000003";
const B_OTHER_RENTER = "70000000-0000-4000-8000-000000000004";
const B_OTHER_OWNER = "70000000-0000-4000-8000-000000000005";
const B_ACTIVE = "70000000-0000-4000-8000-000000000006";

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now()),
      ('${OTHER}', 'other@example.com', now());
    update public.profiles set first_name = 'Olivia', last_name = 'Owner' where id = '${OWNER}';
    update public.profiles set first_name = 'Rita', last_name = 'Renter' where id = '${RENTER}';
    update public.profiles set first_name = 'Omar', last_name = 'Other' where id = '${OTHER}';
  `);
  for (const [id, owner, status] of [
    [LISTING, OWNER, "published"],
    [OTHER_LISTING, OTHER, "published"],
    [DRAFT, OWNER, "draft"],
  ] as const) {
    await db.query(
      `insert into public.listings (id, owner_id, title, status, approx_area)
       values ($1, $2, 'Folding tables', $3, 'Dundee')`,
      [id, owner, status],
    );
    await db.query(
      `insert into public.listing_private_address (listing_id, street_address, city, region, postal_code)
       values ($1, '742 Evergreen Terrace', 'Omaha', 'NE', '68132')`,
      [id],
    );
    await db.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 3)",
      [id],
    );
    await db.query(
      "insert into public.listing_handoff (listing_id, pickup_area) values ($1, 'Near Memorial Park')",
      [id],
    );
  }
  await seedBooking({ id: B_UP, start: "2099-03-10", end: "2099-03-12", paid: true });
  await seedBooking({ id: B_PENDING, start: "2099-04-10", end: "2099-04-12", status: "pending_payment" });
  await seedBooking({ id: B_PAST, start: "2020-03-10", end: "2020-03-12", paid: true });
  await seedBooking({ id: B_ACTIVE, start: "2020-01-01", end: "2099-12-31", paid: true });
  await seedBooking({
    id: B_OTHER_RENTER,
    renter: OTHER,
    listing: LISTING,
    start: "2099-05-10",
    end: "2099-05-12",
    paid: true,
  });
  await seedBooking({
    id: B_OTHER_OWNER,
    renter: OWNER,
    listing: OTHER_LISTING,
    start: "2099-05-10",
    end: "2099-05-12",
    paid: true,
  });
});

afterEach(async () => {
  await db.close();
});

const ids = (p: Page) => p.items.map((i) => i.id);

describe("renter bookings", () => {
  it("returns only the caller's bookings per tab", async () => {
    await as("authenticated", RENTER);
    const upcoming = await call<Page>("public.dashboard_renter_bookings('upcoming')");
    expect(ids(upcoming)).toEqual([B_UP, B_PENDING]);
    expect(upcoming.total).toBe(2);
    expect((await call<Page>("public.dashboard_renter_bookings('active')")).items.map((i) => i.id)).toEqual([B_ACTIVE]);
    expect(ids(await call<Page>("public.dashboard_renter_bookings('past')"))).toEqual([B_PAST]);

    await as("authenticated", OTHER);
    const theirs = await call<Page>("public.dashboard_renter_bookings('upcoming')");
    expect(ids(theirs)).toEqual([B_OTHER_RENTER]);
  });

  it("gives the next action and paginates", async () => {
    await as("authenticated", RENTER);
    const first = await call<Page>("public.dashboard_renter_bookings('upcoming', 1, 0)");
    expect(first.total).toBe(2);
    expect(first.items).toHaveLength(1);
    // The fixture confirms without pickup windows, so the renter is asked to choose them (Phase 8a).
    expect(first.items[0]!.nextAction).toBe("choose_windows");
    const second = await call<Page>("public.dashboard_renter_bookings('upcoming', 1, 1)");
    expect(second.items[0]).toMatchObject({ id: B_PENDING, nextAction: "continue_payment" });
  });

  it("reads an expired hold as past", async () => {
    await as("superuser");
    await seedBooking({
      id: "70000000-0000-4000-8000-0000000000aa",
      start: "2099-06-01",
      end: "2099-06-02",
      status: "pending_payment",
      expires: "2020-01-01T00:00:00Z",
    });
    await as("authenticated", RENTER);
    const past = await call<Page>("public.dashboard_renter_bookings('past')");
    expect(past.items.find((i) => i.id === "70000000-0000-4000-8000-0000000000aa")?.status).toBe("expired");
  });

  it("refuses anonymous callers and bad tabs", async () => {
    await as("anon");
    await expect(call("public.dashboard_renter_bookings('upcoming')")).rejects.toThrow();
    await as("authenticated", RENTER);
    await expect(call("public.dashboard_renter_bookings('nope')")).rejects.toThrow(/invalid_tab/);
  });

  it("counts per tab", async () => {
    await as("authenticated", RENTER);
    expect(await call("public.dashboard_renter_counts()")).toMatchObject({
      upcoming: 2,
      active: 1,
      past: 1,
      saved: 0,
      bids: 0,
    });
  });
});

describe("booking detail and the pickup address", () => {
  it("shows the exact address only when confirmed and paid", async () => {
    await as("authenticated", RENTER);
    const paid = await call<{ pickup: { addressVisible: boolean; address: { street: string } | null } }>(
      "public.get_renter_booking_detail($1)",
      [B_UP],
    );
    expect(paid.pickup.addressVisible).toBe(true);
    expect(paid.pickup.address?.street).toBe("742 Evergreen Terrace");

    const pending = await call<{ pickup: { area: string; addressVisible: boolean; address: unknown } }>(
      "public.get_renter_booking_detail($1)",
      [B_PENDING],
    );
    expect(pending.pickup).toMatchObject({ area: "Near Memorial Park", addressVisible: false, address: null });
    expect(JSON.stringify(pending)).not.toContain("Evergreen");
  });

  it("hides the address when the payment is not paid", async () => {
    await as("superuser");
    await db.query("update public.booking_payments set status = 'refund_pending' where booking_id = $1", [B_UP]);
    await as("authenticated", RENTER);
    const d = await call<{ pickup: { addressVisible: boolean; address: unknown } }>(
      "public.get_renter_booking_detail($1)",
      [B_UP],
    );
    expect(d.pickup).toMatchObject({ addressVisible: false, address: null });
  });

  it("returns the full breakdown and null for someone else's booking", async () => {
    await as("authenticated", RENTER);
    const d = await call<{ breakdown: Record<string, number>; holdCents: number }>(
      "public.get_renter_booking_detail($1)",
      [B_UP],
    );
    expect(d.breakdown).toMatchObject({ rentalCents: 500, serviceFeeCents: 50, taxCents: 39, totalCents: 589 });
    expect(d.holdCents).toBe(1500);
    await as("authenticated", OTHER);
    expect(await call("public.get_renter_booking_detail($1)", [B_UP])).toBeNull();
    // The listing owner is not the renter either.
    await as("authenticated", OWNER);
    expect(await call("public.get_renter_booking_detail($1)", [B_UP])).toBeNull();
  });

  it("keeps the address visible through paid live states, but denies anon and hides terminal bookings", async () => {
    const liveStates = ["confirmed", "ready", "in_progress", "return_due", "overdue", "owner_review"] as const;
    for (const status of liveStates) {
      await as("superuser");
      await db.exec("set session_replication_role = replica");
      await db.query("update public.bookings set status = $2 where id = $1", [B_UP, status]);
      await db.exec("set session_replication_role = origin");
      await as("authenticated", RENTER);
      const detail = await call<{ pickup: { addressVisible: boolean; address: { street: string } | null } }>(
        "public.get_renter_booking_detail($1)",
        [B_UP],
      );
      expect(detail.pickup).toMatchObject({
        addressVisible: true,
        address: { street: "742 Evergreen Terrace" },
      });
    }

    await as("authenticated", OTHER);
    expect(await call("public.get_renter_booking_detail($1)", [B_UP])).toBeNull();
    await as("anon");
    await expect(call("public.get_renter_booking_detail($1)", [B_UP])).rejects.toThrow();

    for (const status of ["completed", "cancelled"] as const) {
      await as("superuser");
      await db.exec("set session_replication_role = replica");
      await db.query("update public.bookings set status = $2 where id = $1", [B_UP, status]);
      await db.exec("set session_replication_role = origin");
      await as("authenticated", RENTER);
      const detail = await call<{ pickup: { addressVisible: boolean; address: unknown } }>(
        "public.get_renter_booking_detail($1)",
        [B_UP],
      );
      expect(detail.pickup).toMatchObject({ addressVisible: false, address: null });
    }

    await as("superuser");
    await db.query("update public.booking_payments set status = 'refunded' where booking_id = $1", [B_UP]);
    await as("authenticated", RENTER);
    const refunded = await call<{ pickup: { addressVisible: boolean; address: unknown } }>(
      "public.get_renter_booking_detail($1)",
      [B_UP],
    );
    expect(refunded.pickup).toMatchObject({ addressVisible: false, address: null });
  });
});

describe("saved and bids", () => {
  beforeEach(async () => {
    await db.exec(`
      insert into public.saved_listings (user_id, listing_id) values
        ('${RENTER}', '${LISTING}'), ('${RENTER}', '${DRAFT}'), ('${OTHER}', '${OTHER_LISTING}');
      update public.listings set bidding_enabled = true, pickup_only = true where id = '${LISTING}';
      insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
          starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
        values ('${AUCTION}', '${LISTING}', '${OWNER}', '2099-07-10', '2099-07-12', 1, 1000,
          now() - interval '1 hour', now() + interval '1 hour', now() + interval '1 hour',
          now() + interval '1 day');
      insert into public.bids (auction_id, bidder_id, amount_cents) values
        ('${AUCTION}', '${RENTER}', 1100), ('${AUCTION}', '${OTHER}', 1200);
    `);
  });

  it("saved lists only the caller's published listings", async () => {
    await as("authenticated", RENTER);
    const saved = await call<Page>("public.dashboard_renter_saved()");
    expect(saved.items.map((i) => i.listingId)).toEqual([LISTING]);
    expect(saved.total).toBe(1);
  });

  it("bids show outbid, then leading after a higher bid, and never other bidders' ids", async () => {
    await as("authenticated", RENTER);
    const outbid = await call<Page>("public.dashboard_renter_bids()");
    expect(outbid.items).toHaveLength(1);
    expect(outbid.items[0]).toMatchObject({ state: "outbid", myBestCents: 1100, highestCents: 1200 });
    expect(JSON.stringify(outbid)).not.toContain(OTHER);

    await as("superuser");
    await db.exec(`insert into public.bids (auction_id, bidder_id, amount_cents) values ('${AUCTION}', '${RENTER}', 1300)`);
    await as("authenticated", RENTER);
    expect((await call<Page>("public.dashboard_renter_bids()")).items[0]).toMatchObject({ state: "leading" });

    await as("authenticated", OWNER);
    expect((await call<Page>("public.dashboard_renter_bids()")).items).toHaveLength(0);
  });

  it("marks won (payment due) and lost", async () => {
    await as("superuser");
    await db.exec(`
      update public.auctions set status = 'offered' where id = '${AUCTION}';
      insert into public.auction_offers (auction_id, bid_id, bidder_id, rank, daily_rate_cents, expires_at)
        select '${AUCTION}', b.id, b.bidder_id, 1, b.amount_cents, now() + interval '1 hour'
          from public.bids b where b.bidder_id = '${OTHER}';
    `);
    await as("authenticated", OTHER);
    expect((await call<Page>("public.dashboard_renter_bids()")).items[0]).toMatchObject({
      state: "won",
      paymentDue: true,
    });
    await as("superuser");
    await db.exec(`update public.auctions set status = 'sold' where id = '${AUCTION}'`);
    await as("authenticated", RENTER);
    expect((await call<Page>("public.dashboard_renter_bids()")).items[0]).toMatchObject({ state: "lost" });
  });
});

describe("owner dashboard", () => {
  it("lists bookings only on the caller's listings, with the renter as first name + initial", async () => {
    await as("authenticated", OWNER);
    const page = await call<Page>("public.dashboard_owner_bookings()");
    expect(page.items.map((i) => i.id).sort()).toEqual([B_ACTIVE, B_UP, B_PENDING, B_PAST, B_OTHER_RENTER].sort());
    expect(page.items.find((i) => i.id === B_UP)?.renterName).toBe("Rita R.");
    expect(page.items.find((i) => i.id === B_OTHER_RENTER)?.renterName).toBe("Omar O.");
    expect(JSON.stringify(page)).not.toContain(RENTER);
    expect(JSON.stringify(page)).not.toContain("Evergreen");

    await as("authenticated", OTHER);
    const theirs = await call<Page>("public.dashboard_owner_bookings()");
    expect(ids(theirs)).toEqual([B_OTHER_OWNER]);

    await as("authenticated", RENTER);
    expect((await call<Page>("public.dashboard_owner_bookings()")).total).toBe(0);
  });

  it("hides unpaid auction bookings from the owner", async () => {
    await as("superuser");
    await db.exec(`
      insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
          starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
        values ('${AUCTION}', '${LISTING}', '${OWNER}', '2099-07-10', '2099-07-12', 1, 1000,
          now() - interval '1 hour', now() + interval '1 hour', now() + interval '1 hour', now() + interval '1 day');
    `);
    await db.query(
      `insert into public.bookings (id, renter_id, listing_id, start_date, end_date, quantity, handoff,
         status, rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
       values ('70000000-0000-4000-8000-0000000000bb', $1, $2, '2099-07-10', '2099-07-12', 1, 'pickup',
         'pending_payment', 500, 50, 39, 589, 1500, $3::jsonb, '2099-01-01T00:00:00Z')`,
      [RENTER, LISTING, JSON.stringify({ auction: { id: AUCTION } })],
    );
    await as("authenticated", OWNER);
    const page = await call<Page>("public.dashboard_owner_bookings()");
    expect(ids(page)).not.toContain("70000000-0000-4000-8000-0000000000bb");
  });

  it("summarises listings, upcoming bookings, auctions and pending earnings", async () => {
    await as("authenticated", OWNER);
    const s = await call<{
      upcomingBookings: number;
      listingsByStatus: Record<string, number>;
      auctionsRunning: number;
      pendingEarningsCents: number;
    }>("public.dashboard_owner_summary()");
    expect(s.listingsByStatus).toMatchObject({ published: 1, draft: 1, paused: 0 });
    // Confirmed on LISTING, not yet over: B_UP, B_ACTIVE, B_OTHER_RENTER.
    expect(s.upcomingBookings).toBe(3);
    // Paid and not yet transferred: B_UP, B_PAST, B_ACTIVE, B_OTHER_RENTER at 500 each.
    expect(s.pendingEarningsCents).toBe(2000);
    expect(s.auctionsRunning).toBe(0);

    await as("authenticated", OTHER);
    const theirs = await call<typeof s>("public.dashboard_owner_summary()");
    expect(theirs.pendingEarningsCents).toBe(500);
    expect(theirs.listingsByStatus).toMatchObject({ published: 1, draft: 0 });
  });

  it("lists only the caller's listings, paginated", async () => {
    await as("authenticated", OWNER);
    const page = await call<Page>("public.dashboard_owner_listings(1, 0)");
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    await as("authenticated", RENTER);
    expect((await call<Page>("public.dashboard_owner_listings()")).total).toBe(0);
  });

  it("lists the caller's auctions only", async () => {
    await as("superuser");
    await db.exec(`
      insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
          starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
        values ('${AUCTION}', '${LISTING}', '${OWNER}', '2099-07-10', '2099-07-12', 1, 1000,
          now() - interval '1 hour', now() + interval '1 hour', now() + interval '1 hour', now() + interval '1 day');
      insert into public.bids (auction_id, bidder_id, amount_cents) values ('${AUCTION}', '${RENTER}', 1100);
    `);
    await as("authenticated", OWNER);
    const page = await call<Page>("public.dashboard_owner_auctions()");
    expect(page.items[0]).toMatchObject({ auctionId: AUCTION, phase: "live", currentBidCents: 1100 });
    expect(JSON.stringify(page)).not.toContain(RENTER);
    expect((await call<{ auctionsRunning: number }>("public.dashboard_owner_summary()")).auctionsRunning).toBe(1);
    await as("authenticated", OTHER);
    expect((await call<Page>("public.dashboard_owner_auctions()")).total).toBe(0);
  });
});

describe("badges", () => {
  it("counts upcoming rentals and owner bookings starting within 7 days", async () => {
    await as("superuser");
    await seedBooking({
      id: "70000000-0000-4000-8000-0000000000cc",
      start: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
      end: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
      paid: true,
    });
    await as("authenticated", RENTER);
    expect(await call("public.dashboard_badges()")).toEqual({ renting: 2, owning: 0 });
    await as("authenticated", OWNER);
    expect(await call("public.dashboard_badges()")).toEqual({ renting: 1, owning: 1 }); // the owner also rents (B_OTHER_OWNER)
    await as("anon");
    await expect(call("public.dashboard_badges()")).rejects.toThrow();
  });
});
