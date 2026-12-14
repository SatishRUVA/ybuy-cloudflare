// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { AMOUNTS, book, buildSnapshot, confirm, isoDate, LISTING, openDb, OTHER, OWNER, RENTER, slot, type Db } from "./helpers/handoff-db";
import { claim, deduction, payoutsOn } from "./helpers/money-db";

let t: Db;
beforeAll(async () => {
  t = await openDb(await buildSnapshot());
  t.fails = (sql, code, params = []) => expectFailure(() => t.db.query(sql, params), code);
});
beforeEach(async () => { await t.db.exec("begin"); });
afterEach(async () => { await t.db.exec("rollback"); });
afterAll(async () => { await t.db.close(); });

async function expectFailure(action: () => Promise<unknown>, code: RegExp) {
  await t.db.exec("savepoint expected_failure");
  try {
    await expect(action()).rejects.toThrow(code);
  } finally {
    await t.db.exec("rollback to savepoint expected_failure; release savepoint expected_failure");
  }
}

async function asReservationOwner() {
  await t.as("superuser");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "authenticated", sub: RENTER })]);
}

async function priceReservationAsFree(id: string) {
  await t.as("superuser");
  await t.db.query(`update public.booking_extensions
    set rental_cents = 0, service_fee_cents = 0, total_cents = 0, charge_class = 'zero',
        idempotency_key = 'test:' || id, approval_required = false where id = $1`, [id]);
}

async function paidReservation(bookingId: string, end: number, approvalRequired = false) {
  await asReservationOwner();
  const e = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [bookingId, isoDate(end), slot(end, 9)],
  );
  await t.as("superuser");
  await t.db.query(`update public.booking_extensions
    set rental_cents = 500, service_fee_cents = 150, total_cents = 650, charge_class = 'charge',
        idempotency_key = 'extension:' || id, approval_required = $2 where id = $1`, [e.id, approvalRequired]);
  return e.id;
}

async function finishBooking(id: string) {
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'owner_review', review_ends_at = now() - interval '1 hour' where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
}

async function applyExtension(id: string, charge: string | null, amount = 650, fee: number | null = null) {
  await t.as("service_role");
  return t.one<{ outcome: string; refundId?: string }>(
    "select public.apply_extension_payment($1::jsonb) as r", [{
      id: `cs_${id}`, metadata: { kind: "extension", extension_id: id },
      payment_status: "paid", payment_intent: `pi_${id}`, charge_id: charge, amount_total: amount, fee_cents: fee,
    }],
  );
}

it("normalizes line endings in newer migration function patches", () => {
  const calls = /\bpg_get_functiondef\s*\(/gi;
  const normalized = /\breplace\s*\(\s*pg_get_functiondef\s*\((?:'(?:''|[^'])*'|[^()']|\([^()]*\))*\)\s*,\s*E'\\r\\n'\s*,\s*E'\\n'\s*\)/gi;
  const isNormalized = (sql: string) =>
    [...sql.matchAll(calls)].length === [...sql.matchAll(normalized)].length;

  expect(isNormalized("replace(pg_get_functiondef('public.fn()'::regprocedure), E'\\r\\n', E'\\n')")).toBe(true);
  expect(isNormalized("pg_get_functiondef('public.fn()'::regprocedure)")).toBe(false);
  expect(isNormalized("replace(pg_get_functiondef('public.fn()'::regprocedure), E'\\n', E'\\r\\n')")).toBe(false);
  expect(isNormalized("replace(pg_get_functiondef('public.fn()'::regprocedure), E'\\r\\n', E'\\n'); pg_get_functiondef('public.fn()'::regprocedure)")).toBe(false);

  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations)) {
    if (!/^\d{14}_.*\.sql$/.test(file) || file.slice(0, 14) <= "20270108150600") continue;
    expect(isNormalized(readFileSync(new URL(file, migrations), "utf8")), file).toBe(true);
  }
});

it("keeps the Phase 14 logic in every function it patched in place", async () => {
  const expected: Array<[string, string]> = [
    ["public.listing_units_available(uuid,date,date)", "booking_reserved_last_day"],
    ["public.listing_unavailable_days(uuid,integer,date,date)", "booking_reserved_last_day"],
    ["public.get_delivery_slots(uuid,date,date)", "delivery_slot_used"],
    ["public.create_booking_unchecked(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)", "delivery_slot_used"],
    ["public.respond_reschedule(uuid,boolean)", "delivery_slot_used"],
    ["public.bookings_before_write()", "booking_extensions"],
    ["public.payout_schedule_booking(public.bookings)", "payout_schedule_extensions"],
    ["public.booking_money_check(uuid)", "o.kind = 'extension'"],
    ["public.booking_money_check(uuid)", "r.extension_id is null"],
    ["public.booking_owner_net_cents(public.bookings)", "r.extension_id is null"],
    ["public.owner_earnings_summary()", "owner_paid_out_cents"],
    ["public.pickup_slot_used(uuid,timestamp with time zone,uuid)", "booking_extensions"],
    ["public.queue_transfer_reversal(public.bookings,integer,text)", "'cancelled'"],
    ["public.record_transfer_result(uuid,text,boolean,text,boolean)", "owner_transfer_cancel_unsent_reversals"],
    ["public.confirm_booking_extension(uuid)", "e.paid_at is null"],
    ["public.release_booking_extension(uuid)", "extension_payment_in_progress"],
    ["public.respond_booking_extension(uuid,uuid,boolean)", "Approved. Pay by"],
    ["public.record_extra_charge_fee(text,text,integer,text)", "ext public.booking_extensions"],
    ["public.apply_stripe_money_event(text,text,timestamp with time zone,jsonb)", "extension"],
    ["public.apply_dispute_event(text,jsonb)", "booking_extensions"],
    ["public.payout_reconcile_candidates(integer)", "extensionsMissingCharge"],
    ["public.claim_due_transfers(integer)", "extension_gross"],
    ["public.owner_transfers_dispute_guard()", "owner_transfer_disputed"],
  ];
  for (const [signature, reference] of expected) {
    expect(await t.one<string>("select pg_get_functiondef($1::regprocedure) as r", [signature])).toContain(reference);
  }
});

