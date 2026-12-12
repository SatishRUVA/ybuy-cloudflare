// @vitest-environment node
import { book, buildSnapshot, confirm, openDb, OTHER, OWNER, RENTER, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

it("returns only the caller's paid bookings", async () => {
  const paid = await book(t);
  await confirm(t, paid);
  const unpaid = await book(t, { start: 8, end: 10 });

  await t.as("authenticated", RENTER);
  const page = await t.one<{ items: Array<{ id: string }>; total: number }>(
    "select public.my_paid_booking_receipts(1) as r",
  );
  expect(page.total).toBe(1);
  expect(page.items.map(({ id }) => id)).toEqual([paid]);

  for (const user of [OWNER, OTHER]) {
    await t.as("authenticated", user);
    expect(await t.one<{ items: unknown[]; total: number }>(
      "select public.my_paid_booking_receipts(1) as r",
    )).toMatchObject({ items: [], total: 0 });
  }

  await t.as("anon");
  await t.fails("select public.my_paid_booking_receipts(1)", /permission denied/);
  expect(unpaid).not.toBe(paid);
});

it("keeps refunded bookings in the receipt list", async () => {
  const refunded = await book(t);
  await confirm(t, refunded);
  await t.as("superuser");
  await t.db.query(
    "update public.booking_payments set status = 'refunded' where booking_id = $1",
    [refunded],
  );

  await t.as("authenticated", RENTER);
  const page = await t.one<{ items: Array<{ id: string }>; total: number }>(
    "select public.my_paid_booking_receipts(1) as r",
  );
  expect(page.total).toBe(1);
  expect(page.items.map(({ id }) => id)).toEqual([refunded]);
});

it("returns the newest bookings first in pages of 20", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const id = await book(t, { start: 3 + i * 3, end: 5 + i * 3 });
    await confirm(t, id);
    ids.push(id);
  }

  await t.as("superuser");
  for (let i = 0; i < ids.length; i++) {
    await t.db.query(
      "update public.booking_payments set paid_at = $1::timestamptz where booking_id = $2",
      [`2027-01-${String(i + 1).padStart(2, "0")}T12:00:00Z`, ids[i]],
    );
  }

  await t.as("authenticated", RENTER);
  const first = await t.one<{ items: Array<{ id: string }>; page: number; pageSize: number; total: number }>(
    "select public.my_paid_booking_receipts(1) as r",
  );
  const second = await t.one<{ items: Array<{ id: string }>; page: number; pageSize: number; total: number }>(
    "select public.my_paid_booking_receipts(2) as r",
  );

  expect(first).toMatchObject({ page: 1, pageSize: 20, total: 21 });
  expect(first.items.map(({ id }) => id)).toEqual(ids.slice(1).reverse());
  expect(second).toMatchObject({ page: 2, pageSize: 20, total: 21 });
  expect(second.items.map(({ id }) => id)).toEqual([ids[0]]);
});
