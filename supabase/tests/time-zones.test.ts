// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Times rule (docs/listing-rules.md): window payloads carry the listing zone, and the browser's
 * zone is saved on the profile for server-rendered text.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const LISTING = "40000000-0000-4000-8000-000000000001";
const BOOKING = "70000000-0000-4000-8000-000000000001";
const SLOT = "50000000-0000-4000-8000-000000000001";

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

async function as(role: "superuser" | "authenticated", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${JSON.stringify({ role, sub })}', false); set role ${role};`,
  );
}

async function call<T>(sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ data: T }>(`select ${sql} as data`, params);
  return res.rows[0]!.data;
}

const savedZone = async () => {
  await as("superuser");
  return call<string | null>("(select time_zone from public.profiles where id = $1)", [RENTER]);
};

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now());
    insert into public.listings (id, owner_id, title, status, approx_area, timezone)
      values ('${LISTING}', '${OWNER}', 'Folding tables', 'published', 'Dundee', 'America/Chicago');
    insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('${LISTING}', 500, 3);
    insert into public.listing_handoff (listing_id, pickup_area) values ('${LISTING}', 'Near Memorial Park');
    insert into public.delivery_slots (id, listing_id, slot_date, window_start, window_end, capacity)
      values ('${SLOT}', '${LISTING}', '2099-03-10', '09:00', '12:00', 2);
    insert into public.bookings (id, renter_id, listing_id, start_date, end_date, quantity, handoff,
       status, rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
      values ('${BOOKING}', '${RENTER}', '${LISTING}', '2099-03-10', '2099-03-12', 1, 'delivery',
       'pending_payment', 500, 50, 39, 589, 1500, '{"snapshot":true}'::jsonb, '2099-01-01T00:00:00Z');
    insert into public.delivery_slot_reservations (slot_id, booking_id, leg) values ('${SLOT}', '${BOOKING}', 'drop_off');
  `);
});

afterEach(async () => {
  await db.close();
});

it("dashboard_booking_windows: each window has leg, date, start, end and the listing timezone", async () => {
  const windows = await call<Record<string, unknown>[]>("public.dashboard_booking_windows($1)", [BOOKING]);
  expect(windows).toEqual([
    { leg: "drop_off", date: "2099-03-10", start: "09:00", end: "12:00", timezone: "America/Chicago" },
  ]);
});

it("get_delivery_slots: each slot has windowStart, windowEnd and the listing timezone", async () => {
  await as("authenticated", RENTER);
  const slots = await call<Record<string, unknown>[]>("public.get_delivery_slots($1, '2099-03-10', '2099-03-10')", [LISTING]);
  expect(slots).toHaveLength(1);
  expect(slots[0]).toMatchObject({ id: SLOT, windowStart: "09:00", windowEnd: "12:00", timezone: "America/Chicago" });
});

describe("set_my_time_zone", () => {
  it("saves a changed zone, ignores invalid names and does not write when unchanged", async () => {
    await as("authenticated", RENTER);
    expect(await call<boolean>("public.set_my_time_zone('America/Los_Angeles')")).toBe(true);
    expect(await savedZone()).toBe("America/Los_Angeles");

    await as("authenticated", RENTER);
    expect(await call<boolean>("public.set_my_time_zone('America/Chicago')")).toBe(true);
    expect(await savedZone()).toBe("America/Chicago");

    await as("superuser");
    const before = await call<string>("(select xmin::text from public.profiles where id = $1)", [RENTER]);
    await as("authenticated", RENTER);
    expect(await call<boolean>("public.set_my_time_zone('America/Chicago')")).toBe(false);
    await as("superuser");
    expect(await call<string>("(select xmin::text from public.profiles where id = $1)", [RENTER])).toBe(before);

    for (const bad of ["CST", "Mars/Base", "posix/America/Chicago", "", "America/Chicago; drop table x"]) {
      await as("authenticated", RENTER);
      expect(await call<boolean>("public.set_my_time_zone($1)", [bad])).toBe(false);
    }
    expect(await savedZone()).toBe("America/Chicago");
  });

  it("requires a signed-in caller and is not callable by anon", async () => {
    await as("authenticated");
    await expect(db.query("select public.set_my_time_zone('UTC')")).rejects.toThrow(/not_authenticated/);
    await db.exec("reset role; set role anon;");
    await expect(db.query("select public.set_my_time_zone('UTC')")).rejects.toThrow(/permission denied/);
  });
});
