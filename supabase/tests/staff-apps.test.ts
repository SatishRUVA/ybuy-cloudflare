// @vitest-environment node
import { LISTING, OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Staff apps (docs/staff-apps-scenarios.md): role-locked frame, alerts, and the case model. */
const AGENT = "00000000-0000-4000-8000-000000000071";
const SUPERVISOR = "00000000-0000-4000-8000-000000000072";
const ADMIN = "00000000-0000-4000-8000-000000000073";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
    ('${AGENT}', 'a@ybuy.test', now()), ('${SUPERVISOR}', 's@ybuy.test', now()), ('${ADMIN}', 'd@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status, team, queues) values
    ('${AGENT}', 'agent', 'active', 'support', '{general,callbacks,disputes}'),
    ('${SUPERVISOR}', 'admin', 'active', 'support', '{triage,disputes,escalations}'),
    ('${ADMIN}', 'super_admin', 'active', 'leadership', '{}')`);
});

afterEach(async () => { await t.db.close(); });

async function asStaff(id: string) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({
    role: "authenticated", sub: id, aal: "aal2",
    amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }],
  })]);
}
const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) => t.one<T>(`select ${expr} as r`, params);

it("opens each app only for its own role (F1)", async () => {
  for (const [id, app] of [[AGENT, "support"], [SUPERVISOR, "supervisor"], [ADMIN, "admin"]] as const) {
    await asStaff(id);
    expect(await rpc("public.staff_app_frame($1)", [app])).toMatchObject({ ok: true });
    for (const other of ["support", "supervisor", "admin"].filter((x) => x !== app)) {
      expect(await rpc("public.staff_app_frame($1)", [other])).toMatchObject({ ok: false, code: "wrong_app" });
    }
  }
  await t.as("authenticated", RENTER);
  expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: false });
});

it("counts an agent's team queues only and supervisors' everything (F3, F4)", async () => {
  await t.as("superuser");
  await t.db.query(`insert into public.support_requests (user_id, kind, topic, message) values
    ($1, 'contact', 'Second unit?', 'How do I add a second unit?'),
    ($1, 'contact', 'Lawyer', 'I will call my lawyer.')`, [RENTER]);
  await asStaff(AGENT);
  const a = await rpc<{ counts: { open: number; triage: number }; queues: Array<{ id: string }> }>("public.staff_app_frame('support')");
  expect(a.counts.open).toBe(1);
  expect(a.queues.map((q) => q.id)).not.toContain("escalations");
  expect(a.queues.map((q) => q.id)).not.toContain("triage");
  await asStaff(SUPERVISOR);
  const s = await rpc<{ counts: { open: number; triage: number }; queues: Array<{ id: string }> }>("public.staff_app_frame('supervisor')");
  expect(s.counts).toMatchObject({ open: 2, triage: 1 });
  expect(s.queues.map((q) => q.id)).toContain("escalations");
});

it("lists and clears a staff member's own alerts (F6)", async () => {
  await t.as("superuser");
  await t.db.query("select public.staff_alert($1, 'You were assigned CS-1', null), public.staff_alert($2, 'Not yours', null)", [AGENT, SUPERVISOR]);
  await asStaff(AGENT);
  expect((await rpc<{ alertsUnread: number }>("public.staff_app_frame('support')")).alertsUnread).toBe(1);
  const list = await rpc<{ items: Array<{ text: string; read: boolean }> }>("public.staff_alerts_list()");
  expect(list.items).toEqual([expect.objectContaining({ text: "You were assigned CS-1", read: false })]);
  await rpc("public.staff_alerts_read(null)");
  expect((await rpc<{ alertsUnread: number }>("public.staff_app_frame('support')")).alertsUnread).toBe(0);
});

type Case = { id: string; stage: string; status: string; queue: string; assignee: string | null; decision: { state: string } | null;
  waitUntil: string | null; waitParty: string | null; linked: Array<{ id: string }>; mergedInto: string | null; legalHold: boolean };
const caseOf = async (id: string) => {
  await t.as("superuser");
  return t.one<Case>("select public.staff_case_json(s, null) as r from public.support_requests s where s.id = $1", [id]);
};
async function newCase(fields: Record<string, unknown> = {}) {
  await t.as("superuser");
  const cols = { user_id: RENTER, kind: "contact", topic: "Question", message: "How do I change pickup time?", ...fields };
  const keys = Object.keys(cols);
  const r = await t.db.query<{ id: string }>(
    `insert into public.support_requests (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(cols));
  if (!("assignee" in fields)) await t.db.query("update public.support_requests set assignee = null where id = $1", [r.rows[0]!.id]);
  return r.rows[0]!.id;
}
const act = async (who: string, id: string, action: string, payload: object = {}, reason: string | null = null) => {
  await asStaff(who);
  return rpc<{ ok: boolean; code?: string; case?: Case }>("public.staff_case_update($1, $2, $3::jsonb, $4)",
    [id, action, JSON.stringify(payload), reason]);
};
const take = async (who: string, id: string) => {
  await asStaff(who);
  return rpc("public.staff_case_action($1, 'assign', '{}'::jsonb, null)", [id]);
};

describe("case model", () => {
  it("replies to either side, waits for an answer, and assigns on first reply (A10)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    const id = await newCase({ category: "Booking", booking_id: booking });
    await take(AGENT, id);
    expect(await act(AGENT, id, "message", { party: "owner", body: "Can you check the drill?", followUp: "wait" })).toMatchObject({ ok: true });
    expect(await caseOf(id)).toMatchObject({ stage: "waiting_other", waitParty: "owner" });
    await t.as("authenticated", RENTER);
    const thread = await t.one<{ messages: Array<{ body: string }> }>("select public.my_support_thread($1) as r", [id]);
    expect(thread.messages.map((m) => m.body)).not.toContain("Can you check the drill?");
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.notifications where user_id = $1 and type = 'support_reply'", [OWNER])).toBe(1);
  });

  it("routes by category, keeps agents to their team, and lets Admins only watch (A1, F2)", async () => {
    const id = await newCase({ category: "Booking" });
    expect(await caseOf(id)).toMatchObject({ queue: "general", stage: "new", status: "open" });
    const money = await newCase({ category: "Payouts" });
    await asStaff(AGENT);
    const list = await rpc<{ items: Array<{ id: string }> }>("public.staff_cases('all_open')");
    expect(list.items.map((c) => c.id)).toContain(id);
    expect(list.items.map((c) => c.id)).not.toContain(money);
    expect(await rpc("public.staff_case_detail($1)", [money])).toMatchObject({ ok: false });
    expect(await act(ADMIN, id, "stage", { stage: "open" })).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("sends unclear cases to triage the way Case rules say (S2, D7)", async () => {
    expect((await caseOf(await newCase({ category: "Other" }))).queue).toBe("triage");
    await t.as("superuser");
    await t.db.query("update public.platform_config set support_triage_mode = 'off'");
    expect((await caseOf(await newCase({ category: "Other" }))).queue).toBe("general");
    await t.db.query("update public.platform_config set support_triage_mode = 'all'");
    expect((await caseOf(await newCase({ category: "Booking" }))).queue).toBe("triage");
  });

  it("asks for information, reminds, and closes with no reply (A13, A14)", async () => {
    const id = await newCase({ category: "Booking" });
    expect(await act(AGENT, id, "ask_info", { party: "customer", hours: 24, body: "Which time works?" }))
      .toMatchObject({ ok: false, code: "not_assigned" });
    await take(AGENT, id);
    expect(await act(AGENT, id, "ask_info", { party: "customer", hours: 36, body: "x" })).toMatchObject({ ok: false });
    expect(await act(AGENT, id, "ask_info", { party: "customer", hours: 24, body: "Which time works?" })).toMatchObject({ ok: true });
    expect(await caseOf(id)).toMatchObject({ stage: "waiting_customer", status: "waiting", waitParty: "customer" });
    await t.as("superuser");
    await t.db.query("update public.support_requests set wait_until = now() + interval '2 hours' where id = $1", [id]);
    expect(await t.one("select public.support_cases_tick() as r")).toMatchObject({ reminded: 1 });
    expect(await t.one("select public.support_cases_tick() as r")).toMatchObject({ reminded: 0 });
    await t.db.query("update public.support_requests set wait_until = now() - interval '1 minute' where id = $1", [id]);
    expect(await t.one("select public.support_cases_tick() as r")).toMatchObject({ lapsed: 1 });
    expect(await caseOf(id)).toMatchObject({ stage: "resolved", status: "resolved" });
    const sent = await t.one<string[]>("select array_agg(payload ->> 'template' order by id) as r from public.notifications where user_id = $1", [RENTER]);
    expect(sent).toEqual(["Response requested", "Reminder", "Closed with no reply"]);
  });

  it("closes a call back after three missed calls (A15)", async () => {
    const id = await newCase({ kind: "callback", case_type: "callback", topic: "Call back", message: "Please call me" });
    expect((await caseOf(id)).queue).toBe("callbacks");
    await take(AGENT, id);
    for (const outcome of ["no_answer", "voicemail"]) expect(await act(AGENT, id, "log_call", { outcome })).toMatchObject({ ok: true });
    expect(await caseOf(id)).toMatchObject({ stage: "waiting_customer", waitParty: "customer" });
    await act(AGENT, id, "log_call", { outcome: "no_answer" });
    expect((await caseOf(id)).stage).toBe("resolved");
  });

  it("schedules a call back, files customer call backs as call-back cases, and lists them (X1)", async () => {
    await t.as("superuser");
    await t.db.query("update auth.users set phone = '14025554821', phone_confirmed_at = now() where id = $1", [RENTER]);
    await t.db.query("update public.platform_config set callback_enabled = true");
    await asStaff(AGENT);
    expect(await rpc("public.staff_callback_schedule($1, 'x', '1h')", [RENTER])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_callback_schedule($1, 'Pickup time question', 'later')", [RENTER])).toMatchObject({ ok: false });
    expect(await rpc("public.staff_callback_schedule($1, 'Pickup time question', '3h')", [RENTER])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_callback_schedule($1, 'Another one', '1h')", [RENTER])).toMatchObject({ ok: false, code: "callback_exists" });
    const list = await rpc<{ items: Array<{ customerName: string; phoneMasked: string; mine: boolean; attempts: number; subject: string }> }>("public.staff_callbacks_list()");
    expect(list.items).toEqual([expect.objectContaining({ subject: "Call back: Pickup time question", mine: true, attempts: 0 })]);
    expect(list.items[0]!.phoneMasked).toBe("•••-•••-4821");
    await t.as("superuser");
    expect(await t.one("select count(*)::int as r from public.notifications where user_id = $1 and payload ->> 'template' = 'Call back scheduled'", [RENTER])).toBe(1);
    await t.db.query("update public.support_requests set status = 'closed' where user_id = $1", [RENTER]);
    await t.db.query("update auth.users set phone_confirmed_at = null where id = $1", [RENTER]);
    await asStaff(AGENT);
    expect(await rpc("public.staff_callback_schedule($1, 'No phone now', '1h')", [RENTER])).toMatchObject({ ok: false, code: "no_phone" });
    await asStaff(ADMIN);
    expect(await rpc("public.staff_callback_schedule($1, 'Admins do not call', '1h')", [RENTER])).toMatchObject({ ok: false, code: "forbidden" });
    await t.as("superuser");
    const id = await t.one<string>(`insert into public.support_requests (user_id, kind, topic, message) values ($1, 'callback', 'Call me', 'Callback requested.') returning id as r`, [OTHER]);
    expect((await caseOf(id))).toMatchObject({ queue: "callbacks" });
    expect(await t.one("select case_type as r from public.support_requests where id = $1", [id])).toBe("callback");
  });

  it("searches customers with masked contact details and opens a case for one (X2)", async () => {
    await t.as("superuser");
    await t.db.query("update public.profiles set first_name = 'Rita', last_name = 'Renter' where id = $1", [RENTER]);
    await t.db.query("update auth.users set email = 'rita.renter@example.com', phone = '14025554821' where id = $1", [RENTER]);
    await asStaff(AGENT);
    const found = await rpc<{ items: Array<{ id: string; email: string; phone: string; contactMasked: boolean }> }>("public.staff_customers_search('renter')");
    expect(found.items.find((c) => c.id === RENTER)).toMatchObject({ email: "r***@example.com", contactMasked: true });
    expect(found.items.find((c) => c.id === RENTER)!.phone).not.toContain("4025");
    await asStaff(SUPERVISOR);
    const full = await rpc<{ items: Array<{ id: string; email: string }> }>("public.staff_customers_search('4821')");
    expect(full.items.find((c) => c.id === RENTER)).toMatchObject({ email: "rita.renter@example.com" });
    const all = await rpc<{ items: Array<{ id: string; joinedAt: string; verified: string[] }> }>("public.staff_customers_search('')");
    expect(all.items.find((c) => c.id === RENTER)).toMatchObject({ joinedAt: expect.any(String), verified: expect.any(Array) });
    expect((await rpc<{ items: unknown[] }>("public.staff_customers_search('r')")).items).toEqual([]);

    await asStaff(AGENT);
    const card = await rpc<{ customer: { name: string; email: string; rentals: number; listings: number }; verifications: Array<{ label: string }> }>("public.staff_customer_card($1)", [RENTER]);
    expect(card.customer).toMatchObject({ name: "Rita Renter", email: "r***@example.com", rentals: expect.any(Number), listings: expect.any(Number) });
    expect(card.verifications.length).toBeGreaterThan(0);
    expect(await rpc("public.staff_customer_card($1)", ["00000000-0000-4000-8000-0000000000ff"])).toMatchObject({ ok: false, code: "not_found" });
    const created = await rpc<{ ok: boolean; id: string }>("public.staff_case_create($1, 'Asked about a refund', 'Called in about a refund', 'Payments', null)", [RENTER]);
    expect(created.ok).toBe(true);
    expect(await caseOf(created.id)).toMatchObject({ assignee: AGENT, channel: "phone", queue: "payments" });
    await asStaff(AGENT);
    expect(await rpc("public.staff_case_create($1, 'Hi', 'Nope', null, null)", [RENTER])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_case_create($1, 'Wrong booking', 'x', null, $2)", [RENTER, OWNER])).toMatchObject({ ok: false });
    await asStaff(ADMIN);
    expect(await rpc("public.staff_case_create($1, 'Admin case', 'x', null, null)", [RENTER])).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("looks up a booking read-only with its money and cases (X3)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    const caseId = await newCase({ category: "Booking", booking_id: booking });
    await t.as("superuser");
    const code = await t.one<string>("select public_code as r from public.bookings where id = $1", [booking]);
    await asStaff(AGENT);
    const found = await rpc<{ items: Array<{ id: string; openCases: number }> }>("public.staff_bookings_lookup($1)", [code]);
    expect(found.items).toEqual([expect.objectContaining({ id: booking, openCases: 1 })]);
    const card = await rpc<{ money: { totalCents: number; paymentStatus: string }; cases: Array<{ id: string }>; timeline: unknown[] }>("public.staff_booking_card($1)", [booking]);
    expect(card.money).toMatchObject({ paymentStatus: "paid" });
    expect(card.money.totalCents).toBeGreaterThan(0);
    expect(card.cases.map((c) => c.id)).toEqual([caseId]);
    expect(await rpc("public.staff_booking_card($1)", [caseId])).toMatchObject({ ok: false, code: "not_found" });
    await t.as("authenticated", RENTER);
    expect(await rpc("public.staff_bookings_lookup('')")).toMatchObject({ ok: false });
  });

  it("alerts @mentioned staff on an internal note (A19)", async () => {
    const id = await newCase({ category: "Booking" });
    await act(AGENT, id, "note", { body: "Can you check this?", mentions: [SUPERVISOR] });
    await asStaff(SUPERVISOR);
    expect((await rpc<{ items: Array<{ text: string }> }>("public.staff_alerts_list()")).items[0]?.text).toMatch(/mentioned you/);
  });

  it("links, combines and holds cases (S10, S11)", async () => {
    const a = await newCase({ category: "Booking" });
    const b2 = await newCase({ category: "Booking", topic: "Same thing again" });
    await take(AGENT, a);
    expect(await act(AGENT, a, "link", { other: b2 })).toMatchObject({ ok: true });
    expect((await caseOf(b2)).linked.map((x) => x.id)).toEqual([a]);
    expect(await act(AGENT, a, "merge", { from: b2 })).toMatchObject({ ok: true });
    expect(await caseOf(b2)).toMatchObject({ stage: "closed" });
    expect(await act(AGENT, a, "legal_hold", { on: true }, "Lawyer letter")).toMatchObject({ ok: false });
    expect(await act(SUPERVISOR, a, "legal_hold", { on: true }, "Lawyer letter")).toMatchObject({ ok: true });
    await act(AGENT, a, "resolve", { resolution: "Answered" });
    await t.as("superuser");
    await t.db.query("update public.support_requests set resolved_at = now() - interval '30 days' where id = $1", [a]);
    await t.one("select public.support_cases_tick() as r");
    expect((await caseOf(a)).stage).toBe("resolved");
  });

  it("turns a dispute into a case and decides it within caps and limits (A11, A12)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    const dispute = await t.one<string>(`insert into public.disputes (booking_id, opened_by, side, subject, description, requested_cents)
      values ($1, $2, 'owner', 'Drill chuck slips', 'Loose after rental', 2500) returning id as r`, [booking, OWNER]);
    const id = await t.one<string>("select id as r from public.support_requests where dispute_id = $1", [dispute]);
    await t.db.query("update public.support_requests set queue = 'disputes' where id = $1", [id]);
    await take(AGENT, id);
    expect(await act(AGENT, id, "resolve", {})).toMatchObject({ ok: false, code: "decision_required" });
    const over = await act(AGENT, id, "decision", { outcome: "charge_renter", amountCents: 99999999, reasonCode: "damage", note: "Confirmed" });
    expect(over).toMatchObject({ ok: false, code: "over_cap" });
    expect(await act(AGENT, id, "decision", { outcome: "charge_renter", amountCents: 2500, reasonCode: "damage", note: "Confirmed by photos" }))
      .toMatchObject({ ok: true });
    expect(await caseOf(id)).toMatchObject({ stage: "resolved", decision: { state: "done" } });
  });

  it("sends a decision over the agent's limit for approval (A12, S5)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    await t.db.query("update public.staff_members set refund_limit_cents = 500 where user_id = $1", [AGENT]);
    const dispute = await t.one<string>(`insert into public.disputes (booking_id, opened_by, side, subject, description, requested_cents)
      values ($1, $2, 'renter', 'Never worked', 'Refund please', 1000) returning id as r`, [booking, RENTER]);
    const id = await t.one<string>("select id as r from public.support_requests where dispute_id = $1", [dispute]);
    await t.db.query("update public.support_requests set queue = 'disputes' where id = $1", [id]);
    await take(AGENT, id);
    expect(await act(AGENT, id, "decision", { outcome: "refund_renter", amountCents: 1000, reasonCode: "not_working", note: "Didn't start" }))
      .toMatchObject({ ok: true });
    expect(await caseOf(id)).toMatchObject({ stage: "pending_approval", decision: { state: "pending" } });
  });
});

describe("customer support experience (C1–C6)", () => {
  it("returns the generated case reference and configured reply-by time", async () => {
    await t.as("authenticated", RENTER);
    const signedIn = await rpc<{ id: string; publicCode: string; replyBy: string }>(
      "public.submit_support_request('contact', 'Question', 'I need help.', null::uuid)",
    );
    expect(signedIn.publicCode).toMatch(/^SP-/);
    expect(Date.parse(signedIn.replyBy)).toBeGreaterThan(Date.now());

    await t.as("anon");
    const publicRequest = await rpc<{ id: string; publicCode: string; replyBy: string }>(
      "public.submit_public_support_request('Question', 'I need help.', 'visitor@example.com', 'source-hash-1234')",
    );
    expect(publicRequest.publicCode).toMatch(/^SP-/);
    expect(Date.parse(publicRequest.replyBy)).toBeGreaterThan(Date.now());
  });

  it("shows customer wording and only messages addressed to the customer", async () => {
    const replyBy = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const booking = await book(t);
    await confirm(t, booking);
    const id = await newCase({
      booking_id: booking,
      stage: "waiting_customer",
      wait_party: "customer",
      wait_until: replyBy,
    });
    await t.as("superuser");
    await t.db.query(`insert into public.support_messages
      (ticket_id, author, author_role, channel, body, internal, to_party) values
      ($1, $2, 'staff', 'in_app', 'Please reply with a photo.', false, 'renter'),
      ($1, $2, 'staff', 'in_app', 'Private to the owner.', false, 'owner'),
      ($1, $2, 'staff', 'internal', 'Internal note.', true, null)`, [id, AGENT]);

    await t.as("authenticated", RENTER);
    const thread = await rpc<{ status: string; replyBy: string; messages: Array<{ body: string; author: string }> }>(
      "public.my_support_thread($1)", [id]);
    expect(thread.status).toBe("waiting");
    expect(Date.parse(thread.replyBy)).toBeGreaterThan(Date.now());
    expect(thread.messages.map((message) => message.body)).toEqual([
      "How do I change pickup time?",
      "Please reply with a photo.",
    ]);
    expect(thread.messages[1]?.author).toMatch(/YBuy support$/);
    const help = await rpc<{ tickets: Array<{ id: string; status: string; replyBy: string }> }>("public.customer_help(null)");
    expect(help.tickets.find((ticket) => ticket.id === id)).toMatchObject({ status: "waiting", replyBy: thread.replyBy });
  });

  it("reopens resolved replies, ends waits, alerts the assignee, and starts a new case after close", async () => {
    const resolved = await newCase({ stage: "resolved", assignee: AGENT });
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_reply($1, 'I still need help.')", [resolved])).toMatchObject({
      ok: true, ticketId: resolved, newCase: false,
    });
    await t.as("superuser");
    expect(await t.one<{ status: string; stage: string }>(
      "select jsonb_build_object('status', status, 'stage', stage) as r from public.support_requests where id = $1", [resolved],
    )).toMatchObject({ status: "open", stage: "open" });
    expect(await t.one<number>(
      "select count(*)::int as r from public.staff_alerts where staff_id = $1 and ticket_id = $2", [AGENT, resolved],
    )).toBe(1);

    const closed = await newCase({ stage: "closed" });
    await t.as("authenticated", RENTER);
    const response = await rpc<{ ok: boolean; newCase: boolean; ticketId: string }>(
      "public.my_support_reply($1, 'A new question after closure.')", [closed]);
    expect(response).toMatchObject({ ok: true, newCase: true });
    expect(response.ticketId).not.toBe(closed);
    await t.as("superuser");
    expect(await t.one<{ old_status: string; new_message: string }>(
      `select jsonb_build_object('old_status', old.status, 'new_message', fresh.message) as r
         from public.support_requests old join public.support_requests fresh on fresh.id = $2
        where old.id = $1`, [closed, response.ticketId],
    )).toEqual({ old_status: "closed", new_message: "A new question after closure." });
  });

  it("routes an appeal to an active supervisor other than the decision maker", async () => {
    const id = await newCase({ stage: "resolved" });
    await t.as("superuser");
    await t.db.query("update public.support_requests set decision = $2::jsonb, appeal_until = now() + interval '2 days' where id = $1",
      [id, JSON.stringify({ by: AGENT, outcome: "refund", state: "done" })]);
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_appeal($1, 'The decision missed my evidence.')", [id]))
      .toMatchObject({ ok: true, reviewerAssigned: true });
    await t.as("superuser");
    expect(await t.one<{ stage: string; assignee: string; appeal: { reason: string; reviewer: string } }>(
      "select jsonb_build_object('stage', stage, 'assignee', assignee, 'appeal', appeal) as r from public.support_requests where id = $1", [id],
    )).toMatchObject({
      stage: "appeal_review", assignee: SUPERVISOR,
      appeal: { reason: "The decision missed my evidence.", reviewer: SUPERVISOR },
    });

    const noReviewer = await newCase({ stage: "resolved" });
    await t.db.query("update public.support_requests set decision = $2::jsonb, appeal_until = now() + interval '2 days' where id = $1",
      [noReviewer, JSON.stringify({ by: SUPERVISOR, outcome: "refund", state: "done" })]);
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_appeal($1, 'Please review this.')", [noReviewer]))
      .toMatchObject({ ok: false, code: "reviewer_unavailable" });
  });

  it("accepts one 1–5 star rating with an optional comment after resolution", async () => {
    const id = await newCase({ stage: "resolved" });
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_rate($1, 5, 'Helpful and clear.')", [id])).toMatchObject({ ok: true });
    expect(await rpc("public.my_support_rate($1, 4, null)", [id])).toMatchObject({ ok: false, code: "already_rated" });
    expect(await rpc("public.my_support_rate($1, 6, null)", [id])).toMatchObject({ ok: false, code: "invalid_rating" });
    await t.as("superuser");
    expect(await t.one<{ score: number; comment: string }>(
      "select jsonb_build_object('score', score, 'comment', comment) as r from public.support_surveys where ticket_id = $1", [id],
    )).toEqual({ score: 5, comment: "Helpful and clear." });
  });

  it("reads and saves optional About you answers only while enabled", async () => {
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_about_you()")).toMatchObject({ enabled: true, aboutYou: null });
    expect(await rpc("public.my_support_about_you_save($1::date, 'prefer_not_to_say')", ["1987-04-03"]))
      .toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<{ date_of_birth: string; about_you: string }>(
      "select jsonb_build_object('date_of_birth', date_of_birth, 'about_you', about_you) as r from public.profiles where id = $1", [RENTER],
    )).toEqual({ date_of_birth: "1987-04-03", about_you: "prefer_not_to_say" });
    await t.db.query("update public.platform_config set support_about_you = false");
    await t.as("authenticated", RENTER);
    expect(await rpc("public.my_support_about_you()")).toMatchObject({ enabled: false, dateOfBirth: null, aboutYou: null });
    expect(await rpc("public.my_support_about_you_save(null, 'woman')")).toMatchObject({ ok: false, code: "feature_disabled" });
  });
});

describe("my work", () => {
  it("shows my counts, the next case and my team's unassigned cases (A1–A4)", async () => {
    const mine = await newCase({ category: "Booking", topic: "Mine" });
    const pool = await newCase({ category: "Account", topic: "Unassigned" });
    await newCase({ category: "Payouts", topic: "Finance only" });
    await take(AGENT, mine);
    await asStaff(AGENT);
    const w = await rpc<{ counts: { mine: number }; next: { id: string }; unassigned: Array<{ id: string }>; unassignedCount: number }>("public.staff_my_work()");
    expect(w.counts.mine).toBe(1);
    expect(w.next.id).toBe(pool);
    expect(w.unassignedCount).toBe(1);
    const perf = await rpc<{ open: number; resolved: number }>("public.staff_my_performance()");
    expect(perf).toMatchObject({ open: 1, resolved: 0 });
  });
});

describe("finance team", () => {
  const FIN = "00000000-0000-4000-8000-000000000074";
  const FIN2 = "00000000-0000-4000-8000-000000000075";
  beforeEach(async () => {
    await t.as("superuser");
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
      ('${FIN}', 'f1@ybuy.test', now()), ('${FIN2}', 'f2@ybuy.test', now())`);
    await t.db.query(`insert into public.staff_members (user_id, role, status, team, queues) values
      ('${FIN}', 'agent', 'active', 'finance', '{payments}'), ('${FIN2}', 'agent', 'active', 'finance', '{payments}')`);
    await t.db.query("update public.staff_members set refund_limit_cents = 500, refund_daily_limit_cents = 100000 where user_id = $1", [FIN]);
    await t.db.query("update public.staff_members set refund_limit_cents = 100000, refund_daily_limit_cents = 500000 where user_id = $1", [FIN2]);
  });
  const paidCase = async () => {
    const booking = await book(t);
    await confirm(t, booking);
    const id = await newCase({ category: "Payouts", booking_id: booking });
    await t.as("superuser");
    return { booking, code: await t.one<string>("select public_code as r from public.support_requests where id = $1", [id]) };
  };

  it("keeps the finance pages to the Finance team (X5–X7)", async () => {
    await asStaff(AGENT);
    for (const fn of ["staff_finance_refunds()", "staff_finance_chargebacks()", "staff_finance_payouts()"]) {
      expect(await rpc(`public.${fn}`)).toMatchObject({ ok: false, code: "forbidden" });
    }
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_finance_refunds()")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(FIN);
    expect(await rpc("public.staff_finance_refunds()")).toMatchObject({ ok: true, limitCents: 500 });
  });

  it("refunds up to the limit now and sends larger ones for approval, decided by someone else (X5)", async () => {
    const { booking, code } = await paidCase();
    await asStaff(FIN);
    expect(await rpc("public.staff_finance_refund_issue($1, 600, 'Owner never came')", [code])).toMatchObject({ ok: true, needsApproval: true });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.payment_refunds where booking_id = $1", [booking])).toBe(0);
    await asStaff(FIN);
    const list = await rpc<{ items: Array<{ id: string; status: string; caseCode: string; amountCents: number }> }>("public.staff_finance_refunds()");
    expect(list.items).toEqual([expect.objectContaining({ status: "needs_approval", caseCode: code, amountCents: 600 })]);
    const request = list.items[0]!.id;
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [request])).toMatchObject({ ok: false, code: "invalid_state" });
    await asStaff(FIN2);
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [request])).toMatchObject({ ok: true, status: "approved" });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.payment_refunds where booking_id = $1 and reason = 'support_approved'", [booking])).toBe(1);
    await asStaff(FIN);
    expect(await rpc("public.staff_finance_refund_issue($1, 300, 'Goodwill')", [code])).toMatchObject({ ok: true, needsApproval: false, amountCents: 300 });
    expect(await rpc("public.staff_finance_refund_issue($1, 0, 'Goodwill')", [code])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_finance_refund_issue('NOPE-1', 300, 'Goodwill')")).toMatchObject({ ok: false, code: "not_found" });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.payment_refunds where booking_id = $1 and reason = 'support'", [booking])).toBe(1);
  });

  it("won't approve above the approver's limit and lets a decline carry a reason (X5)", async () => {
    const { code } = await paidCase();
    await asStaff(FIN2);
    expect(await rpc("public.staff_finance_refund_issue($1, 150000, 'Total loss')", [code])).toMatchObject({ ok: false });
    await t.as("superuser");
    await t.db.query("update public.staff_members set refund_limit_cents = 100 where user_id = $1", [FIN2]);
    await asStaff(FIN);
    await rpc("public.staff_finance_refund_issue($1, 600, 'Owner never came')", [code]);
    const [item] = (await rpc<{ items: Array<{ id: string }> }>("public.staff_finance_refunds()")).items;
    await asStaff(FIN2);
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [item!.id])).toMatchObject({ ok: false, code: "over_limit" });
    expect(await rpc("public.staff_finance_refund_decide($1, false, 'x')", [item!.id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_finance_refund_decide($1, false, 'Already refunded elsewhere')", [item!.id])).toMatchObject({ ok: true, status: "denied" });
  });

  it("records a chargeback response with the evidence YBuy holds (X6)", async () => {
    const { booking } = await paidCase();
    await t.as("superuser");
    await t.db.query(`insert into public.payment_disputes (id, booking_id, kind, amount_cents, reason, status, evidence_due_by)
      values ('dp_test1', $1, 'checkout', 5000, 'product_not_received', 'needs_response', now() + interval '3 days')`, [booking]);
    await asStaff(FIN);
    const list = await rpc<{ items: Array<{ id: string; status: string; evidence: { receipt: boolean; photos: number } }> }>("public.staff_finance_chargebacks()");
    expect(list.items[0]).toMatchObject({ id: "dp_test1", status: "needs_response", evidence: { receipt: true, photos: 0 } });
    expect(await rpc("public.staff_finance_chargeback_respond('dp_test1', array['photos'], 'We have the receipt and the PIN log.')"))
      .toMatchObject({ ok: false, code: "evidence_unavailable" });
    expect(await rpc("public.staff_finance_chargeback_respond('dp_test1', array['receipt'], 'We have the receipt and the PIN log.')")).toMatchObject({ ok: true });
    expect(await rpc("public.staff_finance_chargeback_respond('dp_test1', array['receipt'], 'We have the receipt and the PIN log.')")).toMatchObject({ ok: false, code: "invalid_state" });
    expect((await rpc<{ items: Array<{ status: string }> }>("public.staff_finance_chargebacks()")).items[0]).toMatchObject({ status: "draft_saved" });
    await t.as("superuser");
    expect(await t.one<Array<{ id: string }>>("select public.payment_dispute_responses_due() as r")).toEqual([expect.objectContaining({ id: "dp_test1", evidence: ["receipt"] })]);
    await t.db.query("select public.record_dispute_response_result('dp_test1', true, null)");
    expect(await t.one<unknown[]>("select public.payment_dispute_responses_due() as r")).toEqual([]);
  });

  it("pauses, releases and chases payouts (X7)", async () => {
    const { booking } = await paidCase();
    await t.as("superuser");
    const transfer = await t.one<string>(`insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents, status, eligible_at)
      values ($1, $2, 'late_fee', 4000, 4000, 'scheduled', now() + interval '1 day') returning id as r`, [booking, OWNER]);
    await asStaff(FIN);
    expect(await rpc("public.staff_finance_payout_act($1, 'pause', null)", [transfer])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_finance_payout_act($1, 'pause', 'New claim opened')", [transfer])).toMatchObject({ ok: true, status: "paused" });
    const held = (await rpc<{ items: Array<{ id: string; status: string; why: string }> }>("public.staff_finance_payouts()")).items.find((p) => p.id === transfer);
    expect(held).toMatchObject({ status: "held", why: "New claim opened" });
    expect(await rpc("public.staff_finance_payout_act($1, 'ask_bank', null)", [transfer])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await rpc("public.staff_finance_payout_act($1, 'release', 'Claim decided for the owner')", [transfer])).toMatchObject({ ok: true });
    await t.as("superuser");
    await t.db.query("update public.owner_transfers set status = 'failed', last_error = 'Bank account closed' where id = $1", [transfer]);
    await asStaff(FIN);
    expect(await rpc("public.staff_finance_payout_act($1, 'ask_bank', null)", [transfer])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_finance_payout_act($1, 'ask_bank', null)", [transfer])).toMatchObject({ ok: false, code: "already_asked" });
    await asStaff(AGENT);
    expect(await rpc("public.staff_finance_payout_act($1, 'release', 'Because')", [transfer])).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("shows a customer's star rating only when they have ratings (X2)", async () => {
    await asStaff(AGENT);
    expect((await rpc<{ customer: { rating: unknown } }>("public.staff_customer_card($1)", [RENTER])).customer.rating).toBeNull();
    await t.as("superuser");
    await t.db.query(`insert into public.rating_stats (subject_kind, subject_id, avg_rating, review_count) values
      ('renter', $1, 5, 1), ('owner', $1, 4, 3)`, [RENTER]);
    await asStaff(AGENT);
    expect((await rpc<{ customer: { rating: unknown } }>("public.staff_customer_card($1)", [RENTER])).customer.rating).toEqual({ avg: 4.3, count: 4 });
  });
});

describe("trust and safety team", () => {
  const TRUST = "00000000-0000-4000-8000-000000000076";
  type Row = Record<string, unknown> & { id: string; status: string };
  const list = async (fn: string) => (await rpc<{ items: Row[] }>(`public.${fn}()`)).items;
  const restriction = async (user: string) => {
    await t.as("superuser");
    return (await t.db.query<Record<string, unknown>>("select status::text, expires_at, payouts_blocked, listings_hidden, warned_at from public.account_restrictions where user_id = $1", [user])).rows[0];
  };
  const flag = async (user = RENTER) => {
    await t.as("superuser");
    return t.one<string>("insert into public.risk_flags (user_id, signal, score) values ($1, 'Same card used on 3 new accounts', 92) returning id as r", [user]);
  };
  beforeEach(async () => {
    await t.as("superuser");
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values ('${TRUST}', 't1@ybuy.test', now())`);
    await t.db.query(`insert into public.staff_members (user_id, role, status, team, queues) values ('${TRUST}', 'agent', 'active', 'trust', '{safety}')`);
  });

  it("keeps the Trust & safety pages to that team (X8–X11)", async () => {
    const fns = ["staff_trust_flags()", "staff_trust_id_checks()", "staff_trust_reports()", "staff_trust_restrictions()"];
    for (const who of [AGENT, SUPERVISOR, ADMIN]) {
      await asStaff(who);
      for (const fn of fns) expect(await rpc(`public.${fn}`)).toMatchObject({ ok: false, code: "forbidden" });
    }
    await asStaff(TRUST);
    for (const fn of fns) expect(await rpc(`public.${fn}`)).toMatchObject({ ok: true });
    await asStaff(AGENT);
    expect(await rpc("public.staff_trust_flag_decide($1, 'dismiss', null, 'Same family')", [await flag()])).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("dismisses a flag, or restricts the account for one of the configured days (X8)", async () => {
    const first = await flag();
    const second = await flag(OTHER);
    await asStaff(TRUST);
    const before = await rpc<{ restrictDays: number[]; items: Row[] }>("public.staff_trust_flags()");
    expect(before.restrictDays).toEqual([7, 14, 30]);
    expect(before.items).toHaveLength(2);
    expect(await rpc("public.staff_trust_flag_decide($1, 'restrict', 9, 'Card shared across accounts')", [first])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_trust_flag_decide($1, 'restrict', 14, 'x')", [first])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_trust_flag_decide($1, 'restrict', 14, 'Card shared across accounts')", [first])).toMatchObject({ ok: true, status: "restricted" });
    expect(await rpc("public.staff_trust_flag_decide($1, 'dismiss', null, 'Already decided')", [first])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await rpc("public.staff_trust_flag_decide($1, 'dismiss', null, 'Same family, confirmed by phone')", [second])).toMatchObject({ ok: true, status: "dismissed" });
    const r = await restriction(RENTER);
    expect(r?.status).toBe("restricted");
    expect(new Date(String(r?.expires_at)).getTime() - Date.now()).toBeGreaterThan(13 * 86_400_000);
    expect(await restriction(OTHER)).toBeUndefined();
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'trust_flag_restricted'")).toBe(1);
  });

  it("approves, asks again for, and rejects ID checks that need a person (X9)", async () => {
    await t.as("superuser");
    const ids = [] as string[];
    for (const u of [RENTER, OTHER, OWNER]) {
      ids.push(await t.one<string>("insert into public.id_checks (user_id, document, issue) values ($1, 'Driver license', 'Name doesn’t match') returning id as r", [u]));
    }
    await asStaff(TRUST);
    expect(await list("staff_trust_id_checks")).toHaveLength(3);
    expect(await rpc("public.staff_trust_id_decide($1, 'approve', null)", [ids[0]])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_trust_id_decide($1, 'approve', 'Full name matches; short name on the account')", [ids[0]])).toMatchObject({ ok: true, status: "approved" });
    expect(await rpc("public.staff_trust_id_decide($1, 'retry', null)", [ids[1]])).toMatchObject({ ok: true, status: "pending" });
    expect(await rpc("public.staff_trust_id_decide($1, 'reject', 'Document appears altered')", [ids[2]])).toMatchObject({ ok: true, status: "rejected" });
    expect(await rpc("public.staff_trust_id_decide($1, 'reject', 'Document appears altered')", [ids[2]])).toMatchObject({ ok: false, code: "invalid_state" });
    expect((await list("staff_trust_id_checks")).find((i) => i.id === ids[1])).toMatchObject({ status: "pending", issue: "Waiting for a new photo" });
  });

  it("takes down what was reported, restricts a reported person, or closes with no action (X10)", async () => {
    await t.as("superuser");
    const user = (target_type: string, target_id: string, reason: string, reporter = OTHER) =>
      t.one<string>("insert into public.user_reports (reporter_id, target_type, target_id, reason) values ($1, $2, $3, $4) returning id as r", [reporter, target_type, target_id, reason]);
    const onListing = await user("listing", LISTING, "uses_my_photos");
    const onPerson = await user("person", RENTER, "harassment");
    const noAction = await user("person", OWNER, "other");
    await asStaff(TRUST);
    const reports = await rpc<{ restrictDays: number; items: Array<Row & { type: string; copyright: boolean }> }>("public.staff_trust_reports()");
    expect(reports.restrictDays).toBe(7);
    expect(reports.items.find((i) => i.id === onListing)).toMatchObject({ type: "Listing", copyright: true, status: "open" });
    expect(await rpc("public.staff_trust_report_decide('user', $1, 'remove', 'Valid copyright notice')", [onListing])).toMatchObject({ ok: true, status: "removed" });
    expect(await rpc("public.staff_trust_report_decide('user', $1, 'remove', 'Valid copyright notice')", [onListing])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await rpc("public.staff_trust_report_decide('user', $1, 'remove', 'Harassing messages')", [onPerson])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_trust_report_decide('user', $1, 'dismiss', 'Within the rules')", [noAction])).toMatchObject({ ok: true, status: "dismissed" });
    expect(await rpc("public.staff_trust_report_decide('user', $1, 'remove', 'x')", [noAction])).toMatchObject({ ok: false, code: "reason_required" });
    await t.as("superuser");
    expect(await t.one<string>("select status::text as r from public.listings where id = $1", [LISTING])).toBe("suspended");
    expect((await restriction(RENTER))?.status).toBe("restricted");
    expect(await restriction(OWNER)).toBeUndefined();
  });

  it("lifts a restriction now, sends a suspension lift for approval, and decides appeals (X11)", async () => {
    await t.as("superuser");
    await t.db.query(`insert into public.account_restrictions (user_id, status, reason, expires_at, set_by) values
      ($1, 'restricted', 'Unusual booking pattern', now() + interval '5 days', $3),
      ($2, 'suspended', 'Fraudulent damage claim', null, $4)`, [RENTER, OTHER, TRUST, SUPERVISOR]);
    await t.db.query("insert into public.account_appeals (user_id, message) values ($1, 'It was my brother’s account.')", [OTHER]);
    await asStaff(TRUST);
    const page = await rpc<{ lockoutMonths: number; items: Array<{ userId: string; status: string; appeal: { message: string } | null }> }>("public.staff_trust_restrictions()");
    expect(page.lockoutMonths).toBe(6);
    expect(page.items.map((i) => i.status)).toEqual(["suspended", "restricted"]);
    expect(page.items[0]!.appeal?.message).toContain("brother");
    expect(await rpc("public.staff_trust_restriction_lift($1, 'x')", [RENTER])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_trust_restriction_lift($1, 'Investigation found nothing')", [RENTER])).toMatchObject({ ok: true, needsApproval: false });
    expect((await restriction(RENTER))?.status).toBe("active");
    await asStaff(TRUST);
    expect(await rpc("public.staff_trust_restriction_lift($1, 'Investigation found nothing')", [RENTER])).toMatchObject({ ok: false, code: "not_found" });
    expect(await rpc("public.staff_trust_restriction_lift($1, 'Brother confirmed it')", [OTHER])).toMatchObject({ ok: true, needsApproval: true });
    expect(await rpc("public.staff_trust_restriction_lift($1, 'Brother confirmed it')", [OTHER])).toMatchObject({ ok: false, code: "already_pending" });
    expect((await restriction(OTHER))?.status).toBe("suspended");
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.approval_requests where kind = 'account_action' and status = 'pending'")).toBe(1);
    await asStaff(TRUST);
    expect(await rpc("public.staff_trust_appeal_decide($1, 'keep', 'Original decision stands')", [OTHER])).toMatchObject({ ok: true, needsApproval: false });
    expect((await restriction(OTHER))?.status).toBe("suspended");
    await asStaff(TRUST);
    expect(await rpc("public.staff_trust_appeal_decide($1, 'keep', 'Original decision stands')", [OTHER])).toMatchObject({ ok: false, code: "not_found" });
  });

  it("applies warnings and ID checks now and holds everything heavier for a supervisor (X11, A25)", async () => {
    const id = await newCase({ assignee: TRUST });
    const person = async () => {
      await asStaff(TRUST);
      return (await rpc<{ people: Array<Record<string, unknown>> }>("public.staff_case_detail($1)", [id])).people[0]!;
    };
    const act2 = (who: string, status: string, pay = false, hide = false, idc = false, reason = "Card shared across accounts", user = RENTER) =>
      asStaff(who).then(() => rpc("public.staff_account_action($1, $2, $3, $4, $5, $6, $7, true)", [id, user, status, pay, hide, idc, reason]));

    expect(await act2(TRUST, "active")).toMatchObject({ ok: false, code: "no_change" });
    expect(await act2(TRUST, "warned", false, false, true, "x")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await act2(TRUST, "warned", false, false, true, "Asked a renter to pay by Zelle", OTHER)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await act2(TRUST, "warned", false, false, true, "Asked a renter to pay by Zelle")).toMatchObject({ ok: true, applied: ["warned", "ID check requested"], pending: [] });
    expect(await person()).toMatchObject({ warned: true, idCheck: true, status: "active", pending: null });

    expect(await act2(TRUST, "suspended", true, true, true)).toMatchObject({ ok: true, applied: [], pending: ["suspended", "payouts blocked", "listings hidden"] });
    expect((await restriction(RENTER))?.status).toBe("active");
    expect((await restriction(RENTER))?.payouts_blocked).toBe(false);
    expect(await person()).toMatchObject({ pending: { changes: ["suspended", "payouts blocked", "listings hidden"] } });
    expect(await act2(TRUST, "restricted", true, true, true)).toMatchObject({ ok: false, code: "already_pending" });
    expect(await act2(TRUST, "warned", false, false, false, "Clearing the ID request")).toMatchObject({ ok: true, applied: ["ID check removed"] });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.approval_requests where kind = 'account_action' and status = 'pending' and entity_id = $1", [RENTER])).toBe(1);

    expect(await act2(SUPERVISOR, "suspended", true, false, false, "Fraud confirmed")).toMatchObject({ ok: true, pending: [] });
    expect(await restriction(RENTER)).toMatchObject({ status: "suspended", payouts_blocked: true, listings_hidden: false });
    expect(await act2(ADMIN, "active")).toMatchObject({ ok: false, code: "forbidden" });

    await t.as("superuser");
    await t.db.query("update public.listings set status = 'paused' where id = $1", [LISTING]);
    const ownerCase = await newCase({ assignee: TRUST, user_id: OWNER });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_account_action($1, $2, 'active', false, true, false, 'Hidden while we check the photos', true)", [ownerCase, OWNER])).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<string>("select status::text as r from public.listings where id = $1", [LISTING])).toBe("suspended");
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_account_action($1, $2, 'active', false, false, false, 'Photos are fine', true)", [ownerCase, OWNER])).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<string>("select status::text as r from public.listings where id = $1", [LISTING])).toBe("paused");
  });
});

describe("supervisor app", () => {
  const AGENT2 = "00000000-0000-4000-8000-000000000077";
  type Item = { id: string; kind: string; canDecide: boolean; why: string | null; changes: string[] | null; caseCode: string | null };
  type Approvals = { limitCents: number; items: Item[]; appeals: Array<{ kind: string; id: string; canDecide: boolean; why: string | null; originalBy: string | null }> };
  beforeEach(async () => {
    await t.as("superuser");
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values ('${AGENT2}', 'a2@ybuy.test', now())`);
    await t.db.query(`insert into public.staff_members (user_id, role, status, team, queues) values ('${AGENT2}', 'agent', 'active', 'support', '{general}')`);
  });
  const approvals = async (who: string) => {
    await asStaff(who);
    return rpc<Approvals>("public.staff_my_approvals()");
  };
  const request = async (kind: string, entity: string, cents: number | null, by: string, extra = "null") => {
    await t.as("superuser");
    return t.one<string>(`insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason, payload)
      values ($1, 'x', $2, $3, $4, 'Needs a second pair of eyes', ${extra}::jsonb) returning id as r`, [kind, entity, cents, by]);
  };
  const dispute = async (cents: number) => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    await t.db.query("update public.staff_members set refund_limit_cents = 500 where user_id = $1", [AGENT]);
    const d = await t.one<string>(`insert into public.disputes (booking_id, opened_by, side, subject, description, requested_cents)
      values ($1, $2, 'renter', 'Never worked', 'Refund please', $3) returning id as r`, [booking, RENTER, cents]);
    const id = await t.one<string>("select id as r from public.support_requests where dispute_id = $1", [d]);
    await t.db.query("update public.support_requests set queue = 'disputes' where id = $1", [id]);
    await take(AGENT, id);
    await act(AGENT, id, "decision", { outcome: "refund_renter", amountCents: cents, reasonCode: "not_working", note: "Didn't start" });
    await t.as("superuser");
    const req = await t.one<string>("select id as r from public.approval_requests where kind = 'dispute_payout' and entity_id = $1", [d]);
    return { id, req, d };
  };

  it("keeps the supervisor pages away from agents (S1–S5)", async () => {
    await asStaff(AGENT);
    for (const fn of ["staff_my_approvals()", "staff_triage_list()", "staff_team_overview()", "staff_account_action_decide(gen_random_uuid(), true, 'ok')",
      "staff_appeal_decide('case', gen_random_uuid(), 'keep', 'Fine by me')", "staff_team_member_save(gen_random_uuid(), 5, null, '{}', '{}', 'Because')"]) {
      expect(await rpc(`public.${fn}`)).toMatchObject({ ok: false, code: "forbidden" });
    }
  });

  it("lists every kind of waiting request with whether you can decide it (S5)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    const small = await request("refund", booking, 50000, AGENT);
    const big = await request("refund", booking, 150000, AGENT);
    const cfg = await request("config_change", "fees", null, AGENT2);
    const own = await request("refund", booking, 100, SUPERVISOR);
    const acct = await request("account_action", RENTER, null, AGENT,
      `'{"want":{"status":"restricted","payoutsBlocked":false,"listingsHidden":false},"changes":["restricted"],"notify":true,"caseId":null}'`);
    const sup = await approvals(SUPERVISOR);
    expect(sup.limitCents).toBe(100000);
    expect(Object.fromEntries(sup.items.map((i) => [i.id, [i.canDecide, i.why]]))).toEqual({
      [small]: [true, null], [big]: [false, "over_limit"], [cfg]: [false, "admin_only"], [own]: [false, "own"], [acct]: [true, null],
    });
    expect(sup.items.find((i) => i.id === acct)?.changes).toEqual(["restricted"]);
    const adm = await approvals(ADMIN);
    expect(adm.items.filter((i) => i.canDecide).map((i) => i.id).sort()).toEqual([acct, big, cfg, own, small].sort());
  });

  it("approves a refund up to the supervisor's limit and refuses above it and your own (S5)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    const small = await request("refund", booking, 500, AGENT);
    const big = await request("refund", booking, 150000, AGENT);
    const own = await request("refund", booking, 500, SUPERVISOR);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [big])).toMatchObject({ ok: false, code: "over_limit" });
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [own])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await rpc("public.staff_finance_refund_decide($1, true, null)", [small])).toMatchObject({ ok: true, status: "approved" });
  });

  it("approves or returns an agent's dispute decision, and the dispute follows (S5)", async () => {
    const first = await dispute(1000);
    await asStaff(SUPERVISOR);
    const list = await rpc<Approvals>("public.staff_my_approvals()");
    expect(list.items.find((i) => i.id === first.req)).toMatchObject({ kind: "dispute_payout", canDecide: true });
    expect(await rpc("public.staff_decide_money_approval($1, true, 'Photos back it up', 'dispute_decision')", [first.req])).toMatchObject({ ok: true, status: "approved" });
    expect(await caseOf(first.id)).toMatchObject({ stage: "resolved" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_decide_money_approval($1, true, 'Again', 'dispute_decision')", [first.req])).toMatchObject({ ok: false, code: "not_pending" });
  });

  it("returns a declined dispute decision to the agent with the reason (S5)", async () => {
    const d = await dispute(1000);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_decide_money_approval($1, false, 'Need a clearer photo of the chuck', 'dispute_decision')", [d.req])).toMatchObject({ ok: true, status: "denied" });
    expect(await caseOf(d.id)).toMatchObject({ stage: "under_review", decision: null });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like '%returned%'", [AGENT])).toBe(1);
  });

  it("applies an agent's account request when approved, and tells the agent either way (S5)", async () => {
    const id = await newCase({ assignee: AGENT });
    await asStaff(AGENT);
    expect(await rpc("public.staff_account_action($1, $2, 'suspended', true, false, false, 'Repeated off-platform payment requests', true)", [id, RENTER]))
      .toMatchObject({ ok: true, pending: ["suspended", "payouts blocked"] });
    const [item] = (await approvals(SUPERVISOR)).items;
    expect(item).toMatchObject({ kind: "account_action", canDecide: true, changes: ["suspended", "payouts blocked"] });
    await asStaff(AGENT);
    expect(await rpc("public.staff_account_action_decide($1, true, null)", [item!.id])).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_account_action_decide($1, true, 'Fraud confirmed on the case')", [item!.id])).toMatchObject({ ok: true, status: "approved" });
    await t.as("superuser");
    expect((await t.db.query("select status::text, payouts_blocked from public.account_restrictions where user_id = $1", [RENTER])).rows[0])
      .toMatchObject({ status: "suspended", payouts_blocked: true });
    expect(await t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like '%approved%'", [AGENT])).toBe(1);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_account_action_decide($1, true, 'Fraud confirmed on the case')", [item!.id])).toMatchObject({ ok: false, code: "invalid_state" });

    const second = await newCase({ assignee: AGENT, user_id: OTHER });
    await asStaff(AGENT);
    await rpc("public.staff_account_action($1, $2, 'restricted', false, true, false, 'Photos look edited', true)", [second, OTHER]);
    const waiting = (await approvals(SUPERVISOR)).items.find((i) => i.kind === "account_action")!;
    expect(await rpc("public.staff_account_action_decide($1, false, null)", [waiting.id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_account_action_decide($1, false, 'Not enough yet')", [waiting.id])).toMatchObject({ ok: true, status: "denied" });
    await t.as("superuser");
    expect(await t.db.query("select 1 from public.account_restrictions where user_id = $1", [OTHER])).toMatchObject({ rows: [] });
    const own = await request("account_action", OTHER, null, SUPERVISOR, `'{"want":{"status":"active"},"changes":["Lift"],"notify":false}'`);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_account_action_decide($1, true, 'x')", [own])).toMatchObject({ ok: false, code: "own_request" });
  });

  it("keeps the money path away from account requests", async () => {
    const id = await request("account_action", RENTER, null, AGENT, `'{"want":{"status":"restricted"},"changes":["restricted"]}'`);
    await asStaff(ADMIN);
    expect(await rpc("public.staff_decide_approval($1, true, 'Fine')", [id])).toMatchObject({ ok: false, code: "use_account_action" });
  });

  it("decides appeals only when you did not make the original decision (S5)", async () => {
    await t.as("superuser");
    await t.db.query(`insert into public.account_restrictions (user_id, status, reason, expires_at, set_by) values
      ($1, 'suspended', 'Fraudulent damage claim', null, $3), ($2, 'restricted', 'Unusual pattern', now() + interval '5 days', $4)`,
      [RENTER, OTHER, SUPERVISOR, AGENT]);
    await t.db.query("insert into public.account_appeals (user_id, message) values ($1, 'Not me'), ($2, 'Please lift')", [RENTER, OTHER]);
    const list = await approvals(SUPERVISOR);
    const mine = list.appeals.find((a) => a.canDecide === false)!;
    const other = list.appeals.find((a) => a.canDecide)!;
    expect(mine).toMatchObject({ kind: "account", why: "own_decision" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_appeal_decide('account', $1, 'keep', 'Original stands')", [mine.id])).toMatchObject({ ok: false, code: "own_decision" });
    expect(await rpc("public.staff_appeal_decide('account', $1, 'keep', 'x')", [other.id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_appeal_decide('account', $1, 'change', 'Pattern was a family account')", [other.id])).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<string>("select status::text as r from public.account_restrictions where user_id = $1", [OTHER])).toBe("active");
    await asStaff(ADMIN);
    expect(await rpc("public.staff_appeal_decide('account', $1, 'keep', 'Original decision stands')", [mine.id])).toMatchObject({ ok: true });
  });

  it("closes or reopens a case appeal, never for the original decider (S5)", async () => {
    const make = async (decider: string) => {
      const id = await newCase({ assignee: AGENT });
      await t.as("superuser");
      await t.db.query(`update public.support_requests set stage = 'appeal_review',
        decision = jsonb_build_object('outcome', 'refund_renter', 'amountCents', 1000, 'by', $2::text, 'state', 'done'),
        appeal = jsonb_build_object('by', $3::text, 'byName', 'Maya L.', 'reason', 'The photos were old', 'at', now()) where id = $1`, [id, decider, RENTER]);
      return id;
    };
    const mine = await make(SUPERVISOR);
    const theirs = await make(AGENT);
    const again = await make(AGENT);
    const list = await approvals(SUPERVISOR);
    expect(list.appeals.filter((a) => a.kind === "case").map((a) => a.canDecide).sort()).toEqual([false, true, true]);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_appeal_decide('case', $1, 'keep', 'Original stands')", [mine])).toMatchObject({ ok: false, code: "own_decision" });
    expect(await rpc("public.staff_appeal_decide('case', $1, 'keep', 'The evidence supports the decision')", [theirs])).toMatchObject({ ok: true });
    expect(await caseOf(theirs)).toMatchObject({ stage: "closed" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_appeal_decide('case', $1, 'change', 'New photos change the picture')", [again])).toMatchObject({ ok: true });
    expect(await caseOf(again)).toMatchObject({ stage: "under_review", assignee: SUPERVISOR });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_appeal_decide('case', $1, 'keep', 'Once more')", [theirs])).toMatchObject({ ok: false, code: "not_found" });
  });

  it("lists triage cases with a suggested queue and tells the customer when one is sent on (S2)", async () => {
    const id = await newCase({ category: "Other", topic: "Not sure", message: "Something odd happened" });
    await asStaff(SUPERVISOR);
    const page = await rpc<{ mode: string; items: Array<{ case: { id: string; triageReasons: string[] }; message: string; suggested: string }>;
      queues: Array<{ id: string; next: string | null }> }>("public.staff_triage_list()");
    expect(page.mode).toBe("unclear");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ message: "Something odd happened", suggested: "general", case: { id } });
    expect(page.items[0]!.case.triageReasons).toEqual(["Customer picked “Other”"]);
    expect(page.queues.find((q) => q.id === "general")?.next).toBe(AGENT);
    expect(await rpc("public.staff_case_action($1, 'triage', jsonb_build_object('queue', 'general', 'assignee', $2::text), 'Plain question')", [id, AGENT]))
      .toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.notifications where user_id = $1 and payload ->> 'template' = 'Request update'", [RENTER])).toBe(1);
    const other = await newCase({ category: "Booking" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_case_action($1, 'transfer', '{\"queue\":\"payments\"}', 'Money question')", [other])).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.notifications where user_id = $1 and payload ->> 'template' = 'Request update'", [RENTER])).toBe(1);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_cases_bulk($1, 'transfer', '{\"queue\":\"general\",\"notify\":true}', 'Back to general')", [`{${other}}`])).toMatchObject({ ok: true, done: 1 });
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.notifications where user_id = $1 and payload ->> 'template' = 'Request update'", [RENTER])).toBe(2);
  });

  it("shows the team with load, skills and coverage, and lets a supervisor edit direct reports only (S10–S12)", async () => {
    await t.as("superuser");
    await t.db.query("update public.staff_members set manager_id = $1, skills = '{\"general\": 3}' where user_id = $2", [SUPERVISOR, AGENT]);
    await newCase({ assignee: AGENT, category: "Booking" });
    await asStaff(SUPERVISOR);
    const team = await rpc<{ people: Array<{ userId: string; load: number; directReport: boolean; skills: Record<string, number>; cases: Array<{ queue: string }> }>;
      unassigned: Array<{ id: string; count: number }>;
      queues: Array<{ id: string; skilled: number; availableSkilled: number }> }>("public.staff_team_overview()");
    expect(team.people.find((p) => p.userId === AGENT)).toMatchObject({ load: 1, directReport: true, skills: { general: 3 } });
    expect(team.people.find((p) => p.userId === AGENT2)?.directReport).toBe(false);
    expect(team.queues.find((q) => q.id === "general")).toMatchObject({ skilled: 1, availableSkilled: 1 });
    expect(team.queues.map((q) => q.id)).not.toContain("triage");
    expect(team.people.find((p) => p.userId === AGENT)?.cases[0]).toMatchObject({ queue: expect.any(String) });
    expect(team.unassigned.map((q) => q.id)).toContain("triage");
    await t.as("superuser");
    await t.db.query("update public.staff_members set skills = '{\"general\": 1}' where user_id = $1", [AGENT2]);
    await asStaff(SUPERVISOR);
    const learner = await rpc<{ queues: Array<{ id: string; skilled: number }> }>("public.staff_team_overview()");
    expect(learner.queues.find((q) => q.id === "general")?.skilled).toBe(1);

    const save = (user: string, cap: number, queues = "{general,payments}", skills = '{"general":3,"payments":1}', reason = "Covering payments this month") =>
      rpc("public.staff_team_member_save($1, $2, '9–5 CT', $3, $4::jsonb, $5)", [user, cap, queues, skills, reason]);
    expect(await save(AGENT2, 10)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await save(AGENT, 0)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(AGENT, 10, "{nope}")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(AGENT, 10, "{general}", '{"general":9}')).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(AGENT, 10, "{general}", '{"general":3}', "x")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await save(AGENT, 10)).toMatchObject({ ok: true });
    await t.as("superuser");
    expect((await t.db.query("select capacity, shift, queues, skills from public.staff_members where user_id = $1", [AGENT])).rows[0])
      .toMatchObject({ capacity: 10, shift: "9–5 CT", queues: ["general", "payments"], skills: { general: 3, payments: 1 } });
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'team_member_changed' and result = 'ok'")).toBe(1);
    await asStaff(ADMIN);
    expect(await save(AGENT2, 8)).toMatchObject({ ok: true });
  });

  it("adds recent staff activity to the overview (S1)", async () => {
    const id = await newCase({ category: "Booking" });
    await take(AGENT, id);
    await act(AGENT, id, "stage", { stage: "under_review" });
    await asStaff(SUPERVISOR);
    const ov = await rpc<{ recent: Array<{ caseCode: string; text: string }> }>("public.staff_support_overview()");
    expect(ov.recent[0]!.text).toContain("Status set to under review");
  });

  it("counts pending appeals with approvals in the sidebar and overview, and shows each requester's limit (S1, S5)", async () => {
    const booking = await book(t);
    await confirm(t, booking);
    await t.as("superuser");
    await request("refund", booking, 50000, AGENT);
    await t.db.query("insert into public.account_restrictions (user_id, status, reason, set_by) values ($1, 'suspended', 'Fraud', $2)", [RENTER, AGENT]);
    await t.db.query("insert into public.account_appeals (user_id, message) values ($1, 'Not me')", [RENTER]);
    const id = await newCase({ assignee: AGENT });
    await t.db.query(`update public.support_requests set stage = 'appeal_review',
      decision = jsonb_build_object('outcome', 'refund_renter', 'amountCents', 1000, 'by', $2::text, 'state', 'done'),
      appeal = jsonb_build_object('by', $3::text, 'byName', 'Maya L.', 'reason', 'Old photos', 'at', now()) where id = $1`, [id, AGENT, RENTER]);
    await asStaff(SUPERVISOR);
    expect((await rpc<{ counts: { approvals: number } }>("public.staff_app_frame('supervisor')")).counts.approvals).toBe(3);
    expect((await rpc<{ counts: { approvals: number } }>("public.staff_support_overview()")).counts.approvals).toBe(3);
    const list = await rpc<{ items: Array<{ requesterLimitCents: number | null }>; appeals: Array<{ kind: string; reviewer?: string | null }> }>("public.staff_my_approvals()");
    expect(list.items[0]!.requesterLimitCents).toBe(20000);
    expect(list.appeals.find((a) => a.kind === "case")?.reviewer).not.toBeUndefined();
  });

  it("sets a teammate away after their cases are handed over with the bulk assign (S10)", async () => {
    const mine = await newCase({ assignee: AGENT, category: "Booking" });
    await asStaff(AGENT);
    expect(await rpc("public.staff_set_member_available($1, false, null)", [AGENT2])).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_cases_bulk($1, 'assign', jsonb_build_object('assignee', $2::text), 'Handed over: Priya is away')", [`{${mine}}`, AGENT2]))
      .toMatchObject({ ok: true, done: 1, failed: 0 });
    expect(await rpc("public.staff_set_member_available($1, false, '1 case handed over')", [AGENT])).toMatchObject({ ok: true, available: false });
    expect(await rpc("public.staff_set_member_available($1, null, null)", [AGENT])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_set_member_available($1, false, null)", [ADMIN])).toMatchObject({ ok: false, code: "forbidden" });
    expect(await caseOf(mine)).toMatchObject({ assignee: AGENT2 });
    await t.as("superuser");
    expect(await t.one<boolean>("select available as r from public.staff_members where user_id = $1", [AGENT])).toBe(false);
    expect(await t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like '%set you to away%'", [AGENT])).toBe(1);
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'member_availability_changed' and result = 'ok'")).toBe(1);
  });

  it("lets a supervisor invite a support agent onto their own team, and nobody else (S11)", async () => {
    await t.as("superuser");
    const NEWBIE = "00000000-0000-4000-8000-000000000078";
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values ('${NEWBIE}', 'newbie@ybuy.test', now())`);
    const invite = (email = "Newbie@ybuy.test", queues = "{general,callbacks}") =>
      rpc("public.staff_invite_member($1, 'Nia Newbie', 'Support agent', $2)", [email, queues]);
    await asStaff(AGENT);
    expect(await invite()).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(ADMIN);
    expect(await invite()).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await invite("nobody@ybuy.test")).toMatchObject({ ok: false, code: "user_not_found" });
    expect(await invite("not an email")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("newbie@ybuy.test", "{}")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("newbie@ybuy.test", "{triage}")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("newbie@ybuy.test", "{payments}")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("a@ybuy.test")).toMatchObject({ ok: false, code: "already_staff" });
    expect(await invite()).toMatchObject({ ok: true, userId: NEWBIE });
    expect(await invite()).toMatchObject({ ok: false, code: "already_staff" });
    await t.as("superuser");
    expect((await t.db.query("select role, status, team, manager_id, invited_by, queues, title, refund_limit_cents from public.staff_members where user_id = $1", [NEWBIE])).rows[0])
      .toMatchObject({ role: "agent", status: "invited", team: "support", manager_id: SUPERVISOR, invited_by: SUPERVISOR, queues: ["general", "callbacks"], title: "Support agent", refund_limit_cents: 20000 });
    expect(await t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like '%invited Nia Newbie%'", [ADMIN])).toBe(1);
    await asStaff(NEWBIE);
    expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    const team = await rpc<{ people: Array<{ userId: string; status: string }> }>("public.staff_team_overview()");
    expect(team.people.find((p) => p.userId === NEWBIE)?.status).toBe("invited");
  });

  const closedCase = async (assignee = AGENT) => {
    const id = await newCase({ assignee, category: "Booking" });
    await t.as("superuser");
    await t.db.query("update public.support_requests set stage = 'resolved' where id = $1", [id]);
    return id;
  };
  const alertsFor = async (user: string, like: string) => {
    await t.as("superuser");
    return t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like $2", [user, like]);
  };

  it("scores closed cases once, alerts the agent and keeps coaching plans (X12)", async () => {
    const id = await closedCase();
    const open = await newCase({ assignee: AGENT });
    await asStaff(AGENT);
    expect(await rpc("public.staff_quality_overview()")).toMatchObject({ ok: false, code: "forbidden" });
    expect(await rpc("public.staff_quality_review_save($1, 4, 4, 4, 4, 'Nice')", [id])).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    const before = await rpc<{ ready: Array<{ id: string }> }>("public.staff_quality_overview()");
    expect(before.ready.map((r) => r.id)).toEqual([id]);
    const save = (ticket: string, acc = 4, note = "Clear reply; confirm the pickup time next time.") =>
      rpc("public.staff_quality_review_save($1, $2, 3, 4, 3, $3)", [ticket, acc, note]);
    expect(await save(open)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(id, 5)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(id, 4, " ")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(id)).toMatchObject({ ok: true });
    expect(await save(id)).toMatchObject({ ok: false, code: "invalid_state" });
    const after = await rpc<{ ready: unknown[]; reviews: Array<{ publicCode: string; acknowledged: boolean }>; agents: Array<{ userId: string; reviews: number; average: number | null }> }>("public.staff_quality_overview()");
    expect(after.ready).toHaveLength(0);
    expect(after.reviews[0]).toMatchObject({ acknowledged: false });
    expect(after.agents.find((a) => a.userId === AGENT)).toMatchObject({ reviews: 1, average: 3.5 });
    expect(await alertsFor(AGENT, "New quality review on %")).toBe(1);
    await asStaff(AGENT);
    expect((await rpc<{ reviews: unknown[] }>("public.staff_my_performance()")).reviews).toHaveLength(1);

    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_coaching_plan_save($1, 'Cut first-reply time to 2 hours', null)", [ADMIN])).toMatchObject({ ok: false, code: "invalid_request" });
    const plan = await rpc<{ ok: boolean; id: string }>("public.staff_coaching_plan_save($1, 'Cut first-reply time to 2 hours', current_date + 14)", [AGENT]);
    expect(plan.ok).toBe(true);
    expect(await rpc("public.staff_coaching_note($1, 'Practised saved replies', 101)", [plan.id])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_coaching_note($1, 'Practised saved replies', 40)", [plan.id])).toMatchObject({ ok: true });
    const ov = await rpc<{ plans: Array<{ progress: number; lastNote: string }> }>("public.staff_quality_overview()");
    expect(ov.plans[0]).toMatchObject({ progress: 40, lastNote: "Practised saved replies" });
    expect(await alertsFor(AGENT, "New coaching %")).toBe(2);
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action in ('quality_reviewed', 'coaching_plan_created', 'coaching_note_added') and result = 'ok'")).toBe(3);
  });

  it("edits shifts, reads coverage and decides time off (X13)", async () => {
    await asStaff(SUPERVISOR);
    const first = await rpc<{ today: number }>("public.staff_schedule_overview()");
    const shift = (user: string, day: number, value: string) => rpc("public.staff_shift_save($1, $2, $3)", [user, day, value]);
    await asStaff(AGENT);
    expect(await shift(AGENT, first.today, "9–5")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await shift(AGENT, first.today, "7–3")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await shift(AGENT, 7, "9–5")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await shift(ADMIN, first.today, "9–5")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await shift(AGENT, first.today, "")).toMatchObject({ ok: false, code: "no_change" });
    expect(await shift(AGENT, first.today, "9–5")).toMatchObject({ ok: true });
    expect(await shift(AGENT, first.today, "9–5")).toMatchObject({ ok: false, code: "no_change" });
    const view = await rpc<{ people: Array<{ userId: string; days: Array<{ shift: string; timeOff: boolean }> }>; coverage: Array<{ hour: number; staffed: number; expected: number }> }>("public.staff_schedule_overview()");
    expect(view.people.find((p) => p.userId === AGENT)!.days[first.today]).toMatchObject({ shift: "9–5", timeOff: false });
    expect(view.people.map((p) => p.userId)).not.toContain(ADMIN);
    expect(view.coverage.find((c) => c.hour === 10)?.staffed).toBe(1);
    expect(await alertsFor(AGENT, "Your % shift changed to 9–5")).toBe(1);

    const ask = (from: string, to: string, why = "Family event") => rpc<{ ok: boolean; id: string }>("public.staff_time_off_request($1::date, $2::date, $3)", [from, to, why]);
    await asStaff(ADMIN);
    expect(await ask("2030-01-02", "2030-01-03")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(AGENT);
    expect(await ask("2030-01-05", "2030-01-03")).toMatchObject({ ok: false, code: "invalid_request" });
    const req = await rpc<{ ok: boolean; id: string }>("public.staff_time_off_request(current_date - 1, current_date + 1, 'Family event')");
    expect(req.ok).toBe(true);
    expect(await rpc("public.staff_time_off_decide($1, true, null)", [req.id])).toMatchObject({ ok: false, code: "forbidden" });
    expect(await alertsFor(SUPERVISOR, "%asked for time off%")).toBe(1);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_time_off_decide($1, false, 'x')", [req.id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_time_off_decide($1, true, null)", [req.id])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_time_off_decide($1, true, null)", [req.id])).toMatchObject({ ok: false, code: "not_pending" });
    const covered = await rpc<{ people: Array<{ userId: string; days: Array<{ timeOff: boolean }> }>; coverage: Array<{ hour: number; staffed: number }>; timeOff: Array<{ status: string }> }>("public.staff_schedule_overview()");
    expect(covered.people.find((p) => p.userId === AGENT)!.days[first.today]!.timeOff).toBe(true);
    expect(covered.coverage.find((c) => c.hour === 10)?.staffed).toBe(0);
    expect(covered.timeOff[0]!.status).toBe("approved");
    expect(await alertsFor(AGENT, "Time off approved%")).toBe(1);

    await asStaff(SUPERVISOR);
    const own = await rpc<{ id: string }>("public.staff_time_off_request(current_date + 20, current_date + 21, 'Trip')");
    expect(await rpc("public.staff_time_off_decide($1, true, null)", [own.id])).toMatchObject({ ok: false, code: "own_request" });
    await asStaff(AGENT2);
    const other = await ask("2030-02-01", "2030-02-02");
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_time_off_decide($1, false, 'Two people are already off that week')", [other.id])).toMatchObject({ ok: true });
    expect(await alertsFor(AGENT2, "Time off declined: Two people%")).toBe(1);
  });

  it("posts announcements for a team and ends them (X14)", async () => {
    const post = (title: string, audience: string, hours = 72) =>
      rpc<{ ok: boolean; id: string }>("public.staff_announcement_save($1, 'Support is closed Dec 25.', $2, $3)", [title, audience, hours]);
    await asStaff(AGENT);
    expect(await post("Holiday hours", "all")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await post("", "all")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await post("Holiday hours", "everyone")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await post("Holiday hours", "all", 5)).toMatchObject({ ok: false, code: "invalid_request" });
    const all = await post("Holiday hours", "all");
    await post("Month-end close", "finance");
    expect((await rpc<{ items: unknown[] }>("public.staff_announcements_list()")).items).toHaveLength(2);
    await asStaff(AGENT);
    const mine = await rpc<{ announcements: Array<{ title: string }> }>("public.staff_my_work()");
    expect(mine.announcements.map((a) => a.title)).toEqual(["Holiday hours"]);
    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_announcement_end($1)", [all.id])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_announcement_end($1)", [all.id])).toMatchObject({ ok: false, code: "not_found" });
    await asStaff(AGENT);
    expect((await rpc<{ announcements: unknown[] }>("public.staff_my_work()")).announcements).toHaveLength(0);
  });

  it("reports on the team, lists messages sent to customers and the activity log (S14–S16)", async () => {
    const id = await closedCase();
    await t.as("superuser");
    await t.db.query("insert into public.support_surveys (ticket_id, user_id, score, comment, responded_at) values ($1, $2, 5, 'Fast and kind', now())", [id, RENTER]);
    await t.db.query(`insert into public.notifications (user_id, type, payload) values ($1, 'support_reply',
      jsonb_build_object('title', 'New reply · CS-1', 'body', 'We refunded the deposit.', 'template', 'New reply', 'ticketCode', 'CS-1'))`, [RENTER]);
    await asStaff(AGENT);
    for (const call of ["staff_reports(30)", "staff_messages_list()", "staff_audit_list(null)"]) {
      expect(await rpc(`public.${call}`)).toMatchObject({ ok: false, code: "forbidden" });
    }
    await asStaff(SUPERVISOR);
    const rep = await rpc<{ resolved: number; slaPct: number; satisfaction: number; open: number; comments: Array<{ comment: string }>;
      categories: Array<{ category: string; count: number }>; people: Array<{ userId: string; resolved: number; rating: number | null }> }>("public.staff_reports(30)");
    expect(rep).toMatchObject({ ok: true, resolved: 1, slaPct: 100, satisfaction: 5 });
    expect(rep.comments).toEqual([expect.objectContaining({ comment: "Fast and kind" })]);
    expect(rep.categories[0]).toMatchObject({ category: "Booking", count: 1 });
    expect(rep.people.find((p) => p.userId === AGENT)).toMatchObject({ resolved: 1, rating: 5 });
    const csv = await rpc<{ items: Array<{ code: string; stream: string; rating: number | null; assignee: string | null }> }>("public.staff_cases_export(30)");
    expect(csv.items).toEqual([expect.objectContaining({ stream: "help", rating: 5 })]);
    await asStaff(AGENT);
    expect(await rpc("public.staff_cases_export(30)")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);

    const msgs = await rpc<{ items: Array<{ caseCode: string; template: string; channels: string; status: string }> }>("public.staff_messages_list()");
    expect(msgs.items[0]).toMatchObject({ caseCode: "CS-1", template: "New reply", channels: "In app", status: "Sent" });
    await t.as("superuser");
    await t.db.query("update public.notifications set read_at = now()");
    await asStaff(ADMIN);
    expect((await rpc<{ items: Array<{ status: string }> }>("public.staff_messages_list()")).items[0]!.status).toBe("Opened");

    const log = await rpc<{ items: Array<{ id: number; action: string; who: string }>; hasMore: boolean }>("public.staff_audit_list(null)");
    expect(log.items.length).toBeGreaterThan(0);
    expect(log.items[0]!.id).toBeGreaterThan(log.items.at(-1)!.id);
    expect(log.hasMore).toBe(false);
    const older = await rpc<{ items: Array<{ id: number }> }>("public.staff_audit_list($1)", [log.items.at(-1)!.id]);
    expect(older.items).toHaveLength(0);
  });

  it("sends requests to admin, alerts the Admins, and shows them to supervisors (X15)", async () => {
    const send = (kind: string, title = "Allow partial refunds when an owner is late", why = "It comes up weekly.") =>
      rpc("public.staff_admin_request_create($1, $2, $3)", [kind, title, why]);
    await asStaff(AGENT);
    expect(await send("policy")).toMatchObject({ ok: false, code: "forbidden" });
    expect(await rpc("public.staff_admin_requests_list()")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(SUPERVISOR);
    expect(await send("other")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send("bug", " ")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send("policy")).toMatchObject({ ok: true });
    const list = await rpc<{ items: Array<{ code: string; kind: string; status: string; from: string }> }>("public.staff_admin_requests_list()");
    expect(list.items).toEqual([expect.objectContaining({ code: "AR-1", kind: "policy", status: "sent" })]);
    expect(await alertsFor(ADMIN, "%sent a request to admin%")).toBe(1);
    await asStaff(ADMIN);
    expect((await rpc<{ items: unknown[] }>("public.staff_admin_requests_list()")).items).toHaveLength(1);
  });
});
describe("admin app", () => {
  const NEW_PERSON = "00000000-0000-4000-8000-000000000081";
  const NEW_BOSS = "00000000-0000-4000-8000-000000000082";
  const alertCount = async (user: string, like: string) => {
    await t.as("superuser");
    return t.one<number>("select count(*)::int as r from public.staff_alerts where staff_id = $1 and text like $2", [user, like]);
  };
  const audited = async (action: string, result = "ok") => {
    await t.as("superuser");
    return t.one<number>("select count(*)::int as r from public.admin_audit_log where action = $1 and result = $2", [action, result]);
  };
  const REASON = "Agreed at the Monday staff meeting";

  it("keeps every Admin page and setting to Admins (D1–D12)", async () => {
    const calls = ["staff_admin_overview()", "staff_admin_analytics(30)", "staff_support_config()", "staff_routing_overview()",
      "staff_admin_people()", "staff_saved_replies_list()", "staff_templates_list()",
      `staff_support_config_save('cases', '{"appealDays": 9}'::jsonb, '${REASON}')`,
      `staff_holiday_save(current_date + 400, 'Founders Day', false, '${REASON}')`,
      `staff_category_routes_save('{"Booking": "disputes"}'::jsonb, '${REASON}')`,
      `staff_member_update('${AGENT}', '{"title": "Lead"}'::jsonb, '${REASON}')`,
      `staff_member_access('${AGENT}', false, '${REASON}')`,
      `staff_saved_reply_save(null, 'Hi', 'Hello', 'none', false, '${REASON}')`,
      `staff_template_save('no_show', 'x', 'y', null, '${REASON}')`,
      `staff_admin_request_done('${AGENT}', '${REASON}')`,
      "staff_admin_invite('x@ybuy.test', 'X', null, 'agent', 'support', null, null, '{}')"];
    for (const who of [AGENT, SUPERVISOR]) {
      await asStaff(who);
      for (const call of calls) expect(await rpc(`public.${call}`), call).toMatchObject({ ok: false, code: "forbidden" });
    }
    await t.as("authenticated", RENTER);
    expect(await rpc("public.staff_admin_overview()")).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("reads the overview and analytics, and lists recent setting changes (D1, D2)", async () => {
    await newCase({ category: "Booking" });
    await asStaff(ADMIN);
    const first = await rpc<{ open: number; members: number; staffTotal: number; takeRateBps: number; days: unknown[]; queues: Array<{ id: string; open: number }>; changes: unknown[] }>("public.staff_admin_overview()");
    expect(first).toMatchObject({ ok: true, open: 1, staffTotal: 3, takeRateBps: 1000 });
    expect(first.days).toHaveLength(14);
    expect(first.queues.find((q) => q.id === "general")?.open).toBe(1);
    expect(first.changes).toHaveLength(0);
    expect(await rpc("public.staff_support_config_save('cases', '{\"appealDays\": 9}'::jsonb, $1)", [REASON])).toMatchObject({ ok: true });
    const next = await rpc<{ changes: Array<{ action: string; reason: string }> }>("public.staff_admin_overview()");
    expect(next.changes[0]).toMatchObject({ action: "case_rules_changed", reason: REASON });
    const stats = await rpc<{ days: number; now: { bookings: number }; before: { bookings: number }; funnel: { started: number }; categories: unknown[] }>("public.staff_admin_analytics(30)");
    expect(stats).toMatchObject({ ok: true, days: 30, now: { bookings: 0 }, before: { bookings: 0 }, funnel: { started: 0 }, categories: [] });
    const booking = await book(t);
    await confirm(t, booking);
    await asStaff(ADMIN);
    expect((await rpc<{ funnel: { started: number; booked: number } }>("public.staff_admin_analytics(7)")).funnel.booked).toBe(1);
  });

  it("saves support hours and case rules with a reason, refuses bad values and re-times open cases (D3, D7)", async () => {
    const id = await newCase({ category: "Booking" });
    await t.as("superuser");
    await t.db.query("update public.support_requests set respond_by = now() + interval '1 hour', resolve_by = now() + interval '30 hours' where id = $1", [id]);
    await asStaff(ADMIN);
    const cfg = await rpc<{ hours: { days: number[]; open: string; close: string; callbackHours: number }; cases: { triageMode: string; appealDays: number }; holidays: unknown[] }>("public.staff_support_config()");
    expect(cfg.hours).toMatchObject({ days: [1, 2, 3, 4, 5], open: "09:00", close: "17:00", callbackHours: 2 });
    expect(cfg.holidays.length).toBeGreaterThan(10);
    const save = (section: string, changes: object, reason = REASON) =>
      rpc("public.staff_support_config_save($1, $2::jsonb, $3)", [section, JSON.stringify(changes), reason]);
    expect(await save("hours", { open: "08:00" }, " ")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await save("hours", { open: "08:00" }, "x")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await save("hours", { open: "18:00" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("hours", { days: [] })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("hours", { days: [9] })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("hours", { callbackHours: 12 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("hours", { nope: 1 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("hours", { open: "09:00" })).toMatchObject({ ok: false, code: "no_change" });
    expect(await save("hours", { days: [1, 2, 3, 4, 5, 6], open: "08:00", callbackHours: 3 })).toMatchObject({ ok: true });
    expect(await rpc<{ hours: object }>("public.staff_support_config()")).toMatchObject({ hours: { days: [1, 2, 3, 4, 5, 6], open: "08:00", close: "17:00", callbackHours: 3 } });
    await t.as("superuser");
    expect(await t.one<number>("select callback_window_minutes as r from public.platform_config")).toBe(180);
    const due = await t.db.query<{ resolve_by: string }>("select resolve_by from public.support_requests where id = $1", [id]);
    expect(new Date(due.rows[0]!.resolve_by).getTime()).toBeGreaterThan(Date.now() + 40 * 3600_000 - 3600_000 * 24);
    await asStaff(ADMIN);

    expect(await save("cases", { triageMode: "sometimes" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("cases", { appealDays: 99 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("cases", { appealDays: "soon" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("cases", { appealDays: 7 })).toMatchObject({ ok: false, code: "no_change" });
    expect(await save("cases", { triageMode: "all", triageAmountCents: 30000, reminderHours: 6, noResponse: "resolve", autoCloseDays: 5, appealDays: 10 }))
      .toMatchObject({ ok: true });
    expect((await rpc<{ cases: object }>("public.staff_support_config()")).cases)
      .toEqual({ triageMode: "all", triageAmountCents: 30000, reminderHours: 6, noResponse: "resolve", autoCloseDays: 5, appealDays: 10 });
    expect((await caseOf(await newCase({ category: "Booking" }))).queue).toBe("triage");
    await t.as("superuser");
    const log = await t.db.query<{ previous_value: { appealDays: number }; new_value: { appealDays: number }; reason: string }>(
      "select previous_value, new_value, reason from public.admin_audit_log where action = 'case_rules_changed' and result = 'ok'");
    expect(log.rows[0]).toMatchObject({ previous_value: { appealDays: 7 }, new_value: { appealDays: 10 }, reason: REASON });
    expect(await audited("support_hours_changed")).toBe(1);
  });

  it("adds and removes holidays and closes support that day (D3)", async () => {
    await asStaff(ADMIN);
    const day = "2031-03-04";
    const holiday = (date: string, name: string, remove: boolean, reason = REASON) =>
      rpc("public.staff_holiday_save($1::date, $2, $3, $4)", [date, name, remove, reason]);
    expect(await holiday(day, "", false)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await holiday(day, "Founders Day", false, "")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await holiday(day, "Founders Day", true)).toMatchObject({ ok: false, code: "not_found" });
    expect(await holiday(day, "Founders Day", false)).toMatchObject({ ok: true });
    expect(await holiday(day, "Founders Day", false)).toMatchObject({ ok: false, code: "no_change" });
    const cfg = await rpc<{ holidays: Array<{ date: string; name: string }> }>("public.staff_support_config()");
    expect(cfg.holidays).toContainEqual({ date: day, name: "Founders Day" });
    await t.as("superuser");
    expect(await t.one<boolean>("select public.support_is_open(($1::date + time '12:00') at time zone 'America/Chicago') as r", [day])).toBe(false);
    await asStaff(ADMIN);
    expect(await holiday(day, "", true)).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<boolean>("select public.support_is_open(($1::date + time '12:00') at time zone 'America/Chicago') as r", [day])).toBe(true);
    expect(await audited("holiday_saved")).toBe(2);
  });

  it("routes categories to queues and edits queues through the existing RPCs (D4)", async () => {
    await asStaff(ADMIN);
    const view = await rpc<{ queues: Array<{ id: string; name: string; team: string; stream: string; firstReplyHours: number; resolveHours: number; autoAssign: boolean; supervisorOnly: boolean; position: number }>;
      routes: Array<{ category: string; queue: string }>; rules: unknown[] }>("public.staff_routing_overview()");
    expect(view.routes.find((r) => r.category === "Booking")?.queue).toBe("general");
    expect(view.rules.length).toBeGreaterThan(0);
    const send = (routes: object, reason = REASON) => rpc("public.staff_category_routes_save($1::jsonb, $2)", [JSON.stringify(routes), reason]);
    expect(await send({ Booking: "disputes" }, "")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await send({}, REASON)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send({ Nope: "disputes" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send({ Booking: "nowhere" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send({ Booking: "triage" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await send({ Booking: "general" })).toMatchObject({ ok: false, code: "no_change" });
    expect(await send({ Booking: "disputes", Account: "general" })).toMatchObject({ ok: true });
    expect((await caseOf(await newCase({ category: "Booking" }))).queue).toBe("disputes");
    const queue = { ...view.queues.find((q) => q.id === "general")!, firstReplyHours: 6 };
    await asStaff(ADMIN);
    expect(await rpc("public.staff_queue_save($1::jsonb, $2)", [JSON.stringify(queue), REASON])).toMatchObject({ ok: true });
    expect((await rpc<{ queues: Array<{ id: string; firstReplyHours: number }> }>("public.staff_routing_overview()")).queues.find((q) => q.id === "general")?.firstReplyHours).toBe(6);
    expect(await audited("category_routes_saved")).toBe(1);
  });

  it("invites any role, edits people with no org loops and keeps the last Admin (D9)", async () => {
    await t.as("superuser");
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
      ('${NEW_PERSON}', 'nia@ybuy.test', now()), ('${NEW_BOSS}', 'bo@ybuy.test', now())`);
    await asStaff(ADMIN);
    const invite = (email: string, role = "agent", team = "support", manager: string | null = SUPERVISOR, limit: number | null = null, queues = "{general}") =>
      rpc("public.staff_admin_invite($1, 'Nia Newbie', ' ', $2, $3, $4, $5, $6)", [email, role, team, manager, limit, queues]);
    expect(await invite("nope")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("nia@ybuy.test", "owner")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("nia@ybuy.test", "agent", "mars")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("nia@ybuy.test", "agent", "support", SUPERVISOR, 0)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("nia@ybuy.test", "agent", "support", SUPERVISOR, null, "{nowhere}")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await invite("nobody@ybuy.test")).toMatchObject({ ok: false, code: "user_not_found" });
    expect(await invite("a@ybuy.test")).toMatchObject({ ok: false, code: "already_staff" });
    expect(await invite("Nia@ybuy.test", "agent", "finance", SUPERVISOR, 50000, "{payments}")).toMatchObject({ ok: true, userId: NEW_PERSON });
    expect(await invite("bo@ybuy.test", "admin", "support", ADMIN, null, "{triage,escalations}")).toMatchObject({ ok: true, userId: NEW_BOSS });
    await t.as("superuser");
    expect((await t.db.query("select role, status, team, manager_id, title, refund_limit_cents, can_approve, queues from public.staff_members where user_id in ($1, $2) order by role", [NEW_PERSON, NEW_BOSS])).rows)
      .toMatchObject([
        { role: "admin", status: "invited", team: "support", manager_id: ADMIN, title: "Support supervisor", refund_limit_cents: 100000, can_approve: true, queues: ["triage", "escalations"] },
        { role: "agent", status: "invited", team: "finance", manager_id: SUPERVISOR, title: "Support agent", refund_limit_cents: 50000, can_approve: false, queues: ["payments"] },
      ]);

    await asStaff(ADMIN);
    const people = await rpc<{ people: Array<{ userId: string; status: string }>; queues: unknown[] }>("public.staff_admin_people()");
    expect(people.people.find((p) => p.userId === NEW_PERSON)?.status).toBe("invited");
    expect(people.queues).toHaveLength(8);

    expect(await rpc("public.staff_member_access($1, true, $2)", [AGENT, REASON])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await rpc("public.staff_member_access($1, true, 'x')", [NEW_PERSON])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_member_access($1, true, $2)", [NEW_PERSON, REASON])).toMatchObject({ ok: true });
    await asStaff(NEW_PERSON);
    expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: true });
    expect(await alertCount(NEW_PERSON, "%turned on your staff access%")).toBe(1);

    await asStaff(ADMIN);
    const update = (user: string, changes: object, reason = REASON) =>
      rpc("public.staff_member_update($1, $2::jsonb, $3)", [user, JSON.stringify(changes), reason]);
    expect(await update(NEW_PERSON, { title: "Payments lead" }, "")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await update(ADMIN, { title: "Boss" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { colour: "red" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { role: "owner" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { capacity: 0 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { queues: ["nowhere"] })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { skills: { payments: 5 } })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { refundLimitCents: -5 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await update(NEW_PERSON, { title: "Support agent", team: "finance" })).toMatchObject({ ok: false, code: "no_change" });
    expect(await update(NEW_PERSON, { managerId: NEW_PERSON })).toMatchObject({ ok: false, code: "org_loop" });
    expect(await update(SUPERVISOR, { managerId: NEW_PERSON })).toMatchObject({ ok: false, code: "org_loop" });
    expect(await update(NEW_PERSON, { managerId: NEW_BOSS })).toMatchObject({ ok: true });
    expect(await update(SUPERVISOR, { managerId: NEW_PERSON })).toMatchObject({ ok: true });
    expect(await update(NEW_PERSON, { managerId: SUPERVISOR })).toMatchObject({ ok: false, code: "org_loop" });
    expect(await update(NEW_BOSS, { managerId: NEW_PERSON })).toMatchObject({ ok: false, code: "org_loop" });
    expect(await update(NEW_PERSON, { managerId: null, title: "Payments lead", refundLimitCents: 75000, canApprove: true, capacity: 9,
      shift: "Mon–Fri 9–5 CT", queues: ["payments", "disputes"], skills: { payments: 3, disputes: 0 } })).toMatchObject({ ok: true });
    await t.as("superuser");
    expect((await t.db.query("select title, manager_id, refund_limit_cents, refund_daily_limit_cents, can_approve, capacity, shift, queues, skills from public.staff_members where user_id = $1", [NEW_PERSON])).rows[0])
      .toMatchObject({ title: "Payments lead", manager_id: null, refund_limit_cents: 75000, refund_daily_limit_cents: 100000, can_approve: true, capacity: 9,
        shift: "Mon–Fri 9–5 CT", queues: ["payments", "disputes"], skills: { payments: 3 } });
    expect(await alertCount(NEW_PERSON, "%updated your profile:%")).toBe(2);
    await asStaff(ADMIN);
    expect(await update(NEW_PERSON, { role: "admin" })).toMatchObject({ ok: true });
    await t.as("superuser");
    expect((await t.db.query("select role, refund_limit_cents from public.staff_members where user_id = $1", [NEW_PERSON])).rows[0])
      .toMatchObject({ role: "admin", refund_limit_cents: 100000 });
    await asStaff(ADMIN);
    expect(await update(NEW_PERSON, { role: "super_admin" })).toMatchObject({ ok: true });
    expect(await update(NEW_PERSON, { role: "super_admin", refundLimitCents: 500 })).toMatchObject({ ok: false });
    expect(await update(NEW_PERSON, { role: "agent" })).toMatchObject({ ok: true });
    expect(await rpc("public.staff_member_access($1, false, $2)", [ADMIN, REASON])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await audited("staff_member_updated", "ok")).toBeGreaterThanOrEqual(5);
    expect(await audited("staff_admin_invited")).toBe(2);
  });

  it("removes access: open cases go back to the queue, reports move up and the last Admin stays (D9)", async () => {
    const mine = await newCase({ assignee: AGENT, category: "Booking" });
    const other = await newCase({ category: "Booking" });
    await t.as("superuser");
    await t.db.query("update public.staff_members set manager_id = $1 where user_id = $2", [SUPERVISOR, AGENT]);
    await t.db.query("update public.staff_members set manager_id = $1 where user_id = $2", [ADMIN, SUPERVISOR]);
    await t.db.query("update public.platform_config set support_on_call = $1", [SUPERVISOR]);
    await asStaff(ADMIN);
    const remove = (user: string, reason = REASON) => rpc("public.staff_member_access($1, false, $2)", [user, reason]);
    expect(await remove(SUPERVISOR, "")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await remove(ADMIN)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await remove("00000000-0000-4000-8000-0000000000ff")).toMatchObject({ ok: false, code: "not_found" });
    expect(await remove(AGENT)).toMatchObject({ ok: true, returned: 1 });
    expect(await remove(AGENT)).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await caseOf(mine)).toMatchObject({ assignee: null, queue: "general" });
    expect(await caseOf(other)).toMatchObject({ assignee: null });
    await asStaff(AGENT);
    expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(ADMIN);
    expect(await remove(SUPERVISOR)).toMatchObject({ ok: true, returned: 0 });
    await t.as("superuser");
    expect((await t.db.query("select manager_id, status from public.staff_members where user_id = $1", [AGENT])).rows[0]).toMatchObject({ manager_id: ADMIN, status: "disabled" });
    expect(await t.one<string | null>("select support_on_call::text as r from public.platform_config")).toBeNull();
    await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values ('${NEW_BOSS}', 'bo@ybuy.test', now())`);
    await t.db.query("insert into public.staff_members (user_id, role, status, team) values ($1, 'super_admin', 'active', 'leadership')", [NEW_BOSS]);
    await asStaff(NEW_BOSS);
    expect(await remove(ADMIN)).toMatchObject({ ok: true });
    await asStaff(NEW_BOSS);
    expect(await remove(NEW_BOSS)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_member_update($1, '{\"role\": \"agent\"}'::jsonb, $2)", [ADMIN, REASON])).toMatchObject({ ok: false, code: "not_found" });
    expect(await audited("staff_access_changed")).toBe(3);
  });

  it("adds and deletes saved replies with a follow-up (X16)", async () => {
    await asStaff(ADMIN);
    const save = (id: string | null, title: string, body: string, followUp: string, reason = REASON) =>
      rpc<{ ok: boolean; id: string }>("public.staff_saved_reply_save($1, $2, $3, $4, false, $5)", [id, title, body, followUp, reason]);
    expect(await save(null, "", "x", "none")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(null, "Ask for photos", "Could you send photos?", "later")).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save(null, "Ask for photos", "Could you send photos?", "wait", "")).toMatchObject({ ok: false, code: "reason_required" });
    const added = await save(null, "Ask for photos", "Could you send photos?", "wait");
    expect(added.ok).toBe(true);
    expect(await save("00000000-0000-4000-8000-0000000000ee", "x", "y", "none")).toMatchObject({ ok: false, code: "not_found" });
    expect(await save(added.id, "Ask for photos", "Please send photos.", "resolve")).toMatchObject({ ok: true });
    expect((await rpc<{ items: Array<{ title: string; body: string; followUp: string }> }>("public.staff_saved_replies_list()")).items)
      .toEqual([expect.objectContaining({ title: "Ask for photos", body: "Please send photos.", followUp: "resolve" })]);
    await asStaff(AGENT);
    expect((await rpc<{ ok: boolean }>("public.staff_saved_replies()")).ok).toBe(true);
    await asStaff(ADMIN);
    expect(await rpc("public.staff_saved_reply_save($1, null, null, null, true, '')", [added.id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_saved_reply_save($1, null, null, null, true, $2)", [added.id, REASON])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_saved_reply_save($1, null, null, null, true, $2)", [added.id, REASON])).toMatchObject({ ok: false, code: "not_found" });
    expect((await rpc<{ items: unknown[] }>("public.staff_saved_replies_list()")).items).toHaveLength(0);
  });

  it("publishes message templates; required messages can't be turned off (X17)", async () => {
    await asStaff(ADMIN);
    const list = await rpc<{ items: Array<{ event: string; required: boolean; defaultOn: boolean; version: number; title: string }> }>("public.staff_templates_list()");
    const noShow = list.items.find((x) => x.event === "no_show")!;
    const confirmed = list.items.find((x) => x.event === "status:confirmed")!;
    expect(noShow).toMatchObject({ required: true, version: 1 });
    expect(confirmed).toMatchObject({ required: false, defaultOn: true });
    const save = (event: string, title: string, body: string, on: boolean | null, reason = REASON) =>
      rpc("public.staff_template_save($1, $2, $3, $4, $5)", [event, title, body, on, reason]);
    expect(await save("no_show", "Handoff marked as a no-show", "Open the booking.", false)).toMatchObject({ ok: false, code: "required_message" });
    expect(await save("nothing", "x", "y", null)).toMatchObject({ ok: false, code: "not_found" });
    expect(await save("no_show", "", "y", null)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await save("no_show", noShow.title, "Open the booking.", null, "")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await save("no_show", "Missed handoff", "Open the booking to see what happens next.", true)).toMatchObject({ ok: true, version: 2 });
    expect(await save("no_show", "Missed handoff", "Open the booking to see what happens next.", true)).toMatchObject({ ok: false, code: "no_change" });
    expect(await save("status:confirmed", confirmed.title, "Payment received.", false)).toMatchObject({ ok: true });
    const after = await rpc<{ items: Array<{ event: string; defaultOn: boolean; version: number; title: string; changedAt: string | null }> }>("public.staff_templates_list()");
    expect(after.items.find((x) => x.event === "no_show")).toMatchObject({ title: "Missed handoff", version: 2 });
    expect(after.items.find((x) => x.event === "no_show")?.changedAt).not.toBeNull();
    expect(after.items.find((x) => x.event === "status:confirmed")?.defaultOn).toBe(false);
    expect(await audited("template_saved")).toBe(2);
  });

  it("marks a request from support done, alerts the supervisor and keeps the reply in the log (D1)", async () => {
    await asStaff(SUPERVISOR);
    await rpc("public.staff_admin_request_create('policy', 'Allow partial refunds when an owner is late', 'It comes up weekly.')");
    const id = (await rpc<{ items: Array<{ id: string }> }>("public.staff_admin_requests_list()")).items[0]!.id;
    await asStaff(ADMIN);
    expect(await rpc("public.staff_admin_request_done($1, ' ')", [id])).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_admin_request_done('00000000-0000-4000-8000-0000000000dd', $1)", [REASON])).toMatchObject({ ok: false, code: "not_found" });
    expect(await rpc("public.staff_admin_request_done($1, 'Done: partial refunds are now allowed.')", [id])).toMatchObject({ ok: true });
    expect(await rpc("public.staff_admin_request_done($1, 'Done again')", [id])).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await alertCount(SUPERVISOR, "Admin finished your request: Allow partial refunds%")).toBe(1);
    await asStaff(ADMIN);
    expect((await rpc<{ items: Array<{ status: string }> }>("public.staff_admin_requests_list()")).items[0]!.status).toBe("done");
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'admin_request_done' and reason like 'Done:%'")).toBe(1);
  });
});

describe("Admin prompt 3 part 2", () => {
  const reason = "Verified admin console change";
  const auditCount = async (action: string) => {
    await t.as("superuser");
    return t.one<number>("select count(*)::int as r from public.admin_audit_log where action = $1 and result = 'ok'", [action]);
  };
  it("reads Admin settings, validates fees, and audits customer account changes", async () => {
    await asStaff(ADMIN);
    const fees = await rpc<{ config: { ownerFeeBps: number; renterFeeBps: number } }>("public.staff_admin_console_data('fees')");
    expect(fees.config).toMatchObject({ ownerFeeBps: 0, renterFeeBps: 1000 });
    expect(await rpc("public.staff_admin_console_save('fees', 'settings', '', '{\"ownerFeeBps\":1300}'::jsonb, $1)", [reason]))
      .toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_admin_console_save('fees', 'settings', '', '{\"ownerFeeBps\":1000}'::jsonb, $1)", [reason]))
      .toMatchObject({ ok: true });
    expect(await t.one<number>("select owner_fee_bps as r from public.platform_config")).toBe(1000);
    expect(await rpc("public.staff_admin_console_save('accounts', 'account_status', $1, '{\"status\":\"warned\",\"payoutsBlocked\":true}'::jsonb, $2)",
      [RENTER, reason])).toMatchObject({ ok: true });
    await t.as("superuser");
    expect(await t.one<{ status: string; payouts_blocked: boolean }>(
      "select jsonb_build_object('status', status::text, 'payouts_blocked', payouts_blocked) as r from public.account_restrictions where user_id = $1", [RENTER]))
      .toMatchObject({ status: "active", payouts_blocked: true });
    expect(await auditCount("admin_account_changed")).toBe(1);

    await asStaff(SUPERVISOR);
    expect(await rpc("public.staff_admin_console_data('fees')")).toMatchObject({ ok: false, code: "forbidden" });
    expect(await rpc("public.staff_admin_console_save('fees', 'settings', '', '{\"ownerFeeBps\":900}'::jsonb, $1)", [reason]))
      .toMatchObject({ ok: false, code: "forbidden" });
  });

  it("returns listing review history from the moderation console", async () => {
    await t.as("superuser");
    await t.db.query(
      "insert into public.listing_review_events (listing_id, action, reason, actor) values ($1, 'approved', 'Passed review', $2)",
      [LISTING, ADMIN],
    );
    await asStaff(ADMIN);
    const data = await rpc<{ reviewEvents: Array<{ item: string; owner: string; action: string; reason: string }> }>(
      "public.staff_admin_console_data('moderation')");
    expect(data.reviewEvents[0]).toMatchObject({
      item: "Party tent", owner: "Member", action: "approved", reason: "Passed review",
    });
  });

  it("keeps every message template version and restores one as a new version", async () => {
    await asStaff(ADMIN);
    const first = await rpc<{ items: Array<{ event: string; title: string; body: string; version: number; versions: unknown[] }> }>("public.staff_templates_list()");
    const original = first.items[0]!;
    expect(await rpc("public.staff_template_save($1, $2, $3, null, $4)",
      [original.event, `${original.title} revised`, original.body, reason])).toMatchObject({ ok: true, version: original.version + 1 });
    expect(await rpc("public.staff_template_restore($1, 1, $2)", [original.event, reason]))
      .toMatchObject({ ok: true, version: original.version + 2 });
    const current = (await rpc<{ items: Array<{ event: string; version: number; title: string; body: string; versions: unknown[] }> }>(
      "public.staff_templates_list()")).items.find((x) => x.event === original.event)!;
    expect(current).toMatchObject({ version: original.version + 2, title: original.title, body: original.body });
    expect(current.versions).toHaveLength(original.version + 2);
    expect(await rpc("public.staff_template_restore($1, 1, $2)", [original.event, reason]))
      .toMatchObject({ ok: false, code: "no_change" });
    expect(await auditCount("template_restored")).toBe(1);
  });

  it("runs the allow-listed configuration job twice with an audit reason", async () => {
    await asStaff(ADMIN);
    expect(await rpc("public.staff_admin_job_run('unknown', $1)", [reason])).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await rpc("public.staff_admin_job_run('apply-config-versions', '')")).toMatchObject({ ok: false, code: "reason_required" });
    expect(await rpc("public.staff_admin_job_run('apply-config-versions', $1)", [reason])).toMatchObject({ ok: true, applied: 0 });
    expect(await rpc("public.staff_admin_job_run('apply-config-versions', $1)", [reason])).toMatchObject({ ok: true, applied: 0 });
    expect(await auditCount("health_job_run")).toBe(2);
  });
});

describe("owner testing: one account switches between the three roles", () => {
  it("switches only to roles in switch_roles, one role at a time, audited", async () => {
    await t.as("superuser");
    await t.db.query("update public.staff_members set switch_roles = '{agent,admin,super_admin}' where user_id = $1", [ADMIN]);
    await asStaff(AGENT);
    expect(await rpc("public.staff_switch_role('admin')")).toMatchObject({ ok: false, code: "forbidden" });
    await asStaff(ADMIN);
    expect(await rpc<{ switchRoles: string[] }>("public.staff_me()")).toMatchObject({ role: "super_admin", switchRoles: ["agent", "admin", "super_admin"] });
    expect(await rpc("public.staff_switch_role('agent')")).toMatchObject({ ok: true, role: "agent", changed: true });
    expect(await rpc("public.staff_app_frame('admin')")).toMatchObject({ ok: false, code: "wrong_app" });
    expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: true, switchRoles: ["agent", "admin", "super_admin"], me: { refundLimitCents: 20000 } });
    expect(await rpc("public.staff_switch_role('super_admin')")).toMatchObject({ ok: true, role: "super_admin" });
    expect(await rpc("public.staff_switch_role('bogus')")).toMatchObject({ ok: false });
    // Two switches plus the refused "bogus" one: refusals are logged too.
    await t.as("superuser");
    expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'staff_role_switched' and staff_user = $1", [ADMIN])).toBe(3);
  });
});

describe("Google sign-in skips the authenticator; email-code sign-in does not", () => {
  async function asSession(id: string, amr: Array<{ method: string; timestamp: number }>, aal: string) {
    await t.as("authenticated", id);
    await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "authenticated", sub: id, aal, amr })]);
  }
  it("accepts a Google session at AAL1, refuses an email-code session without the authenticator", async () => {
    await t.as("superuser");
    await t.db.query("insert into auth.identities (user_id, provider) values ($1, 'google')", [ADMIN]);
    await asSession(ADMIN, [{ method: "oauth", timestamp: nowSec() }], "aal1");
    expect(await rpc("public.staff_app_frame('admin')")).toMatchObject({ ok: true });
    expect(await t.one<boolean>("select public.staff_reauth_ok() as r")).toBe(true);
    // Same account signed in with an email code and no authenticator: refused.
    await asSession(ADMIN, [{ method: "otp", timestamp: nowSec() }], "aal1");
    expect(await rpc("public.staff_app_frame('admin')")).toMatchObject({ ok: false, code: "mfa_required" });
    // An OAuth session for an account with no Google identity is refused too.
    await asSession(AGENT, [{ method: "oauth", timestamp: nowSec() }], "aal1");
    expect(await rpc("public.staff_app_frame('support')")).toMatchObject({ ok: false, code: "mfa_required" });
  });
});