it("normalizes CRLF in the bookings_before_write runtime patch", async () => {
  const patchDb = await openDb(await buildSnapshot({ before: "20270108150300_rental_extensions.sql" }));
  try {
    const definition = await patchDb.one<string>(
      "select pg_get_functiondef('public.bookings_before_write()'::regprocedure) as r",
    );
    await patchDb.db.exec(definition.replace(/\r?\n/g, "\r\n"));
    expect(await patchDb.one<string>(
      "select pg_get_functiondef('public.bookings_before_write()'::regprocedure) as r",
    )).toContain("\r\n");

    const migration = readFileSync(
      new URL("../migrations/20270108150300_rental_extensions.sql", import.meta.url),
      "utf8",
    );
    const start = migration.indexOf("-- bookings_before_write:");
    const end = migration.indexOf("-- claim_due_transfers:", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    await patchDb.db.exec(migration.slice(start, end));

    expect(await patchDb.one<string>(
      "select pg_get_functiondef('public.bookings_before_write()'::regprocedure) as r",
    )).toContain("e.status = 'confirmed' and e.original_end_date = old.end_date and e.new_end_date = new.end_date");
  } finally {
    await patchDb.db.close();
  }
}, 30_000);

it("only exposes price-checked booking creation to the service role", async () => {
  const signature = "(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)";
  for (const role of ["anon", "authenticated", "service_role"]) {
    for (const name of ["create_booking", "create_booking_checked", "create_booking_unchecked"]) {
      expect(await t.one<boolean>(
        "select has_function_privilege($1, $2, 'execute') as r", [role, `public.${name}${signature}`],
      )).toBe(false);
    }
    expect(await t.one<boolean>(
      "select has_function_privilege($1, $2, 'execute') as r",
      [role, `public.create_booking${signature.slice(0, -1)},jsonb)`],
    )).toBe(role === "service_role");
  }
  await t.as("service_role");
  await t.fails(
    `select public.create_booking($1::uuid, $2::uuid, $3::date, $4::date, 1, 'pickup', '{}'::jsonb, '{}'::jsonb)`,
    /permission denied/, [RENTER, LISTING, isoDate(3), isoDate(5)],
  );
});

it("snapshots the original listing terms and prevents later changes", async () => {
  await t.db.query("update public.listing_pricing set weekly_discount_bps = 1000, monthly_discount_bps = 2000 where listing_id = $1", [LISTING]);
  const id = await book(t);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900, weekly_discount_bps = 0, monthly_discount_bps = 0 where listing_id = $1", [LISTING]);
  const terms = await t.one<Record<string, unknown>>("select pricing_terms as r from public.bookings where id = $1", [id]);
  expect(terms).toMatchObject({ kind: "standard", daily_rate_cents: 500, weekly_discount_bps: 1000, monthly_discount_bps: 2000 });
  await t.fails("update public.bookings set pricing_terms = '{}' where id = $1", /pricing terms cannot change/, [id]);
});

it("records pricing terms without validating booking amounts", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  const id = await book(t);
  expect(await t.one<{ daily_rate_cents: number }>(
    "select pricing_terms as r from public.bookings where id = $1", [id],
  )).toMatchObject({ daily_rate_cents: 900 });
});

it("rejects stale quote terms before creating a booking", async () => {
  const create = `select public.create_booking(
    renter => $1, target => $2, start_date => $3::date, end_date => $4::date, quantity => 1,
    handoff => 'pickup', amounts => $5::jsonb, quote => '{}'::jsonb,
    protection => false, installation => false, delivery_type => null, delivery_street => null,
    delivery_unit => null, delivery_postal_code => null, drop_off_slot => null, return_slot => null,
    pickup_window => $6::timestamptz, return_window => $7::timestamptz, p_pricing_inputs => $8::jsonb) as r`;
  const params = [RENTER, LISTING, isoDate(3), isoDate(5), JSON.stringify(AMOUNTS),
    slot(3, 9), slot(5, 10), JSON.stringify({ dailyRateCents: 500, discountTiers: [] })];
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  await t.as("service_role");
  await t.fails(create, /price_changed/, params);
  await t.as("superuser");
  await t.db.query("update public.listing_pricing set daily_rate_cents = 500, weekly_discount_bps = 1000, monthly_discount_bps = 1000 where listing_id = $1", [LISTING]);
  await t.as("service_role");
  await t.fails(create, /price_changed/, params);
  params[7] = JSON.stringify({ dailyRateCents: 500, discountTiers: [{ minDays: 7, percentOffBps: 1000 }] });
  const booking = await t.one<{ id: string }>(create, params);
  await t.as("superuser");
  expect(await t.one<{ daily_rate_cents: number; weekly_discount_bps: number }>(
    "select pricing_terms as r from public.bookings where id = $1", [booking.id],
  )).toMatchObject({ daily_rate_cents: 500, weekly_discount_bps: 1000 });
});

