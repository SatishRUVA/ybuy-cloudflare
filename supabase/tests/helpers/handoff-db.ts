import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Shared PGlite setup for the Phase 8a tests (real migrations, Supabase shim). */
export const OWNER = "00000000-0000-4000-8000-00000000000a";
export const RENTER = "00000000-0000-4000-8000-00000000000b";
export const OTHER = "00000000-0000-4000-8000-00000000000c";
export const LISTING = "40000000-0000-4000-8000-000000000001";
/** Declared item value: above the default deductible, so the protection in AMOUNTS may be sold. */
export const ITEM_VALUE_CENTS = 20000;
export const AMOUNTS = {
  rentalCents: 1000,
  discountCents: 0,
  serviceFeeCents: 100,
  deliveryCents: 0,
  installationCents: 0,
  protectionCents: 100,
  taxCents: 77,
  totalCents: 1277,
  holdCents: 5000,
};

const root = join(__dirname, "..", "..");

const migrationFiles = () =>
  readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_"))
    .sort();

/** Snapshot after every migration, or only those whose file name sorts before `opts.before`. */
export async function buildSnapshot(opts: { before?: string } = {}): Promise<File | Blob> {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(root, "tests", "supabase-shim.sql"), "utf8"));
  for (const file of migrationFiles().filter((f) => !opts.before || f < opts.before)) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  const snap = await seed.dumpDataDir("none");
  await seed.close();
  return snap;
}

