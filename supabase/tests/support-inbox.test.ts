// @vitest-environment node
import {
  LISTING,
  OWNER,
  OTHER,
  RENTER,
  book,
  buildSnapshot,
  confirm,
  openDb,
  type Db,
} from "./helpers/handoff-db";

/** Phase 13i: support inbox, tickets, saved replies and review moderation. */
const ADMIN = "00000000-0000-4000-8000-000000000044";
const SUPER = "00000000-0000-4000-8000-000000000045";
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
    ('${ADMIN}', 'admin13i@ybuy.test', now()), ('${SUPER}', 'super13i@ybuy.test', now())`);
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

async function seedTicket(priority = "normal", overdue = false) {
  await t.as("superuser");
  const id = await t.one<string>(
    `insert into public.support_requests (user_id, kind, topic, message, priority)
     values ($1, 'problem', 'Pickup problem', 'The pickup window is wrong', $2) returning id as r`,
    [RENTER, priority],
  );
  if (overdue) {
    await t.db.query(
      "update public.support_requests set respond_by = now() - interval '1 hour' where id = $1",
      [id],
    );
  }
  return id;
}

async function seedReportedReview() {
  const bookingId = await book(t, { start: 6, end: 8 });
  await confirm(t, bookingId);
  await t.as("superuser");
  const reviewId = await t.one<string>(
    `insert into public.reviews (booking_id, listing_id, author_id, subject_id, subject_role, rating, body, revealed_at)
     values ($1, $2, $3, $4, 'owner', 5, 'Great owner', now()) returning id as r`,
    [bookingId, LISTING, RENTER, OWNER],
  );
  await t.db.query(
    "insert into public.review_reports (review_id, reporter_id, reason) values ($1, $2, 'Please check this'), ($1, $3, 'Looks suspicious')",
    [reviewId, OTHER, SUPER],
  );
  await t.db.query("select public.refresh_rating_stats('owner', $1)", [OWNER]);
  return reviewId;
}

it("refuses non-staff and AAL1 inbox reads and logs both", async () => {
  await t.as("authenticated", RENTER);
  expect(await rpc("public.staff_support_inbox('all')")).toMatchObject({ ok: false, code: "forbidden" });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(await rpc("public.staff_support_inbox('all')")).toMatchObject({ ok: false, code: "mfa_required" });
  expect(await auditCount("support_inbox_viewed")).toBe(2);
});

it("returns filtered tickets, masked contacts and camelCase metrics", async () => {
  const ticketId = await seedTicket("high", true);
  await asStaff(ADMIN);
  const inbox = await rpc<{
    ok: boolean;
    items: Array<{ id: string; publicCode: string; emailMasked: string; priority: string }>;
    metrics: { open: number; overdue: number; avgFirstReplyMins: number };
  }>("public.staff_support_inbox('overdue')");
  expect(inbox.ok).toBe(true);
  expect(inbox.items.some((x) => x.id === ticketId && x.priority === "high")).toBe(true);
  expect(inbox.items[0]!.publicCode).toMatch(/^SP-/);
  expect(inbox.items[0]!.emailMasked).toContain("***@");
  expect(inbox.metrics.open).toBeGreaterThan(0);
  expect(inbox.metrics.overdue).toBeGreaterThan(0);
  expect(await auditCount("support_inbox_viewed")).toBe(1);
});

it("shows customer-facing messages and internal notes in the ticket detail", async () => {
  const ticketId = await seedTicket();
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_ticket_action($1, 'reply', null, null, $2::jsonb)", [
      ticketId,
      JSON.stringify({ body: "We moved your pickup window", channel: "in_app" }),
    ]),
  ).toMatchObject({ ok: true, action: "reply" });
  expect(
    await rpc("public.staff_ticket_action($1, 'internal_note', null, null, $2::jsonb)", [
      ticketId,
      JSON.stringify({ body: "Checked handoff with the owner" }),
    ]),
  ).toMatchObject({ ok: true, action: "internal_note" });

  const detail = await rpc<{
    ok: boolean;
    ticket: { status: string; publicCode: string };
    messages: Array<{ body: string }>;
    customer: { id: string; profileRoute: string };
  }>("public.staff_ticket_detail($1)", [ticketId]);
  expect(detail.ticket.status).toBe("waiting");
  expect(detail.messages.map((m) => m.body)).toContain("Checked handoff with the owner");
  expect(detail.customer.profileRoute).toBe(`/admin/customers/${RENTER}`);
  expect(await auditCount("ticket_action")).toBe(2);
  expect(await auditCount("ticket_viewed")).toBe(1);
});

it("assigns, escalates, tags and resolves a ticket with a survey", async () => {
  const ticketId = await seedTicket();
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_ticket_action($1, 'assign', null, null, $2::jsonb)", [
      ticketId,
      JSON.stringify({ assignee: ADMIN }),
    ]),
  ).toMatchObject({ ok: true, action: "assign" });
  expect(
    await rpc("public.staff_ticket_action($1, 'escalate', 'Needs a super admin', '654321')", [ticketId]),
  ).toMatchObject({ ok: true, action: "escalate" });
  expect(
    await rpc("public.staff_ticket_action($1, 'tag', null, null, $2::jsonb)", [
      ticketId,
      JSON.stringify({ tag: "Payments" }),
    ]),
  ).toMatchObject({ ok: true, action: "tag" });
  expect(
    await rpc("public.staff_ticket_action($1, 'resolve', 'Issue answered', '654321', $2::jsonb)", [
      ticketId,
      JSON.stringify({ cause: "answered" }),
    ]),
  ).toMatchObject({ ok: true, action: "resolve" });

  await t.as("superuser");
  expect(await t.one<string>("select status as r from public.support_requests where id = $1", [ticketId])).toBe(
    "resolved",
  );
  expect(await t.one<number>("select count(*)::int as r from public.support_surveys where ticket_id = $1", [ticketId])).toBe(1);
  expect(await t.one<string>("select priority as r from public.support_requests where id = $1", [ticketId])).toBe("urgent");
  expect(await auditCount("ticket_action")).toBe(4);
});

it("limits saved reply edits to Super Admins", async () => {
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_saved_reply_upsert(null, 'Refund note', 'We refunded $%s')"),
  ).toMatchObject({ ok: false, code: "super_required" });

  await asStaff(SUPER);
  const saved = await rpc<{ ok: boolean; id: string }>(
    "public.staff_saved_reply_upsert(null, 'Refund note', 'We refunded $%s')",
  );
  expect(saved.ok).toBe(true);
  const list = await rpc<{ ok: boolean; items: Array<{ title: string }> }>("public.staff_saved_replies()");
  expect(list.items.some((x) => x.title === "Refund note")).toBe(true);
  expect(await auditCount("saved_reply_upserted")).toBe(2);
});

it("hides, restores and dismisses reported reviews without editing ratings", async () => {
  const reviewId = await seedReportedReview();
  await asStaff(ADMIN);
  const reported = await rpc<{ ok: boolean; items: Array<{ id: string; reports: number; flags: string[] }> }>(
    "public.staff_reviews('reported')",
  );
  expect(reported.items.some((x) => x.id === reviewId && x.reports === 2)).toBe(true);
  expect(
    await rpc("public.staff_review_action($1, 'hide', 'Contact details in the review', '654321')", [reviewId]),
  ).toMatchObject({ ok: true, action: "hide" });

  await t.as("superuser");
  expect(await t.one<boolean>("select hidden as r from public.reviews where id = $1", [reviewId])).toBe(true);
  expect(await t.one<boolean>("select revealed_at is null as r from public.reviews where id = $1", [reviewId])).toBe(true);
  expect(await t.one<number>("select count(*)::int as r from public.rating_stats where subject_id = $1", [OWNER])).toBe(0);

  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_review_action($1, 'keep', 'Report was mistaken', '654321')", [reviewId]),
  ).toMatchObject({ ok: true, action: "keep" });
  expect(
    await rpc("public.staff_review_action($1, 'dismiss_report', 'Reports dismissed', '654321')", [reviewId]),
  ).toMatchObject({ ok: true, action: "dismiss_report" });
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.review_reports where review_id = $1", [reviewId])).toBe(0);
  expect(await t.one<number>("select rating as r from public.reviews where id = $1", [reviewId])).toBe(5);
  expect(await auditCount("review_action")).toBe(3);
});