it("re-tiers the whole rental using its snapshot without charging earlier extensions twice", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 2000, weekly_discount_bps = 1000, monthly_discount_bps = 1000 where listing_id = $1", [LISTING]);
  const id = await book(t, { end: 8, amounts: { rentalCents: 10000, totalCents: 10277 } });
  await t.db.query("update public.listing_pricing set daily_rate_cents = 3000, weekly_discount_bps = 0 where listing_id = $1", [LISTING]);
  const quote = (end: number, paid: number) => t.one<number>(
    "select public.extension_rental_cents(b, b.end_date, $2::date, $3) as r from public.bookings b where b.id = $1",
    [id, isoDate(end), paid],
  );
  expect(await quote(10, 0)).toBe(2600);
  expect(await quote(11, 2600)).toBe(1800);
});

it("uses the original applied discount for legacy bookings and refuses legacy auctions", async () => {
  const id = await book(t);
  const legacy = `jsonb_populate_record(b, '{"pricing_terms":null,"discount_cents":100}'::jsonb)`;
  expect(await t.one<number>(
    `select public.extension_rental_cents(${legacy}, b.end_date, $2::date, 0) as r from public.bookings b where b.id = $1`,
    [id, isoDate(6)],
  )).toBe(450);
  await t.fails(
    `select public.extension_rental_cents(jsonb_populate_record(b, '{"pricing_terms":null,"quote":{"auction":{}}}'::jsonb), b.end_date, $2::date, 0) from public.bookings b where b.id = $1`,
    /extension_needs_support/, [id, isoDate(6)],
  );
});

it("uses the captured auction listing rate rather than the winning bid", async () => {
  const id = await book(t);
  const booking = `jsonb_populate_record(b, '{"pricing_terms":{"kind":"auction","daily_rate_cents":900}}'::jsonb)`;
  expect(await t.one<number>(
    `select public.extension_rental_cents(${booking}, b.end_date, $2::date, 0) as r from public.bookings b where b.id = $1`,
    [id, isoDate(6)],
  )).toBe(900);
});

it("classifies zero, waived, and chargeable extension totals without changing the owner share", async () => {
  const amounts = (rental: number, fee: number) => t.one<{
    chargeCents: number; waivedCents: number; ownerShareCents: number;
  }>("select public.extension_charge_amounts($1, $2) as r", [rental, fee]);
  expect(await amounts(0, 0)).toMatchObject({ chargeCents: 0, waivedCents: 0, ownerShareCents: 0 });
  expect(await amounts(40, 9)).toMatchObject({ chargeCents: 0, waivedCents: 49, ownerShareCents: 40 });
  expect(await amounts(40, 10)).toMatchObject({ chargeCents: 50, waivedCents: 0, ownerShareCents: 40 });
});

it("locks an extension only for its renter while the booking is open and dates fit", async () => {
  for (const role of ["anon", "authenticated", "service_role"]) {
    expect(await t.one<boolean>(
      "select has_function_privilege($1, 'public.lock_rental_extension(uuid,date)', 'execute') as r", [role],
    )).toBe(false);
  }
  const id = await book(t);
  const check = () => t.one<string>(
    "select (public.lock_rental_extension($1, $2::date)).id as r", [id, isoDate(6)],
  );
  const claims = async (id: string) => {
    await t.as("superuser");
    await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id })]);
  };
  await claims(RENTER);
  await expectFailure(check, /not_allowed/);
  await confirm(t, id);
  await claims(OWNER);
  await expectFailure(check, /booking_not_found/);
  await claims(RENTER);
  expect(await check()).toBe(id);
  await t.fails(
    "select public.lock_rental_extension($1, $2::date)", /invalid_dates/, [id, isoDate(500)],
  );
  await t.db.query("update public.listings set opens_on = $2::date, closes_on = $3::date where id = $1",
    [LISTING, isoDate(1), isoDate(4)]);
  await expectFailure(check, /outside_window/);
});

it("refuses extension dates blocked or reserved by another booking", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set quantity = 1 where listing_id = $1", [LISTING]);
  const next = await book(t, { start: 5, end: 7, renter: OTHER });
  await confirm(t, next);
  await t.as("superuser");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: RENTER })]);
  await t.fails("select public.lock_rental_extension($1, $2::date)", /dates_unavailable/, [id, isoDate(7)]);
  await t.db.query("update public.bookings set status = 'cancelled' where id = $1", [next]);
  await t.db.query(
    "insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values ($1, $2::date, $2::date, 'blocked')",
    [LISTING, isoDate(5)],
  );
  await t.fails("select public.lock_rental_extension($1, $2::date)", /dates_unavailable/, [id, isoDate(7)]);
});

it("holds extension stock once, refuses overlapping bookings, and releases expired holds", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set quantity = 1 where listing_id = $1", [LISTING]);
  await t.db.query("update public.platform_config set extension_hold_minutes = 2");
  await asReservationOwner();
  const request = () => t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(7), slot(7, 9)],
  );
  const first = await request();
  expect((await request()).id).toBe(first.id);
  await t.as("superuser");
  expect(await t.one<boolean>(
    "select expires_at between now() + interval '1 minute' and now() + interval '2 minutes' as r from public.booking_extensions where id = $1",
    [first.id],
  )).toBe(true);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  )).toBe(0);
  expect(await t.one<string[]>(
    "select public.listing_unavailable_days($1, 1, $2::date, $2::date)::text[] as r", [LISTING, isoDate(5)],
  )).toContain(isoDate(5));
  await expectFailure(() => book(t, { start: 5, end: 6, renter: OTHER }), /insufficient_quantity/);
  await t.as("superuser");
  await t.db.query("update public.booking_extensions set expires_at = now() - interval '1 minute' where id = $1", [first.id]);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  )).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(7, 9)])).toBe(0);
  await asReservationOwner();
  expect((await request()).id).not.toBe(first.id);
});

