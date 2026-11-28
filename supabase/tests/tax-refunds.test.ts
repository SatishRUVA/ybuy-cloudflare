// @vitest-environment node
import { buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 9b: tax snapshot per part and tax on refunded parts. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.query(
    "update public.platform_config set tax_rate_bps = 700, tax_base = 'rental_and_service_fee', tax_includes_protection = true",
  );
});
afterEach(async () => {
  await t.db.close();
});

const lines = (id: string) =>
  t.one<Record<string, number>>("select tax_lines as r from public.bookings where id = $1", [id]);
const taxFor = (id: string, parts: Record<string, number>) =>
  t.one<number>("select public.booking_tax_refund_cents(b, $2) as r from public.bookings b where b.id = $1", [id, parts]);
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

it("lines per part sum to tax_cents (the largest line absorbs rounding)", async () => {
  // rental 1000, fee 100, protection 100 at 7% = 70 + 7 + 7 = 84 against 77 paid: rental absorbs -7.
  const id = await book(t);
  expect(await lines(id)).toEqual({ rental: 63, service_fee: 7, delivery: 0, installation: 0, protection: 7 });
  expect(sum(await lines(id))).toBe(77);
});

it("tax only on refunded parts, rounded half up", async () => {
  const id = await book(t);
  expect(await taxFor(id, { service_fee: 100 })).toBe(7);
  expect(await taxFor(id, { delivery: 100 })).toBe(0);
  expect(await taxFor(id, { rental: 50 })).toBe(3); // 63 x 50/1000 = 3.15
  expect(await taxFor(id, { protection: 50 })).toBe(4); // 7 x 50/100 = 3.5, half up
  expect(await taxFor(id, { rental: 1000, service_fee: 100, protection: 100 })).toBe(77);
});

it("capped across refunds", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query(
    `select public.booking_queue_refund(b, 600, 'first', false, 0, '{"rental": 500, "tax": 40}') from public.bookings b where b.id = $1`,
    [id],
  );
  expect(await taxFor(id, { rental: 1000, service_fee: 100, protection: 100 })).toBe(37);
});

it("backfill gives lines that sum to the booking's tax", async () => {
  const id = await book(t);
  const l = await t.one<Record<string, number>>(
    `select public.booking_tax_lines(jsonb_populate_record(b, '{"tax_cents": 80}')) as r
       from public.bookings b where b.id = $1`,
    [id],
  );
  expect(sum(l)).toBe(80);
});

it("no-show refunds use the snapshot, not today's rate", async () => {
  const id = await book(t);
  const noShowTax = () =>
    t
      .one<{ taxCents: number }>("select public.renter_no_show_refund(b) as r from public.bookings b where b.id = $1", [id])
      .then((r) => r.taxCents);
  expect(await noShowTax()).toBe(7); // protection line
  await t.db.query("update public.platform_config set tax_rate_bps = 2000");
  expect(await noShowTax()).toBe(7);
});

describe("every refund records its tax (9c fix)", () => {
  const refundRows = (id: string) =>
    t
      .db.query<{ reason: string; amount_cents: number; tax: number }>(
        "select reason, amount_cents, (parts ->> 'tax')::int as tax from public.payment_refunds where booking_id = $1 order by created_at",
        [id],
      )
      .then((r) => r.rows);
  const noShow = (id: string, party: "renter" | "owner") =>
    t.db.query("select public.booking_mark_no_show(b, $2, null) from public.bookings b where b.id = $1", [id, party]);

  it("renter no-show: the tax on the refunded protection", async () => {
    const id = await book(t);
    await confirm(t, id);
    await noShow(id, "renter");
    expect(await refundRows(id)).toEqual([{ reason: "renter_no_show", amount_cents: 107, tax: 7 }]);
  });

  it("owner no-show: all of the tax", async () => {
    const id = await book(t);
    await confirm(t, id);
    await noShow(id, "owner");
    expect(await refundRows(id)).toEqual([{ reason: "owner_no_show", amount_cents: 1277, tax: 77 }]);
  });

  it("owner missed the return: the delivery part and its tax", async () => {
    const id = await book(t);
    await confirm(t, id);
    expect(
      await t.one("select public.owner_missed_return_parts(b, 107) as r from public.bookings b where b.id = $1", [id]),
    ).toEqual({ delivery: 0, tax: 107 });
  });

  it("rows inserted without a tax part get one: full refund all of it, partial its share, capped", async () => {
    const id = await book(t);
    await confirm(t, id);
    const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
    await t.db.query(
      "insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason) values ($1, $2, 640, 'dashboard_a')",
      [pi, id],
    );
    // 77 x 640 / 1277 = 38.6 -> 39
    expect((await refundRows(id))[0]!.tax).toBe(39);
    await t.db.query(
      "insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason) values ($1, $2, 637, 'dashboard_b')",
      [pi, id],
    );
    const rows = await refundRows(id);
    expect(rows.reduce((s, r) => s + r.tax, 0)).toBeLessThanOrEqual(77);
    expect(rows[1]!.tax).toBe(38);
  });

  it("the cap counts no-show refunds: nothing is left for a later cancellation-style refund", async () => {
    const id = await book(t);
    await confirm(t, id);
    await noShow(id, "owner");
    expect(await taxFor(id, { rental: 1000, service_fee: 100, protection: 100 })).toBe(0);
  });
});
