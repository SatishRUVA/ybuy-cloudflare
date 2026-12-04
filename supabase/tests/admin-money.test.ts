// @vitest-environment node
import {
  OWNER,
  RENTER,
  buildSnapshot,
  book,
  confirm,
  openDb,
  type Db,
} from "./helpers/handoff-db";

/** Phase 13g: money views, refund queueing, payout retries and approvals. */
const ADMIN = "00000000-0000-4000-8000-000000000042";
const SUPER = "00000000-0000-4000-8000-000000000043";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
    ('${ADMIN}', 'admin13g@ybuy.test', now()), ('${SUPER}', 'super13g@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active')`);
});

afterEach(async () => {
  await t.db.close();
});

type StaffOptions = { aal?: string; ageMinutes?: number };
async function asStaff(id: string, opts: StaffOptions = {}) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: opts.aal ?? "aal2",
      amr: [
        { method: "password", timestamp: nowSec() },
        { method: "totp", timestamp: nowSec() - (opts.ageMinutes ?? 0) * 60 },
      ],
    }),
  ]);
}

const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);
const auditCount = async (action: string) => {
  await t.as("superuser");
  return t.one<number>("select count(*)::int as r from public.admin_audit_log where action = $1", [action]);
};
const ledgerCount = async () => {
  await t.as("superuser");
  return t.one<number>("select count(*)::int as r from public.money_ledger");
};

async function failedTransfer(attempts = 0, payoutsEnabled = true, start = 20) {
  const bookingId = await book(t, { start, end: start + 2 });
  await confirm(t, bookingId);
  await t.as("superuser");
  await t.db.query(
    `insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled)
     values ($1, 'acct_13g', true, $2) on conflict (owner_id) do update
       set payouts_enabled = excluded.payouts_enabled, details_submitted = true`,
    [OWNER, payoutsEnabled],
  );
  await t.db.query(
    `insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents,
       status, eligible_at, attempts, last_error)
     values ($1, $2, 'rental_share', 100, 100, 'failed', now(), $3, 'Stripe unavailable')`,
    [bookingId, OWNER, attempts],
  );
  return t.one<string>("select id as r from public.owner_transfers where booking_id = $1", [bookingId]);
}

it("refuses non-staff and AAL1 money reads and logs both", async () => {
  await t.as("authenticated", RENTER);
  expect(await rpc("public.staff_transactions(null, null, 20, 0)")).toMatchObject({
    ok: false,
    code: "forbidden",
  });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(await rpc("public.staff_transactions(null, null, 20, 0)")).toMatchObject({
    ok: false,
    code: "mfa_required",
  });
  expect(await auditCount("transactions_viewed")).toBe(2);
});

it("returns masked money views in camelCase", async () => {
  const bookingId = await book(t, { start: 4, end: 6 });
  await confirm(t, bookingId);
  await asStaff(ADMIN);
  const tx = await rpc<{ ok: boolean; total: number; items: Array<{ kind: string; amountCents: number; stripeObjectMasked: string }> }>(
    "public.staff_transactions(null, 'charge', 20, 0)",
  );
  expect(tx.ok).toBe(true);
  expect(tx.total).toBeGreaterThan(0);
  expect(tx.items[0]!.kind).toBe("charge");
  expect(tx.items[0]!.amountCents).toBeGreaterThan(0);
  expect(tx.items[0]!.stripeObjectMasked).toContain("…");

  const payouts = await rpc<{ ok: boolean; items: unknown[] }>("public.staff_payouts(null, null, 20, 0)");
  const refunds = await rpc<{ ok: boolean; items: unknown[] }>("public.staff_refunds(null, null, 20, 0)");
  const notes = await rpc<{ ok: boolean; items: unknown[] }>("public.staff_money_notifications(20)");
  expect(payouts.ok && refunds.ok && notes.ok).toBe(true);
  expect(await auditCount("transactions_viewed")).toBe(1);
  expect(await auditCount("payouts_viewed")).toBe(1);
  expect(await auditCount("refunds_viewed")).toBe(1);
  expect(await auditCount("money_notifications_viewed")).toBe(1);
});

it("queues a failed payout retry and refuses over-limit or payouts-disabled retries", async () => {
  const transfer = await failedTransfer();
  await asStaff(ADMIN);
  const queued = await rpc<{ ok: boolean; status: string; transferId: string; nextAttemptAt: string }>(
    "public.staff_payout_retry($1, 'Stripe agreed to retry', '654321')",
    [transfer],
  );
  expect(queued).toMatchObject({ ok: true, status: "failed", transferId: transfer });
  expect(queued.nextAttemptAt).toBeTruthy();

  const exhausted = await failedTransfer(5, true, 22);
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_payout_retry($1, 'Still failing', '654321')", [exhausted]),
  ).toMatchObject({ ok: false, code: "retry_limit" });

  const disabled = await failedTransfer(0, false, 24);
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_payout_retry($1, 'Setup incomplete', '654321')", [disabled]),
  ).toMatchObject({ ok: false, code: "payouts_disabled" });
  expect(await auditCount("payout_retried")).toBe(3);
});

it("queues a refund with Stripe keys without moving money", async () => {
  const bookingId = await book(t, { start: 8, end: 10 });
  await confirm(t, bookingId, "pi_money_refund");
  const before = await ledgerCount();
  await asStaff(SUPER);
  const result = await rpc<{
    ok: boolean;
    refundId: string;
    amountCents: number;
    status: string;
    stripeKey: string;
    idempotencyKey: string;
  }>("public.staff_queue_refund($1, 500, 'Customer asked for a refund', '654321')", [bookingId]);
  expect(result).toMatchObject({ ok: true, amountCents: 500, status: "pending" });
  expect(result.stripeKey).toMatch(/^refund:/);
  expect(result.idempotencyKey).toBeTruthy();
  expect(await ledgerCount()).toBe(before);
  await t.as("superuser");
  expect(await t.one<string>("select status as r from public.payment_refunds where id = $1", [result.refundId])).toBe(
    "pending",
  );
  expect(await auditCount("refund_queued")).toBe(1);
});

it("routes an over-limit refund through approval and queues it after a super admin decides", async () => {
  const bookingId = await book(t, { start: 12, end: 14 });
  await confirm(t, bookingId, "pi_money_approval");
  await t.as("superuser");
  await t.db.query(
    "update public.staff_members set refund_limit_cents = 100 where user_id = $1",
    [ADMIN],
  );
  await asStaff(ADMIN);
  const needed = await rpc<{ ok: boolean; code: string; requestId: string }>(
    "public.staff_queue_refund($1, 500, 'Over the admin limit', '654321')",
    [bookingId],
  );
  expect(needed).toMatchObject({ ok: false, code: "needs_approval" });
  expect(needed.requestId).toBeTruthy();

  await asStaff(SUPER);
  const decided = await rpc<{ ok: boolean; status: string; refundId: string; amountCents: number }>(
    "public.staff_decide_money_approval($1, true, 'Approved after review', '654321')",
    [needed.requestId],
  );
  expect(decided).toMatchObject({ ok: true, status: "approved", amountCents: 500 });
  expect(decided.refundId).toBeTruthy();
  expect(await auditCount("money_approval_decided")).toBe(1);
});

it("queues a payout setup reminder and shows it in the notification view", async () => {
  await asStaff(ADMIN);
  const queued = await rpc<{ ok: boolean; kind: string }>(
    "public.staff_payout_reminder($1, 'Connect setup incomplete')",
    [OWNER],
  );
  expect(queued).toMatchObject({ ok: true, kind: "payout_setup" });
  await asStaff(ADMIN);
  const notes = await rpc<{ ok: boolean; items: Array<{ kind: string; reason: string; toMasked: string }> }>(
    "public.staff_money_notifications(20)",
  );
  expect(notes.items.some((n) => n.kind === "payout_setup" && n.reason === "Connect setup incomplete")).toBe(true);
  expect(notes.items[0]!.toMasked).toContain("*");
  expect(await auditCount("payout_reminder_queued")).toBe(1);
});

it("refuses an invalid refund request and logs the refusal", async () => {
  const bookingId = await book(t, { start: 16, end: 18 });
  await confirm(t, bookingId);
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_queue_refund($1, 0, 'Amount missing', '654321')", [bookingId]),
  ).toMatchObject({ ok: false, code: "invalid_request" });
  expect(await auditCount("refund_queued")).toBe(1);
});