it("refuses a taken pickup window and preserves both windows until confirmation", async () => {
  const id = await book(t);
  await confirm(t, id);
  const other = await book(t, { start: 6, end: 8, renter: OTHER });
  await confirm(t, other);
  await asReservationOwner();
  await t.fails("select public.request_booking_extension($1, $2::date, $3::timestamptz)",
    /pickup_slot_full/, [id, isoDate(6), slot(6, 9)]);
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 11)],
  );
  await priceReservationAsFree(extension.id);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 11)])).toBe(1);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(3), isoDate(4)],
  )).toBe(1);
  await t.as("authenticated", RENTER);
  await t.fails("select public.confirm_booking_extension($1)", /permission denied/, [extension.id]);
  await t.as("service_role");
  const confirmed = await t.one("select public.confirm_booking_extension($1) as r", [extension.id]);
  expect(await t.one("select public.confirm_booking_extension($1) as r", [extension.id])).toEqual(confirmed);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(0);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 11)])).toBe(1);
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(6));
  expect(await t.one<boolean>(
    "select window_start = $2::timestamptz as r from public.booking_legs where booking_id = $1 and leg = 'return'",
    [id, slot(6, 11)],
  )).toBe(true);
  await t.fails("update public.bookings set end_date = $2::date where id = $1", /booking terms and amounts cannot change/,
    [id, isoDate(8)]);
});

it("releases a pending window without changing the original and prevents other users releasing it", async () => {
  const id = await book(t);
  await confirm(t, id);
  await asReservationOwner();
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 9)],
  );
  await t.as("authenticated", OTHER);
  await t.fails("select public.release_booking_extension($1)", /extension_not_found/, [extension.id]);
  expect(await t.one<number>("select count(*)::integer as r from public.booking_extensions")).toBe(0);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.release_booking_extension($1)", [extension.id]);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 9)])).toBe(0);
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(5));
  await t.as("service_role");
  await t.fails("select public.confirm_booking_extension($1)", /extension_closed/, [extension.id]);
  await asReservationOwner();
  const second = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 9)],
  );
  await t.as("service_role");
  expect(await t.one<{ status: string }>("select public.release_booking_extension($1) as r", [second.id]))
    .toMatchObject({ status: "released" });
});

it("counts pending return delivery windows in capacity and releases the old slot on confirmation", async () => {
  const id = await book(t);
  await confirm(t, id);
  const other = await book(t, { start: 6, end: 8, renter: OTHER });
  await confirm(t, other);
  const slots = await t.one<{ old: string; next: string }>(
    `with inserted as (
       insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
       values ($1, $2::date, '09:00', '10:00'), ($1, $3::date, '09:00', '10:00')
       returning id, slot_date
     ) select jsonb_build_object('old', min(id::text) filter (where slot_date = $2::date),
                                  'next', min(id::text) filter (where slot_date = $3::date)) as r from inserted`,
    [LISTING, isoDate(5), isoDate(6)],
  );
  await t.db.query("update public.booking_legs set mode = 'delivery' where booking_id = $1 and leg = 'return'", [id]);
  await t.db.query("delete from public.pickup_slot_reservations where booking_id = $1 and leg = 'return'", [id]);
  await t.db.query("insert into public.delivery_slot_reservations (booking_id, slot_id, leg) values ($1, $2, 'return_pickup'), ($3, $4, 'return_pickup')",
    [id, slots.old, other, slots.next]);
  await asReservationOwner();
  await t.fails("select public.request_booking_extension($1, $2::date, null, $3)",
    /slot_full/, [id, isoDate(6), slots.next]);
  await t.as("superuser");
  await t.db.query("delete from public.delivery_slot_reservations where booking_id = $1", [other]);
  await asReservationOwner();
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, null, $3) as r", [id, isoDate(6), slots.next],
  );
  await priceReservationAsFree(extension.id);
  await t.as("superuser");
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.next])).toBe(1);
  const options = await t.one<Array<{ id: string; full: boolean }>>(
    "select public.get_delivery_slots($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  );
  expect(options.find((s) => s.id === slots.next)?.full).toBe(true);
  await t.as("service_role");
  await t.db.query("select public.confirm_booking_extension($1)", [extension.id]);
  await t.as("superuser");
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.old])).toBe(0);
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.next])).toBe(1);
});

it("confirms waived instant extensions from snapshot prices and records the owner's share", async () => {
  await t.db.query("update public.platform_config set service_fee_min_cents = 0");
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.as("superuser");
  const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, 'ch_original_waived', 0)", [pi]);
  await t.as("superuser");
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ rentalCents: number; totalCents: number; chargeClass: string; approvalRequired: boolean }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote).toMatchObject({ rentalCents: 1, totalCents: 1, chargeClass: "waived", approvalRequired: false });
  const request = await t.one<{ id: string; status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  expect(request.status).toBe("confirmed");
  await t.as("superuser");
  expect(await t.one<number>(
    "select count(*)::integer as r from public.money_ledger where booking_id = $1 and kind like 'extension_%'", [id],
  )).toBe(3);
  expect(await t.one<number>(
    "select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id],
  )).toBe(2);
  expect(await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).toMatchObject({ ok: true });
  await t.as("authenticated", RENTER);
  const next = await t.one<{ rentalCents: number }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(7)],
  );
  expect(next.rentalCents).toBe(1);
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'owner_review', review_ends_at = now() - interval '1 hour' where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
  expect(await t.one<{ gross_cents: number; source_charge_id: string | null }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'rental_share'", [id],
  )).toMatchObject({ gross_cents: 2, source_charge_id: "ch_original_waived" });
  expect(await t.one<{ gross_cents: number; source_charge_id: string | null; awaiting_fee: boolean }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'extension'", [id],
  )).toMatchObject({ gross_cents: 1, source_charge_id: null, awaiting_fee: false });
  expect(await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).toMatchObject({ ok: true });
});

