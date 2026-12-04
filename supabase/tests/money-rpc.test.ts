// @vitest-environment node
import { OWNER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { complete, returnedBooking } from "./helpers/charges-db";

/** Phase 13g: money RPCs against real migrations, before the later conflicting admin_money file. */
const STAFF = "00000000-0000-4000-8000-000000000041";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;
let bookingId: string;
let transferId: string;

beforeAll(async () => {
  snapshot = await buildSnapshot({ before: "20270101120000_admin_money.sql" });
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
    ('${STAFF}', 'money@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status, refund_limit_cents,
      refund_daily_limit_cents) values ('${STAFF}', 'admin', 'active', 1000, 20000)`);
  await t.db.query(`insert into public.owner_payout_accounts
      (owner_id, stripe_account_id, details_submitted, payouts_enabled, charges_enabled)
      values ('${OWNER}', 'acct_test_owner', true, true, true)`);
  bookingId = await returnedBooking(t);
  await complete(t, bookingId);
  await t.db.query("update public.booking_payments set card_last4 = '4242' where booking_id = $1", [bookingId]);
  await t.db.query(`update public.owner_transfers
      set status = 'failed', attempts = 1, next_attempt_at = null, last_error = 'Provider timeout'
      where booking_id = $1 and kind = 'rental_share'`, [bookingId]);
  await t.db.query(`insert into public.notification_emails
      (booking_id, kind, recipient_role, recipient_id, status, attempts, last_error)
      values ($1, 'payouts_disabled', 'owner', $2, 'failed', 3, 'SMTP timeout')`, [bookingId, OWNER]);
  transferId = await t.one<string>(
    `select id as r from public.owner_transfers where booking_id = $1 and kind = 'rental_share'`,
    [bookingId],
  );
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff() {
  await t.as("authenticated", STAFF);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: STAFF,
      aal: "aal2",
      amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }],
    }),
  ]);
}

it("allows a refund under the limit and sends an over-limit refund to Approvals", async () => {
  await asStaff();
  const under = await t.one<Record<string, unknown>>(
    "select public.staff_refund_request($1, $2, $3) as r",
    [bookingId, 50, "Small customer refund."],
  );
  expect(under).toMatchObject({ ok: true, allowed: true });

  const over = await t.one<Record<string, unknown>>(
    "select public.staff_refund_request($1, $2, $3) as r",
    [bookingId, 1200, "Larger customer refund."],
  );
  expect(over).toMatchObject({ ok: true, allowed: false, needsApproval: true });
  expect(String(over.requestId)).toMatch(/^[0-9a-f-]{36}$/);

  await t.as("superuser");
  const approvals = await t.one<number>(
    `select count(*)::int as r from public.approval_requests
      where kind = 'refund' and entity_id = $1 and status = 'pending'`,
    [bookingId],
  );
  expect(approvals).toBe(1);
});

it("returns masked provider ids and masked notification recipients in list RPCs", async () => {
  await asStaff();
  const transactions = await t.one<Record<string, unknown>>(
    "select public.staff_transactions($1, $2) as r",
    ["", 100],
  );
  const charge = (transactions.items as Array<Record<string, unknown>>).find(
    (item) => item.kind === "charge",
  );
  expect(charge).toBeDefined();
  const masked = String(charge!.stripeIdMasked);
  expect(masked).toContain("…");
  expect(masked).not.toBe(`pi_pay_${bookingId.slice(0, 8)}`);

  await t.one<Record<string, unknown>>(
    "select public.staff_refund_request($1, $2, $3) as r",
    [bookingId, 50, "Refund for list check."],
  );
  const refunds = await t.one<Record<string, unknown>>(
    "select public.staff_refunds_portal($1) as r",
    ["all"],
  );
  expect((refunds.items as Array<Record<string, unknown>>)[0]?.cardLast4).toBe("4242");

  const notices = await t.one<Record<string, unknown>>(
    "select public.staff_notifications($1) as r",
    ["failed"],
  );
  const notice = (notices.items as Array<Record<string, unknown>>)[0];
  expect(notice?.recipient).toBe("o***@example.com");
  expect(JSON.stringify(notices)).not.toContain("owner@example.com");
});

it("schedules a payout retry without marking the transfer paid", async () => {
  await asStaff();
  const list = await t.one<Record<string, unknown>>(
    "select public.staff_payouts_portal($1) as r",
    ["failed"],
  );
  expect((list.items as Array<{ id: string }>).some((p) => p.id === transferId)).toBe(true);

  const retried = await t.one<Record<string, unknown>>(
    "select public.staff_payout_retry($1, $2, $3) as r",
    [transferId, "Bank details need updating", "123456"],
  );
  expect(retried).toMatchObject({ ok: true, status: "scheduled" });

  await t.as("superuser");
  const payout = await t.one<Record<string, unknown>>(
    `select jsonb_build_object('status', status, 'nextAttemptAt', next_attempt_at,
       'stripeTransferId', stripe_transfer_id) as r
       from public.owner_transfers where id = $1`,
    [transferId],
  );
  expect(payout.status).toBe("failed");
  expect(payout.nextAttemptAt).not.toBeNull();
  expect(payout.stripeTransferId).toBeNull();
});

it("refuses to mark a refund result without a real provider id", async () => {
  await asStaff();
  const requested = await t.one<Record<string, unknown>>(
    "select public.staff_refund_request($1, $2, $3) as r",
    [bookingId, 50, "Refund awaiting provider result."],
  );
  expect(requested).toMatchObject({ ok: true, allowed: true });

  await t.as("superuser");
  const refundId = await t.one<string>(
    `select id as r from public.payment_refunds
      where booking_id = $1 and status = 'pending' order by created_at desc limit 1`,
    [bookingId],
  );

  await asStaff();
  const marked = await t.one<Record<string, unknown>>(
    "select public.staff_refund_mark($1, $2, $3, $4) as r",
    [refundId, "created", null, "Provider call completed."],
  );
  expect(marked).toMatchObject({ ok: false, code: "invalid_refund_result" });

  await t.as("superuser");
  const refund = await t.one<Record<string, unknown>>(
    `select jsonb_build_object('status', status, 'providerId', stripe_refund_id) as r
       from public.payment_refunds where id = $1`,
    [refundId],
  );
  expect(refund.status).toBe("pending");
  expect(refund.providerId).toBeNull();
});