/** Applies the migrations whose file name sorts at or after `from` (pairs with `before`). */
export async function migrateFrom(db: PGlite, from: string) {
  for (const file of migrationFiles().filter((f) => f >= from)) {
    await db.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
}

export type Db = {
  db: PGlite;
  as: (role: "superuser" | "service_role" | "authenticated" | "anon", sub?: string) => Promise<void>;
  one: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T>;
  fails: (sql: string, code: RegExp, params?: unknown[]) => Promise<void>;
};

/** Fresh database with an owner, a renter and a published UTC listing with daily pickup hours. */
export async function openDb(snapshot: File | Blob): Promise<Db> {
  const db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now()),
      ('${OTHER}', 'other@example.com', now());
    insert into public.listings (id, owner_id, title, status, approx_area, timezone, item_value_cents)
      values ('${LISTING}', '${OWNER}', 'Party tent', 'published', 'Dundee', 'UTC', ${ITEM_VALUE_CENTS});
    insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('${LISTING}', 500, 2);
    insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
      values ('${LISTING}', 'Near the park', false);
    insert into public.listing_pickup_hours (listing_id, weekday, open_time, close_time, capacity)
      select '${LISTING}', d, '09:00', '12:00', 1 from generate_series(0, 6) d;
    insert into public.payment_customers (user_id, stripe_customer_id) values ('${RENTER}', 'cus_test');
  `);
  const as: Db["as"] = async (role, sub) => {
    if (role === "superuser") {
      await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
      return;
    }
    const claims = JSON.stringify(sub ? { role, sub } : { role });
    await db.exec(`reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`);
  };
  const one: Db["one"] = async <T,>(sql: string, params: unknown[] = []) =>
    (await db.query<{ r: T }>(sql, params)).rows[0]!.r;
  const fails: Db["fails"] = async (sql, code, params = []) => {
    await expect(db.query(sql, params)).rejects.toThrow(code);
  };
  return { db, as, one, fails };
}

/** UTC window start `days` from today at hh:00. */
export function slot(days: number, hour: number): string {
  const d = new Date();
  d.setUTCHours(hour, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function isoDate(days: number): string {
  return slot(days, 0).slice(0, 10);
}

/** pending_payment booking with pickup/return windows (service role). */
export async function book(
  t: Db,
  opts: {
    start?: number;
    end?: number;
    pickup?: string | null;
    ret?: string | null;
    renter?: string;
    amounts?: Partial<typeof AMOUNTS>;
  } = {},
) {
  const start = opts.start ?? 3;
  const end = opts.end ?? 5;
  await t.as("superuser");
  const hasPricingCheck = await t.one<boolean>(
    `select to_regprocedure('public.create_booking(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz,jsonb)') is not null as r`,
  );
  const pricingInputs = hasPricingCheck ? await t.one(
    `select jsonb_build_object('dailyRateCents', daily_rate_cents,
      'discountTiers', public.listing_discount_tiers_json(listing_id)) as r
      from public.listing_pricing where listing_id = $1`, [LISTING],
  ) : null;
  await t.as("service_role");
  const r = await t.one<{ id: string }>(
    `select public.create_booking(renter => $1, target => $2, start_date => $3::date, end_date => $4::date,
       quantity => 1, handoff => 'pickup', amounts => $5::jsonb, quote => '{}'::jsonb,
       pickup_window => $6::timestamptz, return_window => $7::timestamptz${hasPricingCheck ? `,
       protection => false, installation => false, delivery_type => null, delivery_street => null,
       delivery_unit => null, delivery_postal_code => null, drop_off_slot => null, return_slot => null,
       p_pricing_inputs => $8::jsonb` : ""}) as r`,
    [
      opts.renter ?? RENTER,
      LISTING,
      isoDate(start),
      isoDate(end),
      JSON.stringify({ ...AMOUNTS, ...opts.amounts }),
      opts.pickup === undefined ? slot(start, 9) : opts.pickup,
      opts.ret === undefined ? slot(end, 10) : opts.ret,
      ...(hasPricingCheck ? [JSON.stringify(pricingInputs)] : []),
    ],
  );
  await t.as("superuser");
  return r.id;
}

/** Marks a booking paid and confirmed (creates its legs through the trigger). */
export async function confirm(t: Db, id: string, pi = `pi_pay_${id.slice(0, 8)}`) {
  await t.as("superuser");
  await t.db.query(
    `insert into public.booking_payments (booking_id, amount_cents, owner_share_cents, platform_share_cents,
       status, payment_intent_id, paid_at)
     select b.id, b.total_cents, public.booking_owner_share_cents(b), b.total_cents - public.booking_owner_share_cents(b),
            'paid', $2, now() from public.bookings b where b.id = $1`,
    [id, pi],
  );
  await t.db.query("update public.bookings set status = 'confirmed' where id = $1", [id]);
}

/** Authorizes a hold the way the hold cron does (claim + Stripe result). */
export async function authorizeHold(t: Db, id: string, pi = `pi_hold_${id.slice(0, 8)}`) {
  await t.as("superuser");
  await t.db.query(
    `update public.booking_legs set window_start = now() + interval '1 hour', window_end = now() + interval '2 hours'
      where booking_id = $1 and leg = 'pickup'`,
    [id],
  );
  await t.as("service_role");
  const claimed = await t.one<Array<{ holdId: string; bookingId: string }>>(
    "select public.hold_candidates(50) as r",
  );
  const mine = claimed.find((c) => c.bookingId === id)!;
  const res = await t.one(
    "select public.record_hold_result($1, $2, 'authorized', now() + interval '7 days', false, null) as r",
    [mine.holdId, pi],
  );
  await t.as("superuser");
  return res;
}

/** Moves a leg's window so it is open now. */
export async function openWindow(t: Db, id: string, leg: "pickup" | "return") {
  await t.as("superuser");
  await t.db.query(
    `update public.booking_legs set window_start = now() - interval '10 minutes', window_end = now() + interval '50 minutes'
      where booking_id = $1 and leg = $2`,
    [id, leg],
  );
}

/** Moves a leg's window so it ended (grace included) a while ago. */
export async function pastWindow(t: Db, id: string, leg: "pickup" | "return") {
  await t.as("superuser");
  await t.db.query(
    `update public.booking_legs set window_start = now() - interval '3 hours', window_end = now() - interval '2 hours'
      where booking_id = $1 and leg = $2`,
    [id, leg],
  );
}

export async function legId(t: Db, id: string, leg: "pickup" | "return") {
  await t.as("superuser");
  return t.one<string>("select id as r from public.booking_legs where booking_id = $1 and leg = $2", [id, leg]);
}

export async function status(t: Db, id: string) {
  await t.as("superuser");
  return t.one<string>("select status::text as r from public.bookings where id = $1", [id]);
}