it("confirms an instant zero-cost extension after re-tiering the original snapshot", async () => {
  await t.db.query(
    "update public.listing_pricing set weekly_discount_bps = 5000, monthly_discount_bps = 5000 where listing_id = $1",
    [LISTING],
  );
  const id = await book(t, { end: 9, amounts: { rentalCents: 3000, totalCents: 3277 } });
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set weekly_discount_bps = 0, monthly_discount_bps = 0 where listing_id = $1", [LISTING]);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ chargeClass: string; totalCents: number }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(10)],
  );
  expect(quote).toMatchObject({ chargeClass: "zero", totalCents: 0 });
  expect(await t.one<{ status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, 0) as r",
    [id, isoDate(10), slot(10, 10)],
  )).toMatchObject({ status: "confirmed" });
});

it("confirms paid extensions once and schedules separate transfers at the original rental payout time", async () => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  await t.as("superuser");
  const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, 'ch_original', 0)", [pi]);
  const first = await paidReservation(id, 6);
  expect((await applyExtension(first, "ch_extension_1", 650, 20)).outcome).toBe("confirmed");
  expect((await applyExtension(first, "ch_extension_1")).outcome).toBe("already_applied");
  await t.as("superuser");
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(6));
  expect(await t.one<number>(
    "select count(*)::int as r from public.money_ledger where booking_id = $1 and kind in ('extension_rental', 'extension_service_fee') and to_jsonb(money_ledger)::text like '%ch_extension_1%'",
    [id],
  )).toBe(2);
  expect(await t.one<number>(
    "select count(*)::int as r from public.money_ledger where booking_id = $1 and kind = 'stripe_fee' and amount_cents = -20", [id],
  )).toBe(1);
  expect(await t.one<number>("select count(*)::int as r from public.owner_transfers where booking_id = $1", [id])).toBe(0);
  const second = await paidReservation(id, 7);
  expect((await applyExtension(second, "ch_extension_2")).outcome).toBe("confirmed");
  await finishBooking(id);
  const shares = await t.one<Array<{ kind: string; source_charge_id: string; awaiting_fee: boolean; eligible_at: string }>>(
    "select jsonb_agg(to_jsonb(o) order by o.kind, o.source_charge_id) as r from public.owner_transfers o where booking_id = $1",
    [id],
  );
  expect(shares).toHaveLength(3);
  expect(shares.filter((s) => s.kind === "extension")).toMatchObject([
    { source_charge_id: "ch_extension_1", awaiting_fee: false },
    { source_charge_id: "ch_extension_2", awaiting_fee: false },
  ]);
  expect(shares.find((s) => s.kind === "rental_share")?.source_charge_id).toBe("ch_original");
  expect(new Set(shares.map((s) => s.eligible_at)).size).toBe(1);
  expect(await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).toMatchObject({ ok: true });
});

it("holds an extension payout with a missing charge and backfills it from a later payment event", async () => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, null)).outcome).toBe("confirmed");
  await finishBooking(id);
  expect(await t.one<{ status: string; source_charge_id: string | null; awaiting_fee: boolean }>(
    "select to_jsonb(o) as r from public.owner_transfers o where kind = 'extension' and booking_id = $1", [id],
  )).toMatchObject({ status: "accruing", source_charge_id: null, awaiting_fee: false });
  await t.as("service_role");
  expect(await t.one<{ extensionsMissingCharge: Array<{ extensionId: string }> }>(
    "select public.payout_reconcile_candidates(50) as r",
  )).toMatchObject({ extensionsMissingCharge: [{ extensionId: extension }] });
  await t.db.query("select public.apply_stripe_money_event('evt_ext_charge', 'payment_intent.succeeded', now(), $1::jsonb)", [{
    id: `pi_${extension}`, latest_charge: "ch_delayed", metadata: { kind: "extension", extension_id: extension },
  }]);
  await t.as("superuser");
  expect(await t.one<{ status: string; source_charge_id: string }>(
    "select to_jsonb(o) as r from public.owner_transfers o where kind = 'extension' and booking_id = $1", [id],
  )).toMatchObject({ status: "scheduled", source_charge_id: "ch_delayed" });
  expect((await claim(t)).some((row) => row.sourceChargeId === "ch_delayed")).toBe(true);
});

it("refuses short checkout holds and protects open checkouts from either party", async () => {
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  await t.as("superuser");
  await t.db.query("update public.booking_extensions set expires_at = now() + interval '34 minutes' where id = $1", [extension]);
  await t.as("authenticated", RENTER);
  await t.fails("select public.begin_extension_checkout($1, 'cs_short', now() + interval '30 minutes')",
    /extension_hold_too_short/, [extension]);
  await t.as("superuser");
  await t.db.query("update public.booking_extensions set expires_at = now() + interval '90 minutes' where id = $1", [extension]);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.begin_extension_checkout($1, 'cs_open', now() + interval '60 minutes')", [extension]);
  await t.fails("select public.release_booking_extension($1)", /extension_payment_in_progress/, [extension]);
  await t.as("authenticated", OWNER);
  await t.fails("select public.release_booking_extension($1)", /extension_payment_in_progress/, [extension]);
  await t.as("superuser");
  await t.db.query("update public.booking_extensions set checkout_expires_at = now() - interval '1 minute' where id = $1", [extension]);
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.release_booking_extension($1) as r", [extension]))
    .toMatchObject({ status: "released" });
});

