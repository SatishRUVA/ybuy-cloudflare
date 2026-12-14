// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { QuoteInputsSchema } from "@/lib/quote/schema";

/**
 * Phase 4a bookings on the real migrations (PGlite): availability, overbooking under concurrent
 * requests, expiry, status rules, own-listing block, delivery radius and slots, RLS.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const LISTING = "40000000-0000-4000-8000-000000000001";
const PICKUP_ONLY = "40000000-0000-4000-8000-000000000002";
const DRAFT = "40000000-0000-4000-8000-000000000003";
const SLOT_A = "50000000-0000-4000-8000-000000000001"; // 2099-03-10 09:00, capacity 1
const SLOT_B = "50000000-0000-4000-8000-000000000002"; // 2099-03-10 12:00, capacity 2
const SLOT_R = "50000000-0000-4000-8000-000000000003"; // 2099-03-11 15:00, capacity 1
const NEAR_ZIP = "68132"; // ~1 mile from the pickup point
const FAR_ZIP = "68502"; // Lincoln, ~50 miles
const AMOUNTS = {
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
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now()),
      ('${OTHER}', 'other@example.com', now());
    insert into public.zip_centroids (zip, lat, lng) values
      ('${NEAR_ZIP}', 41.2647, -95.9969), ('${FAR_ZIP}', 40.7900, -96.7000);
  `);
  for (const [id, status, delivery] of [
    [LISTING, "published", true],
    [PICKUP_ONLY, "published", false],
    [DRAFT, "draft", true],
  ] as const) {
    await db.query(
      `insert into public.listings (id, owner_id, title, status, approx_area)
       values ($1, '${OWNER}', 'Folding tables', $2, 'Dundee')`,
      [id, status],
    );
    await db.query(
      `insert into public.listing_private_address (listing_id, street_address, city, region, postal_code, lat, lng)
       values ($1, '742 Evergreen Terrace', 'Omaha', 'NE', '68132', 41.2591, -95.9781)`,
      [id],
    );
    await db.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 3)",
      [id],
    );
    await db.query(
      `insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled, trip_fee_cents,
         delivery_radius_miles, round_trip_discount_bps, installation_offered, installation_fee_cents)
       values ($1, 'Near Memorial Park', $2, $3, $4, 1000, $2, $5)`,
      [id, delivery, delivery ? 1500 : null, delivery ? 10 : null, delivery ? 1000 : null],
    );
  }
  await db.exec(`
    insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values
      ('${LISTING}', '2099-04-01', '2099-04-03', 'blocked');
    insert into public.delivery_slots (id, listing_id, slot_date, window_start, window_end, capacity) values
      ('${SLOT_A}', '${LISTING}', '2099-03-10', '09:00', '12:00', 1),
      ('${SLOT_B}', '${LISTING}', '2099-03-10', '12:00', '15:00', 2),
      ('${SLOT_R}', '${LISTING}', '2099-03-11', '15:00', '18:00', 1);
  `);
});

afterEach(async () => {
  await db.close();
});

async function as(role: "superuser" | "service_role" | "anon" | "authenticated", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  const claims = JSON.stringify(sub ? { role, sub } : { role });
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}

type BookArgs = {
  renter?: string;
  target?: string;
  start?: string;
  end?: string;
  quantity?: number;
  handoff?: "pickup" | "delivery";
  amounts?: Record<string, number>;
  protection?: boolean;
  installation?: boolean;
  deliveryType?: "drop_off" | "return_pickup" | "both_ways" | null;
  street?: string | null;
  zip?: string | null;
  dropOffSlot?: string | null;
  returnSlot?: string | null;
};

/** Calls create_booking with the current role. Resolves to { id, status, expiresAt }. */
async function book(a: BookArgs = {}) {
  const res = await db.query<{ data: { id: string; status: string; expiresAt: string } }>(
    `select public.create_booking(
       renter => $1, target => $2, start_date => $3::date, end_date => $4::date, quantity => $5,
       handoff => $6, amounts => $7::jsonb, quote => '{"snapshot":true}'::jsonb,
       protection => $8, installation => $9, delivery_type => $10::public.delivery_type,
       delivery_street => $11, delivery_unit => null, delivery_postal_code => $12,
       drop_off_slot => $13::uuid, return_slot => $14::uuid, pickup_window => null, return_window => null,
       p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) as data`,
    [
      a.renter ?? RENTER,
      a.target ?? LISTING,
      a.start ?? "2099-03-10",
      a.end ?? "2099-03-11",
      a.quantity ?? 1,
      a.handoff ?? "pickup",
      JSON.stringify(a.amounts ?? AMOUNTS),
      a.protection ?? false,
      a.installation ?? false,
      a.deliveryType ?? null,
      a.street ?? null,
      a.zip ?? null,
      a.dropOffSlot ?? null,
      a.returnSlot ?? null,
    ],
  );
  return res.rows[0]!.data;
}
const deliver = (a: BookArgs = {}): BookArgs => ({
  handoff: "delivery",
  deliveryType: "both_ways",
  street: "4812 Dodge St",
  zip: NEAR_ZIP,
  dropOffSlot: SLOT_B,
  returnSlot: SLOT_R,
  ...a,
});

