// @vitest-environment node
import {
  LISTING,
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
  slot,
  status,
  type Db,
} from "./helpers/handoff-db";

/** Phase 8a early return (reschedule + freed days) and owner-missed return pickup. */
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

async function inProgress(opts: Parameters<typeof book>[1] = {}) {
  const id = await book(t, opts);
  await confirm(t, id);
  await authorizeHold(t, id);
  await openWindow(t, id, "pickup");
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", RENTER);
  const { pin } = await t.one<{ pin: string }>("select public.issue_handoff_pin($1) as r", [leg]);
  await t.as("authenticated", OWNER);
  await t.db.query("select public.verify_handoff_pin($1, $2)", [leg, pin]);
  expect(await status(t, id)).toBe("in_progress");
  return id;
}

async function returnNow(id: string) {
  await openWindow(t, id, "return");
  const leg = await legId(t, id, "return");
  await t.as("authenticated", OWNER);
  const { pin } = await t.one<{ pin: string }>("select public.issue_handoff_pin($1) as r", [leg]);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.verify_handoff_pin($1, $2)", [leg, pin]);
}

it("an early return is proposed, accepted and frees the remaining days (no refund)", async () => {
  const id = await inProgress({ start: 3, end: 8, ret: slot(8, 10) });
  await t.as("authenticated", OWNER);
  await t.db.query("select public.request_early_return($1, $2::timestamptz)", [id, slot(5, 9)]);
  await t.as("superuser");
  const proposal = await t.one<string>("select id as r from public.reschedule_proposals where booking_id = $1", [id]);
  await t.as("authenticated", OWNER);
  await t.fails(`select public.respond_reschedule('${proposal}', true)`, /own_proposal/);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.respond_reschedule($1, true)", [proposal]);
  await returnNow(id);
  expect(await status(t, id)).toBe("owner_review");
  await t.as("superuser");
  const er = await t.one<{ freed_from_date: string } | null>(
    "select to_jsonb(e) as r from public.early_returns e where booking_id = $1",
    [id],
  );
  expect(er?.freed_from_date).toBeTruthy();
  expect(await t.one("select count(*)::int as r from public.payment_refunds where booking_id = $1", [id])).toBe(0);
  const free = await t.one<number>("select public.listing_units_available($1, $2::date, $3::date) as r", [
    LISTING,
    slot(6, 0).slice(0, 10),
    slot(8, 0).slice(0, 10),
  ]);
  expect(free).toBe(2);
});

it("owner missed the return: never overdue, renter picks a later window, days stay booked", async () => {
  const id = await inProgress({ start: 3, end: 5 });
  await openWindow(t, id, "return");
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  const leg = await legId(t, id, "return");
  await t.as("authenticated", RENTER);
  await t.db.query("select public.mark_arrived($1)", [leg]);
  await pastWindow(t, id, "return");
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  expect(await status(t, id)).toBe("return_due");
  await t.as("authenticated", OWNER);
  await t.fails(`select public.report_no_show('${leg}')`, /not_arrived|use_report_overdue/);
  await t.as("authenticated", RENTER);
  const r = await t.one<{ status: string }>("select public.report_no_show($1) as r", [leg]);
  expect(r.status).toBe("owner_missed_return");
  await t.as("authenticated", RENTER);
  await t.db.query("select public.choose_booking_windows($1, null, $2::timestamptz)", [id, slot(7, 9)]);
  await t.as("superuser");
  const b = await t.one<{ stock_last_day: string; status: string }>(
    "select to_jsonb(b) as r from public.bookings b where id = $1",
    [id],
  );
  expect(b.stock_last_day).toBe(slot(7, 0).slice(0, 10));
  expect(await t.one("select owner_missed_at is not null as r from public.booking_legs where id = $1", [leg])).toBe(
    true,
  );
});

describe("early return refund hook (9c)", () => {
  const returnOnDay = async (enabled: boolean) => {
    const id = await book(t);
    await confirm(t, id);
    await t.as("superuser");
    await t.db.query("update public.platform_config set early_return_refund_enabled = $1", [enabled]);
    // Returned on the start date: the second (last) day is unused.
    await t.db.query("select public.record_early_return($1, (select start_date::timestamp at time zone 'UTC' + interval '12 hours' from public.bookings where id = $1))", [id]);
    return id;
  };
  const refunds = (id: string) =>
    t.db
      .query<{ reason: string; owner_cents: number; rental: number; has_tax: boolean }>(
        "select reason, owner_cents, (parts ->> 'rental')::int as rental, parts ? 'tax' as has_tax from public.payment_refunds where booking_id = $1",
        [id],
      )
      .then((r) => r.rows);

  it("flag off: no refund for unused days", async () => {
    expect(await refunds(await returnOnDay(false))).toEqual([]);
  });

  it("flag on: unused days of the rental refunded with their tax, taken from the owner share", async () => {
    expect(await refunds(await returnOnDay(true))).toEqual([
      { reason: "early_return", owner_cents: 500, rental: 500, has_tax: true },
    ]);
  });
});