it("keeps a paid request pending after owner approval until payment", async () => {
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6, true);
  await t.as("authenticated", RENTER);
  await t.fails("select public.begin_extension_checkout($1, 'cs_unapproved', now() + interval '30 minutes')",
    /extension_approval_required/, [extension]);
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.respond_booking_extension($1, $2, true) as r", [id, extension]))
    .toMatchObject({ status: "pending" });
  await t.as("superuser");
  expect(await t.one<{ status: string; approved: boolean; paid: boolean }>(
    "select jsonb_build_object('status', status, 'approved', approved_at is not null, 'paid', paid_at is not null) as r from public.booking_extensions where id = $1",
    [extension],
  )).toMatchObject({ status: "pending", approved: true, paid: false });
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(5));
});

it.each(["expired", "mismatch"] as const)("queues an idempotent refund and notifies the renter for %s payment", async (reason) => {
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  if (reason === "expired") {
    await t.as("superuser");
    await t.db.query("update public.booking_extensions set expires_at = now() - interval '1 minute' where id = $1", [extension]);
  }
  const result = await applyExtension(extension, "ch_refund", reason === "mismatch" ? 700 : 650);
  expect(result.outcome).toBe("refund_required");
  expect((await applyExtension(extension, "ch_refund", reason === "mismatch" ? 700 : 650)).refundId).toBe(result.refundId);
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.payment_refunds where id = $1", [result.refundId])).toBe(1);
  expect(await t.one<{ owner_cents: number; extension_rental_cents: number; extension_id: string }>(
    "select to_jsonb(r) as r from public.payment_refunds r where id = $1", [result.refundId],
  )).toMatchObject({ owner_cents: 500, extension_rental_cents: 500, extension_id: extension });
  expect(await t.one<number>(
    "select count(*)::int as r from public.notifications where user_id = $1 and payload->>'event' = 'extension_refunded' and payload->>'extensionId' = $2",
    [RENTER, extension],
  )).toBe(1);
  if (reason === "mismatch") {
    expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'extension_amount_mismatch' and booking_id = $1", [id])).toBe(1);
  }
});

it("pauses extension payouts for a dispute against the extension charge", async () => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, "ch_disputed_extension")).outcome).toBe("confirmed");
  await finishBooking(id);
  await t.as("service_role");
  await t.db.query("select public.apply_dispute_event('charge.dispute.created', $1::jsonb)", [{
    id: "dp_extension", payment_intent: `pi_${extension}`, charge: "ch_disputed_extension", status: "needs_response",
  }]);
  await t.as("superuser");
  expect(await t.one<{ status: string; paused_reason: string }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'extension'", [id],
  )).toMatchObject({ status: "paused", paused_reason: "dispute" });
  expect(await t.one<string>(
    "select status as r from public.owner_transfers where booking_id = $1 and kind = 'rental_share'", [id],
  )).toBe("scheduled");
  const originalPi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.apply_dispute_event('charge.dispute.closed', $1::jsonb)", [{
    id: "dp_extension", payment_intent: `pi_${extension}`, charge: "ch_disputed_extension", status: "won",
  }]);
  await t.db.query("select public.apply_dispute_event('charge.dispute.created', $1::jsonb)", [{
    id: "dp_original", payment_intent: originalPi, status: "needs_response",
  }]);
  await t.as("superuser");
  expect(await t.one<number>(
    "select count(*)::int as r from public.owner_transfers where booking_id = $1 and status = 'paused' and paused_reason = 'dispute'", [id],
  )).toBe(2);
});

it.each(["refunded", "cancelled"] as const)("cancels the extension transfer if the booking is %s", async (reason) => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, "ch_booking_refund")).outcome).toBe("confirmed");
  await finishBooking(id);
  if (reason === "refunded") {
    await t.db.query("update public.booking_payments set status = 'refunded' where booking_id = $1", [id]);
  } else {
    await t.db.exec("set session_replication_role = replica");
    await t.db.query("update public.bookings set status = 'cancelled' where id = $1", [id]);
    await t.db.exec("set session_replication_role = origin");
  }
  await claim(t);
  expect(await t.one<string>(
    "select status as r from public.owner_transfers where booking_id = $1 and kind = 'extension'", [id],
  )).toBe("cancelled");
});

it("limits extension refund owner amounts and only cancels that extension's payout", async () => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  await t.as("superuser");
  const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, 'ch_original_refund_test', 0)", [pi]);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, "ch_extension_refund_test")).outcome).toBe("confirmed");
  await finishBooking(id);
  await t.fails(
    `insert into public.payment_refunds (booking_id, payment_intent_id, amount_cents, reason, owner_cents, extension_id)
     values ($1, $2, 650, 'test', 501, $3)`, /payment_refunds_extension_owner_check/,
    [id, `pi_${extension}`, extension],
  );
  await t.db.query(
    `insert into public.payment_refunds (booking_id, payment_intent_id, amount_cents, reason, owner_cents, extension_id)
     values ($1, $2, 650, 'test', 500, $3)`, [id, `pi_${extension}`, extension],
  );
  const due = await claim(t);
  expect(due.map((row) => row.sourceChargeId)).toEqual(["ch_original_refund_test"]);
  expect(await t.one<string>(
    "select status as r from public.owner_transfers where booking_id = $1 and kind = 'extension'", [id],
  )).toBe("cancelled");
  expect(await t.one<number>("select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id])).toBe(1000);
});

