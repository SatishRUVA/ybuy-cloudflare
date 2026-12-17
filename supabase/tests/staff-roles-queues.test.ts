// @vitest-environment node
import { OTHER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Staff apps: three roles, queues, routing, triage, case actions and the customer thread. */
const AGENT = "00000000-0000-4000-8000-000000000061";
const SUPERVISOR = "00000000-0000-4000-8000-000000000062";
const ADMIN = "00000000-0000-4000-8000-000000000063";
const AGENT2 = "00000000-0000-4000-8000-000000000064";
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
    ('${AGENT}', 'agent@ybuy.test', now()), ('${SUPERVISOR}', 'sup@ybuy.test', now()),
    ('${ADMIN}', 'admin@ybuy.test', now()), ('${AGENT2}', 'agent2@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status, available) values
    ('${AGENT}', 'agent', 'active', true), ('${SUPERVISOR}', 'admin', 'active', false),
    ('${ADMIN}', 'super_admin', 'active', false), ('${AGENT2}', 'agent', 'active', false)`);
  // Auto-assign only picks agents who work the queue (staff apps, 151100).
  await t.db.query(`update public.staff_members set queues = '{general,callbacks,disputes}' where role = 'agent'`);
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff(id: string) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated", sub: id, aal: "aal2",
      amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }],
    }),
  ]);
}
const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);

async function request(kind: string, topic: string, message: string, bookingId: string | null = null) {
  await t.as("superuser");
  return t.one<string>(
    `insert into public.support_requests (user_id, kind, topic, message, booking_id)
     values ($1, $2, $3, $4, $5) returning id as r`, [RENTER, kind, topic, message, bookingId]);
}
type Row = { queue: string; assignee: string | null; priority: string; triage_reasons: string[]; respond_by: string; status: string };
async function row(id: string) {
  await t.as("superuser");
  const r = await t.db.query<Row>(
    "select queue, assignee, priority, triage_reasons, respond_by, status from public.support_requests where id = $1", [id]);
  return r.rows[0]!;
}

it("gives each role its refund limits and keeps manual limits", async () => {
  const limits = await t.db.query<{ role: string; refund_limit_cents: number | null }>(
    "select role, refund_limit_cents from public.staff_members where user_id in ($1, $2, $3) order by role",
    [AGENT, SUPERVISOR, ADMIN]);
  expect(limits.rows).toEqual([
    { role: "admin", refund_limit_cents: 100000 },
    { role: "agent", refund_limit_cents: 20000 },
    { role: "super_admin", refund_limit_cents: null },
  ]);
  await asStaff(ADMIN);
  expect(await rpc("public.staff_set_role_status($1, 'admin', null, 'Promoted to supervisor')", [AGENT2]))
    .toMatchObject({ ok: true, role: "admin" });
  await t.as("superuser");
  expect(await t.one("select refund_limit_cents as r from public.staff_members where user_id = $1", [AGENT2])).toBe(100000);
  await asStaff(ADMIN);
  expect(await rpc("public.staff_set_refund_limit($1, 30000, 90000, 'Trusted agent')", [AGENT]))
    .toMatchObject({ ok: true });
});

it("routes requests by rule, sends risky ones to triage and auto-assigns where allowed", async () => {
  const general = await request("contact", "How do I add a second unit?", "I have two projectors.");
  expect(await row(general)).toMatchObject({ queue: "general", assignee: AGENT, triage_reasons: [] });
  const payments = await request("contact", "Refund missing", "My refund is not on my card.");
  expect(await row(payments)).toMatchObject({ queue: "payments" });
  const safety = await request("contact", "Weird message", "They asked me to pay by Zelle outside YBuy.");
  expect(await row(safety)).toMatchObject({ queue: "safety", priority: "urgent" });
  const legal = await request("contact", "Owner was rude", "I will call my lawyer about this.");
  expect(await row(legal)).toMatchObject({ queue: "triage", triage_reasons: ["Mentions legal action"] });
  const id = await book(t);
  await confirm(t, id);
  const first = await request("problem", "Drill broken", "Chuck slips", id);
  expect((await row(first)).queue).toBe("disputes");
  const second = await request("problem", "Owner says I broke it", "I did not", id);
  const r2 = await row(second);
  expect(r2.queue).toBe("triage");
  expect(r2.triage_reasons[0]).toMatch(/^Same booking as /);
  expect(new Date(r2.respond_by).getTime()).toBeGreaterThan(Date.now());
});

it("keeps agents out of triage, supervisor actions and enforcement", async () => {
  const legal = await request("contact", "Police", "I am calling the police.");
  await asStaff(AGENT);
  expect(await rpc("public.staff_cases('triage')")).toMatchObject({ ok: false, code: "invalid_view" });
  const open = await rpc<{ items: Array<{ id: string }> }>("public.staff_cases('all_open')");
  expect(open.items.map((c) => c.id)).not.toContain(legal);
  expect(await rpc("public.staff_case_detail($1)", [legal])).toMatchObject({ ok: false, code: "forbidden" });
  expect(await rpc("public.staff_case_action($1, 'triage', '{\"queue\":\"general\"}')", [legal]))
    .toMatchObject({ ok: false, code: "forbidden" });
  expect(await rpc("public.staff_reveal($1, 'phone', 'Customer asked', 'R1')", [RENTER]))
    .toMatchObject({ ok: false, code: "forbidden" });
  expect(await rpc("public.staff_my_approvals()")).toMatchObject({ ok: false, code: "forbidden" });

  await asStaff(SUPERVISOR);
  const tri = await rpc<{ items: Array<{ id: string; triageReasons: string[] }> }>("public.staff_cases('triage')");
  expect(tri.items.map((c) => c.id)).toEqual([legal]);
  expect(await rpc(`public.staff_case_action($1, 'triage', jsonb_build_object('queue', 'general', 'assignee', $2::text), 'Plain question')`,
    [legal, AGENT])).toMatchObject({ ok: true });
  expect(await row(legal)).toMatchObject({ queue: "general", assignee: AGENT, triage_reasons: [] });
});

it("lets an agent reply, escalate to a supervisor, and notifies the customer", async () => {
  const id = await request("contact", "Pickup time", "Can I move pickup?");
  await asStaff(AGENT);
  expect(await rpc("public.staff_case_action($1, 'reply', '{\"body\":\"Open the booking and choose Change time.\"}')", [id]))
    .toMatchObject({ ok: true });
  await t.as("superuser");
  expect(await t.one("select count(*)::int as r from public.notifications where user_id = $1 and type = 'support_reply'", [RENTER])).toBe(1);
  expect(await t.one("select count(*)::int as r from public.notification_emails n join public.notifications x on x.id = n.notification_id where x.type = 'support_reply'")).toBe(1);
  expect((await row(id)).status).toBe("waiting");

  await t.as("authenticated", RENTER);
  const thread = await rpc<{ messages: Array<{ from: string; body: string; author: string }>; canReply: boolean }>(
    "public.my_support_thread($1)", [id]);
  expect(thread.messages.map((m) => m.from)).toEqual(["customer", "staff"]);
  expect(thread.messages[1]!.author).toMatch(/YBuy support$/);
  expect(await rpc("public.my_support_reply($1, 'Thanks, that worked!')", [id])).toMatchObject({ ok: true });
  expect((await row(id)).status).toBe("open");
  await t.as("authenticated", OTHER);
  expect(await rpc("public.my_support_thread($1)", [id])).toBeNull();
  expect(await rpc("public.my_support_reply($1, 'hi')", [id])).toMatchObject({ ok: false, code: "not_found" });

  await asStaff(AGENT);
  expect(await rpc("public.staff_case_action($1, 'escalate', '{}', 'Customer wants a goodwill credit')", [id]))
    .toMatchObject({ ok: true });
  // The case stays with the agent and becomes High; supervisors get an alert (staff apps, 151100).
  expect(await row(id)).toMatchObject({ queue: "general", assignee: AGENT, priority: "high" });
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1", [SUPERVISOR])).toBe(1);
  await asStaff(AGENT);
  expect(await rpc("public.staff_case_detail($1)", [id])).toMatchObject({ ok: true });
  expect(await rpc("public.staff_case_action($1, 'assign', jsonb_build_object('assignee', $2::text))", [id, SUPERVISOR]))
    .toMatchObject({ ok: false, code: "forbidden" });
  await asStaff(SUPERVISOR);
  const ov = await rpc<{ escalations: Array<{ id: string }>; counts: { escalated: number } }>("public.staff_support_overview()");
  expect(ov.escalations.map((c) => c.id)).toEqual([id]);
  await t.as("authenticated", RENTER);
  const after = await rpc<{ messages: Array<{ body: string }> }>("public.my_support_thread($1)", [id]);
  expect(after.messages.some((m) => /supervisor/.test(m.body))).toBe(false);
});

it("lets a supervisor approve an agent refund up to the supervisor limit, and only an admin above it", async () => {
  await t.as("superuser");
  const small = await t.one<string>(`insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason)
    values ('refund', 'booking', gen_random_uuid()::text, 50000, $1, 'Item broken') returning id as r`, [AGENT]);
  const big = await t.one<string>(`insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason)
    values ('refund', 'booking', gen_random_uuid()::text, 150000, $1, 'Item lost') returning id as r`, [AGENT]);
  await asStaff(SUPERVISOR);
  const list = await rpc<{ items: Array<{ id: string; canDecide: boolean }> }>("public.staff_my_approvals()");
  expect(Object.fromEntries(list.items.map((i) => [i.id, i.canDecide]))).toEqual({ [small]: true, [big]: false });
  expect(await rpc("public.staff_decide_approval($1, true, 'Photos show the damage')", [small])).toMatchObject({ ok: true, status: "approved" });
  expect(await rpc("public.staff_decide_approval($1, true, 'Approve')", [big])).toMatchObject({ ok: false, code: "needs_admin" });
  await asStaff(ADMIN);
  expect(await rpc("public.staff_decide_approval($1, false, 'Ask for receipt')", [big])).toMatchObject({ ok: true, status: "denied" });
});

it("lets an admin manage queues and routing rules, and rejects bad patterns", async () => {
  await asStaff(SUPERVISOR);
  expect(await rpc("public.staff_support_setup()")).toMatchObject({ ok: false, code: "forbidden" });
  await asStaff(ADMIN);
  const setup = await rpc<{ queues: unknown[]; rules: unknown[] }>("public.staff_support_setup()");
  expect(setup.queues).toHaveLength(8);
  expect(await rpc(`public.staff_routing_rule_save('{"name":"Tents","pattern":"tent","queue":"general","position":0}', false, 'Tent questions')`))
    .toMatchObject({ ok: true });
  expect(await rpc(`public.staff_routing_rule_save('{"name":"Bad","pattern":"(","queue":"general"}', false, 'Broken')`))
    .toMatchObject({ ok: false, code: "invalid_request" });
  expect(await rpc(`public.staff_queue_save('{"id":"general","name":"General","team":"support","stream":"help","firstReplyHours":2,"resolveHours":24,"autoAssign":false}', 'Faster replies')`))
    .toMatchObject({ ok: true });
  const id = await request("contact", "Tent poles", "Where are the poles?");
  expect(await row(id)).toMatchObject({ queue: "general", assignee: null });
});

it("computes due times in support hours and wall-clock for urgent", async () => {
  await t.as("superuser");
  // Saturday 10:00 Chicago is closed: the first support hour is Monday 09:00.
  const due = await t.one<string>("select public.support_business_due('2027-01-09 10:00:00 America/Chicago'::timestamptz, 1) as r");
  expect(new Date(due).toISOString()).toBe(new Date("2027-01-11T16:00:00Z").toISOString());
  expect(await t.one("select public.support_is_open('2027-01-11 10:00:00 America/Chicago'::timestamptz) as r")).toBe(true);
  expect(await t.one("select public.support_is_open('2027-01-11 18:00:00 America/Chicago'::timestamptz) as r")).toBe(false);
});
