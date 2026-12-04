// @vitest-environment node
import {
  OWNER,
  OTHER,
  book,
  buildSnapshot,
  confirm,
  openDb,
  type Db,
} from "./helpers/handoff-db";

/** Phase 13c: generated public codes, terms snapshot and reference-number staff search. */
const ADMIN = "00000000-0000-4000-8000-000000000031";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;
let bookingId: string;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, phone, email_confirmed_at) values
    ('${ADMIN}', 'codes@ybuy.test', null, now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values ('${ADMIN}', 'admin', 'active')`);
  bookingId = await book(t);
  await confirm(t, bookingId, "pi_codes_1");
  await t.db.query(`update public.booking_payments
     set charge_id = 'ch_codes_1', card_last4 = '4242' where booking_id = $1`, [bookingId]);
  await t.db.query(`insert into public.support_requests (user_id, kind, topic, message)
    values ('${OWNER}', 'problem', 'Where is my payout?', 'Help')`);
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff(id: string) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: "aal2",
      amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }],
    }),
  ]);
}

it("generates unique prefixed codes and snapshots the terms version", async () => {
  const row = await t.one<{ public_code: string; terms_version: string }>(
    `select jsonb_build_object('public_code', public_code, 'terms_version', terms_version) as r
       from public.bookings where id = $1`,
    [bookingId],
  );
  expect(row.public_code).toMatch(/^BK-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
  expect(row.terms_version).toBeTruthy();
  const payment = await t.one<string>(
    `select public_code as r from public.booking_payments where booking_id = $1`,
    [bookingId],
  );
  expect(payment).toMatch(/^RC-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
  const ticket = await t.one<string>(
    `select public_code as r from public.support_requests where topic = 'Where is my payout?'`,
  );
  expect(ticket).toMatch(/^SP-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
});

it("finds bookings and tickets by code without exposing UUIDs as the reference", async () => {
  const codes = await t.one<{ booking_code: string; ticket_code: string }>(
    `select jsonb_build_object(
       'booking_code', (select public_code from public.bookings where id = $1),
       'ticket_code', (select public_code from public.support_requests limit 1)) as r`,
    [bookingId],
  );
  await asStaff(ADMIN);
  const booking = await t.one<Record<string, unknown>>(
    `select public.staff_search($1) as r`, [codes.booking_code.toLowerCase()],
  );
  const results = booking.results as { kind: string; reference: string | null }[];
  expect(results.some((r) => r.kind === "booking" && r.reference === codes.booking_code)).toBe(true);

  const ticket = await t.one<Record<string, unknown>>(
    `select public.staff_search($1) as r`, [codes.ticket_code],
  );
  expect((ticket.results as { kind: string }[]).some((r) => r.kind === "ticket")).toBe(true);
});

it("finds a receipt by card last four but keeps the Stripe id masked", async () => {
  await asStaff(ADMIN);
  const found = await t.one<Record<string, unknown>>(`select public.staff_search('4242') as r`);
  const payment = (found.results as { kind: string; subtitle: string | null }[]).find(
    (r) => r.kind === "payment",
  );
  expect(payment?.subtitle).toContain("4242");
  expect(JSON.stringify(found)).not.toContain("pi_codes_1");
});

it("refuses non-staff code searches", async () => {
  await asStaff(OTHER);
  const refused = await t.one<Record<string, unknown>>(`select public.staff_search('BK-') as r`);
  expect(refused).toMatchObject({ ok: false, code: "forbidden" });
});