it("reduces a partially refunded extension payout and restores deductions from a failed transfer", async () => {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, "ch_partial")).outcome).toBe("confirmed");
  await finishBooking(id);
  const deductionId = await deduction(t, 400);
  const [first] = await claim(t);
  expect(first).toMatchObject({ amountCents: 100, sourceChargeId: "ch_partial" });
  await t.as("service_role");
  await t.db.query("select public.record_transfer_result($1, null, false, 'retry', true)", [first!.id]);
  await t.as("superuser");
  await t.db.query(
    `insert into public.payment_refunds (booking_id, payment_intent_id, amount_cents, reason, owner_cents, extension_id)
     values ($1, $2, 400, 'partial', 400, $3)`, [id, `pi_${extension}`, extension],
  );
  await t.db.query("update public.owner_transfers set next_attempt_at = now() - interval '1 minute' where id = $1", [first!.id]);
  expect(await claim(t)).toEqual([]);
  expect(await t.one<{ gross_cents: number; deducted_cents: number; amount_cents: number }>(
    "select to_jsonb(o) as r from public.owner_transfers o where id = $1", [first!.id],
  )).toMatchObject({ gross_cents: 100, deducted_cents: 100, amount_cents: 0 });
  expect(await t.one<number>("select remaining_cents as r from public.owner_deductions where id = $1", [deductionId])).toBe(300);
});

it("does not reserve or confirm a paid extension before payment is available", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ totalCents: number; chargeClass: string }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote.chargeClass).toBe("charge");
  await t.fails("select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4)",
    /extension_payment_unavailable/, [id, isoDate(6), slot(6, 9), quote.totalCents]);
  await t.fails("select public.request_booking_extension($1, $2::date, $3::timestamptz)",
    /permission denied/, [id, isoDate(6), slot(6, 9)]);
  expect(await t.one<number>("select count(*)::integer as r from public.booking_extensions")).toBe(0);
});

it("uses the configured minimum service fee for a positive extension", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  expect(await t.one<{ rentalCents: number; serviceFeeCents: number; chargeClass: string }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  )).toMatchObject({ rentalCents: 1, serviceFeeCents: 150, chargeClass: "charge" });
});

it("holds request-mode extensions for the configured approval period and lets only the owner decide", async () => {
  await t.db.query("update public.listings set booking_mode = 'request' where id = $1", [LISTING]);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  await t.db.query("update public.platform_config set extension_hold_minutes = 2, booking_request_hours = 4, service_fee_min_cents = 0");
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ totalCents: number; approvalRequired: boolean }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote.approvalRequired).toBe(true);
  const extension = await t.one<{ id: string; status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  expect(extension.status).toBe("pending");
  await t.fails("select public.respond_booking_extension($1, $2, true)", /extension_not_found/, [id, extension.id]);
  await t.as("service_role");
  await t.fails("select public.confirm_booking_extension($1)", /extension_approval_required/, [extension.id]);
  await t.as("superuser");
  expect(await t.one<boolean>(
    "select expires_at between now() + interval '3 hours 59 minutes' and now() + interval '4 hours' as r from public.booking_extensions where id = $1",
    [extension.id],
  )).toBe(true);
  expect(await t.one<number>(
    "select count(*)::integer as r from public.notifications where user_id = $1 and payload->>'event' = 'extension_requested'",
    [OWNER],
  )).toBe(1);
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.respond_booking_extension($1, $2, false) as r", [id, extension.id]))
    .toMatchObject({ status: "released" });
  await t.as("superuser");
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(5));
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 9)])).toBe(0);
  await t.as("authenticated", RENTER);
  const next = await t.one<{ id: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.respond_booking_extension($1, $2, true) as r", [id, next.id]))
    .toMatchObject({ status: "confirmed" });
  await t.as("superuser");
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(6));
});

it("keeps the first auction close price for later offers", async () => {
  const auction = await t.one<string>(
    `insert into public.auctions (listing_id, owner_id, start_date, end_date, quantity, starting_price_cents,
      starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, $3::date, $4::date, 1, 500, now() - interval '1 day',
      now(), now(), now() + interval '1 day') returning id as r`,
    [LISTING, OWNER, isoDate(3), isoDate(5)],
  );
  const create = () => t.one<{ daily_rate_cents: number }>(
    `insert into public.bookings (renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff,
      rental_cents, discount_cents, service_fee_cents, delivery_cents, installation_cents, protection_cents,
      tax_cents, total_cents, hold_cents, quote)
     values ($1, $2, $3, $4::date, $5::date, 1, 'pickup', 800, 0, 0, 0, 0, 0, 0, 800, 0,
       jsonb_build_object('auction', jsonb_build_object('id', $6::uuid))) returning pricing_terms as r`,
    [RENTER, LISTING, OWNER, isoDate(3), isoDate(5), auction],
  );
  expect((await create()).daily_rate_cents).toBe(500);
  await t.db.query("update public.auctions set closed_at = now() where id = $1", [auction]);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  expect((await create()).daily_rate_cents).toBe(500);
});

it("sends a late update and notification only for booking parties", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_running_late($1, 17, null)", /invalid_request/, [id]);
  const message = await t.one<{ body: string }>("select public.send_running_late($1, -1, 'Near the park') as r", [id]);
  expect(message.body).toBe("Running 60+ minutes late. Near the park");
  await t.as("authenticated", OWNER);
  expect(await t.one<number>("select count(*)::integer as r from public.notifications where booking_id = $1 and payload->>'event' = 'running_late'", [id])).toBe(1);
  await t.db.query("select public.block_user($1)", [RENTER]);
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_running_late($1, 15, null)", /blocked_pair/, [id]);
  await t.as("authenticated", OTHER);
  await t.fails("select public.send_running_late($1, 15, null)", /booking_not_found/, [id]);
});