const units = async (start: string, end: string, target = LISTING) =>
  (
    await db.query<{ n: number }>(
      "select public.listing_units_available($1, $2::date, $3::date) as n",
      [target, start, end],
    )
  ).rows[0]!.n;

describe("availability", () => {
  it("pending (unexpired) and confirmed bookings count; expired and cancelled don't", async () => {
    await as("service_role");
    const a = await book({ quantity: 1 });
    const b = await book({ quantity: 1, renter: OTHER });
    expect(await units("2099-03-10", "2099-03-11")).toBe(1);

    await as("superuser");
    await db.query("update public.bookings set status = 'confirmed' where id = $1", [a.id]);
    expect(await units("2099-03-10", "2099-03-11")).toBe(1);
    // A pending hold past its expiry no longer counts, even before the sweep runs.
    await db.query(
      "update public.bookings set expires_at = now() - interval '1 second' where id = $1",
      [b.id],
    );
    expect(await units("2099-03-10", "2099-03-11")).toBe(2);
    await db.query("update public.bookings set status = 'cancelled' where id = $1", [a.id]);
    expect(await units("2099-03-10", "2099-03-11")).toBe(3);
  });

  it("uses the busiest day, not the sum of bookings in the range; the return day is free", async () => {
    await as("service_role");
    await book({ start: "2099-03-10", end: "2099-03-12", quantity: 2 }); // out Mar 10–11
    await book({ start: "2099-03-12", end: "2099-03-14", quantity: 2, renter: OTHER }); // Mar 12–13
    expect(await units("2099-03-10", "2099-03-14")).toBe(1);
    expect(await units("2099-03-14", "2099-03-15")).toBe(3);
    await as("anon");
    const inputs = QuoteInputsSchema.parse(
      (
        await db.query<{ d: unknown }>(
          "select public.get_quote_inputs($1, '2099-03-11'::date, '2099-03-13'::date) as d",
          [LISTING],
        )
      ).rows[0]!.d,
    );
    expect(inputs.unitsAvailable).toBe(1);
  });
});

