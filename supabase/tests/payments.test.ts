// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Phase 4b payments on the real migrations (PGlite): hold/session config, session records,
 * webhook idempotency, out-of-order events, release, late payment -> refund, email quota, RLS.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const LISTING = "40000000-0000-4000-8000-000000000001";
// $5/day × 1 unit, fee 10%, delivery 0, installation 0, protection 50, tax 39
const AMOUNTS = {
  rentalCents: 600,
  discountCents: 100,
  serviceFeeCents: 50,
  deliveryCents: 0,
  installationCents: 0,
  protectionCents: 50,
  taxCents: 39,
  totalCents: 639,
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
    update public.profiles set first_name = 'Rae' where id = '${RENTER}';
    insert into public.listings (id, owner_id, title, status, approx_area, item_value_cents)
      values ('${LISTING}', '${OWNER}', 'Folding tables', 'published', 'Dundee', 20000);
    insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('${LISTING}', 500, 1);
    insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
      values ('${LISTING}', 'Near Memorial Park', false);
  `);
});

afterEach(async () => {
  await db.close();
});

async function as(role: "superuser" | "service_role" | "authenticated", sub?: string) {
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

async function book(renter = RENTER) {
  await as("service_role");
  return one<{ id: string; expiresAt: string }>(
    `select public.create_booking(renter => $1, target => $2, start_date => '2099-03-10',
       end_date => '2099-03-11', quantity => 1, handoff => 'pickup', amounts => $3::jsonb,
       quote => '{}'::jsonb, protection => true, installation => false, delivery_type => null,
       delivery_street => null, delivery_unit => null, delivery_postal_code => null,
       drop_off_slot => null, return_slot => null, pickup_window => null, return_window => null,
       p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) as r`,
    [renter, LISTING, JSON.stringify(AMOUNTS)],
  );
}

async function recordSession(bookingId: string, sessionId = "cs_test_1", attempt = 0) {
  await as("service_role");
  return one(
    `select public.record_checkout_session($1, $2, $3, 'https://checkout.stripe.test/' || $3,
       now() + interval '31 minutes', $4, $5) as r`,
    [bookingId, RENTER, sessionId, attempt, AMOUNTS.totalCents],
  );
}

type Ev = {
  id: string;
  type?: string;
  session?: string;
  booking?: string | null;
  pi?: string | null;
  amount?: number | null;
  paymentStatus?: string;
};
async function event(e: Ev) {
  await as("service_role");
  return one<{ outcome: string; reason?: string }>(
    `select public.apply_stripe_event($1, $2, now(), $3, $4::uuid, $5, $6, $7) as r`,
    [
      e.id,
      e.type ?? "checkout.session.completed",
      e.session ?? "cs_test_1",
      e.booking ?? null,
      e.pi === undefined ? "pi_1" : e.pi,
      e.amount === undefined ? AMOUNTS.totalCents : e.amount,
      e.paymentStatus ?? "paid",
    ],
  );
}

async function state(bookingId: string) {
  await as("superuser");
  return one<{ booking: string; payment: string | null; session: string | null }>(
    `select jsonb_build_object(
       'booking', (select status from public.bookings where id = $1),
       'payment', (select status from public.booking_payments where booking_id = $1),
       'session', (select status from public.checkout_sessions where booking_id = $1
                    order by created_at desc limit 1)) as r`,
    [bookingId],
  );
}

describe("hold and session timing", () => {
  it("holds for 35 minutes; sessions last 30 and must end before the hold", async () => {
    const cfg = await one<{ hold: number; session: number }>(
      "select jsonb_build_object('hold', booking_hold_minutes, 'session', checkout_session_minutes) as r from public.platform_config",
    );
    expect(cfg).toEqual({ hold: 35, session: 30 });
    const b = await book();
    await as("superuser");
    const minutes = await one<number>(
      "select round(extract(epoch from expires_at - created_at) / 60)::int as r from public.bookings where id = $1",
      [b.id],
    );
    expect(minutes).toBe(35);
    await expect(
      db.exec("update public.platform_config set booking_hold_minutes = 31"),
    ).rejects.toThrow(/hold_outlasts_checkout/);
    await expect(
      db.exec("update public.platform_config set checkout_session_minutes = 29"),
    ).rejects.toThrow(/check/);
  });
});

describe("checkout sessions", () => {
  it("records the snapshot total and owner share; one open session per booking", async () => {
    const b = await book();
    await recordSession(b.id);
    await as("superuser");
    const pay = await one(
      "select to_jsonb(p) - 'created_at' - 'updated_at' as r from public.booking_payments p where booking_id = $1",
      [b.id],
    );
    // owner: rental 600 − discount 100; platform: fee 50 + protection 50 + tax 39
    expect(pay).toMatchObject({ amount_cents: 639, owner_share_cents: 500, platform_share_cents: 139, status: "unpaid" });
    // Same session again is a no-op; a second open session is rejected.
    await recordSession(b.id);
    await expect(recordSession(b.id, "cs_test_2", 1)).rejects.toThrow(/one_open/);
    expect(await one("select count(*)::int as r from public.checkout_sessions where booking_id = $1 and status = 'open'", [b.id])).toBe(1);

    await as("service_role");
    const ctx = await one<{ openSession: { id: string }; attempt: number; booking: { amounts: unknown } }>(
      "select public.checkout_context($1, $2) as r",
      [b.id, RENTER],
    );
    expect(ctx.openSession.id).toBe("cs_test_1");
    expect(ctx.attempt).toBe(1);
    expect(ctx.booking.amounts).toEqual(AMOUNTS);
  });

  it("rejects a session amount that differs from the snapshot, and other renters' bookings", async () => {
    const b = await book();
    await as("service_role");
    await expect(
      db.query("select public.record_checkout_session($1, $2, 'cs_x', 'u', now(), 0, 1)", [b.id, RENTER]),
    ).rejects.toThrow(/amount_mismatch/);
    await expect(
      db.query("select public.checkout_context($1, $2)", [b.id, OTHER]),
    ).rejects.toThrow(/booking_not_found/);
  });
});

describe("webhook events", () => {
  it("completed confirms once, queues renter and owner emails; duplicates are no-ops", async () => {
    const b = await book();
    await recordSession(b.id);
    expect((await event({ id: "evt_1", booking: b.id })).outcome).toBe("confirmed");
    expect(await state(b.id)).toEqual({ booking: "confirmed", payment: "paid", session: "complete" });
    expect((await event({ id: "evt_1", booking: b.id })).outcome).toBe("duplicate");
    // Same payment via a different event (e.g. async_payment_succeeded) or reconciliation.
    expect((await event({ id: "evt_2", booking: b.id })).outcome).toBe("already_applied");
    await as("superuser");
    const emails = await db.query("select kind, recipient_role from public.notification_emails order by recipient_role");
    expect(emails.rows).toEqual([
      { kind: "booking_confirmed", recipient_role: "owner" },
      { kind: "booking_confirmed", recipient_role: "renter" },
    ]);
  });

  it("an unpaid completion (async method) waits; failure releases the dates", async () => {
    const b = await book();
    await recordSession(b.id);
    expect((await event({ id: "evt_1", booking: b.id, paymentStatus: "unpaid" })).outcome).toBe(
      "awaiting_payment",
    );
    expect((await state(b.id)).booking).toBe("pending_payment");
    expect(
      (await event({ id: "evt_2", type: "checkout.session.async_payment_failed", booking: b.id }))
        .outcome,
    ).toBe("released");
    expect(await state(b.id)).toMatchObject({ booking: "expired", session: "failed" });
  });

  it("session expiry releases the dates", async () => {
    const b = await book();
    await recordSession(b.id);
    const r = await event({ id: "evt_x", type: "checkout.session.expired", booking: b.id, pi: null });
    expect(r.outcome).toBe("released");
    expect(await state(b.id)).toMatchObject({ booking: "expired", session: "expired" });
    await as("superuser");
    expect(
      await one("select public.listing_units_available($1, '2099-03-10', '2099-03-11') as r", [LISTING]),
    ).toBe(1);
  });

  it("out of order: a late 'expired' never releases a confirmed booking", async () => {
    const b = await book();
    await recordSession(b.id);
    await event({ id: "evt_done", booking: b.id });
    const r = await event({ id: "evt_exp", type: "checkout.session.expired", booking: b.id, pi: null });
    expect(r.outcome).toBe("ignored");
    expect((await state(b.id)).booking).toBe("confirmed");
  });

  it("late payment after the hold expired: refund required, renter notified, idempotent", async () => {
    const b = await book();
    await recordSession(b.id);
    await as("superuser");
    await db.query("update public.bookings set expires_at = now() - interval '1 second' where id = $1", [b.id]);
    const r = await event({ id: "evt_late", booking: b.id, pi: "pi_late" });
    expect(r).toMatchObject({ outcome: "refund_required", reason: "booking_not_pending" });
    expect(await state(b.id)).toMatchObject({ booking: "expired", payment: "refund_pending" });
    expect((await event({ id: "evt_late_2", booking: b.id, pi: "pi_late" })).outcome).toBe(
      "already_applied",
    );
    await as("superuser");
    expect(
      (await db.query("select kind from public.notification_emails where recipient_role = 'renter'")).rows,
    ).toEqual([{ kind: "payment_refunded" }]);
    expect(await one("select count(*)::int as r from public.payment_refunds")).toBe(1);

    await as("service_role");
    await db.query("select public.record_refund_result('pi_late', 're_1', true)");
    expect((await state(b.id)).payment).toBe("refunded");
  });

  it("payment after the renter cancelled is refunded", async () => {
    const b = await book();
    await recordSession(b.id);
    await as("authenticated", RENTER);
    expect(await one("select public.cancel_booking($1) as r", [b.id])).toBe(true);
    expect((await event({ id: "evt_c", booking: b.id })).outcome).toBe("refund_required");
    expect((await state(b.id)).booking).toBe("cancelled");
  });

  it("a failed apply leaves no event record, so Stripe's retry is processed", async () => {
    const b = await book();
    await recordSession(b.id);
    await as("superuser");
    await db.query("update public.bookings set expires_at = now() - interval '1 second' where id = $1", [b.id]);
    // amount null -> refund insert violates not-null -> whole transaction rolls back
    await expect(event({ id: "evt_r", booking: b.id, amount: null })).rejects.toThrow();
    await as("superuser");
    expect(await one("select count(*)::int as r from public.stripe_events")).toBe(0);
    expect((await event({ id: "evt_r", booking: b.id })).outcome).toBe("refund_required");
  });

  it("only the service role applies events", async () => {
    await as("authenticated", RENTER);
    await expect(
      db.query("select public.apply_stripe_event('e', 't', now(), 's', null, null, 0, 'paid')"),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("reconciliation and emails", () => {
  it("lists pending sessions to check and open sessions of cancelled bookings", async () => {
    const a = await book();
    await recordSession(a.id, "cs_a");
    await as("superuser");
    await db.exec("update public.listing_pricing set quantity = 2");
    const b = await book(OTHER);
    await as("superuser");
    await db.query(
      `insert into public.checkout_sessions (id, booking_id, attempt, url, expires_at, amount_cents, created_at)
       values ('cs_b', $1, 0, 'u', now() + interval '30 minutes', 639, now() - interval '5 minutes')`,
      [b.id],
    );
    await db.query("update public.checkout_sessions set created_at = now() - interval '5 minutes' where id = 'cs_a'");
    await db.query("update public.bookings set status = 'cancelled' where id = $1", [a.id]);
    await as("service_role");
    const c = await one<{ pending: unknown[]; stale: unknown[] }>(
      "select public.payment_reconcile_candidates() as r",
    );
    expect(c.pending).toEqual([{ bookingId: b.id, sessionId: "cs_b" }]);
    expect(c.stale).toEqual([{ bookingId: a.id, sessionId: "cs_a" }]);
  });

  it("claims emails only within the daily quota", async () => {
    const b = await book();
    await recordSession(b.id);
    await event({ id: "evt_1", booking: b.id });
    await as("superuser");
    await db.exec("update public.platform_config set email_daily_limit = 1");
    await as("service_role");
    const first = await one<{ to: string; recipientRole: string; ownerShareCents: number }[]>(
      "select public.claim_notification_emails(20) as r",
    );
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ ownerShareCents: 500 });
    expect(await one("select public.claim_notification_emails(20) as r")).toEqual([]);
    await db.query("select public.mark_notification_email($1, true, 're_msg')", [
      (first[0] as unknown as { id: string }).id,
    ]);
    expect(await one("select public.claim_notification_emails(20) as r")).toEqual([]);
  });

  it("renters read their own payment status; others get nothing", async () => {
    const b = await book();
    await recordSession(b.id);
    await as("authenticated", RENTER);
    expect(await one("select public.get_booking_payment_status($1) as r", [b.id])).toMatchObject({
      status: "pending_payment",
      paymentStatus: "unpaid",
      sessionOpen: true,
      listingTitle: "Folding tables",
      totalCents: 639,
    });
    await as("authenticated", OTHER);
    expect(await one("select public.get_booking_payment_status($1) as r", [b.id])).toBeNull();
    await expect(db.query("select * from public.checkout_sessions")).rejects.toThrow(/permission/);
  });
});
