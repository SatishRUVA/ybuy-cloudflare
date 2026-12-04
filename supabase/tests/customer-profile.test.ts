// @vitest-environment node
import { OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { book, confirm } from "./helpers/handoff-db";

/** Phase 13e: masked customer profile, audited reveals/messages, notes, devices and email queue. */
const ADMIN = "00000000-0000-4000-8000-000000000030";
const SUPER = "00000000-0000-4000-8000-000000000031";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at, phone) values
    ('${ADMIN}', 'admin@ybuy.test', now(), null),
    ('${SUPER}', 'super@ybuy.test', now(), null)`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active')`);
  await t.db.query(`update auth.users set phone = '+14155550123' where id = '${RENTER}'`);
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
      amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() - (opts.ageMinutes ?? 0) * 60 }],
    }),
  ]);
}

const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);
const auditCount = async (action: string) => {
  await t.as("superuser");
  return t.one<number>("select count(*)::int as r from public.admin_audit_log where action = $1", [action]);
};

type Overview = {
  ok: boolean;
  overview: { emailMasked: string; phoneMasked: string; payoutStatus: string };
  signals: unknown[];
  support: { openTickets: number };
};

it("refuses non-staff and AAL1 profile reads and logs both refusals", async () => {
  await t.as("authenticated", OTHER);
  expect(await rpc("public.staff_customer_profile($1)", [RENTER])).toMatchObject({
    ok: false,
    code: "forbidden",
  });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(await rpc("public.staff_customer_profile($1)", [RENTER])).toMatchObject({
    ok: false,
    code: "mfa_required",
  });
  expect(await auditCount("customer_profile_view")).toBe(2);
});

it("returns a masked profile with signals, money summary and support counts", async () => {
  await asStaff(ADMIN);
  const result = await rpc<Overview>("public.staff_customer_profile($1)", [RENTER]);
  expect(result.ok).toBe(true);
  expect(result.overview.emailMasked).toBe("r***@example.com");
  expect(result.overview.emailMasked).not.toBe("renter@example.com");
  expect(result.overview.phoneMasked).toBe("•••-•••-0123");
  expect(Array.isArray(result.signals)).toBe(true);
  expect(result.support.openTickets).toBe(0);
  expect(await auditCount("customer_profile_view")).toBe(1);
});

it("Reveal needs a reason, a code and fresh TOTP, and logs every outcome", async () => {
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_reveal($1, 'contact', 'verify identity', '654321')", [RENTER]),
  ).toMatchObject({
    ok: true,
    kind: "contact",
    detail: { email: "renter@example.com", phone: "+14155550123" },
  });
  expect(await rpc("public.staff_reveal($1, 'contact', 'verify identity', null)", [RENTER])).toMatchObject({
    ok: false,
    code: "reason_or_code_required",
  });
  await asStaff(ADMIN, { ageMinutes: 11 });
  expect(
    await rpc("public.staff_reveal($1, 'contact', 'verify identity', '654321')", [RENTER]),
  ).toMatchObject({ ok: false, code: "reauth_required" });
  expect(await auditCount("customer_reveal")).toBe(3);
});

it("opens private messages only with a logged reason and code", async () => {
  const bookingId = await book(t);
  await confirm(t, bookingId);
  await t.as("superuser");
  const threadId = await t.one<string>(
    `insert into public.message_threads (booking_id, last_message_at)
     values ($1, now()) returning id as r`,
    [bookingId],
  );
  await t.db.query(
    `insert into public.messages (thread_id, sender_id, body) values ($1, $2, 'Where is the tent?')`,
    [threadId, RENTER],
  );

  await asStaff(ADMIN);
  expect(await rpc("public.staff_open_messages($1, 'dispute check', '654321')", [RENTER])).toMatchObject({
    ok: true,
  });
  const threads = await rpc<{
    threads: Array<{ bookingCode: string; messages: Array<{ body: string }> }>;
  }>("public.staff_open_messages($1, 'dispute check', '654321')", [RENTER]);
  expect(threads.threads).toHaveLength(1);
  expect(threads.threads[0]!.messages[0]!.body).toBe("Where is the tent?");
  expect(await rpc("public.staff_open_messages($1, '', '654321')", [RENTER])).toMatchObject({
    ok: false,
    code: "reason_or_code_required",
  });
  expect(await auditCount("customer_messages_opened")).toBe(3);
});

it("appends staff notes and never updates or deletes them", async () => {
  await asStaff(ADMIN);
  const note = await rpc<{ ok: boolean; id: string }>(
    "public.staff_add_note($1, 'Called about a late return')",
    [RENTER],
  );
  expect(note.ok).toBe(true);
  await t.as("superuser");
  await t.fails("update public.staff_customer_notes set body = 'edited'", /append-only/);
  await t.fails("delete from public.staff_customer_notes", /append-only/);
  expect(await auditCount("customer_note_added")).toBe(1);
});

it("captures devices at sign-in and shows masked linked accounts", async () => {
  const fingerprint = "fp_1234567890abcdef1234567890abcdef";
  await t.as("authenticated", RENTER);
  const device = await rpc<{ ok: boolean; publicCode: string }>(
    "public.record_user_device($1, $2, $3)",
    [fingerprint, "Pixel 9", "vitest"],
  );
  expect(device).toMatchObject({ ok: true });
  expect(device.publicCode).toMatch(/^DV-/);

  await t.as("superuser");
  await t.db.query(
    `insert into public.user_devices (user_id, fingerprint, label)
     values ($1, $2, 'Shared tablet')`,
    [OTHER, fingerprint],
  );
  await asStaff(ADMIN);
  const linked = await rpc<{ ok: boolean; links: Array<{ kind: string; matchedOn: string }> }>(
    "public.staff_customer_linked($1)",
    [RENTER],
  );
  expect(linked.ok).toBe(true);
  const deviceLink = linked.links.find((l) => l.kind === "device");
  expect(deviceLink).toBeDefined();
  expect(deviceLink!.matchedOn).not.toBe(fingerprint);
  expect(await auditCount("customer_linked_view")).toBe(1);
});

it("queues a staff email and the claim carries only the reason, not internal IDs", async () => {
  await asStaff(ADMIN);
  const queued = await rpc<{ ok: boolean; id: string; kind: string }>(
    "public.staff_queue_email($1, 'receipt', 'customer asked for a copy')",
    [RENTER],
  );
  expect(queued).toMatchObject({ ok: true, kind: "receipt" });
  await t.as("service_role");
  const claimed = await rpc<Array<{ id: string; kind: string; reason: string }>>(
    "public.claim_notification_emails(20)",
  );
  const mine = claimed.find((e) => e.id === queued.id);
  expect(mine).toMatchObject({ kind: "receipt", reason: "customer asked for a copy" });
  expect(JSON.stringify(mine)).not.toContain(ADMIN);
  expect(await auditCount("email_queued")).toBe(1);
});