describe("overbooking under concurrent requests", () => {
  it("10 simultaneous single-unit bookings for 3 units: exactly 3 succeed", async () => {
    await as("service_role");
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => book({ renter: i % 2 ? RENTER : OTHER })),
    );
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(3);
    expect(lost).toHaveLength(7);
    for (const r of lost) expect(String(r.reason)).toMatch(/insufficient_quantity/);
    await as("superuser");
    const { rows } = await db.query<{ n: number }>(
      "select sum(quantity)::int as n from public.bookings where listing_id = $1 and status = 'pending_payment'",
      [LISTING],
    );
    expect(rows[0]!.n).toBe(3);
  });

  it("concurrent requests for the last delivery window: one wins", async () => {
    await as("service_role");
    const results = await Promise.allSettled([
      book(deliver({ dropOffSlot: SLOT_A, renter: RENTER })),
      book(deliver({ dropOffSlot: SLOT_A, renter: OTHER })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(String(lost?.reason)).toMatch(/slot_full/);
  });
});

describe("status and expiry", () => {
  it("holds for platform_config.booking_hold_minutes, then expires server-side", async () => {
    await as("superuser");
    await db.exec("update public.platform_config set booking_hold_minutes = 40");
    await as("service_role");
    const b = await book({ quantity: 3 });
    expect(b.status).toBe("pending_payment");
    const minutes = (Date.parse(b.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(39);
    expect(minutes).toBeLessThanOrEqual(40.1);
    await expect(book({ renter: OTHER })).rejects.toThrow(/insufficient_quantity/);

    await as("superuser");
    await db.query(
      "update public.bookings set expires_at = now() - interval '1 minute' where id = $1",
      [b.id],
    );
    const swept = await db.query<{ n: number }>("select public.expire_stale_bookings() as n");
    expect(swept.rows[0]!.n).toBe(1);
    const { rows } = await db.query<{ status: string }>(
      "select status from public.bookings where id = $1",
      [b.id],
    );
    expect(rows[0]!.status).toBe("expired");
    await expect(
      db.query("update public.bookings set status = 'confirmed' where id = $1", [b.id]),
    ).rejects.toThrow(/invalid booking status change expired -> confirmed/);
    await as("service_role");
    await expect(book({ renter: OTHER, quantity: 3 })).resolves.toMatchObject({
      status: "pending_payment",
    });
  });

  it("allows pending -> confirmed, blocks going back, and freezes money and terms", async () => {
    await as("service_role");
    const b = await book();
    await as("superuser");
    await db.query("update public.bookings set status = 'confirmed' where id = $1", [b.id]);
    const { rows } = await db.query<{ confirmed_at: string | null }>(
      "select confirmed_at from public.bookings where id = $1",
      [b.id],
    );
    expect(rows[0]!.confirmed_at).not.toBeNull();
    await expect(
      db.query("update public.bookings set status = 'pending_payment' where id = $1", [b.id]),
    ).rejects.toThrow(/invalid booking status change/);
    await expect(
      db.query("update public.bookings set total_cents = 1, rental_cents = 1 where id = $1", [
        b.id,
      ]),
    ).rejects.toThrow(/cannot change/);
    await expect(
      db.query("update public.bookings set quantity = 2 where id = $1", [b.id]),
    ).rejects.toThrow(/cannot change/);
  });

  it("rejects amounts that don't add up to the total", async () => {
    await as("service_role");
    await expect(book({ amounts: { ...AMOUNTS, totalCents: 1 } })).rejects.toThrow(/check/);
  });
});

describe("server rules", () => {
  it("blocks booking your own listing", async () => {
    await as("service_role");
    await expect(book({ renter: OWNER })).rejects.toThrow(/own_listing/);
    await as("superuser");
    await expect(
      db.query(
        `insert into public.bookings (renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff,
           rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote)
         values ($1, $2, $1, '2099-03-10', '2099-03-11', 1, 'pickup', 500, 50, 39, 589, 1500, '{}')`,
        [OWNER, LISTING],
      ),
    ).rejects.toThrow(/check/);
  });

  it("revalidates listing, dates, quantity and blocks", async () => {
    await as("service_role");
    await expect(book({ target: DRAFT })).rejects.toThrow(/listing_not_found/);
    await expect(book({ start: "2099-03-12", end: "2099-03-10" })).rejects.toThrow(/invalid_dates/);
    await expect(book({ start: "2020-01-01", end: "2020-01-02" })).rejects.toThrow(/start_in_past/);
    await expect(book({ start: "2099-03-01", end: "2099-05-01" })).rejects.toThrow(/invalid_dates/);
    await expect(book({ quantity: 4 })).rejects.toThrow(/insufficient_quantity/);
    await expect(book({ start: "2099-04-02", end: "2099-04-04" })).rejects.toThrow(
      /dates_unavailable/,
    );
  });

  it("delivers only inside the listing's radius, geocoding the ZIP from zip_centroids", async () => {
    await as("service_role");
    await expect(book(deliver({ zip: FAR_ZIP }))).rejects.toThrow(/outside_delivery_area/);
    await expect(book(deliver({ zip: "99999" }))).rejects.toThrow(/unknown_zip/);
    await expect(book(deliver({ street: null }))).rejects.toThrow(/address_required/);
    await expect(book(deliver({ target: PICKUP_ONLY }))).rejects.toThrow(/delivery_unavailable/);
    await expect(book(deliver())).resolves.toMatchObject({ status: "pending_payment" });

    await as("anon");
    const check = async (zip: string) =>
      QuoteInputsSchema.parse(
        (
          await db.query<{ d: unknown }>(
            "select public.get_quote_inputs($1, '2099-05-10'::date, '2099-05-11'::date, $2) as d",
            [LISTING, zip],
          )
        ).rows[0]!.d,
      ).deliveryZipCheck;
    expect(await check(NEAR_ZIP)).toEqual({ zip: NEAR_ZIP, known: true, withinRadius: true });
    expect(await check(FAR_ZIP)).toEqual({ zip: FAR_ZIP, known: true, withinRadius: false });
    expect(await check("99999")).toEqual({ zip: "99999", known: false, withinRadius: false });
  });

  it("enforces the configured max trip fee at booking time", async () => {
    await as("superuser");
    await db.exec("update public.platform_config set max_delivery_fee_cents = 1000");
    await as("service_role");
    await expect(book(deliver())).rejects.toThrow(/trip_fee_over_max/);
  });

  it("requires valid, open windows for each delivery leg", async () => {
    await as("service_role");
    await expect(book(deliver({ returnSlot: null }))).rejects.toThrow(/slot_required/);
    await expect(book(deliver({ dropOffSlot: SLOT_R }))).rejects.toThrow(/slot_invalid/);
    await expect(book(deliver({ deliveryType: "drop_off", returnSlot: SLOT_R }))).rejects.toThrow(
      /invalid_request/,
    );
    await book(deliver({ dropOffSlot: SLOT_A }));
    await expect(book(deliver({ dropOffSlot: SLOT_A, renter: OTHER }))).rejects.toThrow(
      /slot_full/,
    );

    await as("anon");
    const { rows } = await db.query<{ d: { id: string; full: boolean; windowStart: string }[] }>(
      "select public.get_delivery_slots($1, '2099-03-10'::date, '2099-03-11'::date) as d",
      [LISTING],
    );
    expect(rows[0]!.d.map((s) => [s.windowStart, s.full])).toEqual([
      ["09:00", true],
      ["12:00", false],
      ["15:00", true],
    ]);
  });

  it("installation needs the owner's offer and a drop-off leg; pickup takes no extras", async () => {
    await as("service_role");
    await expect(
      book(deliver({ deliveryType: "return_pickup", dropOffSlot: null, installation: true })),
    ).rejects.toThrow(/installation_unavailable/);
    await expect(book({ installation: true })).rejects.toThrow(/invalid_request/);
    await expect(book(deliver({ installation: true, protection: true }))).resolves.toBeTruthy();
    await as("superuser");
    const { rows } = await db.query(
      "select protection, installation, delivery_type, delivery_postal_code from public.booking_extras",
    );
    expect(rows).toEqual([
      {
        protection: true,
        installation: true,
        delivery_type: "both_ways",
        delivery_postal_code: NEAR_ZIP,
      },
    ]);
  });

  it("only the service role can create bookings", async () => {
    await as("authenticated", RENTER);
    await expect(book()).rejects.toThrow(/permission denied/);
    await as("anon");
    await expect(book()).rejects.toThrow(/permission denied/);
  });
});

describe("RLS", () => {
  async function seedBooking() {
    await as("service_role");
    return book(deliver());
  }

  it("renters see their own bookings, owners see bookings on their listings, others nothing", async () => {
    const b = await seedBooking();
    const visible = async (sub: string, table: string) => {
      await as("authenticated", sub);
      return (await db.query(`select * from public.${table}`)).rows.length;
    };
    for (const table of ["bookings", "booking_extras", "delivery_slot_reservations"]) {
      expect(await visible(RENTER, table)).toBeGreaterThan(0);
      expect(await visible(OWNER, table)).toBeGreaterThan(0);
      expect(await visible(OTHER, table)).toBe(0);
    }
    await as("anon");
    await expect(db.query("select * from public.bookings")).rejects.toThrow(/permission denied/);
    expect(b.id).toBeTruthy();
  });

  it("clients cannot write bookings or their money fields", async () => {
    const b = await seedBooking();
    for (const sub of [RENTER, OWNER]) {
      await as("authenticated", sub);
      await expect(
        db.query("update public.bookings set total_cents = 0 where id = $1", [b.id]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query("update public.bookings set status = 'confirmed' where id = $1", [b.id]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query("update public.booking_extras set protection = false where booking_id = $1", [
          b.id,
        ]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query(
          `insert into public.bookings (renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff,
             rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote)
           values ($1, $2, $3, '2099-05-10', '2099-05-11', 1, 'pickup', 1, 0, 0, 1, 0, '{}')`,
          [RENTER, LISTING, OWNER],
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(db.query("delete from public.bookings")).rejects.toThrow(/permission denied/);
    }
  });

  it("renters can cancel their own unpaid booking, which frees the units and windows", async () => {
    const b = await seedBooking();
    await as("authenticated", OTHER);
    expect(
      (await db.query<{ ok: boolean }>("select public.cancel_booking($1) as ok", [b.id])).rows[0]!
        .ok,
    ).toBe(false);
    await as("authenticated", OWNER);
    expect(
      (await db.query<{ ok: boolean }>("select public.cancel_booking($1) as ok", [b.id])).rows[0]!
        .ok,
    ).toBe(false);
    await as("authenticated", RENTER);
    expect(
      (await db.query<{ ok: boolean }>("select public.cancel_booking($1) as ok", [b.id])).rows[0]!
        .ok,
    ).toBe(true);
    expect(await units("2099-03-10", "2099-03-11")).toBe(3);
    await as("service_role");
    await expect(book(deliver({ renter: OTHER }))).resolves.toBeTruthy();
  });

  it("delivery slots: public read for published listings, direct writes by the owner on drafts only", async () => {
    await as("superuser");
    await db.exec(`insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
                   values ('${DRAFT}', '2099-03-10', '09:00', '12:00')`);
    await as("anon");
    const { rows } = await db.query<{ listing_id: string }>(
      "select listing_id from public.delivery_slots",
    );
    expect(new Set(rows.map((r) => r.listing_id))).toEqual(new Set([LISTING]));
    await as("authenticated", OTHER);
    await expect(
      db.query(
        `insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
         values ($1, '2099-03-12', '09:00', '12:00')`,
        [LISTING],
      ),
    ).rejects.toThrow(/row-level security/);
    await as("authenticated", OWNER);
    // Published listings get their windows from listing_save_handoff (Phase 6a).
    await expect(
      db.query(
        `insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
         values ($1, '2099-03-12', '09:00', '12:00')`,
        [LISTING],
      ),
    ).rejects.toThrow(/row-level security/);
    await db.query(
      `insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
       values ($1, '2099-03-12', '09:00', '12:00')`,
      [DRAFT],
    );
  });

  it("viewer_owns_listing is true only for the owner", async () => {
    const owns = async (sub: string) => {
      await as("authenticated", sub);
      return (
        await db.query<{ o: boolean }>("select public.viewer_owns_listing($1) as o", [LISTING])
      ).rows[0]!.o;
    };
    expect(await owns(OWNER)).toBe(true);
    expect(await owns(RENTER)).toBe(false);
  });

  it("public helpers never expose the exact address or reservation counts", async () => {
    await seedBooking();
    await as("anon");
    const { rows } = await db.query<{ d: unknown; s: unknown }>(
      `select public.get_quote_inputs($1, '2099-03-10'::date, '2099-03-11'::date, '${NEAR_ZIP}') as d,
              public.get_delivery_slots($1, '2099-03-10'::date, '2099-03-11'::date) as s`,
      [LISTING],
    );
    expect(JSON.stringify(rows[0])).not.toMatch(/Evergreen|41\.2591|Dodge|capacity|renter/);
  });
});

describe("calendar availability (listing_unavailable_days)", () => {
  const unavailable = async (quantity: number, from = "2099-03-08", to = "2099-03-14") => {
    await as("anon");
    const res = await db.query<{ days: string[] }>(
      "select public.listing_unavailable_days($1, $2, $3::date, $4::date)::text[] as days",
      [LISTING, quantity, from, to],
    );
    return res.rows[0]!.days;
  };

  it("a fully booked day is unavailable for any quantity; the return day stays free", async () => {
    await as("service_role");
    await book({ start: "2099-03-10", end: "2099-03-12", quantity: 3 }); // out Mar 10–11
    expect(await unavailable(1)).toEqual(["2099-03-10", "2099-03-11"]);
    expect(await unavailable(3)).toEqual(["2099-03-10", "2099-03-11"]);
  });

  it("a partly booked day is open for quantity 1 but unavailable above the free units", async () => {
    await as("service_role");
    await book({ start: "2099-03-10", end: "2099-03-12", quantity: 2 }); // 1 of 3 units left
    expect(await unavailable(1)).toEqual([]);
    expect(await unavailable(2)).toEqual(["2099-03-10", "2099-03-11"]);
  });

  it("counts payment holds but not expired ones, and owner-blocked days for every quantity", async () => {
    await as("service_role");
    const held = await book({ start: "2099-03-10", end: "2099-03-11", quantity: 3 });
    expect(await unavailable(1)).toEqual(["2099-03-10"]);
    await as("superuser");
    await db.query("update public.bookings set expires_at = now() - interval '1 second' where id = $1", [
      held.id,
    ]);
    expect(await unavailable(3)).toEqual([]);
    expect(await unavailable(1, "2099-03-31", "2099-04-04")).toEqual([
      "2099-04-01",
      "2099-04-02",
      "2099-04-03",
    ]);
  });

  it("returns nothing for an unpublished listing", async () => {
    await as("anon");
    const res = await db.query<{ days: string[] }>(
      "select public.listing_unavailable_days($1, 1, '2099-04-01'::date, '2099-04-03'::date)::text[] as days",
      [DRAFT],
    );
    expect(res.rows[0]!.days).toEqual([]);
  });
});
