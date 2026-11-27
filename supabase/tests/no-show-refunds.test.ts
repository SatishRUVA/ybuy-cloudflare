// @vitest-environment node
import {
  OWNER,
  RENTER,
  authorizeHold,
  book,
  buildSnapshot,
  confirm,
  legId,
  openDb,
  openWindow,
  pastWindow,
  status,
  type Db,
} from "./helpers/handoff-db";

/** Phase 8a no-shows: who may report, refunds (full vs partial), missed legs, hold release. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
});
afterEach(async () => {
  await t.db.close();
});

async function readyAndArrived(who: string) {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await openWindow(t, id, "pickup");
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", who);
  await t.db.query("select public.mark_arrived($1)", [leg]);
  return { id, leg };
}

async function refund(id: string) {
  await t.as("superuser");
  return t.one<{ amount_cents: number; reason: string } | null>(
    "select to_jsonb(r) as r from public.payment_refunds r where booking_id = $1",
    [id],
  );
}

it("only after window end + grace, and only by a party who arrived", async () => {
  const { id, leg } = await readyAndArrived(OWNER);
  await t.as("authenticated", OWNER);
  await t.fails(`select public.report_no_show('${leg}')`, /too_early/);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", RENTER);
  await t.fails(`select public.report_no_show('${leg}')`, /not_arrived/);
});

it("renter no-show keeps rental and fee, refunds protection (untaxed by default)", async () => {
  const { id, leg } = await readyAndArrived(OWNER);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", OWNER);
  const r = await t.one<{ party: string; refundCents: number }>("select public.report_no_show($1) as r", [leg]);
  expect(r).toMatchObject({ party: "renter", refundCents: 100 });
  expect(await refund(id)).toMatchObject({ amount_cents: 100, reason: "renter_no_show" });
  expect(await status(t, id)).toBe("no_show");
  await t.as("superuser");
  expect(await t.one("select status as r from public.booking_payments where booking_id = $1", [id])).toBe("paid");
  await t.as("service_role");
  expect(await t.one<unknown[]>("select public.hold_release_candidates() as r")).toHaveLength(1);
});

it("renter no-show refunds tax on refunded items when they are taxed", async () => {
  await t.as("superuser");
  await t.db.query("update public.platform_config set tax_includes_protection = true, tax_rate_bps = 700");
  const { id, leg } = await readyAndArrived(OWNER);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", OWNER);
  const r = await t.one<{ refundCents: number }>("select public.report_no_show($1) as r", [leg]);
  expect(r.refundCents).toBe(107);
});

it("owner no-show refunds everything", async () => {
  const { id, leg } = await readyAndArrived(RENTER);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", RENTER);
  const r = await t.one<{ party: string; refundCents: number }>("select public.report_no_show($1) as r", [leg]);
  expect(r).toMatchObject({ party: "owner", refundCents: 1277 });
  await t.as("superuser");
  expect(await t.one("select status as r from public.booking_payments where booking_id = $1", [id])).toBe(
    "refund_pending",
  );
});

it("both arrived: no-show is refused", async () => {
  const { id, leg } = await readyAndArrived(RENTER);
  await t.as("authenticated", OWNER);
  await t.db.query("select public.mark_arrived($1)", [leg]);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", OWNER);
  await t.fails(`select public.report_no_show('${leg}')`, /both_arrived/);
});

it("neither arrived: the leg is missed and can be rescheduled", async () => {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await pastWindow(t, id, "pickup");
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  const leg = await legId(t, id, "pickup");
  await t.as("superuser");
  expect(await t.one("select status as r from public.booking_legs where id = $1", [leg])).toBe("missed");
  await t.as("authenticated", RENTER);
  const s = await t.one<{ legs: Array<{ actions: string[] }> }>("select public.get_handoff_state($1) as r", [id]);
  expect(s.legs[0]!.actions).toContain("propose_reschedule");
});

it("owner no-show releases the security hold", async () => {
  const { id, leg } = await readyAndArrived(RENTER);
  await pastWindow(t, id, "pickup");
  await t.as("authenticated", RENTER);
  await t.db.query("select public.report_no_show($1)", [leg]);
  await t.as("service_role");
  expect(await t.one<unknown[]>("select public.hold_release_candidates() as r")).toHaveLength(1);
  await t.as("superuser");
  expect(await t.one("select status as r from public.booking_holds where booking_id = $1", [id])).toBe("released");
});

describe("delivery bookings", () => {
  /** Booking row with delivery, installation and tax set (terms are immutable, so build the row). */
  async function refundFor(deliveryType: "both_ways" | "drop_off" | "return_pickup") {
    const id = await book(t);
    await t.as("superuser");
    await t.db.query(
      `update public.booking_extras set delivery_type = $2, installation = $3,
         delivery_street = '1 Main St', delivery_postal_code = '68132' where booking_id = $1`,
      [id, deliveryType, deliveryType !== "return_pickup"],
    );
    await t.db.query(
      `update public.platform_config set tax_rate_bps = 700, tax_includes_protection = true,
         tax_includes_installation = true, tax_base = 'rental_service_fee_and_delivery'`,
    );
    const row = `jsonb_populate_record(b, '{"delivery_cents":600,"installation_cents":300,"protection_cents":100,"tax_cents":77,"tax_lines":null}'::jsonb)`;
    return t.one<Record<string, number>>(
      `select public.renter_no_show_refund(${row}) as r from public.bookings b where b.id = $1`,
      [id],
    );
  }

  it("renter no-show: owner keeps the drop-off, refunds the return leg, installation, protection and their tax", async () => {
    const r = await refundFor("both_ways");
    expect(r).toMatchObject({ protectionCents: 100, installationCents: 300, returnDeliveryCents: 300 });
    // Phase 9b: tax per refunded part from the tax lines (protection 7, installation 21, half of
    // delivery's 42) = 49, under the 77 tax paid.
    expect(r.taxCents).toBe(49);
    expect(r.totalCents).toBe(100 + 300 + 300 + 49);
  });

  it("a return-pickup-only booking refunds the whole delivery fee; a drop-off-only one none", async () => {
    expect((await refundFor("return_pickup")).returnDeliveryCents).toBe(600);
  });

  it("drop-off only: nothing refunded for delivery", async () => {
    expect((await refundFor("drop_off")).returnDeliveryCents).toBe(0);
  });

  it("owner missed return: the return-leg delivery fee is what gets refunded", async () => {
    const id = await book(t);
    await t.as("superuser");
    await t.db.query(
      `update public.booking_extras set delivery_type = 'both_ways',
         delivery_street = '1 Main St', delivery_postal_code = '68132' where booking_id = $1`,
      [id],
    );
    const fee = await t.one<number>(
      `select public.booking_return_leg_fee_cents(jsonb_populate_record(b, '{"delivery_cents":600}'::jsonb)) as r
         from public.bookings b where b.id = $1`,
      [id],
    );
    expect(fee).toBe(300);
  });
});
