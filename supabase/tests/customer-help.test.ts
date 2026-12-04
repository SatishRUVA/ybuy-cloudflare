// @vitest-environment node
import { OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { complete, returnedBooking } from "./helpers/charges-db";

/** Phase 13h/13i: customer dispute cases, payout hold and the staff decision path. */
const STAFF = "00000000-0000-4000-8000-000000000041";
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
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
    ('${STAFF}', 'help@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status, refund_limit_cents)
    values ('${STAFF}', 'admin', 'active', 20000)`);
  bookingId = await returnedBooking(t);
  await complete(t, bookingId);
});

afterEach(async () => {
  await t.db.close();
});

async function asUser(id: string, staff = false) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: staff ? "aal2" : "aal1",
      amr: staff
        ? [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }]
        : [{ method: "password", timestamp: nowSec() }],
    }),
  ]);
}

it("opens a DP case, replies, pauses the payout and resolves with an audit row", async () => {
  await asUser(RENTER);
  const opened = await t.one<Record<string, unknown>>(
    `select public.open_dispute($1, $2, $3, $4) as r`,
    [bookingId, "Item not as described", "The item did not match the listing.", 5000],
  );
  expect(opened.publicCode).toMatch(/^DP-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
  expect(opened.stage).toBe("open");

  await t.as("superuser");
  const held = await t.one<{ status: string; reason: string }>(
    `select jsonb_build_object('status', status, 'reason', paused_reason) as r
       from public.owner_transfers where booking_id = $1 and kind = 'rental_share'`,
    [bookingId],
  );
  expect(held.status).toBe("paused");
  expect(held.reason).toBe("dispute");

  await asUser(RENTER);
  const replied = await t.one<Record<string, unknown>>(
    `select public.reply_dispute($1, $2) as r`,
    [opened.id, "I can provide photos of the item."],
  );
  expect(replied.stage).toBe("waiting_for_other");

  await asUser(STAFF, true);
  const list = await t.one<Record<string, unknown>>(`select public.staff_disputes('all') as r`);
  expect((list.items as { publicCode: string }[]).some((d) => d.publicCode === opened.publicCode)).toBe(true);
  const decision = await t.one<Record<string, unknown>>(
    `select public.staff_dispute_act($1, 'decide', $2, null, 'refund_renter', 3000) as r`,
    [opened.id, "Item differed from the listing; partial refund."],
  );
  expect(decision).toMatchObject({ ok: true });

  await t.as("superuser");
  const resolved = await t.one<string>(
    `select stage as r from public.disputes where id = $1`, [opened.id],
  );
  expect(resolved).toBe("resolved");
  const released = await t.one<string>(
    `select status as r from public.owner_transfers where booking_id = $1 and kind = 'rental_share'`,
    [bookingId],
  );
  expect(released).toBe("scheduled");
  const audit = await t.one<number>(
    `select count(*)::int as r from public.admin_audit_log
      where entity_id = $1 and result = 'ok'`, [String(opened.id)],
  );
  expect(audit).toBeGreaterThan(0);
});

it("sends decisions over the staff limit to Approvals instead of resolving", async () => {
  await asUser(RENTER);
  const opened = await t.one<Record<string, unknown>>(
    `select public.open_dispute($1, $2, $3, $4) as r`,
    [bookingId, "Charge disagreement", "I disagree with the charge.", 30000],
  );
  await asUser(STAFF, true);
  const decision = await t.one<Record<string, unknown>>(
    `select public.staff_dispute_act($1, 'decide', $2, null, 'refund_renter', 30000) as r`,
    [opened.id, "Over my limit."],
  );
  expect(decision.needsApproval).toBe(true);
  await t.as("superuser");
  const stage = await t.one<string>(
    `select stage as r from public.disputes where id = $1`, [opened.id],
  );
  expect(stage).toBe("under_review");
  const requests = await t.one<number>(
    `select count(*)::int as r from public.approval_requests
      where entity_id = $1 and kind = 'dispute_payout' and status = 'pending'`, [String(opened.id)],
  );
  expect(requests).toBe(1);
});

it("refuses a case opened by someone outside the booking", async () => {
  await asUser(OTHER);
  await t.fails(
    `select public.open_dispute($1, $2, $3, null)`,
    /booking_not_found/,
    [bookingId, "Not mine", "I am not part of this booking."],
  );
});