// --- Payout fixes (audit, Dec 12, 2026) -----------------------------------------------------------

async function paidBookingWithExtension(chargeOriginal: string, chargeExtension: string) {
  await payoutsOn(t);
  const id = await book(t);
  await confirm(t, id);
  await t.as("superuser");
  const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, $2, 0)", [pi, chargeOriginal]);
  const extension = await paidReservation(id, 6);
  expect((await applyExtension(extension, chargeExtension)).outcome).toBe("confirmed");
  await finishBooking(id);
  return { id, pi, extension };
}

let refundSeq = 0;
async function refund(bookingId: string, paymentIntent: string, cents: number, ownerCents: number, extension: string | null = null) {
  await t.as("superuser");
  return t.one<string>(
    `insert into public.payment_refunds (booking_id, payment_intent_id, amount_cents, reason, owner_cents, extension_id)
     values ($1, $2, $3, $6, $4, $5) returning id as r`,
    [bookingId, paymentIntent, cents, ownerCents, extension, `audit test ${++refundSeq}`],
  );
}

async function transferResult(id: string, ok: boolean) {
  await t.as("service_role");
  await t.db.query("select public.record_transfer_result($1, $2, $3, 'test', true)", [id, ok ? `tr_${id.slice(0, 8)}` : null, ok]);
  await t.as("superuser");
}

async function reversals(transferId: string) {
  await t.as("superuser");
  return t.one<Array<{ status: string; amount_cents: number }>>(
    "select coalesce(jsonb_agg(jsonb_build_object('status', status, 'amount_cents', amount_cents)), '[]') as r from public.transfer_reversals where owner_transfer_id = $1",
    [transferId],
  );
}

it("reduces the rental share by non-extension refunds on any payment but never by extension refunds", async () => {
  const { id, extension } = await paidBookingWithExtension("ch_fix_orig_1", "ch_fix_ext_1");
  const net = () => t.one<number>("select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id]);
  expect(await net()).toBe(1000);
  await refund(id, "pi_other_fee_charge", 300, 300);
  expect(await net()).toBe(700);
  await refund(id, `pi_${extension}`, 200, 200, extension);
  expect(await net()).toBe(700);
});

it("claws back an extension refund from that extension's sent transfer only", async () => {
  const { id, extension } = await paidBookingWithExtension("ch_fix_orig_2", "ch_fix_ext_2");
  const due = await claim(t);
  const ext = due.find((row) => row.sourceChargeId === "ch_fix_ext_2")!;
  const share = due.find((row) => row.sourceChargeId === "ch_fix_orig_2")!;
  await transferResult(ext.id, true);
  await transferResult(share.id, true);
  await refund(id, `pi_${extension}`, 650, 200, extension);
  expect(await reversals(ext.id)).toEqual([{ status: "pending", amount_cents: 200 }]);
  expect(await reversals(share.id)).toEqual([]);
  await refund(id, `pi_${extension}`, 1, 0, extension); // owner share 0: nothing to claw back
  expect(await reversals(ext.id)).toHaveLength(1);
});

it("cancels a queued extension clawback when the transfer fails and retries the reduced amount", async () => {
  const { id, extension } = await paidBookingWithExtension("ch_fix_orig_3", "ch_fix_ext_3");
  const ext = (await claim(t)).find((row) => row.sourceChargeId === "ch_fix_ext_3")!;
  expect(ext.amountCents).toBe(500);
  await refund(id, `pi_${extension}`, 650, 200, extension);
  expect(await reversals(ext.id)).toEqual([{ status: "pending", amount_cents: 200 }]);
  await transferResult(ext.id, false);
  expect(await reversals(ext.id)).toEqual([{ status: "cancelled", amount_cents: 200 }]);
  await t.db.query("update public.owner_transfers set next_attempt_at = now() - interval '1 minute' where id = $1", [ext.id]);
  const retry = (await claim(t)).find((row) => row.id === ext.id)!;
  expect(retry.amountCents).toBe(300);
  await t.as("service_role");
  expect(await t.one<unknown[]>("select public.claim_due_reversals() as r")).toEqual([]);
});

it("cancels a queued rental-share clawback when the transfer fails, so the refund is recovered once", async () => {
  const { id, pi } = await paidBookingWithExtension("ch_fix_orig_4", "ch_fix_ext_4");
  const share = (await claim(t)).find((row) => row.sourceChargeId === "ch_fix_orig_4")!;
  expect(share.amountCents).toBe(1000);
  const refundId = await refund(id, pi, 300, 300);
  await t.as("superuser");
  await t.db.query("select public.queue_transfer_reversal(b, 300, $2) from public.bookings b where b.id = $1", [id, `refund:${refundId}`]);
  expect(await reversals(share.id)).toEqual([{ status: "pending", amount_cents: 300 }]);
  await transferResult(share.id, false);
  expect(await reversals(share.id)).toEqual([{ status: "cancelled", amount_cents: 300 }]);
  await t.db.query("update public.owner_transfers set next_attempt_at = now() - interval '1 minute' where id = $1", [share.id]);
  expect((await claim(t)).find((row) => row.id === share.id)!.amountCents).toBe(700);
  await transferResult(share.id, true);
  // A later refund still has its full room on the retried transfer (cancelled clawbacks don't count).
  const second = await refund(id, pi, 100, 100);
  await t.db.query("select public.queue_transfer_reversal(b, 100, $2) from public.bookings b where b.id = $1", [id, `refund:${second}`]);
  expect((await reversals(share.id)).filter((r) => r.status === "pending")).toEqual([{ status: "pending", amount_cents: 100 }]);
});
