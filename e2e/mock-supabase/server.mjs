#!/usr/bin/env node
// In-memory stand-in for the Supabase endpoints this app uses (Auth, PostgREST `profiles` + RPC,
// Storage `avatars`). Lets Playwright exercise the real @supabase/ssr code paths, including the
// server-side OAuth callback, without a Supabase project or a real Google/Facebook round-trip.
// Test-only control routes live under /__mock/*. Never used outside e2e.
import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { domainToASCII } from "node:url";

const require = createRequire(import.meta.url);
const disposableDomains = new Set(require("disposable-email-domains").map((domain) => domainToASCII(domain)));
const wildcardDomains = require("disposable-email-domains/wildcard.json");

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 55321);
const SERVICE_KEY = process.env.MOCK_SERVICE_ROLE_KEY ?? "mock-service-role-key";

let state;
function reset() {
  state = {
    users: new Map(), // id -> user
    profiles: new Map(), // id -> row
    rewardConfig: { enabled: true, signupPoints: 500, valueOf100PointsCents: 100 },
    signupRewards: new Map(),
    rewardPhoneClaims: new Map(),
    sessions: new Map(), // access_token -> { id, aal }
    refresh: new Map(), // refresh_token -> user id
    codes: new Map(), // pkce auth code -> user id
    staff: new Map(), // user id -> { role, status, refundLimitCents, refundDailyLimitCents }
    challenges: new Map(), // challenge id -> { userId, factorId }
    emails: [], // sent emails {to, type, token, token_hash, redirect_to, expired, used, userId}
    objects: new Map(), // "bucket/path" -> {type, bytes}
    scenario: {
      outcome: "success",
      email: "claire@example.com",
      name: "Claire Bennett",
      provider: "google",
    },
    deleted: [],
    saved: new Map(), // user id -> Set of listing ids
    searchFailures: 0, // next N search calls fail (error-state tests)
    quoteFailures: 0, // next N get_quote_inputs calls fail
    unitsAvailable: {}, // listing id -> free units override (sold-out tests)
    quoteBlocked: null, // quote-only unavailable range (booking rejected after dates were pickable)
    owned: new Set(), // listing ids the signed-in e2e user owns (own-listing tests)
    slotIds: new Map(), // "listing|date|start" -> stable uuid
    bookings: [], // rows created by create_booking
    auctions: [], // Phase 5b: auctions created by /__mock/auction
    google: { mode: "ok", calls: [] }, // Google Places stand-in
    owner: { listings: new Map(), payouts: new Map(), deleted: [], ai: { mode: "ok", calls: 0, lastBody: null } }, // Phase 6 owner wizard
    pickup: new Map(), // Phase 8a: listing id -> pickup window slots (/__mock/pickup-slots)
    handoff: new Map(), // Phase 8a: booking id -> handoff state as the renter sees it (/__mock/handoff)
    extensions: new Map(), // Phase 14f: quote and pending extension fixtures
    msg: { threads: new Map(), notes: [], prefs: [], reports: [] }, // Phase 8b: messaging and notifications (/__mock/messaging, /__mock/notifications)
    safety: { blocks: new Map(), listingOwners: new Map(), requestOwners: new Map(), reports: [] },
    dash: new Map(), // Phase 7: user id -> dashboard fixtures seeded by /__mock/dashboard
    receipts: new Map(), // user id -> booking id -> receipt
    paidReceiptLists: new Map(), // user id -> paid receipt list rows
    payoutAccounts: new Map(), // user id -> payout account fixture
    cancel: new Map(), // Phase 9b: booking id -> { quote, ownerRow, nextTier } seeded by /__mock/cancel
    earnings: new Map(), // Phase 9b: user id -> { summary, pages } seeded by /__mock/earnings
    ownerData: new Map(), // Phase 14v: user id -> { bookingEarnings, metrics, calendars, history, claims } seeded by /__mock/owner-data
    balances: [], // Phase 9d: renter balances seeded by /__mock/balances ({ renterId, ...item, status })
    stripe: {
      sessions: new Map(), // id -> session
      customers: new Map(), // user id -> customer id
      idempotent: new Map(), // Idempotency-Key -> [status, body]
      applied: new Set(), // processed event ids
      refunds: [],
      deliveries: [], // webhook responses from the app
      deferred: [], // events held back by /__mock/stripe/defer
      defer: false,
    },
    // Phase 13: staff portals, customer cases and rewards. Seeded by /__mock/portal.
    portal: {
      tickets: [],
      ticketMessages: [],
      disputes: [],
      disputeMessages: [],
      notes: [],
      devices: [],
      approvals: [],
      audit: [],
      notifications: [],
      rewards: [],
      config: new Map(),
      flags: new Map([
        ["rewards_enabled", true],
        ["referrals_enabled", true],
        ["bidding_enabled", true],
      ]),
    },
  };
}
reset();

const code = (prefix) => `${prefix}-${randomBytes(4).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "0").slice(0, 6)}`;

/**
 * Phase 13 staff/customer RPC stand-ins. Returns null for RPCs handled elsewhere so the
 * existing marketplace handlers keep working. All refusals use the documented {ok:false,code}.
 */
function portalRpc(req, name, a) {
  const portal = state.portal;
  const info = bearerSession(req);
  const me = info?.user ?? null;
  const who = (id) => {
    const profile = state.profiles.get(id);
    return [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") ||
      state.users.get(id)?.user_metadata?.full_name || "Demo user";
  };
  const mask = (email) => String(email ?? "user@example.com").replace(/^([^@])[^@]*/, "$1***");
  const helpStatus = (ticket) => {
    if (ticket.stage === "resolved" || ticket.stage === "closed") return ticket.stage;
    // Tickets seeded without a stage: a "waiting" status means waiting on the customer, as the stage trigger does.
    if (!ticket.stage && ticket.status === "waiting") return "waiting";
    if (String(ticket.stage ?? "").startsWith("waiting") &&
        ["customer", ticket.customerSide].includes(ticket.waitParty)) return "waiting";
    return ticket.status === "resolved" || ticket.status === "closed" ? ticket.status : "open";
  };
  const gate = (superOnly = false) => {
    if (!me) return { ok: false, code: "forbidden" };
    const row = state.staff.get(me.id);
    if (!row || row.status !== "active") return { ok: false, code: "forbidden" };
    if (info.aal !== "aal2") return { ok: false, code: "mfa_required" };
    if (superOnly && row.role !== "super_admin") return { ok: false, code: "forbidden" };
    return null;
  };
  const audit = (member, action, module, entityType, entityId, reason = "") => {
    portal.audit.push({
      id: randomUUID(), at: now(), staffEmail: state.users.get(me?.id)?.email ?? "staff@demo.test",
      action, module, entityType, entityId, result: "success", reason,
    });
  };
  const match = (value, query) => String(value ?? "").toLowerCase().includes(String(query ?? "").toLowerCase());
  const users = () => [...state.users.values()].filter((u) => u.email !== "staff@demo.test");
  const bookingRows = () => state.bookings.map((b, i) => ({
    id: b.id,
    publicCode: `BK-${String(i + 1).padStart(6, "0")}`,
    renterName: who(b.renter),
    ownerName: who(b.args?.owner ?? users()[i % Math.max(users().length, 1)]?.id),
    listingTitle: CATALOG.find((l) => l.id === b.args?.target)?.title ?? "Rental item",
    status: b.status === "pending_payment" ? "confirmed" : b.status,
    totalCents: b.args?.totalCents ?? 12500,
    holdCents: b.args?.holdCents ?? 10000,
    startDate: b.args?.from ?? daysFromNow(2),
    termsVersion: "2026-11",
  }));

  if (name === "submit_support_request" || name === "submit_public_support_request") {
    const isPublic = name === "submit_public_support_request";
    if (!isPublic && !me) return { ok: false, code: "unauthorized" };
    const ticket = {
      id: randomUUID(), publicCode: code("SP"), subject: String(a.p_topic),
      message: String(a.p_message), status: "open", stage: "open",
      kind: isPublic ? "contact" : a.p_kind,
      customer: isPublic ? "Visitor" : who(me.id), customerId: isPublic ? null : me.id,
      queue: "general", assignee: null, createdAt: now(),
      respondBy: new Date(Date.now() + 24 * 3600_000).toISOString(),
    };
    portal.tickets.push(ticket);
    return { id: ticket.id, publicCode: ticket.publicCode, replyBy: ticket.respondBy };
  }
  if (name === "customer_help") {
    if (!me) return { ok: false, code: "forbidden" };
    const b = a.p_booking ? [a.p_booking] : null;
    return {
      // Mirrors customer_help(): customer-safe statuses and reply deadlines only.
      tickets: portal.tickets.filter((t) => !t.customerId || t.customerId === me.id).map((t) => ({
        id: t.id, publicCode: t.publicCode, topic: t.subject, kind: t.kind ?? "contact",
        status: helpStatus(t), replyBy: helpStatus(t) === "waiting" ? t.waitUntil ?? null : null,
        message: t.message ?? "", createdAt: t.createdAt,
      })),
      disputes: portal.disputes.filter((d) =>
        (!b || d.bookingId === b[0]) && (!d.openedBy || d.openedBy === me.id)),
    };
  }
  if (name === "open_dispute") {
    if (!me) return { ok: false, code: "forbidden" };
    if (!a.p_booking || !String(a.p_subject ?? "").trim() || !String(a.p_description ?? "").trim())
      return { ok: false, code: "validation_failed" };
    const booking = bookingRows().find((x) => x.id === a.p_booking) ?? bookingRows()[0];
    const item = {
      id: randomUUID(), publicCode: code("DP"), bookingId: a.p_booking,
      bookingCode: booking?.publicCode ?? null, listingTitle: booking?.listingTitle ?? "Rental item",
      subject: String(a.p_subject), stage: "open", side: "renter",
      requestedCents: a.p_requested_cents ?? null,
      respondBy: new Date(Date.now() + 48 * 3600_000).toISOString(),
      openedBy: me.id, openedByName: who(me.id), emailMasked: mask(me.email),
      assignee: null, decision: null, decisionCents: null, createdAt: now(),
    };
    portal.disputes.push(item);
    portal.disputeMessages.push({
      id: randomUUID(), disputeId: item.id, at: now(), author: who(me.id),
      body: String(a.p_description), internal: false, attachments: [],
    });
    return { id: item.id, publicCode: item.publicCode, stage: item.stage };
  }
  if (name === "reply_dispute") {
    if (!me) return { ok: false, code: "forbidden" };
    const item = portal.disputes.find((d) => d.id === a.p_dispute);
    if (!item) return { ok: false, code: "config_not_found" };
    if (item.stage === "resolved") return { ok: false, code: "validation_failed" };
    portal.disputeMessages.push({
      id: randomUUID(), disputeId: item.id, at: now(), author: who(me.id),
      body: String(a.p_body ?? ""), internal: false, attachments: a.p_attachments ?? [],
    });
    return { ok: true, id: randomUUID() };
  }
  if (name === "customer_ticket_reply" || name === "customer_ticket_survey") {
    if (!me) return { ok: false, code: "forbidden" };
    const ticket = portal.tickets.find((t) => t.id === a.p_ticket);
    if (!ticket) return { ok: false, code: "config_not_found" };
    if (name === "customer_ticket_survey") ticket.satisfaction = a.p_score;
    else portal.ticketMessages.push({
      id: randomUUID(), ticketId: ticket.id, at: now(), author: who(me.id),
      channel: "in_app", body: String(a.p_body ?? ""),
    });
    return { ok: true };
  }

  if (name === "staff_disputes") {
    const refused = gate();
    if (refused) return refused;
    return { items: portal.disputes.filter((d) => !a.p_stage || a.p_stage === "all" || d.stage === a.p_stage) };
  }
  if (name === "staff_dispute_act") {
    const member = state.staff.get(me?.id);
    const refused = gate();
    if (refused) return refused;
    const item = portal.disputes.find((d) => d.id === a.p_dispute);
    if (!item) return { ok: false, code: "config_not_found" };
    if (a.p_action === "assign") item.assignee = a.p_assignee ?? me.id;
    if (a.p_action === "request_response") item.stage = "waiting_for_customer";
    if (a.p_action === "close") item.stage = "resolved";
    if (a.p_action === "decide") {
      const cents = Number(a.p_decision_cents ?? 0);
      if (cents > (member?.refundLimitCents ?? 10000)) {
        const requestId = randomUUID();
        portal.approvals.push({
          id: requestId, kind: "refund", amountCents: cents, status: "pending",
          reason: String(a.p_note ?? ""), entityId: item.id, createdAt: now(),
        });
        portal.audit.push({
          id: randomUUID(), at: now(), staffEmail: me?.email ?? "staff@demo.test",
          action: "approval_requested", module: "approvals", entityType: "approval",
          entityId: requestId, result: "pending", reason: String(a.p_note ?? ""),
        });
        audit(member, "decide_over_limit", "disputes", "dispute", item.id, String(a.p_note ?? ""));
        return { ok: true, needsApproval: true, requestId };
      }
      item.stage = "resolved";
      item.decision = a.p_decision;
      item.decisionCents = cents;
    }
    audit(member, a.p_action, "disputes", "dispute", item.id, String(a.p_note ?? ""));
    return { ok: true };
  }

  if (name === "staff_support_inbox") {
    const refused = gate();
    if (refused) return refused;
    const filter = String(a.p_filter ?? "all");
    const mine = state.staff.get(me.id)?.role;
    const items = portal.tickets.filter((t) =>
      filter === "all" || filter === "all_open" && t.status !== "resolved" ||
      filter === "mine" && t.assignee === me.id ||
      filter === "unassigned" && !t.assignee ||
      filter === "overdue" && t.status === "overdue" ||
      filter === "high_priority" && t.priority === "high" ||
      filter === "waiting" && t.status === "waiting" ||
      filter === "resolved" && t.status === "resolved" || mine && false);
    return {
      items,
      metrics: {
        open: portal.tickets.filter((t) => t.status === "open").length,
        overdue: portal.tickets.filter((t) => t.status === "overdue").length,
        avgFirstReplyMins: 34, solvedFirstTime: 82, satisfaction: 4.6,
      },
    };
  }
  if (name === "staff_ticket_detail") {
    const refused = gate();
    if (refused) return refused;
    const ticket = portal.tickets.find((t) => t.id === a.p_ticket);
    if (!ticket) return { ok: false, code: "config_not_found" };
    return {
      ticket,
      messages: portal.ticketMessages.filter((m) => m.ticketId === ticket.id),
      customer: {
        userId: ticket.customerId, name: ticket.customer, status: "active",
        riskFlags: [], recentBookings: bookingRows().slice(0, 2).map((b) => ({
          id: b.id, publicCode: b.publicCode, title: b.listingTitle, status: b.status,
        })), moneySummary: "No balance due", otherTickets: portal.tickets.length - 1,
        profileRoute: `/admin/customers/${ticket.customerId ?? ""}`,
      },
      savedReplies: portal.savedReplies ?? [],
    };
  }
  if (name === "staff_saved_replies") {
    const refused = gate();
    if (refused) return refused;
    return { items: portal.savedReplies ?? [] };
  }
  if (name === "staff_saved_reply_upsert") {
    const refused = gate(true);
    if (refused) return refused;
    portal.savedReplies ??= [];
    const id = a.p_id ?? randomUUID();
    const row = { id, title: String(a.p_title ?? ""), body: String(a.p_body ?? "") };
    const at = portal.savedReplies.findIndex((r) => r.id === id);
    if (at < 0) portal.savedReplies.push(row);
    else portal.savedReplies[at] = row;
    audit(state.staff.get(me.id), "saved_reply", "support", "saved_reply", id);
    return { ok: true, id };
  }
  if (name === "staff_ticket_action") {
    const refused = gate();
    if (refused) return refused;
    const ticket = portal.tickets.find((t) => t.id === a.p_ticket);
    if (!ticket) return { ok: false, code: "config_not_found" };
    const payload = a.p_payload ?? {};
    if (a.p_action === "assign") ticket.assignee = payload.assignee ?? me.id;
    if (a.p_action === "escalate") ticket.priority = "high";
    if (a.p_action === "resolve") { ticket.status = "resolved"; ticket.cause = payload.cause ?? "other"; }
    if (a.p_action === "tag") ticket.tags = [...new Set([...(ticket.tags ?? []), ...(payload.tags ?? [])])];
    if (a.p_action === "reply" || a.p_action === "internal_note") portal.ticketMessages.push({
      id: randomUUID(), ticketId: ticket.id, at: now(), author: who(me.id),
      channel: a.p_action === "reply" ? "email" : "internal", body: String(payload.body ?? ""),
    });
    audit(state.staff.get(me.id), a.p_action, "support", "ticket", ticket.id, String(a.p_reason ?? ""));
    return { ok: true };
  }

  // ---- Staff apps: cases over portal.tickets (see supabase/tests/staff-roles-queues.test.ts) ----
  const QUEUES = [
    ["triage", "Triage", "help", true], ["general", "General support", "help", false],
    ["callbacks", "Call backs", "help", false], ["disputes", "Disputes and claims", "disputes", false],
    ["payments", "Payments and payouts", "help", false], ["safety", "Trust and safety", "help", false],
    ["bugs", "Bugs", "tech", false], ["escalations", "Escalations", "help", true],
  ];
  const roleOf = () => (me ? state.staff.get(me.id)?.role : null);
  const isAgent = () => roleOf() === "agent";
  const queueOf = (t) => t.queue ?? "general";
  const H = 3_600_000;
  const stageOf = (t) => t.stage ?? (t.status === "waiting" ? "waiting_customer" : t.status === "resolved" ? "resolved" : t.status === "closed" ? "closed" : t.firstReplyAt ? "open" : "new");
  const coarse = (stage) => (stage.startsWith("waiting") ? "waiting" : ["resolved", "closed"].includes(stage) ? stage : "open");
  const caseJson = (t) => {
    const q = QUEUES.find((x) => x[0] === queueOf(t)) ?? QUEUES[1];
    const stage = stageOf(t);
    const st = coarse(stage);
    const teamOf = { payments: "finance", safety: "trust", bugs: "engineering", escalations: "leadership" }[q[0]] ?? "support";
    return {
      id: t.id, publicCode: t.publicCode, subject: t.subject, kind: t.kind ?? "contact",
      caseType: t.caseType ?? (t.kind === "callback" ? "callback" : "support"), category: t.category ?? null, channel: t.channel ?? "app",
      stage, status: st, priority: t.priority ?? "normal", queue: q[0], queueName: q[1], stream: q[2], team: teamOf,
      assignee: t.assignee ?? null, assigneeName: t.assignee ? who(t.assignee) : null, mine: Boolean(me && t.assignee === me.id),
      customerId: t.customerId ?? null, customerName: t.customer ?? who(t.customerId), customerSide: t.customerSide ?? null,
      otherPartyName: t.otherParty?.name ?? null,
      bookingId: t.bookingId ?? null, bookingCode: t.bookingCode ?? t.booking?.publicCode ?? null,
      tags: t.caseTags ?? [], amountCents: t.amountCents ?? null,
      triageReasons: t.triageReasons ?? [], escalated: Boolean(t.escalationReason) && st !== "resolved",
      escalationReason: t.escalationReason ?? null, escalatedBy: t.escalatedBy ? who(t.escalatedBy) : null,
      waitUntil: st === "waiting" ? (t.waitUntil ?? new Date(Date.now() + 13 * H).toISOString()) : null,
      waitParty: st === "waiting" ? (t.waitParty ?? "customer") : null, callAttempts: t.callAttempts ?? 0,
      legalHold: Boolean(t.legalHold), mergedInto: t.mergedInto ?? null,
      linked: (t.linked ?? []).map((id) => portal.tickets.find((x) => x.id === id)).filter(Boolean).map((x) => ({ id: x.id, publicCode: x.publicCode, subject: x.subject, stage: stageOf(x) })),
      sameBooking: t.bookingCode ? portal.tickets.filter((x) => x.id !== t.id && x.bookingCode === t.bookingCode && !(t.linked ?? []).includes(x.id) && coarse(stageOf(x)) !== "resolved" && !x.mergedInto)
        .map((x) => ({ id: x.id, publicCode: x.publicCode, subject: x.subject, customerName: x.customer })) : [],
      disputeId: t.caseType === "dispute" ? `d-${t.id}` : null, resolution: t.resolution ?? null, decision: t.decision ?? null,
      appealUntil: t.appealUntil ?? null, appeal: t.appeal ?? null,
      createdAt: t.createdAt ?? now(), firstReplyAt: t.firstReplyAt ?? null,
      respondBy: t.respondBy ?? (t.status === "overdue" ? new Date(Date.now() - H).toISOString() : new Date(Date.now() + 3 * H).toISOString()),
      resolveBy: t.resolveBy ?? new Date(Date.now() + 20 * H).toISOString(),
      waitingSince: t.waitingSince ?? null, lastCustomerAt: t.createdAt ?? null, resolvedAt: null, closedAt: null,
    };
  };
  const visible = (t) => !isAgent() || !QUEUES.find((x) => x[0] === queueOf(t))?.[3] || t.assignee === me.id || t.escalatedBy === me.id;
  const team = () => [...state.staff.entries()].filter(([, r]) => r.status === "active").map(([id, r]) => ({
    userId: id, name: who(id), role: r.role,
    roleLabel: r.role === "agent" ? "Support agent" : r.role === "admin" ? "Support supervisor" : "Admin",
    available: r.available ?? true, capacity: r.capacity ?? 12, onCall: portal.onCall === id,
    load: portal.tickets.filter((t) => t.assignee === id && t.status !== "resolved").length,
  }));
  // Requests waiting for a supervisor: approvals, Finance refunds and account requests (no initialisers, so safe before they are declared).
  function pendingApprovals() {
    return portal.approvals.filter((x) => x.status === "pending").length + (portal.finance?.refunds ?? []).filter((x) => x.status === "needs_approval").length
      + (portal.trust?.requests ?? []).filter((x) => x.status === "pending").length
      + (portal.trust?.limited ?? []).filter((r) => r.appeal).length + portal.tickets.filter((t) => stageOf(t) === "appeal_review" && t.appeal && !t.mergedInto).length;
  }
  if (name === "staff_app_frame") {
    const refused = gate();
    if (refused) return refused;
    const role = roleOf();
    const want = { support: "agent", supervisor: "admin", admin: "super_admin" }[a.p_app];
    if (want !== role) return { ok: false, code: "wrong_app" };
    const row = state.staff.get(me.id);
    const open = portal.tickets.filter((t) => t.status !== "resolved" && visible(t));
    return {
      ok: true,
      me: { userId: me.id, name: who(me.id), role, roleLabel: { agent: "Support agent", admin: "Support supervisor", super_admin: "Admin" }[role],
        title: row.title ?? "", team: row.team ?? (role === "super_admin" ? "leadership" : "support"), available: row.available ?? true, capacity: row.capacity ?? 12 },
      supportOpen: true, timeZone: "America/Chicago", onCall: null,
      counts: { open: open.length, overdue: open.filter((t) => t.status === "overdue").length,
        triage: portal.tickets.filter((t) => queueOf(t) === "triage" && t.status !== "resolved").length,
        approvals: pendingApprovals() },
      queues: QUEUES.filter(([id, , , sup]) => id !== "triage" && (role !== "agent" || !sup)).map(([id, qname, stream]) => ({ id, name: qname, stream, open: open.filter((t) => queueOf(t) === id).length })),
      streams: ["help", "tech", "disputes"].map((id) => ({ id, open: open.filter((t) => caseJson(t).stream === id && queueOf(t) !== "triage").length })),
      alertsUnread: (portal.alerts ?? []).filter((x) => x.to === me.id && !x.read).length,
      switchRoles: state.staff.get(me.id)?.switchRoles ?? [],
    };
  }
  if (name === "staff_alerts_list") {
    const refused = gate();
    if (refused) return refused;
    return { ok: true, items: (portal.alerts ?? []).filter((x) => x.to === me.id).map((x) => ({ id: x.id, text: x.text, ticketId: x.ticketId ?? null, createdAt: x.createdAt ?? now(), read: Boolean(x.read) })) };
  }
  if (name === "staff_alerts_read") {
    const refused = gate();
    if (refused) return refused;
    for (const x of portal.alerts ?? []) if (x.to === me.id && (!a.p_alert || x.id === a.p_alert)) x.read = true;
    return { ok: true };
  }
  if (name === "staff_callback_queue") {
    const refused = gate();
    if (refused) return refused;
    return { ok: true, items: [] };
  }
  if (name === "staff_callbacks_list") {
    const refused = gate();
    if (refused) return refused;
    const items = portal.tickets.filter((t) => caseJson(t).caseType === "callback" && visible(t)).map((t) => {
      const c = caseJson(t);
      const start = t.windowStart ?? new Date(Date.parse(t.createdAt ?? now()) + H).toISOString();
      return { id: t.id, publicCode: t.publicCode, subject: t.subject, note: null, customerId: t.customerId ?? "c1", customerName: c.customerName,
        phoneMasked: t.phoneMasked ?? "•••-•••-0177", start, end: new Date(Date.parse(start) + 2 * H).toISOString(), attempts: t.callAttempts ?? 0,
        stage: c.stage, status: c.status, outcome: t.callOutcome ?? null, assignee: c.assignee, assigneeName: c.assigneeName, mine: c.mine,
        overdue: false, bookingCode: c.bookingCode };
    });
    return { ok: true, items };
  }
  if (name === "staff_callback_reveal") {
    const refused = gate();
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim() || !String(a.p_code ?? "").trim()) return { ok: false, code: "reason_or_code_required" };
    audit(state.staff.get(me.id), "callback_reveal", "support", "ticket", a.p_ticket, String(a.p_reason));
    return { ok: true, phone: "+14025550177" };
  }
  if (name === "staff_callback_schedule") {
    const refused = gate();
    if (refused) return refused;
    if (roleOf() === "super_admin") return { ok: false, code: "forbidden" };
    if (!["1h", "3h", "tomorrow"].includes(a.p_when) || String(a.p_reason ?? "").trim().length < 3 || !state.users.has(a.p_customer)) return { ok: false, code: "invalid_request" };
    if (portal.tickets.some((t) => t.customerId === a.p_customer && t.caseType === "callback" && coarse(stageOf(t)) !== "resolved" && coarse(stageOf(t)) !== "closed")) return { ok: false, code: "callback_exists" };
    const hours = a.p_when === "1h" ? 1 : a.p_when === "3h" ? 3 : 20;
    const t = { id: randomUUID(), publicCode: `CB-${4000 + portal.tickets.length}`, caseType: "callback", kind: "callback", channel: "phone", queue: "callbacks",
      subject: `Call back: ${String(a.p_reason).trim()}`, customer: who(a.p_customer), customerId: a.p_customer, stage: "new",
      assignee: isAgent() ? me.id : null, createdAt: now(), windowStart: new Date(Date.now() + hours * H).toISOString() };
    portal.tickets.push(t);
    audit(state.staff.get(me.id), "callback_scheduled", "support", "ticket", t.id, String(a.p_reason));
    return { ok: true, id: t.id, publicCode: t.publicCode, start: t.windowStart };
  }
  if (name === "staff_customers_search") {
    const refused = gate();
    if (refused) return refused;
    const term = String(a.p_term ?? "").trim();
    if (term.length === 1) return { ok: true, items: [] };
    return { ok: true, items: users().filter((u) => !term || match(`${who(u.id)} ${u.email}`, term)).slice(0, 50).map((u) => ({
      id: u.id, name: who(u.id), city: "Omaha", email: roleOf() === "agent" ? mask(u.email) : u.email, phone: roleOf() === "agent" ? "•••-•••-0177" : "+1 402-555-0177", contactMasked: roleOf() === "agent",
      joinedAt: now(), verified: ["Email", "Phone"],
      renter: true, owner: false, status: "active", openCases: portal.tickets.filter((t) => t.customerId === u.id && coarse(stageOf(t)) === "open").length })) };
  }
  if (name === "staff_customer_card") {
    const refused = gate();
    if (refused) return refused;
    const u = state.users.get(a.p_user);
    if (!u) return { ok: false, code: "not_found" };
    const cases = portal.tickets.filter((t) => t.customerId === u.id && visible(t));
    return { ok: true,
      customer: { id: u.id, name: who(u.id), city: "Omaha", joinedAt: now(), ownerSince: null, email: roleOf() === "agent" ? mask(u.email) : u.email,
        phone: roleOf() === "agent" ? "•••-•••-0177" : "+1 402-555-0177",
        contactMasked: roleOf() === "agent", status: "active", rentals: 3, listings: 1, rating: u.email.startsWith("jordan") ? { avg: 4.8, count: 5 } : null,
        hasOpenCallback: cases.some((t) => t.caseType === "callback" && coarse(stageOf(t)) === "open") },
      verifications: [{ label: "Email confirmed", ok: true }, { label: "Phone verified", ok: true }, { label: "Profile completed", ok: false }, { label: "Payouts set up", ok: false, na: true }],
      bookings: [], payments: [], payouts: [],
      categories: ["Account", "Bidding", "Booking", "Bug", "Chargeback", "Damage", "Handoff", "Not as described", "Other", "Payments", "Payouts", "Safety"],
      cases: cases.map((t) => ({ id: t.id, publicCode: t.publicCode, subject: t.subject, caseType: caseJson(t).caseType, stage: stageOf(t), createdAt: t.createdAt ?? now() })) };
  }
  if (name === "staff_case_create") {
    const refused = gate();
    if (refused) return refused;
    if (roleOf() === "super_admin") return { ok: false, code: "forbidden" };
    if (String(a.p_subject ?? "").trim().length < 3 || !String(a.p_message ?? "").trim() || !state.users.has(a.p_customer)) return { ok: false, code: "invalid_request" };
    const t = { id: randomUUID(), publicCode: `CS-${2000 + portal.tickets.length}`, caseType: "support", channel: "phone", category: a.p_category ?? null,
      queue: { Payments: "payments", Payouts: "payments", Safety: "safety", Bug: "bugs" }[a.p_category] ?? "general", subject: String(a.p_subject).trim(),
      message: String(a.p_message).trim(), customer: who(a.p_customer), customerId: a.p_customer, stage: "new", assignee: isAgent() ? me.id : null, createdAt: now() };
    portal.tickets.push(t);
    audit(state.staff.get(me.id), "case_created", "support", "ticket", t.id, t.subject);
    return { ok: true, id: t.id, publicCode: t.publicCode };
  }
  const bookingOf = (t) => (t.booking ? { id: t.booking.id, publicCode: t.booking.publicCode, title: t.booking.title, status: t.booking.status,
    startDate: t.booking.startDate, endDate: t.booking.endDate, renterName: t.customer ?? who(t.customerId), ownerName: "Maya L.", totalCents: t.booking.renterPaidCents } : null);
  if (name === "staff_bookings_lookup") {
    const refused = gate();
    if (refused) return refused;
    const seen = new Map();
    for (const t of portal.tickets) { const b = bookingOf(t); if (b && !seen.has(b.id)) seen.set(b.id, b); }
    const term = String(a.p_term ?? "").trim();
    return { ok: true, items: [...seen.values()].filter((b) => !term || match(`${b.publicCode} ${b.title} ${b.renterName} ${b.ownerName}`, term))
      .map((b) => ({ ...b, openCases: portal.tickets.filter((t) => t.booking?.id === b.id && coarse(stageOf(t)) !== "resolved").length })) };
  }
  if (name === "staff_booking_card") {
    const refused = gate();
    if (refused) return refused;
    const src = portal.tickets.find((t) => t.booking?.id === a.p_booking);
    if (!src) return { ok: false, code: "not_found" };
    const b = src.booking;
    return { ok: true,
      booking: { ...bookingOf(src), quantity: 1, handoff: "pickup", createdAt: now(), renterId: src.customerId ?? "c1", ownerId: "c2" },
      money: { rentalCents: 4400, discountCents: 0, serviceFeeCents: 440, deliveryCents: 0, installationCents: 0, protectionCents: 0, taxCents: 440,
        totalCents: b.renterPaidCents, holdCents: b.holdCents, paymentStatus: "paid", paidAt: now(), paidCents: b.renterPaidCents, refundedCents: b.refundedCents,
        ownerShareCents: b.ownerGetsCents, platformShareCents: b.renterPaidCents - b.ownerGetsCents, transferStatus: "awaiting_connect" },
      refunds: [], transfers: [], timeline: [{ kind: "booking_confirmed", at: now() }],
      cases: portal.tickets.filter((t) => t.booking?.id === b.id && visible(t)).map((t) => ({ id: t.id, publicCode: t.publicCode, subject: t.subject, stage: stageOf(t), customerName: t.customer })) };
  }
  const finance = () => (portal.finance ??= {
    refunds: [
      { id: "r1", code: "RF-301", request: true, caseId: null, caseCode: "CS-1042", customer: "Maya L.", amountCents: 18000, reason: "Owner didn’t show up for pickup", askedBy: "Marcus Lee", askedById: "seed", status: "needs_approval", at: new Date(Date.now() - 5 * H).toISOString() },
      { id: "r2", code: "RF-302", request: true, caseId: null, caseCode: "DSP-1201", customer: "Jordan T.", amountCents: 6336, reason: "Item not as described (photos on case)", askedBy: "Priya Shah", askedById: "seed", status: "needs_approval", at: new Date(Date.now() - 2 * H).toISOString() },
      { id: "r3", code: "RF-298", request: false, caseId: null, caseCode: "CS-1031", customer: "Sam K.", amountCents: 1200, reason: "Late pickup by owner, goodwill", askedBy: "Marcus Lee", askedById: "seed", status: "refunded", at: new Date(Date.now() - 30 * H).toISOString() },
    ],
    cbk: [
      { id: "dp_1QwX", payment: "pi_3Q•••A18", bookingCode: "BK-55188", customer: "Jordan T.", amountCents: 6336, reason: "product_not_received", status: "needs_response", due: new Date(Date.now() + 70 * H).toISOString(), closedAt: null, evidence: { pin: true, receipt: true, msgs: true, photos: 2 } },
      { id: "dp_1QpL", payment: "pi_3Q•••Z02", bookingCode: "BK-55102", customer: "Kim L.", amountCents: 4180, reason: "fraudulent", status: "needs_response", due: new Date(Date.now() + 20 * H).toISOString(), closedAt: null, evidence: { pin: true, receipt: true, msgs: false, photos: 0 } },
      { id: "dp_1QhB", payment: "pi_3Q•••T77", bookingCode: "BK-54990", customer: "Chris B.", amountCents: 9600, reason: "duplicate", status: "under_review", due: null, closedAt: null, evidence: { pin: true, receipt: true, msgs: true, photos: 1 } },
      { id: "dp_1QaE", payment: "pi_3Q•••119", bookingCode: "BK-54871", customer: "Ravi S.", amountCents: 2800, reason: "product_not_received", status: "won", due: null, closedAt: now(), evidence: { pin: true, receipt: true, msgs: true, photos: 3 } },
    ],
    po: [
      { id: "p1", code: "po_9KfA", owner: "Maya L.", amountCents: 2112, bookingCode: "BK-55001", status: "held", canPause: false, why: "Open chargeback dp_1QhB", eligibleAt: now(), paidAt: null, askedAt: null },
      { id: "p2", code: "po_9KcR", owner: "Sam K.", amountCents: 4488, bookingCode: "BK-54990", status: "failed", canPause: false, why: "Bank account closed", eligibleAt: now(), paidAt: null, askedAt: null },
      { id: "p3", code: "po_9KbZ", owner: "Lee M.", amountCents: 3168, bookingCode: "BK-54871", status: "pending", canPause: true, why: null, eligibleAt: new Date(Date.now() + 48 * H).toISOString(), paidAt: null, askedAt: null },
      { id: "p4", code: "po_9KaQ", owner: "Ravi S.", amountCents: 7392, bookingCode: "BK-54800", status: "paid", canPause: false, why: null, eligibleAt: now(), paidAt: now(), askedAt: null },
    ],
  });
  const financeGate = () => {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    return row.role === "agent" && row.team === "finance" ? null : { ok: false, code: "forbidden" };
  };
  const financeLimit = () => state.staff.get(me.id)?.refundLimitCents ?? 20000;
  if (name === "staff_finance_refunds") {
    const refused = financeGate();
    if (refused) return refused;
    return { ok: true, limitCents: financeLimit(), me: me.id, items: finance().refunds };
  }
  if (name === "staff_finance_refund_issue") {
    const refused = financeGate();
    if (refused) return refused;
    const cents = Number(a.p_amount_cents);
    if (!(cents > 0) || String(a.p_reason ?? "").trim().length < 3) return { ok: false, code: "invalid_request" };
    const t = portal.tickets.find((x) => x.publicCode === String(a.p_case_code ?? "").trim().toUpperCase());
    if (!t) return { ok: false, code: "not_found" };
    const needsApproval = cents > financeLimit();
    finance().refunds.unshift({ id: randomUUID(), code: `RF-${300 + finance().refunds.length}`, request: needsApproval, caseId: t.id, caseCode: t.publicCode,
      customer: t.customer ?? "Customer", amountCents: cents, reason: String(a.p_reason).trim(), askedBy: who(me.id), askedById: me.id,
      status: needsApproval ? "needs_approval" : "refunded", at: now() });
    audit(state.staff.get(me.id), "finance_refund_issued", "Finance", "ticket", t.id, String(a.p_reason));
    return { ok: true, needsApproval, amountCents: cents };
  }
  if (name === "staff_finance_refund_decide") {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    if (row.role === "agent" && row.team !== "finance") return { ok: false, code: "forbidden" };
    const legacy = portal.approvals.find((x) => x.id === a.p_request && (x.kind ?? "refund") === "refund");
    const r = finance().refunds.find((x) => x.id === a.p_request) ?? (legacy && { id: legacy.id, amountCents: legacy.amountCents ?? 0, askedById: legacy.requestedBy, status: legacy.status === "pending" ? "needs_approval" : legacy.status, legacy }) ;
    if (!r) return { ok: false, code: "not_found" };
    if (r.status !== "needs_approval" || r.askedById === me.id) return { ok: false, code: "invalid_state" };
    if (!a.p_approve && String(a.p_reason ?? "").trim().length < 3) return { ok: false, code: "reason_required" };
    if (a.p_approve && row.role !== "super_admin" && r.amountCents > financeLimit()) return { ok: false, code: "over_limit" };
    if (r.legacy) r.legacy.status = a.p_approve ? "approved" : "denied";
    else r.status = a.p_approve ? "refunded" : "rejected";
    audit(state.staff.get(me.id), "finance_refund_decided", "Finance", "approval_request", r.id, String(a.p_reason ?? ""));
    return { ok: true, status: a.p_approve ? "approved" : "denied", amountCents: a.p_approve ? r.amountCents : 0 };
  }
  if (name === "staff_finance_chargebacks") {
    const refused = financeGate();
    if (refused) return refused;
    return { ok: true, items: finance().cbk };
  }
  if (name === "staff_finance_chargeback_respond") {
    const refused = financeGate();
    if (refused) return refused;
    const c = finance().cbk.find((x) => x.id === a.p_dispute);
    if (!c) return { ok: false, code: "not_found" };
    if (c.status !== "needs_response") return { ok: false, code: "invalid_state" };
    if (!Array.isArray(a.p_evidence) || !a.p_evidence.length || String(a.p_summary ?? "").trim().length < 10) return { ok: false, code: "invalid_request" };
    c.status = "draft_saved";
    c.due = null;
    audit(state.staff.get(me.id), "finance_chargeback_responded", "Finance", "dispute", c.id, String(a.p_summary));
    return { ok: true };
  }
  if (name === "staff_finance_payouts") {
    const refused = financeGate();
    if (refused) return refused;
    return { ok: true, items: finance().po };
  }
  if (name === "staff_finance_payout_act") {
    const refused = financeGate();
    if (refused) return refused;
    const p = finance().po.find((x) => x.id === a.p_transfer);
    if (!p) return { ok: false, code: "not_found" };
    if (a.p_action === "release" && p.status === "held") { p.status = "pending"; p.why = null; p.canPause = true; }
    else if (a.p_action === "pause" && p.canPause) { p.status = "held"; p.why = String(a.p_reason ?? ""); p.canPause = false; }
    else if (a.p_action === "ask_bank" && p.status === "failed") { p.askedAt = now(); }
    else return { ok: false, code: "invalid_state" };
    audit(state.staff.get(me.id), "finance_payout_changed", "Finance", "payout", p.id, String(a.p_reason ?? ""));
    return { ok: true, status: p.status };
  }
  const trust = () => (portal.trust ??= {
    restrictDays: [7, 14, 30],
    flags: [
      { id: "tf1", code: "F-77", userId: "u-quickcash22", account: "quickcash22", signal: "Same card used on 3 new accounts in 2 days", score: 92, status: "open", at: new Date(Date.now() - 3 * H).toISOString() },
      { id: "tf2", code: "F-76", userId: "u-chrisb", account: "Chris B.", signal: "Asked a renter to pay by Zelle in chat", score: 78, status: "open", at: new Date(Date.now() - 6 * H).toISOString() },
      { id: "tf3", code: "F-74", userId: "u-tomw", account: "Tom W.", signal: "5 high-value bookings in 1 hour", score: 70, status: "open", at: new Date(Date.now() - 20 * H).toISOString() },
      { id: "tf4", code: "F-70", userId: "u-kiml", account: "Kim L.", signal: "Login from a new country", score: 35, status: "dismissed", at: new Date(Date.now() - 50 * H).toISOString() },
    ],
    ids: [
      { id: "ti1", code: "ID-41", userId: "u-ravis", account: "Ravi S.", document: "Driver license", issue: "Name on ID doesn’t match the account name (Ravi Sharma vs Ravi S.)", status: "needs_review", at: new Date(Date.now() - 4 * H).toISOString() },
      { id: "ti2", code: "ID-40", userId: "u-kiml", account: "Kim L.", document: "Passport", issue: "Photo is blurry; Stripe couldn’t read the date of birth", status: "needs_review", at: new Date(Date.now() - 9 * H).toISOString() },
      { id: "ti3", code: "ID-38", userId: "u-leem", account: "Lee M.", document: "Driver license", issue: "", status: "approved", at: new Date(Date.now() - 70 * H).toISOString() },
    ],
    reports: [
      { id: "tr1", kind: "user", code: "R-512", type: "Listing", what: "“Airsoft replica rifle” by Alex P.", by: "Maya L.", why: "Banned or unsafe item: weapons and replicas", copyright: false, status: "open", at: new Date(Date.now() - H).toISOString() },
      { id: "tr2", kind: "user", code: "R-511", type: "Listing", what: "“Kayak” by Sam K.", by: "Rights holder", why: "Copyright notice: photo copied from a store website", copyright: true, status: "open", at: new Date(Date.now() - 7 * H).toISOString() },
      { id: "tr3", kind: "review", code: "R-509", type: "Review", what: "Review on Sam K. by Chris D.", by: "Sam K.", why: "Shares a personal phone number", copyright: false, status: "open", at: new Date(Date.now() - 12 * H).toISOString() },
      { id: "tr4", kind: "user", code: "R-507", type: "Person", what: "Chris B.", by: "Maya L.", why: "Harassment: messages after a declined booking", copyright: false, status: "open", at: new Date(Date.now() - 15 * H).toISOString() },
    ],
    limited: [
      { userId: "u-danr", account: "Dan R.", status: "suspended", reason: "Fraudulent damage claim with edited photos", since: new Date(Date.now() - 120 * H).toISOString(), until: null,
        appeal: { id: "ta1", message: "It was my brother’s account, he made the claim.", at: new Date(Date.now() - 30 * H).toISOString() }, pending: null },
      { userId: "u-tomw", account: "Tom W.", status: "restricted", reason: "Unusual booking pattern under review", since: new Date(Date.now() - 18 * H).toISOString(),
        until: new Date(Date.now() + 150 * H).toISOString(), appeal: null, pending: null },
    ],
    accounts: {},
    requests: [],
  });
  const trustGate = () => {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    return row.role === "agent" && row.team === "trust" ? null : { ok: false, code: "forbidden" };
  };
  const reasonOk = (r) => String(r ?? "").trim().length >= 3;
  const acct = (id) => (trust().accounts[id] ??= { status: "active", warned: false, payoutsBlocked: false, listingsHidden: false, idCheck: false, idVerified: false, pending: null });
  if (name === "staff_trust_flags") {
    const refused = trustGate();
    if (refused) return refused;
    return { ok: true, restrictDays: trust().restrictDays, items: [...trust().flags].sort((x, y) => (y.status === "open") - (x.status === "open")) };
  }
  if (name === "staff_trust_flag_decide") {
    const refused = trustGate();
    if (refused) return refused;
    const f = trust().flags.find((x) => x.id === a.p_flag);
    if (!f) return { ok: false, code: "not_found" };
    if (f.status !== "open") return { ok: false, code: "invalid_state" };
    if (!["dismiss", "restrict"].includes(a.p_action) || (a.p_action === "restrict" && !trust().restrictDays.includes(a.p_days))) return { ok: false, code: "invalid_request" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    if (a.p_action === "restrict") {
      trust().limited.unshift({ userId: f.userId, account: f.account, status: "restricted", reason: String(a.p_reason).trim(), since: now(),
        until: new Date(Date.now() + a.p_days * 24 * H).toISOString(), appeal: null, pending: null });
    }
    f.status = a.p_action === "dismiss" ? "dismissed" : "restricted";
    audit(state.staff.get(me.id), `trust_flag_${f.status}`, "Trust & safety", "risk_flag", f.id, String(a.p_reason));
    return { ok: true, status: f.status };
  }
  if (name === "staff_trust_id_checks") {
    const refused = trustGate();
    if (refused) return refused;
    return { ok: true, items: [...trust().ids].sort((x, y) => (y.status === "needs_review") - (x.status === "needs_review")) };
  }
  if (name === "staff_trust_id_decide") {
    const refused = trustGate();
    if (refused) return refused;
    const c = trust().ids.find((x) => x.id === a.p_check);
    if (!c) return { ok: false, code: "not_found" };
    if (!["approve", "retry", "reject"].includes(a.p_action)) return { ok: false, code: "invalid_request" };
    if (c.status !== "needs_review") return { ok: false, code: "invalid_state" };
    if (a.p_action !== "retry" && !reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    c.status = { approve: "approved", retry: "pending", reject: "rejected" }[a.p_action];
    if (a.p_action === "retry") c.issue = "Waiting for a new photo";
    audit(state.staff.get(me.id), `trust_id_${c.status}`, "Trust & safety", "id_check", c.id, String(a.p_reason ?? ""));
    return { ok: true, status: c.status };
  }
  if (name === "staff_trust_reports") {
    const refused = trustGate();
    if (refused) return refused;
    return { ok: true, restrictDays: 7, items: [...trust().reports].sort((x, y) => (y.status === "open") - (x.status === "open")) };
  }
  if (name === "staff_trust_report_decide") {
    const refused = trustGate();
    if (refused) return refused;
    const r = trust().reports.find((x) => x.id === a.p_report && x.kind === a.p_kind);
    if (!r) return { ok: false, code: "not_found" };
    if (!["remove", "dismiss"].includes(a.p_action)) return { ok: false, code: "invalid_request" };
    if (r.status !== "open") return { ok: false, code: "invalid_state" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    if (a.p_action === "remove" && r.type === "Person") {
      trust().limited.unshift({ userId: `u-${r.what}`, account: r.what, status: "restricted", reason: String(a.p_reason).trim(), since: now(),
        until: new Date(Date.now() + 7 * 24 * H).toISOString(), appeal: null, pending: null });
    }
    r.status = a.p_action === "remove" ? "removed" : "dismissed";
    audit(state.staff.get(me.id), `trust_report_${r.status}`, "Trust & safety", "report", r.id, String(a.p_reason));
    return { ok: true, status: r.status };
  }
  if (name === "staff_trust_restrictions") {
    const refused = trustGate();
    if (refused) return refused;
    return { ok: true, lockoutMonths: 6, items: trust().limited };
  }
  const limitedRow = (userId) => trust().limited.find((x) => x.userId === userId);
  const suspensionLift = (row, reason) => {
    trust().requests.push({ id: randomUUID(), userId: row.userId, account: row.account, changes: ["Lift suspension"], by: me.id, reason, status: "pending", caseId: null, at: now() });
    row.pending = ["Lift suspension"];
  };
  if (name === "staff_trust_restriction_lift") {
    const refused = trustGate();
    if (refused) return refused;
    const row = limitedRow(a.p_user);
    if (!row) return { ok: false, code: "not_found" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    if (row.status === "suspended") {
      if (row.pending) return { ok: false, code: "already_pending" };
      suspensionLift(row, String(a.p_reason).trim());
      audit(state.staff.get(me.id), "trust_suspension_lift_requested", "Trust & safety", "account", row.userId, String(a.p_reason));
      return { ok: true, needsApproval: true };
    }
    trust().limited.splice(trust().limited.indexOf(row), 1);
    audit(state.staff.get(me.id), "trust_restriction_lifted", "Trust & safety", "account", row.userId, String(a.p_reason));
    return { ok: true, needsApproval: false };
  }
  if (name === "staff_trust_appeal_decide") {
    const refused = trustGate();
    if (refused) return refused;
    const row = limitedRow(a.p_user);
    if (!row?.appeal) return { ok: false, code: "not_found" };
    if (!["keep", "lift"].includes(a.p_decision)) return { ok: false, code: "invalid_request" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    let needsApproval = false;
    if (a.p_decision === "lift") {
      if (row.status === "suspended") {
        if (row.pending) return { ok: false, code: "already_pending" };
        suspensionLift(row, String(a.p_reason).trim());
        needsApproval = true;
      } else trust().limited.splice(trust().limited.indexOf(row), 1);
    }
    row.appeal = null;
    audit(state.staff.get(me.id), "trust_appeal_decided", "Trust & safety", "account", a.p_user, String(a.p_reason));
    return { ok: true, needsApproval };
  }
  if (name === "staff_account_action") {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    if (row.role === "super_admin") return { ok: false, code: "forbidden" };
    const t = portal.tickets.find((x) => x.id === a.p_case);
    if (!t || !visible(t)) return { ok: false, code: "not_found" };
    const ids = [t.customerId ?? "c1", ...(t.otherParty ? ["c2"] : [])];
    if (!ids.includes(a.p_user) || !["active", "warned", "restricted", "suspended"].includes(a.p_status)) return { ok: false, code: "invalid_request" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    const u = acct(a.p_user);
    const direct = row.role === "admin";
    const state_ = u.status !== "active" ? u.status : u.warned ? "warned" : "active";
    const light = [];
    const heavy = [];
    if (a.p_status !== state_) {
      if (a.p_status === "warned" && state_ === "active") light.push("warned");
      else if (a.p_status === "active" && state_ === "warned") light.push("warning cleared");
      else if (["restricted", "suspended"].includes(a.p_status)) heavy.push(a.p_status);
      else heavy.push(a.p_status === "warned" ? "restrictions lifted, warned" : "restrictions lifted");
    }
    if (Boolean(a.p_block_payouts) !== u.payoutsBlocked) heavy.push(a.p_block_payouts ? "payouts blocked" : "payouts unblocked");
    if (Boolean(a.p_hide_listings) !== u.listingsHidden) heavy.push(a.p_hide_listings ? "listings hidden" : "listings visible");
    if (Boolean(a.p_id_check) !== u.idCheck) light.push(a.p_id_check ? "ID check requested" : "ID check removed");
    if (!light.length && !heavy.length) return { ok: false, code: "no_change" };
    if (!direct && heavy.length && u.pending) return { ok: false, code: "already_pending" };
    if (light.some((x) => x.startsWith("warn"))) { u.warned = a.p_status === "warned"; }
    u.idCheck = Boolean(a.p_id_check);
    let requestId = null;
    if (direct) {
      u.status = a.p_status === "warned" ? "active" : a.p_status;
      u.warned = a.p_status === "warned";
      u.payoutsBlocked = Boolean(a.p_block_payouts);
      u.listingsHidden = Boolean(a.p_hide_listings);
    } else if (heavy.length) {
      u.pending = { changes: heavy, by: who(me.id), byId: me.id };
      requestId = randomUUID();
      trust().requests.push({ id: requestId, userId: a.p_user, account: a.p_user === (t.customerId ?? "c1") ? t.customer : t.otherParty?.name, changes: heavy,
        by: me.id, reason: String(a.p_reason).trim(), status: "pending", caseId: t.id, at: now(),
        want: { status: a.p_status, payoutsBlocked: Boolean(a.p_block_payouts), listingsHidden: Boolean(a.p_hide_listings) } });
    }
    const applied = direct ? [...light, ...heavy] : light;
    audit(state.staff.get(me.id), applied.length ? "account_action_applied" : "account_action_requested", "Trust & safety", "account", a.p_user, String(a.p_reason));
    return { ok: true, applied, pending: direct ? [] : heavy, requestId };
  }
  if (name === "staff_support_overview") {
    const refused = gate();
    if (refused) return refused;
    const open = portal.tickets.filter((t) => t.status !== "resolved");
    return {
      ok: true, role: roleOf(), openNow: true, timeZone: "America/Chicago", onCall: portal.onCall ? who(portal.onCall) : null,
      hours: Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d, i) => [d, i < 5 ? { open: "09:00", close: "17:00" } : null])),
      streams: ["help", "tech", "disputes"].map((id) => ({
        id, open: open.filter((t) => caseJson(t).stream === id).length,
        triage: open.filter((t) => queueOf(t) === "triage" && caseJson(t).stream === id).length,
        overdue: open.filter((t) => t.status === "overdue" && caseJson(t).stream === id).length,
        resolved: portal.tickets.filter((t) => t.status === "resolved" && caseJson(t).stream === id).length, disputesOpen: 0,
      })),
      counts: {
        open: open.length, unassigned: open.filter((t) => !t.assignee).length, overdue: open.filter((t) => t.status === "overdue").length,
        mine: open.filter((t) => t.assignee === me.id).length, triage: open.filter((t) => queueOf(t) === "triage").length,
        escalated: open.filter((t) => t.escalationReason).length, approvals: pendingApprovals(),
        satisfaction: 4.6,
      },
      queues: QUEUES.map(([id, qname]) => ({ id, name: qname, team: "support", open: open.filter((t) => queueOf(t) === id).length, overdue: 0 })),
      attention: open.filter((t) => t.status === "overdue" && visible(t)).map(caseJson),
      escalations: isAgent() ? [] : open.filter((t) => t.escalationReason).map(caseJson),
      recent: portal.ticketMessages.filter((m) => m.kind === "system").slice(-8).reverse().map((m) => {
        const t = portal.tickets.find((x) => x.id === m.ticketId);
        return { at: m.at, who: m.author, text: m.body, caseId: m.ticketId, caseCode: t?.publicCode ?? null };
      }),
      team: team(),
    };
  }
  if (name === "staff_cases") {
    const refused = gate();
    if (refused) return refused;
    const v = String(a.p_view ?? "all_open");
    if (isAgent() && (v === "triage" || v === "escalated")) return { ok: false, code: "invalid_view" };
    const qf = String(a.p_queue ?? "");
    const scope = portal.tickets.filter(visible).filter((t) => !t.mergedInto)
      .filter((t) => !qf || (qf.startsWith("stream:") ? caseJson(t).stream === qf.slice(7) && queueOf(t) !== "triage" : queueOf(t) === qf))
      .filter((t) => !a.p_search || match(`${t.publicCode} ${t.subject} ${t.customer} ${t.bookingCode ?? ""}`, a.p_search));
    const open = (t) => caseJson(t).status !== "resolved" && caseJson(t).status !== "closed";
    const test = {
      all_open: open, mine: (t) => t.assignee === me.id && open(t), unassigned: (t) => !t.assignee && open(t),
      overdue: (t) => t.status === "overdue", high: (t) => ["high", "urgent"].includes(t.priority) && open(t),
      waiting: (t) => caseJson(t).status === "waiting", escalated: (t) => Boolean(t.escalationReason) && open(t),
      triage: (t) => queueOf(t) === "triage" && open(t), resolved: (t) => !open(t),
    };
    const counts = Object.fromEntries(["all_open", "mine", "overdue", "high", "waiting", "resolved", "unassigned"].map((k) => [k, scope.filter(test[k]).length]));
    return { ok: true, items: scope.filter(test[v] ?? open).map(caseJson), counts };
  }
  if (name === "staff_case_detail") {
    const refused = gate();
    if (refused) return refused;
    const t = portal.tickets.find((x) => x.id === a.p_ticket);
    if (!t) return { ok: false, code: "not_found" };
    if (!visible(t)) return { ok: false, code: "forbidden" };
    const row = state.staff.get(me.id) ?? {};
    const events = [
      ...(t.events ?? [{ kind: "customer", at: t.createdAt ?? now(), body: t.message || t.subject, side: t.customerSide ?? "customer", author: t.customer ?? who(t.customerId) }]),
      ...portal.ticketMessages.filter((m) => m.ticketId === t.id && m.kind).map((m) => ({ kind: m.kind, at: m.at, body: m.body, author: m.author, toParty: m.toParty ?? null, side: null })),
    ].sort((x, y) => String(x.at).localeCompare(String(y.at)));
    const people = [
      { id: t.customerId ?? "c1", name: t.customer ?? who(t.customerId), side: t.customerSide ?? "customer", phoneVerified: true, phone: t.phoneMasked ?? "•••-0177", contactMasked: true, otherCases: 1, ...acct(t.customerId ?? "c1") },
      ...(t.otherParty ? [{ id: "c2", name: t.otherParty.name, side: t.otherParty.side, phoneVerified: true, phone: t.otherParty.phone ?? "•••-4821", contactMasked: true, otherCases: 0, ...acct("c2") }] : []),
    ];
    return {
      ok: true, case: caseJson(t), events,
      evidence: t.evidence ?? null,
      related: portal.tickets.filter((x) => x.id !== t.id && (x.customer === t.customer || (t.bookingCode && x.bookingCode === t.bookingCode)))
        .map((x) => ({ id: x.id, publicCode: x.publicCode, subject: x.subject, stage: stageOf(x), createdAt: x.createdAt ?? now(), sameBooking: Boolean(t.bookingCode) && x.bookingCode === t.bookingCode })),
      people, booking: t.booking ?? null,
      queues: QUEUES.map(([id, qname, , sup]) => ({ id, name: qname, team: "support", supervisorOnly: sup })),
      staff: team().filter((x) => x.role !== "super_admin").map((x) => ({ ...x, team: state.staff.get(x.userId)?.team ?? "support" })),
      savedReplies: (portal.savedReplies ?? []).map((r) => ({ id: r.id, title: r.title, body: r.body, followUp: r.followUp ?? "none" })),
      categories: ["Account", "Bidding", "Booking", "Bug", "Chargeback", "Damage", "Handoff", "Not as described", "Other", "Payments", "Payouts", "Safety"],
      role: roleOf(), team: row.team ?? "support", canApprove: roleOf() !== "agent",
      refundLimitCents: row.refundLimitCents ?? (roleOf() === "agent" ? 20000 : 100000),
      settings: { appealDays: 7, reminderHours: 12, noResponse: "default", autoCloseDays: 7 },
    };
  }
  if (name === "staff_switch_role") {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    if (!(row.switchRoles ?? []).includes(a.p_role)) return { ok: false, code: "forbidden" };
    const changed = row.role !== a.p_role;
    row.role = a.p_role;
    row.team = a.p_role === "super_admin" ? "leadership" : "support";
    row.refundLimitCents = { agent: 20000, admin: 100000, super_admin: null }[a.p_role];
    audit(row, "staff_role_switched", "staff", "staff_member", me.id, "Switched role for testing");
    return { ok: true, role: a.p_role, changed };
  }
  if (name === "staff_my_work") {
    const refused = gate();
    if (refused) return refused;
    const open = (t) => !["resolved", "closed"].includes(caseJson(t).status) && !t.mergedInto;
    const mine = portal.tickets.filter((t) => t.assignee === me.id && open(t)).map(caseJson);
    const pool = portal.tickets.filter((t) => !t.assignee && open(t) && visible(t)).map(caseJson);
    const row = state.staff.get(me.id) ?? {};
    return { ok: true,
      counts: { mine: mine.length, dueSoon: mine.filter((c) => c.status === "open").length, waiting: mine.filter((c) => c.status === "waiting").length,
        awaitingApproval: portal.tickets.filter((t) => t.decision?.state === "pending" && t.decision.by === me.id).length },
      next: pool[0] ?? null, mine, unassigned: pool.slice(0, 6), unassignedCount: pool.length,
      announcements: (portal.announcements ?? []).filter((x) => new Date(x.endsAt).getTime() > Date.now() && (!x.team || x.team === (row.team ?? "support")))
        .map((x) => ({ id: x.id, title: x.title, body: x.body, by: x.by, endsAt: x.endsAt })), me: { name: who(me.id), team: row.team ?? "support", available: row.available ?? true } };
  }
  if (name === "staff_my_performance") {
    const refused = gate();
    if (refused) return refused;
    const mine = portal.tickets.filter((t) => t.assignee === me.id);
    return { ok: true, resolved: mine.filter((t) => ["resolved", "closed"].includes(caseJson(t).status)).length,
      open: mine.filter((t) => !["resolved", "closed"].includes(caseJson(t).status)).length, rating: 4.8, ratings: 5,
      decisions: portal.tickets.filter((t) => t.decision?.by === me.id).length,
      decisionsPending: portal.tickets.filter((t) => t.decision?.by === me.id && t.decision.state === "pending").length,
      comments: [{ score: 5, comment: "Fast and clear, thank you!", publicCode: "DSP-1176" }], reviews: (portal.qualityReviews ?? []).filter((x) => x.agentId === me.id) };
  }
  if (name === "staff_case_update") {
    const refused = gate();
    if (refused) return refused;
    const t = portal.tickets.find((x) => x.id === a.p_ticket);
    if (!t) return { ok: false, code: "invalid_request" };
    const p = a.p_payload ?? {};
    if (roleOf() === "super_admin" && !["note", "legal_hold"].includes(a.p_action)) return { ok: false, code: "forbidden" };
    if (isAgent() && a.p_action !== "note" && t.assignee !== me.id) return { ok: false, code: "not_assigned" };
    const ev = (kind, body, extra = {}) => portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), kind, body, ...extra });
    switch (a.p_action) {
      case "message":
        ev("staff", String(p.body ?? ""), { toParty: p.party ?? "customer" });
        t.firstReplyAt ??= now(); t.assignee ??= me.id;
        if (p.followUp === "wait") { t.stage = p.party === "customer" || p.party === t.customerSide ? "waiting_customer" : "waiting_other"; t.waitParty = p.party; t.waitUntil = new Date(Date.now() + 48 * H).toISOString(); }
        else if (p.followUp === "resolve") { t.stage = "resolved"; t.resolution = "Answered"; }
        else if (stageOf(t) === "new") t.stage = "open";
        portal.customerNotices = [...(portal.customerNotices ?? []), { to: t.customerId, ticketId: t.id }];
        break;
      case "note": ev("note", String(p.body ?? "")); for (const m of p.mentions ?? []) portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to: m, text: `${who(me.id)} mentioned you on ${t.publicCode}`, ticketId: t.id }]; break;
      case "ask_info":
        if (![24, 48, 72].includes(Number(p.hours)) || !p.body) return { ok: false, code: "invalid_request" };
        ev("staff", String(p.body), { toParty: p.party }); ev("system", `Asked the ${p.party} to respond within ${p.hours} hours.`);
        t.stage = p.party === "customer" || p.party === t.customerSide ? "waiting_customer" : "waiting_other"; t.waitParty = p.party;
        t.waitUntil = new Date(Date.now() + Number(p.hours) * H).toISOString(); t.firstReplyAt ??= now();
        break;
      case "log_call":
        t.callAttempts = (t.callAttempts ?? 0) + (p.outcome === "reached" ? 0 : 1);
        ev("system", `Call: ${String(p.outcome).replace(/_/g, " ")}${p.body ? ` · ${p.body}` : ""}.`);
        if (p.outcome === "reached") t.stage = "open"; else if (t.callAttempts >= 3) { t.stage = "resolved"; t.resolution = "Couldn’t reach the customer"; } else { t.stage = "waiting_customer"; t.waitParty = "customer"; t.waitUntil = new Date(Date.now() + 24 * H).toISOString(); }
        break;
      case "resolve":
        if (t.caseType === "dispute" && !t.decision) return { ok: false, code: "decision_required" };
        if (p.body) ev("staff", String(p.body), { toParty: "customer" });
        t.stage = "resolved"; t.resolution = p.resolution ?? "Answered"; ev("system", `Resolved: ${t.resolution}.`);
        break;
      case "close": t.stage = "closed"; ev("system", "Closed now. The appeal window has ended."); break;
      case "stage": t.stage = p.stage; if (String(p.stage).startsWith("waiting")) t.waitUntil = new Date(Date.now() + 48 * H).toISOString(); break;
      case "category": t.category = p.category; break;
      case "tags": t.caseTags = p.tags ?? []; break;
      case "link": t.linked = [...new Set([...(t.linked ?? []), p.other])]; { const o = portal.tickets.find((x) => x.id === p.other); if (o) o.linked = [...new Set([...(o.linked ?? []), t.id])]; } break;
      case "merge": { const o = portal.tickets.find((x) => x.id === p.from); if (o) { o.mergedInto = t.publicCode; o.stage = "closed"; ev("system", `Combined ${o.publicCode} into this case.`); } break; }
      case "legal_hold": if (isAgent()) return { ok: false, code: "forbidden" }; t.legalHold = p.on !== false; break;
      case "decision": {
        const cents = Number(p.amountCents ?? 0);
        const limit = state.staff.get(me.id)?.refundLimitCents ?? (isAgent() ? 20000 : 100000);
        const pending = cents > limit;
        t.decision = { outcome: p.outcome, amountCents: cents, reasonCode: p.reasonCode, note: p.note, by: me.id, at: now(), state: pending ? "pending" : "done" };
        t.stage = pending ? "pending_approval" : "resolved";
        if (!pending) t.appealUntil = new Date(Date.now() + 7 * 24 * H).toISOString();
        ev("system", pending ? "Decision sent for approval (over your limit)." : "Decision applied. Either side can appeal within 7 days.");
        if (pending) portal.approvals.push({ id: randomUUID(), status: "pending", kind: "dispute_payout", ticketId: t.id, requestedCents: cents, requestedBy: me.id });
        break;
      }
      default: return { ok: false, code: "invalid_request" };
    }
    audit(state.staff.get(me.id), a.p_action, "support", "ticket", t.id, String(a.p_reason ?? ""));
    return { ok: true, action: a.p_action, case: caseJson(t) };
  }
  if (name === "staff_case_action") {
    const refused = gate();
    if (refused) return refused;
    const t = portal.tickets.find((x) => x.id === a.p_ticket);
    if (!t) return { ok: false, code: "invalid_request" };
    const payload = a.p_payload ?? {};
    if (isAgent() && (["priority", "triage"].includes(a.p_action) || (a.p_action === "assign" && payload.assignee && payload.assignee !== me.id))) {
      return { ok: false, code: "forbidden" };
    }
    const ev = (kind, body) => portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), kind, body });
    if (a.p_action === "reply") {
      ev("staff", String(payload.body ?? ""));
      t.status = "waiting"; t.stage = "waiting_customer"; t.firstReplyAt ??= now(); t.waitingSince = now();
      portal.customerNotices = [...(portal.customerNotices ?? []), { to: t.customerId, ticketId: t.id }];
    }
    if (a.p_action === "assign") { t.assignee = payload.assignee ?? me.id; ev("system", `Assigned to ${who(t.assignee)}.`); }
    if (a.p_action === "transfer" || a.p_action === "triage") {
      t.queue = payload.queue; t.triageReasons = []; t.assignee = payload.assignee ?? null;
      ev("note", `Moved to ${QUEUES.find((x) => x[0] === payload.queue)?.[1]}${a.p_reason ? `: ${a.p_reason}` : ""}`);
      if (a.p_action === "triage" || payload.notify) portal.customerNotices = [...(portal.customerNotices ?? []), { to: t.customerId, ticketId: t.id }];
    }
    if (a.p_action === "escalate") {
      t.escalationReason = String(a.p_reason ?? ""); t.escalatedBy = me.id; t.priority = t.priority === "urgent" ? "urgent" : "high"; t.assignee ??= me.id;
      ev("note", `Asked a supervisor: ${a.p_reason}`);
    }
    if (a.p_action === "priority") t.priority = payload.priority;
    if (a.p_action === "reopen") { t.status = "open"; t.stage = "open"; }
    audit(state.staff.get(me.id), a.p_action, "support", "ticket", t.id, String(a.p_reason ?? ""));
    return { ok: true, action: a.p_action, case: caseJson(t) };
  }
  if (name === "staff_cases_bulk") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    let done = 0;
    if (!["assign", "transfer", "priority"].includes(a.p_action) || !(a.p_tickets ?? []).length) return { ok: false, code: "invalid_request" };
    for (const id of a.p_tickets ?? []) {
      const t = portal.tickets.find((x) => x.id === id);
      if (!t) continue;
      if (a.p_action === "assign") { t.assignee = a.p_payload?.assignee ?? me.id; }
      if (a.p_action === "transfer") {
        t.queue = a.p_payload?.queue; t.assignee = null; t.triageReasons = [];
        if (a.p_payload?.notify) portal.customerNotices = [...(portal.customerNotices ?? []), { to: t.customerId, ticketId: t.id }];
      }
      if (a.p_action === "priority") t.priority = a.p_payload?.priority;
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), kind: "system", body: a.p_action === "assign" ? `Assigned to ${who(t.assignee)}.` : a.p_action === "priority" ? `Priority set to ${t.priority}.` : `Moved to ${QUEUES.find((x) => x[0] === t.queue)?.[1]}.` });
      done++;
    }
    audit(state.staff.get(me.id), "cases_bulk", "support", "ticket", String(done), String(a.p_reason ?? ""));
    return { ok: true, done, failed: 0 };
  }
  if (name === "staff_set_available") {
    const refused = gate();
    if (refused) return refused;
    state.staff.get(me.id).available = a.p_available !== false;
    return { ok: true, available: a.p_available !== false };
  }
  if (name === "staff_set_team") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent() || (a.p_on_call !== null && a.p_on_call !== undefined && roleOf() !== "super_admin")) return { ok: false, code: "forbidden" };
    const row = state.staff.get(a.p_user);
    if (!row) return { ok: false, code: "invalid_request" };
    if (a.p_capacity) row.capacity = a.p_capacity;
    if (a.p_on_call === true) portal.onCall = a.p_user;
    if (a.p_on_call === false && portal.onCall === a.p_user) portal.onCall = null;
    return { ok: true };
  }
  if (name === "staff_my_approvals") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const me_ = state.staff.get(me.id);
    const limit = me_?.refundLimitCents ?? null;
    const lim = (id) => state.staff.get(id)?.refundLimitCents ?? null;
    const nameOf = (x) => (state.users.has(x) ? who(x) : x ?? "Support agent");
    const roleLabel = (x) => (state.staff.get(x)?.role === "admin" ? "Support supervisor" : state.staff.get(x)?.role === "super_admin" ? "Admin" : "Support agent");
    const why = (kind, cents, by) => {
      if (by === me.id) return "own";
      if (me_.role === "super_admin") return null;
      if (kind === "config_change") return "admin_only";
      if (kind === "account_action") return null;
      if (kind === "dispute_payout" && state.staff.get(by) && state.staff.get(by).role !== "agent") return "admin_only";
      return (cents ?? 0) > (limit ?? 0) ? "over_limit" : null;
    };
    const items = [
      ...portal.approvals.filter((x) => x.status === "pending").map((x) => {
        const t = portal.tickets.find((y) => y.id === x.ticketId);
        const kind = x.kind ?? "refund";
        const w = why(kind, x.requestedCents ?? x.amountCents, x.requestedBy);
        return { id: x.id, kind, entityType: "booking", entityId: x.bookingId ?? "", requestedCents: x.requestedCents ?? x.amountCents ?? null,
          reason: x.reason ?? t?.decision?.note ?? "Needs approval", requestedBy: nameOf(x.requestedBy), requestedById: x.requestedBy ?? null,
          requesterRole: x.requesterRole ?? roleLabel(x.requestedBy), requesterLimitCents: lim(x.requestedBy), outcome: t?.decision?.outcome ?? null,
          createdAt: x.createdAt ?? now(), bookingCode: x.bookingCode ?? t?.bookingCode ?? null,
          caseId: t?.id ?? null, caseCode: t?.publicCode ?? null, customer: t?.customer ?? null, changes: null, canDecide: w === null, why: w };
      }),
      ...finance().refunds.filter((x) => x.status === "needs_approval").map((x) => {
        const w = why("refund", x.amountCents, x.askedById);
        return { id: x.id, kind: "refund", entityType: "booking", entityId: "", requestedCents: x.amountCents, reason: x.reason, requestedBy: x.askedBy,
          requestedById: x.askedById, requesterRole: "Support agent", requesterLimitCents: lim(x.askedById), outcome: null, createdAt: x.at, bookingCode: null, caseId: x.caseId, caseCode: x.caseCode,
          customer: x.customer, changes: null, canDecide: w === null, why: w };
      }),
      ...trust().requests.filter((x) => x.status === "pending").map((x) => {
        const w = why("account_action", null, x.by);
        const t = portal.tickets.find((y) => y.id === x.caseId);
        return { id: x.id, kind: "account_action", entityType: "account", entityId: x.userId, requestedCents: null, reason: x.reason, requestedBy: nameOf(x.by),
          requestedById: x.by, requesterRole: roleLabel(x.by), requesterLimitCents: lim(x.by), outcome: null, createdAt: x.at ?? now(), bookingCode: null, caseId: t?.id ?? null, caseCode: t?.publicCode ?? null,
          customer: x.account ?? null, changes: x.changes, canDecide: w === null, why: w };
      }),
    ];
    const appeals = [
      ...trust().limited.filter((r) => r.appeal).map((r) => ({
        kind: "account", id: r.appeal.id, who: r.account, message: r.appeal.message, at: r.appeal.at,
        what: `${r.status === "suspended" ? "Suspended" : "Restricted"}: ${r.reason}`, originalById: r.setBy ?? null,
        originalBy: r.setBy ? nameOf(r.setBy) : null, canDecide: r.setBy !== me.id, why: r.setBy === me.id ? "own_decision" : null,
      })),
      ...portal.tickets.filter((t) => stageOf(t) === "appeal_review" && t.appeal).map((t) => ({
        kind: "case", id: t.id, caseId: t.id, caseCode: t.publicCode, subject: t.subject, who: t.appeal.byName ?? t.customer, message: t.appeal.reason,
        at: t.appeal.at ?? now(), what: `${String(t.decision?.outcome ?? "decision").replace(/_/g, " ")} $${((t.decision?.amountCents ?? 0) / 100).toFixed(2)}`,
        reviewer: t.assignee ? who(t.assignee) : null,
        originalById: t.decision?.by ?? null, originalBy: t.decision?.by ? nameOf(t.decision.by) : null,
        canDecide: t.decision?.by !== me.id, why: t.decision?.by === me.id ? "own_decision" : null,
      })),
    ];
    return { ok: true, role: me_.role, me: me.id, limitCents: limit, appealDays: 7, items, appeals };
  }
  if (name === "staff_decide_money_approval") {
    const refused = gate();
    if (refused) return refused;
    const row = state.staff.get(me.id);
    if (row.role === "agent") return { ok: false, code: "forbidden" };
    if (String(a.p_reason ?? "").trim().length < 3 || !String(a.p_code ?? "").trim()) return { ok: false, code: "reason_or_code_required" };
    const item = portal.approvals.find((x) => x.id === a.p_request);
    if (!item || item.status !== "pending") return { ok: false, code: "not_pending" };
    const requester = state.staff.get(item.requestedBy);
    if (item.requestedBy === me.id || (row.role === "admin" && (requester?.role !== "agent" || (item.requestedCents ?? 0) > (row.refundLimitCents ?? 0)))) return { ok: false, code: "needs_admin" };
    const t = portal.tickets.find((y) => y.id === item.ticketId);
    item.status = a.p_approve ? "approved" : "denied";
    if (t) {
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), kind: "system", body: a.p_approve ? "Decision approved and applied." : `Decision returned: ${a.p_reason}` });
      if (a.p_approve) { t.decision = { ...t.decision, state: "done" }; t.stage = "resolved"; t.appealUntil = new Date(Date.now() + 7 * 24 * H).toISOString(); }
      else { t.decision = null; t.stage = "under_review"; }
    }
    if (!a.p_approve) portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to: item.requestedBy, text: `Your decision on ${t?.publicCode ?? "a case"} was returned: ${a.p_reason}`, ticketId: t?.id ?? null }];
    audit(state.staff.get(me.id), "money_approval_decided", "Approvals", "approval_request", item.id, String(a.p_reason));
    return { ok: true, status: item.status };
  }
  if (name === "staff_account_action_decide") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const req = trust().requests.find((x) => x.id === a.p_request);
    if (!req) return { ok: false, code: "not_found" };
    if (req.by === me.id) return { ok: false, code: "own_request" };
    if (req.status !== "pending") return { ok: false, code: "invalid_state" };
    const why_ = String(a.p_reason ?? "").trim() || (a.p_approve ? "Approved" : "");
    if (!reasonOk(why_)) return { ok: false, code: "reason_required" };
    req.status = a.p_approve ? "approved" : "denied";
    const u = acct(req.userId);
    u.pending = null;
    if (a.p_approve) {
      if (req.want) Object.assign(u, { status: req.want.status === "warned" ? "active" : req.want.status, warned: req.want.status === "warned", payoutsBlocked: req.want.payoutsBlocked, listingsHidden: req.want.listingsHidden });
      else { u.status = "active"; const i = trust().limited.findIndex((x) => x.userId === req.userId); if (i >= 0) trust().limited.splice(i, 1); }
    } else {
      const row = trust().limited.find((x) => x.userId === req.userId);
      if (row) row.pending = null;
    }
    portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to: req.by, text: `Your account request for ${req.account ?? "an account"} was ${a.p_approve ? "approved" : `declined: ${why_}`}`, ticketId: req.caseId }];
    audit(state.staff.get(me.id), "account_action_decided", "Approvals", "approval_request", req.id, why_);
    return { ok: true, status: req.status };
  }
  if (name === "staff_appeal_decide") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    if (!["account", "case"].includes(a.p_kind) || !["keep", "change"].includes(a.p_decision)) return { ok: false, code: "invalid_request" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    if (a.p_kind === "account") {
      const row = trust().limited.find((x) => x.appeal?.id === a.p_id);
      if (!row) return { ok: false, code: "not_found" };
      if (row.setBy === me.id) return { ok: false, code: "own_decision" };
      if (a.p_decision === "change") { trust().limited.splice(trust().limited.indexOf(row), 1); acct(row.userId).status = "active"; }
      else row.appeal = null;
    } else {
      const t = portal.tickets.find((x) => x.id === a.p_id && stageOf(x) === "appeal_review" && x.appeal);
      if (!t) return { ok: false, code: "not_found" };
      if (t.decision?.by === me.id) return { ok: false, code: "own_decision" };
      t.appeal = { ...t.appeal, outcome: a.p_decision === "keep" ? "kept" : "new_decision" };
      t.stage = a.p_decision === "keep" ? "closed" : "under_review";
      if (a.p_decision === "change") t.assignee = me.id;
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), kind: "system", body: `Appeal ${a.p_decision === "keep" ? "turned down; the original decision stands" : "accepted; a new decision will be recorded"}.` });
    }
    audit(state.staff.get(me.id), "appeal_decided", "Approvals", a.p_kind, a.p_id, String(a.p_reason));
    return { ok: true, decision: a.p_decision };
  }
  const teamOfQueue = (id) => ({ payments: "finance", safety: "trust", bugs: "engineering", escalations: "leadership" })[id] ?? "support";
  const activeStaff = () => [...state.staff.entries()].filter(([, r]) => r.status === "active");
  const staffLoad = (id) => portal.tickets.filter((t) => t.assignee === id && !["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto).length;
  if (name === "staff_triage_list") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const route = { Booking: "general", Payments: "payments", Payouts: "payments", Chargeback: "payments", Bidding: "general", Handoff: "disputes",
      Damage: "disputes", "Not as described": "disputes", Account: "general", Safety: "safety", Bug: "bugs", Other: "general" };
    const agents = activeStaff().filter(([, r]) => r.role === "agent");
    return {
      ok: true, mode: portal.triageMode ?? "unclear",
      items: portal.tickets.filter((t) => queueOf(t) === "triage" && !["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto)
        .map((t) => ({ case: caseJson(t), message: t.message || t.subject, suggested: route[t.category] ?? "general" })),
      queues: QUEUES.filter(([id]) => id !== "triage").map(([id, qname, stream, sup]) => ({
        id, name: qname, team: teamOfQueue(id), stream, supervisorOnly: sup, firstReplyHours: 4,
        next: agents.filter(([uid, r]) => r.team === teamOfQueue(id) && (r.available ?? true) && staffLoad(uid) < (r.capacity ?? 12))
          .sort((x, y) => staffLoad(x[0]) - staffLoad(y[0]))[0]?.[0] ?? null,
      })),
      staff: agents.map(([uid, r]) => ({ userId: uid, name: who(uid), team: r.team ?? "support", queues: r.queues ?? [], available: r.available ?? true, capacity: r.capacity ?? 12, load: staffLoad(uid) })),
    };
  }
  const supervisorOf = (r) => (r.managerEmail ? [...state.users.values()].find((u) => u.email === r.managerEmail)?.id ?? null : null);
  if (name === "staff_team_overview") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const labelOf = (r) => (r.role === "agent" ? "Support agent" : r.role === "admin" ? "Support supervisor" : "Admin");
    const agentRows = activeStaff().filter(([, r]) => r.role === "agent");
    const skilled = (q, onlyAvailable) => agentRows.filter(([, r]) => (r.skills?.[q] ?? 0) >= 2 && (!onlyAvailable || (r.available ?? true))).length;
    const listed = [...state.staff.entries()].filter(([, r]) => r.status === "active" || r.status === "invited");
    return {
      ok: true, me: me.id, role: roleOf(),
      unassigned: QUEUES.map(([id, qname]) => ({
        id, name: qname, team: teamOfQueue(id),
        count: portal.tickets.filter((t) => queueOf(t) === id && !t.assignee && !["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto).length,
      })),
      people: listed.map(([id, r]) => {
        const manager = supervisorOf(r);
        const mine = portal.tickets.filter((t) => t.assignee === id && !["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto);
        return {
          userId: id, name: who(id), role: r.role, status: r.status, roleLabel: labelOf(r), title: r.title || labelOf(r), team: r.team ?? "support", managerId: manager,
          managerName: manager ? who(manager) : null, directReport: manager === me.id, queues: r.queues ?? [], skills: r.skills ?? {}, shift: r.shift ?? null,
          capacity: r.capacity ?? 12, available: r.available ?? true, onCall: portal.onCall === id, refundLimitCents: r.refundLimitCents ?? null,
          load: mine.length, overdue: mine.filter((t) => t.status === "overdue").length,
          cases: mine.slice(0, 100).map((t) => ({ id: t.id, publicCode: t.publicCode, subject: t.subject, priority: t.priority ?? "normal", stage: stageOf(t), queue: queueOf(t) })),
        };
      }),
      queues: QUEUES.filter((x) => !x[3]).map(([id, qname]) => ({ id, name: qname, team: teamOfQueue(id), skilled: skilled(id, false), availableSkilled: skilled(id, true) })),
    };
  }
  if (name === "staff_team_member_save") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const row = state.staff.get(a.p_user);
    if (!row || row.status !== "active" || row.role === "super_admin") return { ok: false, code: "not_found" };
    if (roleOf() === "admin" && supervisorOf(row) !== me.id) return { ok: false, code: "forbidden" };
    const ids = QUEUES.map((x) => x[0]);
    if (!(a.p_capacity >= 1 && a.p_capacity <= 100) || String(a.p_shift ?? "").length > 80 || !Array.isArray(a.p_queues) || a.p_queues.some((q) => !ids.includes(q))
      || !a.p_skills || Object.entries(a.p_skills).some(([k, v]) => !ids.includes(k) || !(v >= 0 && v <= 3))) return { ok: false, code: "invalid_request" };
    if (!reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    Object.assign(row, { capacity: a.p_capacity, shift: String(a.p_shift ?? "").trim() || null, queues: a.p_queues, skills: Object.fromEntries(Object.entries(a.p_skills).filter(([, v]) => v > 0)) });
    portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to: a.p_user, text: `${who(me.id)} updated your capacity, shift, queues or skills.` }];
    audit(state.staff.get(me.id), "team_member_changed", "Staff", "staff_member", a.p_user, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_set_member_available") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    const row = state.staff.get(a.p_user);
    if (!row || row.status !== "active" || typeof a.p_available !== "boolean") return { ok: false, code: "invalid_request" };
    if (row.role === "super_admin" && roleOf() !== "super_admin") return { ok: false, code: "forbidden" };
    row.available = a.p_available;
    if (a.p_user !== me.id) portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to: a.p_user, text: `${who(me.id)} set you to ${a.p_available ? "available" : "away"}.` }];
    audit(state.staff.get(me.id), "member_availability_changed", "Staff", "staff_member", a.p_user, String(a.p_note ?? ""));
    return { ok: true, available: a.p_available };
  }
  if (name === "staff_invite_member") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    if (roleOf() !== "admin") return { ok: false, code: "forbidden" };
    const email = String(a.p_email ?? "").trim().toLowerCase();
    const supportQueues = QUEUES.filter((x) => !x[3] && teamOfQueue(x[0]) === "support").map((x) => x[0]);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !String(a.p_name ?? "").trim() || String(a.p_name).trim().length > 80
      || !Array.isArray(a.p_queues) || !a.p_queues.length || a.p_queues.some((q) => !supportQueues.includes(q))) return { ok: false, code: "invalid_request" };
    const person = [...state.users.values()].find((u) => String(u.email).toLowerCase() === email);
    if (!person) return { ok: false, code: "user_not_found" };
    if (state.staff.has(person.id)) return { ok: false, code: "already_staff" };
    state.staff.set(person.id, {
      role: "agent", status: "invited", refundLimitCents: 20000, refundDailyLimitCents: 100000, lastSignInAt: null, team: "support",
      title: String(a.p_title ?? "").trim() || "Support agent", managerEmail: state.users.get(me.id)?.email ?? null,
      queues: [...new Set(a.p_queues)], skills: {}, shift: null, capacity: 12,
    });
    audit(state.staff.get(me.id), "staff_invited", "Staff", "staff_member", person.id, "Invited");
    return { ok: true, userId: person.id };
  }
  // ---- Supervisor app, part 2: quality, schedules, announcements, reports, messages, activity, requests to admin ----
  const notSupervisor = () => gate() ?? (isAgent() ? { ok: false, code: "forbidden" } : null);
  const tell = (to, text, ticketId = null) => { portal.alerts = [...(portal.alerts ?? []), { id: randomUUID(), to, text, ticketId }]; };
  const isoDay = (d) => d.toISOString().slice(0, 10);
  const closedCase = (t) => ["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto;
  const supportAgents = () => [...state.staff.entries()].filter(([, r]) => r.status === "active" && r.role === "agent" && (r.team ?? "support") === "support");
  if (name === "staff_quality_overview") {
    const refused = notSupervisor();
    if (refused) return refused;
    portal.coachingPlans ??= [];
    const reviews = portal.qualityReviews ?? [];
    const reviewed = new Set(reviews.map((x) => x.ticketId));
    const agentIds = supportAgents().map(([id]) => id);
    return {
      ok: true,
      agents: supportAgents().map(([id]) => {
        const mine = reviews.filter((x) => x.agentId === id);
        return { userId: id, name: who(id), reviews: mine.length,
          average: mine.length ? Math.round(mine.reduce((s, x) => s + (x.accuracy + x.tone + x.policy + x.resolution) / 4, 0) / mine.length * 10) / 10 : null };
      }),
      ready: portal.tickets.filter((t) => closedCase(t) && agentIds.includes(t.assignee) && !reviewed.has(t.id)).slice(0, 6)
        .map((t) => ({ id: t.id, publicCode: t.publicCode, subject: t.subject, agentId: t.assignee, agentName: who(t.assignee) })),
      reviews: reviews.map((x) => ({ id: x.id, code: x.code, publicCode: x.publicCode, agentName: who(x.agentId), accuracy: x.accuracy, tone: x.tone,
        policy: x.policy, resolution: x.resolution, note: x.note, acknowledged: x.acknowledged, createdAt: x.createdAt })),
      plans: portal.coachingPlans.map((p) => ({ ...p, agentName: who(p.agentId) })),
    };
  }
  if (name === "staff_quality_review_save") {
    const refused = notSupervisor();
    if (refused) return refused;
    portal.qualityReviews ??= [];
    const t = portal.tickets.find((x) => x.id === a.p_ticket);
    if (!t) return { ok: false, code: "not_found" };
    const scores = [a.p_accuracy, a.p_tone, a.p_policy, a.p_resolution];
    if (!closedCase(t) || !supportAgents().some(([id]) => id === t.assignee) || scores.some((s) => !(s >= 1 && s <= 4)) || !String(a.p_note ?? "").trim()) return { ok: false, code: "invalid_request" };
    if (portal.qualityReviews.some((x) => x.ticketId === t.id)) return { ok: false, code: "invalid_state" };
    portal.qualityReviews.unshift({
      id: randomUUID(), code: `QA-${randomBytes(2).toString("hex").toUpperCase()}`, ticketId: t.id, agentId: t.assignee, publicCode: t.publicCode, subject: t.subject,
      accuracy: a.p_accuracy, tone: a.p_tone, policy: a.p_policy, resolution: a.p_resolution, note: String(a.p_note).trim(), reviewer: who(me.id),
      reply: null, acknowledged: false, createdAt: now(),
    });
    tell(t.assignee, `New quality review on ${t.publicCode}`, t.id);
    audit(state.staff.get(me.id), "quality_reviewed", "Staff", "quality_review", t.id, "Quality review saved");
    return { ok: true };
  }
  if (name === "staff_coaching_plan_save") {
    const refused = notSupervisor();
    if (refused) return refused;
    portal.coachingPlans ??= [];
    if (!supportAgents().some(([id]) => id === a.p_agent) || !String(a.p_goal ?? "").trim()) return { ok: false, code: "invalid_request" };
    portal.coachingPlans.unshift({ id: randomUUID(), agentId: a.p_agent, goal: String(a.p_goal).trim(), dueOn: a.p_due ?? null, progress: 0, lastNote: null });
    tell(a.p_agent, `New coaching plan: ${String(a.p_goal).trim()}`);
    audit(state.staff.get(me.id), "coaching_plan_created", "Staff", "coaching_plan", a.p_agent, "Coaching plan created");
    return { ok: true };
  }
  if (name === "staff_coaching_note") {
    const refused = notSupervisor();
    if (refused) return refused;
    const plan = (portal.coachingPlans ?? []).find((x) => x.id === a.p_plan);
    if (!plan) return { ok: false, code: "not_found" };
    if (!String(a.p_note ?? "").trim() || (a.p_progress != null && !(a.p_progress >= 0 && a.p_progress <= 100))) return { ok: false, code: "invalid_request" };
    plan.lastNote = String(a.p_note).trim();
    if (a.p_progress != null) plan.progress = a.p_progress;
    tell(plan.agentId, `New coaching note from ${who(me.id)}`);
    audit(state.staff.get(me.id), "coaching_note_added", "Staff", "coaching_plan", plan.id, "Coaching note added");
    return { ok: true };
  }
  const rotaPeople = () => [...state.staff.entries()].filter(([, r]) => r.status === "active" && ["agent", "admin"].includes(r.role));
  if (name === "staff_schedule_overview") {
    const refused = notSupervisor();
    if (refused) return refused;
    portal.shifts ??= {};
    portal.timeOff ??= [];
    const todayIdx = (new Date().getDay() + 6) % 7;
    const monday = new Date(Date.now() - todayIdx * 24 * H);
    const offOn = (id, day) => portal.timeOff.some((o) => o.userId === id && o.status === "approved" && isoDay(new Date(monday.getTime() + day * 24 * H)) >= o.from && isoDay(new Date(monday.getTime() + day * 24 * H)) <= o.to);
    const expected = [2, 4, 6, 8, 7, 5, 6, 4];
    return {
      ok: true, weekStart: isoDay(monday), today: todayIdx, closedToday: false, timeZone: "America/Chicago",
      people: rotaPeople().map(([id, r]) => ({ userId: id, name: who(id), title: r.title || (r.role === "agent" ? "Support agent" : "Support supervisor"),
        days: Array.from({ length: 7 }, (_, d) => ({ shift: portal.shifts[`${id}:${d}`] ?? "", timeOff: offOn(id, d) })) })),
      coverage: expected.map((e, i) => {
        const hour = 9 + i;
        const staffed = supportAgents().filter(([id]) => {
          const s = portal.shifts[`${id}:${todayIdx}`];
          const start = { "8–4": 8, "9–5": 9, "10–6": 10 }[s];
          return start != null && hour >= start && hour < start + 8 && !offOn(id, todayIdx);
        }).length;
        return { hour, expected: e, staffed };
      }),
      timeOff: portal.timeOff.map((o) => ({ id: o.id, userId: o.userId, name: who(o.userId), from: o.from, to: o.to, reason: o.reason, status: o.status, decisionNote: o.note ?? null, mine: o.userId === me.id })),
    };
  }
  if (name === "staff_shift_save") {
    const refused = notSupervisor();
    if (refused) return refused;
    portal.shifts ??= {};
    const shift = String(a.p_shift ?? "").trim();
    if (!(a.p_day >= 0 && a.p_day <= 6) || (shift && !["8–4", "9–5", "10–6", "On call"].includes(shift)) || !rotaPeople().some(([id]) => id === a.p_user)) return { ok: false, code: "invalid_request" };
    if ((portal.shifts[`${a.p_user}:${a.p_day}`] ?? "") === shift) return { ok: false, code: "no_change" };
    if (shift) portal.shifts[`${a.p_user}:${a.p_day}`] = shift; else delete portal.shifts[`${a.p_user}:${a.p_day}`];
    tell(a.p_user, `Your ${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][a.p_day]} shift changed to ${shift || "off"}`);
    audit(state.staff.get(me.id), "shift_changed", "Staff", "staff_member", a.p_user, "Shift updated");
    return { ok: true };
  }
  if (name === "staff_time_off_request") {
    const refused = gate();
    if (refused) return refused;
    if (roleOf() === "super_admin" || !a.p_from || !a.p_to || a.p_to < a.p_from || !String(a.p_reason ?? "").trim()) return { ok: false, code: roleOf() === "super_admin" ? "forbidden" : "invalid_request" };
    portal.timeOff ??= [];
    portal.timeOff.unshift({ id: randomUUID(), userId: me.id, from: a.p_from, to: a.p_to, reason: String(a.p_reason).trim(), status: "pending" });
    return { ok: true };
  }
  if (name === "staff_time_off_decide") {
    const refused = notSupervisor();
    if (refused) return refused;
    const o = (portal.timeOff ?? []).find((x) => x.id === a.p_request);
    if (!o) return { ok: false, code: "not_found" };
    if (o.userId === me.id) return { ok: false, code: "own_request" };
    if (o.status !== "pending") return { ok: false, code: "not_pending" };
    if (!a.p_approve && !reasonOk(a.p_reason)) return { ok: false, code: "reason_required" };
    o.status = a.p_approve ? "approved" : "declined";
    o.note = a.p_approve ? null : String(a.p_reason).trim();
    tell(o.userId, a.p_approve ? `Time off approved: ${o.from}–${o.to}` : `Time off declined: ${o.note}`);
    audit(state.staff.get(me.id), "time_off_decided", "Staff", "time_off", o.id, a.p_approve ? "Approved" : o.note);
    return { ok: true };
  }
  if (name === "staff_announcements_list") {
    const refused = notSupervisor();
    if (refused) return refused;
    return { ok: true, items: (portal.announcements ?? []).map((x) => ({ ...x, active: new Date(x.endsAt).getTime() > Date.now() })) };
  }
  if (name === "staff_announcement_save") {
    const refused = notSupervisor();
    if (refused) return refused;
    const title = String(a.p_title ?? "").trim();
    const body = String(a.p_body ?? "").trim();
    if (!title || title.length > 60 || !body || body.length > 200 || !["all", "support", "finance", "trust"].includes(a.p_audience) || ![24, 72, 168].includes(a.p_hours)) return { ok: false, code: "invalid_request" };
    portal.announcements = [{ id: randomUUID(), title, body, team: a.p_audience === "all" ? null : a.p_audience, by: who(me.id), createdAt: now(),
      endsAt: new Date(Date.now() + a.p_hours * H).toISOString() }, ...(portal.announcements ?? [])];
    audit(state.staff.get(me.id), "announcement_posted", "Staff", "announcement", title, "Announcement posted");
    return { ok: true };
  }
  if (name === "staff_announcement_end") {
    const refused = notSupervisor();
    if (refused) return refused;
    const x = (portal.announcements ?? []).find((y) => y.id === a.p_id && new Date(y.endsAt).getTime() > Date.now());
    if (!x) return { ok: false, code: "not_found" };
    x.endsAt = now();
    audit(state.staff.get(me.id), "announcement_ended", "Staff", "announcement", x.id, "Announcement ended");
    return { ok: true };
  }
  if (name === "staff_reports") {
    const refused = notSupervisor();
    if (refused) return refused;
    const done = portal.tickets.filter(closedCase);
    return {
      ok: true, days: 30, resolved: done.length, slaPct: 100, open: portal.tickets.filter((t) => !closedCase(t) && !t.mergedInto).length, refundsCents: 12500,
      satisfaction: 4.8, ratings: 5,
      people: rotaPeople().map(([id, r]) => {
        const mine = portal.tickets.filter((t) => t.assignee === id);
        return { userId: id, name: who(id), title: r.title ?? "", open: mine.filter((t) => !closedCase(t)).length, resolved: mine.filter(closedCase).length,
          overdue: mine.filter((t) => t.status === "overdue").length, rating: r.role === "agent" ? 4.8 : null };
      }),
      comments: [{ score: 5, comment: "Fast and clear, thank you!", publicCode: "DSP-1176" }],
      categories: Object.entries(portal.tickets.reduce((m, t) => ({ ...m, [t.category ?? "Other"]: (m[t.category ?? "Other"] ?? 0) + 1 }), {}))
        .map(([category, count]) => ({ category, count })).sort((x, y) => y.count - x.count),
    };
  }
  if (name === "staff_cases_export") {
    const refused = notSupervisor();
    if (refused) return refused;
    return { ok: true, items: portal.tickets.map((t) => {
      const q = QUEUES.find((x) => x[0] === queueOf(t)) ?? QUEUES[1];
      return { code: t.publicCode, type: t.caseType ?? "support", stream: q[2], category: t.category ?? null, stage: stageOf(t), priority: t.priority ?? "normal",
        queue: q[1], assignee: t.assignee ? who(t.assignee) : null, openedAt: t.createdAt ?? now(), resolution: t.resolution ?? null, rating: null };
    }) };
  }
  if (name === "staff_messages_list") {
    const refused = notSupervisor();
    if (refused) return refused;
    return { ok: true, items: portal.tickets.filter((t) => t.firstReplyAt).slice(0, 5).map((t, i) => ({
      id: i + 1, at: t.firstReplyAt, to: t.customer ?? "Customer", caseCode: t.publicCode, template: "New reply", channels: i % 2 ? "In app, email" : "In app",
      text: `We replied about ${t.subject}.`, status: i % 2 ? "Delivered" : "Opened" })) };
  }
  if (name === "staff_audit_list") {
    const refused = notSupervisor();
    if (refused) return refused;
    const rows = portal.audit.map((r, i) => ({ id: i + 1, at: r.at, who: String(r.staffEmail ?? "System").replace(/@.*/, ""), action: r.action, module: r.module,
      entityType: r.entityType ?? null, entityId: r.entityId ?? null, reason: r.reason || null, result: "ok" })).reverse();
    const older = a.p_before == null ? rows : rows.filter((r) => r.id < a.p_before);
    return { ok: true, hasMore: older.length > 100, items: older.slice(0, 100) };
  }
  if (name === "staff_admin_requests_list") {
    const refused = notSupervisor();
    if (refused) return refused;
    return { ok: true, items: (portal.adminRequests ?? []).map((r) => ({ ...r })) };
  }
  if (name === "staff_admin_request_create") {
    const refused = notSupervisor();
    if (refused) return refused;
    const title = String(a.p_title ?? "").trim();
    if (!["policy", "setting", "bug"].includes(a.p_kind) || !title || !String(a.p_why ?? "").trim()) return { ok: false, code: "invalid_request" };
    portal.adminRequests = [{ id: randomUUID(), code: `AR-${(portal.adminRequests?.length ?? 0) + 1}`, kind: a.p_kind, title, why: String(a.p_why).trim(), from: who(me.id), fromId: me.id,
      createdAt: now(), status: "sent" }, ...(portal.adminRequests ?? [])];
    for (const [id, r] of state.staff) if (r.role === "super_admin" && r.status === "active") tell(id, `${who(me.id)} sent a request to admin: ${title}`);
    audit(state.staff.get(me.id), "admin_request_sent", "Staff", "admin_request", title, String(a.p_why));
    return { ok: true };
  }
  if (name === "staff_support_setup") {
    const refused = gate(true);
    if (refused) return refused;
    portal.rules ??= [
      { id: "r1", name: "Call back requests", kind: "callback", pattern: null, queue: "callbacks", priority: null, position: 1, enabled: true },
      { id: "r2", name: "Questions", kind: "contact", pattern: null, queue: "general", priority: null, position: 2, enabled: true },
    ];
    return {
      ok: true,
      queues: QUEUES.map(([id, qname, stream, sup], i) => ({ id, name: qname, team: "support", stream, firstReplyHours: 4, resolveHours: 24, autoAssign: !sup, supervisorOnly: sup, position: i + 1 })),
      rules: portal.rules, priorities: ["low", "normal", "high", "urgent"], triageWords: "lawyer|police",
    };
  }
  if (name === "staff_queue_save") {
    const refused = gate(true);
    if (refused) return refused;
    const q = a.p_queue ?? {};
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(String(q.id ?? "")) || !String(q.name ?? "").trim() || !reasonOk(a.p_reason)) return { ok: false, code: "forbidden" };
    if (QUEUES.some((x) => x[0] === q.id)) {
      (portal.queueEdits ??= {})[q.id] = { name: q.name, team: q.team, firstReplyHours: q.firstReplyHours, resolveHours: q.resolveHours, autoAssign: Boolean(q.autoAssign) };
    } else portal.extraQueues = [...(portal.extraQueues ?? []).filter((x) => x.id !== q.id), q];
    audit(state.staff.get(me.id), "queue_saved", "Configuration", "support_queue", q.id, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_routing_rule_save") {
    const refused = gate(true);
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return { ok: false, code: "forbidden" };
    portal.rules ??= [];
    if (a.p_delete) portal.rules = portal.rules.filter((r) => r.id !== a.p_rule?.id);
    else if (a.p_rule?.id) portal.rules = portal.rules.map((r) => (r.id === a.p_rule.id ? a.p_rule : r));
    else portal.rules.push({ ...a.p_rule, id: randomUUID() });
    audit(state.staff.get(me.id), "routing_rule_saved", "Configuration", "routing_rule", a.p_rule?.id ?? null, String(a.p_reason));
    return { ok: true };
  }
  // ---- Admin app, part 1: overview, analytics, support hours, routing, case rules, staff, saved replies, templates ----
  const adminOnly = () => gate(true);
  const adminCfg = () => (portal.adminCfg ??= {
    timeZone: "America/Chicago",
    hours: { days: [1, 2, 3, 4, 5], open: "09:00", close: "17:00", callbackHours: 2 },
    holidays: [`${new Date().getUTCFullYear() + 1}-11-26`, `${new Date().getUTCFullYear() + 1}-12-25`].map((date, i) => ({ date, name: ["Thanksgiving", "Christmas Day"][i] })),
    cases: { triageMode: "unclear", triageAmountCents: 20000, reminderHours: 12, noResponse: "default", autoCloseDays: 7, appealDays: 7 },
  });
  const ADMIN_ACTIONS = ["support_hours_changed", "case_rules_changed", "holiday_saved", "category_routes_saved", "queue_saved", "routing_rule_saved",
    "staff_member_updated", "staff_admin_invited", "staff_access_changed", "saved_reply_saved", "template_saved"];
  const adminQueues = () => [
    ...QUEUES.map(([id, qname, stream, sup], i) => ({ id, name: qname, team: teamOfQueue(id), stream, firstReplyHours: 4, resolveHours: 24, autoAssign: !sup,
      supervisorOnly: sup, position: i + 1, ...(portal.queueEdits?.[id] ?? {}) })),
    ...(portal.extraQueues ?? []),
  ];
  const defaultRules = () => [
    { id: "r1", name: "Call back requests", kind: "callback", pattern: null, queue: "callbacks", priority: null, position: 1, enabled: true },
    { id: "r2", name: "Questions", kind: "contact", pattern: null, queue: "general", priority: null, position: 2, enabled: true },
  ];
  const routes = () => (portal.routes ??= Object.entries({ Booking: "general", Payments: "payments", Payouts: "payments", Chargeback: "payments", Bidding: "general", Handoff: "disputes",
    Damage: "disputes", "Not as described": "disputes", Account: "general", Safety: "safety", Bug: "bugs", Other: "general" }).map(([category, queue]) => ({ category, queue })));
  const skilledIn = (q, onlyAvailable) => [...state.staff.values()].filter((r) => r.status === "active" && r.role === "agent" && (r.skills?.[q.id] ?? 0) >= 2 && (!onlyAvailable || (r.available ?? true))).length;
  const openCase = (t) => !["resolved", "closed"].includes(coarse(stageOf(t))) && !t.mergedInto;
  const fail = (code) => ({ ok: false, code });
  if (name === "staff_admin_overview") {
    const refused = adminOnly();
    if (refused) return refused;
    const cfg = adminCfg();
    const active = [...state.staff.values()].filter((r) => r.status === "active");
    const names = Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d, i) => [i, d]));
    const today = new Date();
    return {
      ok: true, members: state.users.size, open: portal.tickets.filter(openCase).length, overdue: portal.tickets.filter((t) => openCase(t) && t.status === "overdue").length,
      staffAvailable: active.filter((r) => r.available ?? true).length, staffTotal: active.length, canApprove: active.filter((r) => r.canApprove ?? r.role !== "agent").length,
      takeRateBps: 1000, marketplace: { ownerFeeBps: 0, renterFeeBps: 1000, minPhotos: 1, maxPhotos: 4, requestHours: 12 },
      hours: Object.fromEntries(Object.entries(names).map(([i, d]) => [d, cfg.hours.days.includes(Number(i)) ? { open: cfg.hours.open, close: cfg.hours.close } : null])),
      timeZone: cfg.timeZone, triageMode: cfg.cases.triageMode,
      days: Array.from({ length: 14 }, (_, i) => {
        const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 13 + i)).toISOString().slice(0, 10);
        return { day: d, count: portal.tickets.filter((t) => String(t.createdAt ?? now()).slice(0, 10) === d).length };
      }),
      queues: adminQueues().map((q) => ({ id: q.id, name: q.name, team: q.team, open: portal.tickets.filter((t) => openCase(t) && queueOf(t) === q.id).length,
        skilled: skilledIn(q, false), availableSkilled: skilledIn(q, true), supervisorOnly: q.supervisorOnly })),
      changes: portal.audit.filter((r) => ADMIN_ACTIONS.includes(r.action)).slice(-6).reverse().map((r, i) => ({
        id: i + 1, action: r.action, at: r.at, who: [...state.users.values()].find((u) => u.email === r.staffEmail)?.user_metadata?.full_name ?? "Admin",
        reason: r.reason || null, entityId: r.entityId ?? null })),
    };
  }
  if (name === "staff_admin_analytics") {
    const refused = adminOnly();
    if (refused) return refused;
    return {
      ok: true, days: 30,
      now: { gmvCents: 4821000, revenueCents: 1060600, bookings: 1284, newCustomers: 612, renters: 900, repeatRenters: 342, activeListings: 480 },
      before: { gmvCents: 4300000, revenueCents: 946000, bookings: 1178, newCustomers: 519, renters: 840, repeatRenters: 294, activeListings: 462 },
      funnel: { started: 2100, booked: 1284, completed: 1100 },
      categories: [["Tools", 1420000], ["Outdoors", 1010000], ["Party & events", 830000], ["Garden & yard", 640000]].map(([name, cents]) => ({ name, cents })),
    };
  }
  if (name === "staff_admin_console_data") {
    const refused = adminOnly();
    if (refused) return refused;
    const cfg = portal.marketplaceConfig ??= {
      fees: { ownerFeeBps: 0, renterFeeBps: 1000, waiverFeeBps: 1000, waiverCapCents: 5000, weeklyMinDays: 7, monthlyMinDays: 28, maxDiscountPercent: 50 },
      "listing-rules": { minPhotos: 1, maxPhotos: 4, maxOpenDays: 90, requestHours: 12, idCheckOverCents: 50000, maxDeliveryFeeCents: 5000, maxRadiusMiles: 25, maxSetupFeeCents: 10000 },
      privacy: { retentionYears: 3, piiRoles: ["supervisor", "trust", "admin"], aboutYou: true, minGroup: 5 },
    };
    if (a.p_view === "fees" || a.p_view === "listing-rules" || a.p_view === "privacy")
      return { ok: true, config: cfg[a.p_view] };
    if (a.p_view === "accounts") return {
      ok: true, items: users().filter((u) => {
        const profile = state.profiles.get(u.id);
        const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || u.user_metadata?.full_name || "YBuy member";
        return match(name, a.p_query);
      }).map((u) => {
        const profile = state.profiles.get(u.id);
        return { id: u.id, name: [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || u.user_metadata?.full_name || "YBuy member",
          usesYBuyAs: "Renter", joinedAt: u.created_at ?? now(), openCases: 0, status: portal.accountStatus?.[u.id]?.status ?? "active",
          warned: false, payoutsBlocked: portal.accountStatus?.[u.id]?.payoutsBlocked ?? false,
          verified: { email: Boolean(u.email_confirmed_at), phone: Boolean(u.phone_confirmed_at), id: false, age: false } };
      }),
    };
    if (a.p_view === "moderation") return { ok: true, items: portal.moderation ?? [], reviewEvents: portal.listingReviewEvents ?? [] };
    if (a.p_view === "categories") return { ok: true, categories: portal.categories ?? [
      { id: "cat-tools", name: "Tools", liveListings: 0, idCheckThresholdCents: 50000, active: true },
    ], bannedItems: portal.bannedItems ?? [] };
    if (a.p_view === "discounts") return { ok: true, promotions: portal.promotions ?? [], campaigns: portal.rewardCampaigns ?? [] };
    if (a.p_view === "who-uses-ybuy") return { ok: true, minimumGroup: 5, aboutYou: true, members: users().length,
      answered: 0, ageBands: [], aboutYouGroups: [] };
    if (a.p_view === "switches") return { ok: true, items: portal.featureSwitches ?? [
      { key: "auction_enabled", enabled: true, environment: "all", rolloutPercent: 100, emergencyOff: false },
    ] };
    return { ok: true, items: [] };
  }
  if (name === "staff_admin_console_save") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const payload = a.p_payload ?? {};
    if (a.p_action === "settings" && ["fees", "listing-rules", "privacy"].includes(a.p_view)) {
      const cfg = portal.marketplaceConfig ??= {};
      cfg[a.p_view] = { ...(cfg[a.p_view] ?? {}), ...payload };
    } else if (a.p_action === "account_status") {
      (portal.accountStatus ??= {})[a.p_id] = { ...payload };
    } else if (a.p_action === "category") {
      const categories = portal.categories ??= [{ id: "cat-tools", name: "Tools", liveListings: 0, idCheckThresholdCents: 50000, active: true }];
      const row = categories.find((x) => x.id === a.p_id);
      if (!row) return fail("not_found");
      Object.assign(row, payload);
    } else if (a.p_action === "banned_item") {
      portal.bannedItems ??= [];
      const row = { id: a.p_id || randomUUID(), ...payload };
      const at = portal.bannedItems.findIndex((x) => x.id === row.id);
      if (at < 0) portal.bannedItems.push(row); else portal.bannedItems[at] = row;
    } else if (a.p_action === "promo_create") {
      portal.promotions ??= [];
      const row = { id: randomUUID(), ...payload, spentCents: 0, uses: 0, status: "active" };
      portal.promotions.push(row);
    } else if (a.p_action === "promo_end") {
      const row = (portal.promotions ?? []).find((x) => x.id === a.p_id);
      if (!row || row.status !== "active") return fail("invalid_state");
      row.status = "ended";
    } else if (a.p_action === "switch") {
      const rows = portal.featureSwitches ??= [{ key: "auction_enabled", enabled: true, environment: "all", rolloutPercent: 100, emergencyOff: false }];
      const row = rows.find((x) => x.key === a.p_id);
      if (!row) return fail("not_found");
      Object.assign(row, payload);
    } else return fail("invalid_request");
    audit(state.staff.get(me.id), `admin_${a.p_action}`, "Configuration", a.p_view, a.p_id, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_admin_job_run") {
    const refused = adminOnly();
    if (refused) return refused;
    if (a.p_job !== "apply-config-versions") return fail("invalid_request");
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    audit(state.staff.get(me.id), "health_job_run", "System health", "cron_job", a.p_job, String(a.p_reason));
    return { ok: true, applied: 0 };
  }
  if (name === "staff_support_config") {
    const refused = adminOnly();
    if (refused) return refused;
    const cfg = adminCfg();
    return { ok: true, timeZone: cfg.timeZone, hours: cfg.hours, holidays: [...cfg.holidays].sort((x, y) => x.date.localeCompare(y.date)), cases: cfg.cases };
  }
  if (name === "staff_support_config_save") {
    const refused = adminOnly();
    if (refused) return refused;
    const cfg = adminCfg();
    const ch = a.p_changes;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    if (!["hours", "cases"].includes(a.p_section) || !ch || typeof ch !== "object") return fail("invalid_request");
    const before = a.p_section === "hours" ? cfg.hours : cfg.cases;
    if (Object.keys(ch).some((k) => !(k in before))) return fail("invalid_request");
    const after = { ...before, ...ch };
    const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    const valid = a.p_section === "hours"
      ? Array.isArray(after.days) && after.days.length >= 1 && after.days.every((d) => int(d, 0, 6)) && after.callbackHours >= 1 && after.callbackHours <= 8 && after.open < after.close
      : ["unclear", "all", "off"].includes(after.triageMode) && int(after.triageAmountCents, 0, 500000) && int(after.reminderHours, 1, 71) && ["default", "resolve"].includes(after.noResponse)
        && int(after.autoCloseDays, 1, 30) && int(after.appealDays, 1, 30);
    if (!valid) return fail("invalid_request");
    if (JSON.stringify(after) === JSON.stringify(before)) return fail("no_change");
    if (a.p_section === "hours") cfg.hours = { ...after, days: [...new Set(after.days)].sort((x, y) => x - y) };
    else cfg.cases = after;
    audit(state.staff.get(me.id), a.p_section === "hours" ? "support_hours_changed" : "case_rules_changed", "Configuration", "platform_config", a.p_section, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_holiday_save") {
    const refused = adminOnly();
    if (refused) return refused;
    const cfg = adminCfg();
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const had = cfg.holidays.some((h) => h.date === a.p_date);
    if (!a.p_date || typeof a.p_remove !== "boolean" || (!a.p_remove && !String(a.p_name ?? "").trim())) return fail("invalid_request");
    if (a.p_remove && !had) return fail("not_found");
    if (!a.p_remove && had) return fail("no_change");
    cfg.holidays = a.p_remove ? cfg.holidays.filter((h) => h.date !== a.p_date) : [...cfg.holidays, { date: a.p_date, name: String(a.p_name).trim() }];
    audit(state.staff.get(me.id), "holiday_saved", "Configuration", "holiday", a.p_date, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_routing_overview") {
    const refused = adminOnly();
    if (refused) return refused;
    return { ok: true, queues: adminQueues(), routes: [...routes()].sort((x, y) => x.category.localeCompare(y.category)), rules: (portal.rules ??= defaultRules()) };
  }
  if (name === "staff_category_routes_save") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const input = a.p_routes ?? {};
    const ids = adminQueues().map((q) => q.id);
    if (!Object.keys(input).length || Object.entries(input).some(([c, q]) => !routes().some((r) => r.category === c) || !ids.includes(q) || q === "triage")) return fail("invalid_request");
    const changed = routes().filter((r) => input[r.category] && input[r.category] !== r.queue);
    if (!changed.length) return fail("no_change");
    for (const r of changed) r.queue = input[r.category];
    audit(state.staff.get(me.id), "category_routes_saved", "Configuration", "category_routes", null, String(a.p_reason));
    return { ok: true };
  }
  const labelOfRole = (r) => (r.role === "agent" ? "Support agent" : r.role === "admin" ? "Support supervisor" : "Admin");
  const emailOf = (id) => state.users.get(id)?.email ?? null;
  if (name === "staff_admin_people") {
    const refused = adminOnly();
    if (refused) return refused;
    return {
      ok: true, me: me.id,
      people: [...state.staff.entries()].filter(([, r]) => r.status === "active" || r.status === "invited").map(([id, r]) => {
        const manager = supervisorOf(r);
        return { userId: id, name: who(id), role: r.role, status: r.status, roleLabel: labelOfRole(r), title: r.title || labelOfRole(r), team: r.team ?? "support", managerId: manager,
          managerName: manager ? who(manager) : null, queues: r.queues ?? [], skills: r.skills ?? {}, shift: r.shift ?? null, capacity: r.capacity ?? 12, available: r.available ?? true,
          onCall: portal.onCall === id, refundLimitCents: r.role === "super_admin" ? null : (r.refundLimitCents ?? 20000), canApprove: r.canApprove ?? r.role !== "agent", load: staffLoad(id) };
      }).sort((x, y) => ["super_admin", "admin", "agent"].indexOf(x.role) - ["super_admin", "admin", "agent"].indexOf(y.role) || String(x.name).localeCompare(String(y.name))),
      queues: adminQueues().map((q) => ({ id: q.id, name: q.name, team: q.team, supervisorOnly: q.supervisorOnly, skilled: skilledIn(q, false), availableSkilled: skilledIn(q, true) })),
    };
  }
  if (name === "staff_admin_invite") {
    const refused = adminOnly();
    if (refused) return refused;
    const email = String(a.p_email ?? "").trim().toLowerCase();
    const ids = adminQueues().map((q) => q.id);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !String(a.p_name ?? "").trim() || !["agent", "admin", "super_admin"].includes(a.p_role)
      || !["support", "finance", "trust", "engineering", "leadership"].includes(a.p_team) || !Array.isArray(a.p_queues) || a.p_queues.some((q) => !ids.includes(q))
      || (a.p_manager && !state.staff.has(a.p_manager)) || (a.p_refund_limit_cents != null && (a.p_refund_limit_cents <= 0 || a.p_role === "super_admin"))) return fail("invalid_request");
    const person = [...state.users.values()].find((u) => String(u.email).toLowerCase() === email);
    if (!person) return fail("user_not_found");
    if (state.staff.has(person.id)) return fail("already_staff");
    state.staff.set(person.id, {
      role: a.p_role, status: "invited", team: a.p_team, title: String(a.p_title ?? "").trim() || labelOfRole({ role: a.p_role }), managerEmail: a.p_manager ? emailOf(a.p_manager) : null,
      queues: [...new Set(a.p_queues)], skills: {}, shift: null, capacity: 12, canApprove: a.p_role !== "agent", lastSignInAt: null,
      refundLimitCents: a.p_role === "super_admin" ? null : (a.p_refund_limit_cents ?? (a.p_role === "admin" ? 100000 : 20000)), refundDailyLimitCents: a.p_role === "super_admin" ? null : 500000,
    });
    audit(state.staff.get(me.id), "staff_admin_invited", "Staff", "staff_member", person.id, "Invited");
    return { ok: true, userId: person.id };
  }
  if (name === "staff_member_update") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const row = state.staff.get(a.p_user);
    if (!row || !["active", "invited"].includes(row.status)) return fail("not_found");
    const ch = a.p_changes;
    if (a.p_user === me.id || !ch || typeof ch !== "object") return fail("invalid_request");
    const cur = { role: row.role, title: row.title || labelOfRole(row), team: row.team ?? "support", managerId: supervisorOf(row), refundLimitCents: row.role === "super_admin" ? null : (row.refundLimitCents ?? 20000),
      canApprove: row.canApprove ?? row.role !== "agent", capacity: row.capacity ?? 12, shift: row.shift ?? null, queues: row.queues ?? [], skills: row.skills ?? {} };
    if (Object.keys(ch).some((k) => !(k in cur))) return fail("invalid_request");
    const next = { ...cur, ...ch };
    if (next.role === "super_admin" && !("refundLimitCents" in ch)) next.refundLimitCents = null;
    const ids = adminQueues().map((q) => q.id);
    if (!["agent", "admin", "super_admin"].includes(next.role) || !String(next.title ?? "").trim() || !["support", "finance", "trust", "engineering", "leadership"].includes(next.team)
      || !(next.capacity >= 1 && next.capacity <= 100) || !Array.isArray(next.queues) || next.queues.some((q) => !ids.includes(q))
      || Object.entries(next.skills).some(([k, v]) => !ids.includes(k) || !(v >= 0 && v <= 3))
      || (next.refundLimitCents != null && (next.refundLimitCents <= 0 || next.role === "super_admin"))) return fail("invalid_request");
    if (next.managerId) {
      if (!state.staff.has(next.managerId)) return fail("invalid_request");
      for (let x = next.managerId, guard = 0; x && guard < 30; guard++) {
        if (x === a.p_user) return fail("org_loop");
        x = supervisorOf(state.staff.get(x) ?? {});
      }
    }
    if (row.role === "super_admin" && next.role !== "super_admin" && ![...state.staff.entries()].some(([id, r]) => id !== a.p_user && r.role === "super_admin" && r.status === "active")) return fail("last_admin");
    const changed = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(cur[k]));
    if (!changed.length) return fail("no_change");
    Object.assign(row, { role: next.role, title: String(next.title).trim(), team: next.team, managerEmail: next.managerId ? emailOf(next.managerId) : null, canApprove: next.canApprove,
      capacity: next.capacity, shift: String(next.shift ?? "").trim() || null, queues: next.queues, skills: Object.fromEntries(Object.entries(next.skills).filter(([, v]) => v > 0)) });
    if (next.role === "super_admin") row.refundLimitCents = null;
    else if (next.refundLimitCents != null) row.refundLimitCents = next.refundLimitCents;
    else if (changed.includes("role")) row.refundLimitCents = next.role === "admin" ? 100000 : 20000;
    tell(a.p_user, `${who(me.id)} updated your profile: ${changed.join(", ")}.`);
    audit(state.staff.get(me.id), "staff_member_updated", "Staff", "staff_member", a.p_user, String(a.p_reason));
    return { ok: true };
  }
  if (name === "staff_member_access") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const row = state.staff.get(a.p_user);
    if (!row) return fail("not_found");
    if (typeof a.p_on !== "boolean" || a.p_user === me.id) return fail("invalid_request");
    let returned = 0;
    if (a.p_on) {
      if (row.status !== "invited") return fail("invalid_state");
      row.status = "active";
      tell(a.p_user, `${who(me.id)} turned on your staff access.`);
    } else {
      if (row.status === "disabled") return fail("invalid_state");
      if (row.role === "super_admin" && row.status === "active" && ![...state.staff.entries()].some(([id, r]) => id !== a.p_user && r.role === "super_admin" && r.status === "active")) return fail("last_admin");
      for (const t of portal.tickets) {
        if (t.assignee === a.p_user && openCase(t)) { t.assignee = null; returned += 1; }
      }
      const boss = row.managerEmail ?? null;
      for (const r of state.staff.values()) if (supervisorOf(r) === a.p_user) r.managerEmail = boss;
      row.status = "disabled";
      row.available = false;
    }
    audit(state.staff.get(me.id), "staff_access_changed", "Staff", "staff_member", a.p_user, String(a.p_reason));
    return { ok: true, returned };
  }
  if (name === "staff_saved_replies_list") {
    const refused = adminOnly();
    if (refused) return refused;
    return { ok: true, items: (portal.savedReplies ?? []).map((r) => ({ id: r.id, title: r.title, body: r.body, followUp: r.followUp ?? "none" })) };
  }
  if (name === "staff_saved_reply_save") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    portal.savedReplies ??= [];
    const at = portal.savedReplies.findIndex((r) => r.id === a.p_id);
    if (a.p_delete === true) {
      if (at < 0) return fail("not_found");
      portal.savedReplies.splice(at, 1);
    } else {
      const title = String(a.p_title ?? "").trim();
      const body = String(a.p_body ?? "").trim();
      if (!title || !body || !["none", "wait", "resolve"].includes(a.p_follow_up ?? "none")) return fail("invalid_request");
      if (a.p_id && at < 0) return fail("not_found");
      const row = { id: a.p_id ?? randomUUID(), title, body, followUp: a.p_follow_up ?? "none" };
      if (at < 0) portal.savedReplies.push(row);
      else portal.savedReplies[at] = row;
    }
    audit(state.staff.get(me.id), "saved_reply_saved", "Configuration", "saved_reply", a.p_id ?? "new", String(a.p_reason));
    return { ok: true };
  }
  const templates = () => (portal.templates ??= [
    ["hold_requires_action", "hold_needs_action", "Security hold needs you", "Confirm your security hold", "Your bank needs you to confirm the hold before handoff.", "renter", true],
    ["no_show", "no_show", "No-show outcomes", "Handoff marked as a no-show", "Open the booking to see what happens next.", "both", true],
    ["status:confirmed", "booking_update", "Booking updates", "Booking confirmed", "Payment received and the dates are booked.", "both", false],
    ["on_my_way", "handoff_progress", "Handoff progress", "On the way", "The other person is heading to the handoff.", "other", false],
  ].map(([event, type, typeLabel, title, body, audience, required]) => ({ event, type, typeLabel, title, body, audience, required, channels: required ? "In app and email" : "In app",
    defaultOn: true, version: 1, changedAt: null, versions: [{ version: 1, title, body, changedAt: now(), reason: "Original template" }] })));
  if (name === "staff_templates_list") {
    const refused = adminOnly();
    if (refused) return refused;
    return { ok: true, items: templates() };
  }
  if (name === "staff_template_save") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const t = templates().find((x) => x.event === a.p_event);
    if (!t) return fail("not_found");
    const title = String(a.p_title ?? "").trim();
    const body = String(a.p_body ?? "").trim();
    if (!title || title.length > 80 || !body || body.length > 300) return fail("invalid_request");
    if (t.required && a.p_default_on === false) return fail("required_message");
    const words = title !== t.title || body !== t.body;
    const flip = a.p_default_on != null && !t.required && a.p_default_on !== t.defaultOn;
    if (!words && !flip) return fail("no_change");
    if (words) {
      Object.assign(t, { title, body, version: t.version + 1, changedAt: now() });
      t.versions.push({ version: t.version, title, body, changedAt: t.changedAt, reason: String(a.p_reason) });
    }
    if (flip) for (const x of templates()) if (x.type === t.type) x.defaultOn = a.p_default_on;
    audit(state.staff.get(me.id), "template_saved", "Configuration", "template", t.event, String(a.p_reason));
    return { ok: true, version: t.version };
  }
  if (name === "staff_template_restore") {
    const refused = adminOnly();
    if (refused) return refused;
    if (!reasonOk(a.p_reason)) return fail("reason_required");
    const t = templates().find((x) => x.event === a.p_event);
    const version = t?.versions.find((x) => x.version === Number(a.p_version));
    if (!t || !version) return fail("not_found");
    if (t.title === version.title && t.body === version.body) return fail("no_change");
    t.title = version.title;
    t.body = version.body;
    t.version += 1;
    t.changedAt = now();
    t.versions.push({ version: t.version, title: t.title, body: t.body, changedAt: t.changedAt, reason: String(a.p_reason) });
    audit(state.staff.get(me.id), "template_restored", "Configuration", "template", t.event, String(a.p_reason));
    return { ok: true, version: t.version };
  }
  if (name === "staff_admin_request_done") {
    const refused = adminOnly();
    if (refused) return refused;
    const r = (portal.adminRequests ?? []).find((x) => x.id === a.p_id);
    if (!r) return fail("not_found");
    if (!reasonOk(a.p_reply)) return fail("reason_required");
    if (!["sent", "in_progress"].includes(r.status)) return fail("invalid_state");
    r.status = "done";
    if (r.fromId) tell(r.fromId, `Admin finished your request: ${r.title}`);
    audit(state.staff.get(me.id), "admin_request_done", "Staff", "admin_request", r.id, String(a.p_reply));
    return { ok: true };
  }
  if (name === "my_support_thread" || name === "my_support_reply" ||
      name === "my_support_appeal" || name === "my_support_rate") {
    if (!me) return { ok: false, code: "forbidden" };
    const t = portal.tickets.find((x) => x.id === a.p_ticket && x.customerId === me.id);
    if (name === "my_support_thread") {
      if (!t) return { __null: true };
      const status = helpStatus(t);
      const party = t.customerSide ?? "customer";
      return {
        id: t.id, publicCode: t.publicCode, topic: t.subject, kind: t.kind ?? "contact", status,
        replyBy: status === "waiting" ? t.waitUntil ?? null : null,
        createdAt: t.createdAt ?? now(), bookingId: null, bookingCode: null, canReply: true,
        canAppeal: t.stage === "resolved" && Boolean(t.decision) && !t.appeal &&
          Date.parse(t.appealUntil ?? "") > Date.now(),
        appealUntil: t.appealUntil ?? null,
        canRate: ["resolved", "closed"].includes(status) && !t.satisfaction,
        hasRated: Boolean(t.satisfaction),
        messages: [
          { id: `${t.id}-first`, at: t.createdAt ?? now(), from: "customer", author: "You", body: t.message ?? t.subject },
          ...portal.ticketMessages.filter((m) => m.ticketId === t.id && m.channel !== "internal" && !m.internal &&
            (m.from === "customer" && (m.authorId === me.id || !m.authorId) ||
              m.from === "staff" && ["customer", "both", party].includes(m.toParty))).map((m) => ({
            id: m.id, at: m.at, from: m.from === "customer" ? "customer" : "staff",
            author: m.from === "customer" ? "You" : "YBuy support", body: m.body,
          })),
        ],
      };
    }
    if (!t) return { ok: false, code: "not_found" };
    if (name === "my_support_appeal") {
      if (!String(a.p_reason ?? "").trim()) return { ok: false, code: "reason_required" };
      const reviewer = [...state.staff.entries()].find(([id, member]) =>
        member.status === "active" && member.role === "admin" && id !== t.decision?.by);
      if (t.stage !== "resolved" || !t.decision || t.appeal || Date.parse(t.appealUntil ?? "") <= Date.now())
        return { ok: false, code: "appeal_unavailable" };
      if (!reviewer) return { ok: false, code: "reviewer_unavailable" };
      t.stage = "appeal_review";
      t.status = "open";
      t.assignee = reviewer[0];
      t.appeal = { by: me.id, byName: "You", reason: String(a.p_reason).trim(), at: now(), reviewer: reviewer[0] };
      portal.staffAlerts ??= [];
      portal.staffAlerts.push({ staffId: reviewer[0], ticketId: t.id, text: "A customer appealed a decision." });
      return { ok: true, reviewerAssigned: true };
    }
    if (name === "my_support_rate") {
      const score = Number(a.p_score);
      if (!Number.isInteger(score) || score < 1 || score > 5) return { ok: false, code: "invalid_rating" };
      if (!["resolved", "closed"].includes(helpStatus(t))) return { ok: false, code: "not_resolved" };
      if (t.satisfaction) return { ok: false, code: "already_rated" };
      t.satisfaction = { score, comment: String(a.p_comment ?? "").trim() || null };
      return { ok: true };
    }
    if (t.status === "closed" || t.stage === "closed") {
      const created = {
        id: randomUUID(), publicCode: code("SP"), subject: t.subject, customer: who(me.id),
        customerId: me.id, status: "open", stage: "new", kind: "contact", message: String(a.p_body ?? ""),
        queue: t.queue ?? "general", assignee: null, createdAt: now(),
      };
      portal.tickets.push(created);
      portal.ticketMessages.push({ id: randomUUID(), ticketId: created.id, at: now(), authorId: me.id, channel: "in_app", body: created.message, from: "customer" });
      return { ok: true, ticketId: created.id, publicCode: created.publicCode, newCase: true };
    }
    portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, authorId: me.id, at: now(), author: who(me.id), channel: "in_app", body: String(a.p_body ?? ""), from: "customer" });
    t.status = "open";
    t.stage = "open";
    t.waitUntil = null;
    if (t.assignee) {
      portal.staffAlerts ??= [];
      portal.staffAlerts.push({ staffId: t.assignee, ticketId: t.id, text: "A customer replied." });
    }
    return { ok: true, ticketId: t.id, newCase: false };
  }
  if (name === "my_support_about_you") {
    if (!me) return { ok: false, code: "forbidden" };
    const profile = state.profiles.get(me.id);
    const enabled = portal.config.get("support_about_you") ?? true;
    return {
      enabled,
      dateOfBirth: enabled ? profile?.date_of_birth ?? null : null,
      aboutYou: enabled ? profile?.about_you ?? null : null,
    };
  }
  if (name === "my_support_about_you_save") {
    if (!me) return { ok: false, code: "forbidden" };
    if (!(portal.config.get("support_about_you") ?? true)) return { ok: false, code: "feature_disabled" };
    const profile = state.profiles.get(me.id);
    profile.date_of_birth = a.p_date_of_birth ?? null;
    profile.about_you = a.p_about_you ?? null;
    return { ok: true };
  }
  if (name === "staff_reviews") {
    const refused = gate();
    if (refused) return refused;
    const filter = String(a.p_filter ?? "all");
    const items = CATALOG.slice(0, 8).map((l, i) => ({
      id: `review-${i + 1}`, bookingCode: `BK-${String(i + 1).padStart(6, "0")}`,
      listingTitle: l.title, authorName: who(users()[0]?.id), subjectName: who(users()[1]?.id),
      subjectRole: i % 2 ? "renter" : "owner", rating: 5 - (i % 2),
      body: "Smooth handoff and the item was exactly as described.",
      createdAt: new Date(Date.now() - i * 86_400_000).toISOString(), hidden: false,
      reports: i === 2 ? 1 : 0, flags: i === 2 ? ["spam"] : [],
    })).filter((r) => filter === "all" || filter === "reported" && r.reports > 0 ||
      filter === "flagged" && r.flags.length > 0 || filter === "hidden" && r.hidden);
    return { items };
  }
  if (name === "staff_review_action") {
    const refused = gate();
    if (refused) return refused;
    audit(state.staff.get(me.id), a.p_action, "reviews", "review", a.p_review, String(a.p_reason ?? ""));
    return { ok: true };
  }

  if (name === "staff_customer_profile") {
    const refused = gate();
    if (refused) return refused;
    const u = state.users.get(a.p_user);
    if (!u) return { ok: false, code: "config_not_found" };
    return {
      maskedName: who(u.id), emailMasked: mask(u.email), phoneMasked: "(***) ***-1234",
      status: "active", rating: 4.8, bookingsCount: 7, listingsCount: 2,
      spentCents: 42500, earnedCents: 18000, openTickets: portal.tickets.length,
      openDisputes: portal.disputes.filter((d) => d.stage !== "resolved").length,
      balanceOwedCents: 0, payoutStatus: "not_setup", verification: "verified",
      signals: ["Frequent renter", "Two disputes in 90 days"],
    };
  }
  if (name === "staff_customer_timeline") {
    const refused = gate();
    if (refused) return refused;
    const items = [
      ...bookingRows().slice(0, 3).map((b, i) => ({
        id: `booking-${i}`, at: new Date(Date.now() - i * 86_400_000).toISOString(), kind: "booking",
        title: `${b.publicCode} · ${b.listingTitle}`, detail: b.status,
        route: `/admin/bookings/${b.id}`,
      })),
      ...portal.disputes.slice(0, 2).map((d) => ({
        id: d.id, at: d.createdAt, kind: "dispute", title: `${d.publicCode} · ${d.subject}`,
        detail: d.stage, route: "/admin/disputes",
      })),
      ...portal.notes.filter((n) => n.userId === a.p_user).map((n) => ({
        id: n.id, at: n.at, kind: "note", title: "Staff note", detail: n.body,
      })),
    ];
    return { items };
  }
  if (name === "staff_customer_linked") {
    const refused = gate();
    if (refused) return refused;
    return { items: [] };
  }
  if (name === "staff_reveal") {
    const refused = gate();
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim() || !String(a.p_code ?? "").trim())
      return { ok: false, code: "validation_failed" };
    const u = state.users.get(a.p_user);
    if (!u) return { ok: false, code: "config_not_found" };
    audit(state.staff.get(me.id), "reveal", "customers", "customer", u.id, String(a.p_reason));
    return { value: a.p_kind === "phone" ? "(402) 555-0142" : u.email, kind: a.p_kind };
  }
  if (name === "staff_open_messages") {
    const refused = gate();
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim() || !String(a.p_code ?? "").trim())
      return { ok: false, code: "validation_failed" };
    audit(state.staff.get(me.id), "open_messages", "customers", "customer", a.p_user, String(a.p_reason));
    return { items: portal.ticketMessages.filter((m) => portal.tickets.some((t) => t.id === m.ticketId && t.customerId === a.p_user)) };
  }
  if (name === "staff_add_note") {
    const refused = gate();
    if (refused) return refused;
    const note = { id: randomUUID(), at: now(), userId: a.p_user, body: String(a.p_body ?? ""), author: who(me.id) };
    portal.notes.push(note);
    audit(state.staff.get(me.id), "add_note", "customers", "customer", a.p_user);
    return { ok: true, id: note.id };
  }
  if (name === "staff_queue_email") {
    const refused = gate();
    if (refused) return refused;
    audit(state.staff.get(me.id), "queue_email", "customers", "customer", a.p_user, String(a.p_reason ?? ""));
    return { ok: true };
  }
  if (name === "staff_set_account_status") {
    const refused = gate();
    if (refused) return refused;
    audit(state.staff.get(me.id), "account_status", "customers", "customer", a.p_user ?? a.p_user_id, String(a.p_reason ?? ""));
    return { ok: true, status: a.p_status ?? a[2] };
  }

  if (name === "admin_daily_stats") {
    const refused = gate();
    if (refused) return refused;
    const factor = a.p_range === "today" ? 1 : a.p_range === "7d" ? 7 : a.p_range === "30d" ? 30 : 90;
    return {
      range: a.p_range ?? "30d", users: 142 + factor, activeRenters: 86, activeOwners: 41,
      liveListings: CATALOG.filter((l) => !l.closed).length, pendingReviews: 3,
      activeBookings: state.bookings.length + 12, completedBookings: 58, cancelledBookings: 4,
      liveAuctions: state.auctions.length + 2, openDisputes: portal.disputes.filter((d) => d.stage !== "resolved").length,
      openTickets: portal.tickets.filter((t) => t.status !== "resolved").length,
      gmvCents: 1250000, revenueCents: 187500, refundsCents: 25000, paymentFailures: 2,
    };
  }
  if (name === "staff_users") {
    const refused = gate();
    if (refused) return refused;
    return {
      items: users().map((u, i) => ({
        id: u.id, name: who(u.id), emailMasked: mask(u.email), phoneMasked: "(***) ***-1234",
        status: "active", role: i % 3 === 0 ? "owner" : "renter", bookings: i + 2, listings: i % 3,
        spentCents: (i + 1) * 12500, createdAt: u.created_at, profileRoute: `/admin/customers/${u.id}`,
      })).filter((r) => match(`${r.name} ${r.emailMasked}`, a.p_query) && (!a.p_status || a.p_status === "all" || r.status === a.p_status)),
    };
  }
  if (name === "staff_owners") {
    const refused = gate();
    if (refused) return refused;
    return {
      items: users().slice(0, 4).map((u, i) => ({
        id: u.id, name: who(u.id), emailMasked: mask(u.email), payoutStatus: i === 2 ? "held" : "not_setup",
        heldCents: i === 2 ? 15000 : 0, listings: i + 1, rentals: i * 3,
        earningsCents: (i + 1) * 45000, feesCents: (i + 1) * 6750, cancellations: i,
        profileRoute: `/admin/customers/${u.id}`,
      })).filter((r) => match(`${r.name} ${r.emailMasked}`, a.p_query)),
    };
  }
  if (name === "staff_listings" || name === "staff_bookings" || name === "staff_auctions") {
    const refused = gate();
    if (refused) return refused;
    if (name === "staff_listings") return {
      items: CATALOG.map((l, i) => ({
        id: l.id, publicCode: `LS-${String(i + 1).padStart(6, "0")}`, title: l.title,
        ownerName: who(users()[i % users().length]?.id), status: l.closed ? "closed" : "live",
        priceCents: l.rate, reviewValueCents: l.rate * 30, itemValueCents: l.rate * 40,
        createdAt: new Date(l.created).toISOString(), reason: null,
      })).filter((r) => match(`${r.title} ${r.publicCode} ${r.ownerName}`, a.p_query) && (!a.p_status || a.p_status === "all" || r.status === a.p_status)),
    };
    if (name === "staff_bookings") return {
      items: bookingRows().filter((r) => match(`${r.publicCode} ${r.renterName} ${r.ownerName} ${r.listingTitle}`, a.p_query) && (!a.p_status || a.p_status === "all" || r.status === a.p_status)),
    };
    return {
      items: state.auctions.map((x, i) => ({
        id: x.id ?? `auction-${i}`, publicCode: `AU-${String(i + 1).padStart(6, "0")}`,
        listingTitle: CATALOG.find((l) => l.id === x.listingId)?.title ?? "Rental item",
        status: x.status ?? "live", floorCents: x.floorCents ?? 5000, capCents: x.capCents ?? 13000,
        currentBidCents: x.currentBidCents ?? 8000, bids: x.bids ?? 3, endsAt: x.endsAt ?? now(),
        ruleVersion: "2026-11",
      })).filter((r) => match(`${r.publicCode} ${r.listingTitle}`, a.p_query) && (!a.p_status || a.p_status === "all" || r.status === a.p_status)),
    };
  }
  if (["staff_listing_action", "staff_booking_action", "staff_owner_action", "staff_auction_action"].includes(name)) {
    const refused = gate();
    if (refused) return refused;
    const entity = a.p_listing ?? a.p_booking ?? a.p_owner ?? a.p_auction;
    audit(state.staff.get(me.id), a.p_action, name.replace("staff_", "").replace("_action", "s"),
      name.includes("listing") ? "listing" : name.includes("booking") ? "booking" : name.includes("owner") ? "owner" : "auction",
      entity, String(a.p_reason ?? ""));
    if (name === "staff_booking_action" && a.p_action === "open_dispute") {
      const item = {
        id: randomUUID(), publicCode: code("DP"), bookingId: a.p_booking,
        bookingCode: bookingRows().find((b) => b.id === a.p_booking)?.publicCode ?? null,
        listingTitle: bookingRows().find((b) => b.id === a.p_booking)?.listingTitle ?? "Rental item",
        subject: "Staff-reported problem", stage: "open", side: "staff", requestedCents: null,
        respondBy: new Date(Date.now() + 48 * 3600_000).toISOString(), openedBy: me.id,
        openedByName: who(me.id), emailMasked: mask(me.email), assignee: null,
        decision: null, decisionCents: null, createdAt: now(),
      };
      portal.disputes.push(item);
      return { ok: true, disputeId: item.id, publicCode: item.publicCode };
    }
    return { ok: true };
  }

  if (name === "staff_transactions") {
    const refused = gate();
    if (refused) return refused;
    const kinds = ["charge", "payout", "refund", "fee"];
    return {
      items: kinds.map((kind, i) => ({
        id: `tx-${i}`, publicCode: `PO-${String(i + 1).padStart(6, "0")}`, kind,
        bookingCode: bookingRows()[0]?.publicCode ?? null, amountCents: (i + 1) * 2500,
        status: i === 3 ? "failed" : "paid", stripeIdMasked: "pi_••••••••42",
        createdAt: new Date(Date.now() - i * 3600_000).toISOString(), party: i === 1 ? "owner" : "renter",
      })).filter((r) => match(`${r.publicCode} ${r.bookingCode} ${r.kind}`, a.p_query)),
    };
  }
  if (name === "staff_payouts_portal") {
    const refused = gate();
    if (refused) return refused;
    return {
      items: users().slice(0, 4).map((u, i) => ({
        id: `transfer-${i}`, publicCode: `PO-${String(i + 1).padStart(6, "0")}`, ownerName: who(u.id),
        amountCents: (i + 1) * 10000, status: i === 2 ? "failed" : i === 3 ? "held" : "paid",
        failureReason: i === 2 ? "Bank account needs verification" : null,
        eligibleAt: new Date(Date.now() - i * 3600_000).toISOString(),
        stripeTransferIdMasked: "tr_••••••••18",
      })).filter((r) => !a.p_status || a.p_status === "all" || r.status === a.p_status),
    };
  }
  if (name === "staff_payout_retry") {
    const refused = gate();
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim() || !String(a.p_code ?? "").trim())
      return { ok: false, code: "validation_failed" };
    audit(state.staff.get(me.id), "payout_retry", "payouts", "transfer", a.p_transfer, String(a.p_reason));
    return { ok: true, status: "scheduled" };
  }
  if (name === "staff_refunds_portal") {
    const refused = gate();
    if (refused) return refused;
    return {
      items: [
        { id: "refund-1", publicCode: "RF-000123", bookingCode: bookingRows()[0]?.publicCode ?? null,
          amountCents: 5000, status: "completed", cardLast4: "4242", reason: "Owner cancelled",
          createdAt: now() },
        { id: "refund-2", publicCode: "RF-000124", bookingCode: "BK-000002",
          amountCents: 12500, status: "pending_approval", cardLast4: "1881", reason: "Not as described",
          createdAt: now(), approvalRequestId: portal.approvals[0]?.id },
      ].filter((r) => !a.p_status || a.p_status === "all" || r.status === a.p_status),
    };
  }
  if (name === "staff_refund_request") {
    const refused = gate();
    if (refused) return refused;
    const cents = Number(a.p_cents ?? 0);
    if (!a.p_booking || cents <= 0) return { ok: false, code: "validation_failed" };
    const allowed = cents <= (state.staff.get(me.id)?.refundLimitCents ?? 10000);
    if (!allowed) {
      const requestId = randomUUID();
      portal.approvals.push({ id: requestId, kind: "refund", amountCents: cents, status: "pending",
        reason: String(a.p_reason ?? ""), entityId: a.p_booking, createdAt: now() });
      portal.audit.push({
        id: randomUUID(), at: now(), staffEmail: me?.email ?? "staff@demo.test",
        action: "approval_requested", module: "approvals", entityType: "approval",
        entityId: requestId, result: "pending", reason: String(a.p_reason ?? ""),
      });
      audit(state.staff.get(me.id), "refund_request", "refunds", "booking", a.p_booking, String(a.p_reason ?? ""));
      return { ok: true, allowed: false, needsApproval: true, requestId };
    }
    audit(state.staff.get(me.id), "refund_request", "refunds", "booking", a.p_booking, String(a.p_reason ?? ""));
    return { ok: true, allowed: true };
  }
  if (name === "staff_refund_mark") {
    const refused = gate();
    if (refused) return refused;
    audit(state.staff.get(me.id), "refund_mark", "refunds", "refund", a.p_refund, String(a.p_reason ?? ""));
    return { ok: true };
  }
  if (name === "staff_notifications") {
    const refused = gate();
    if (refused) return refused;
    return { items: portal.notifications.length ? portal.notifications : [
      { id: "note-1", kind: "booking_confirmation", recipient: "c***@example.com",
        status: "failed", attempts: 3, lastError: "SMTP timeout", createdAt: now() },
      { id: "note-2", kind: "payout_ready", recipient: "o***@example.com",
        status: "sent", attempts: 1, lastError: null, createdAt: now() },
    ].filter((r) => !a.p_status || a.p_status === "all" || r.status === a.p_status) };
  }

  if (name === "staff_rewards") {
    const refused = gate();
    if (refused) return refused;
    return {
      items: users().slice(0, 5).map((u, i) => ({
        userId: u.id, name: who(u.id), emailMasked: mask(u.email), points: (i + 1) * 250,
        heldPoints: i === 3 ? 100 : 0, lifetimePoints: (i + 1) * 500, referrals: i,
        lastActivity: now(), status: i === 3 ? "held" : "active", profileRoute: `/admin/customers/${u.id}`,
      })).filter((r) => match(`${r.name} ${r.emailMasked}`, a.p_query)),
      campaigns: [
        { id: "campaign-1", name: "Spring referral bonus", points: 500, costCents: 500,
          startsAt: now(), endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), status: "live" },
      ],
      summary: { pointsIssued: 12500, pointsRedeemed: 3200, redemptions: 32, abuseHolds: 1 },
    };
  }
  if (name === "staff_reward_hold") {
    const refused = gate();
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim() || !String(a.p_code ?? "").trim())
      return { ok: false, code: "validation_failed" };
    audit(state.staff.get(me.id), "reward_hold", "rewards", "customer", a.p_user, String(a.p_reason));
    return { ok: true, heldPoints: Number(a.p_points ?? 0) };
  }
  if (name === "reward_award" || name === "reward_redeem") {
    const refused = gate();
    if (refused) return refused;
    audit(state.staff.get(me.id), name, "rewards", "customer", a.p_user, String(a.p_reason ?? ""));
    return name === "reward_award"
      ? { ok: true, balance: Number(a.p_points ?? 0) }
      : { ok: true, redemptionId: randomUUID(), costCents: Math.round(Number(a.p_points ?? 0)) };
  }

  if (name === "staff_config_rows") {
    const refused = gate(true);
    if (refused) return refused;
    const defaults = {
      fees: [{ key: "serviceFeeBps", value: 1200 }, { key: "ownerFeeBps", value: 1500 }],
      bidding: [{ key: "bidFloorBps", value: 7000 }, { key: "bidCapBps", value: 13000 }],
      insurance: [{ key: "waiverDeductibleCents", value: 5000 }],
      delivery: [{ key: "defaultRadiusMiles", value: 10 }],
      tax: [{ key: "taxRateBps", value: 725 }],
      rewards: [{ key: "pointsPerDollar", value: 1 }, { key: "centPerPoint", value: 1 }],
      listing: [{ key: "maxRentalDays", value: 30 }],
    };
    const rows = defaults[a.p_group] ?? defaults.fees;
    return {
      items: rows.map((r) => ({
        ...r, version: 3, changedBy: "sam@demo.test", changedAt: now(), group: a.p_group ?? "fees",
        value: portal.config.get(r.key) ?? r.value,
      })),
    };
  }
  if (name === "config_set") {
    const refused = gate(true);
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim()) return { ok: false, code: "validation_failed" };
    portal.config.set(a.p_key, a.p_value);
    const versionId = randomUUID();
    portal.history ??= [];
    portal.history.push({ id: versionId, key: a.p_key, value: a.p_value, previous: null, status: "active",
      effectiveAt: a.p_effective_at ?? now(), reason: String(a.p_reason), createdBy: "sam@demo.test", createdAt: now() });
    audit(state.staff.get(me.id), "config_set", "config", "config", a.p_key, String(a.p_reason));
    return { ok: true, versionId };
  }
  if (name === "config_history") {
    const refused = gate(true);
    if (refused) return refused;
    return { items: (portal.history ?? []).filter((r) => !a.p_key || r.key === a.p_key) };
  }
  if (name === "config_revert" || name === "config_cancel_scheduled") {
    const refused = gate(true);
    if (refused) return refused;
    const version = a.p_id ?? a.p_version;
    audit(state.staff.get(me.id), name, "config", "version", version, String(a.p_reason ?? ""));
    return { ok: true, status: name === "config_revert" ? "reverted" : "cancelled" };
  }
  if (name === "flag_list") {
    const refused = gate(true);
    if (refused) return refused;
    return { items: [...portal.flags.entries()].map(([key, enabled]) => ({
      key, enabled, environment: "production", rollout: 100, rolloutExpiresAt: null, scheduledEnableAt: null,
    })) };
  }
  if (name === "flag_set" || name === "flag_emergency_off") {
    const refused = gate(true);
    if (refused) return refused;
    if (!String(a.p_reason ?? "").trim()) return { ok: false, code: "validation_failed" };
    if (name === "flag_set") {
      if (a.p_rollout_percent != null) portal.rollout = a.p_rollout_percent;
      if (a.p_ends_at !== undefined) portal.flagExpiry = a.p_ends_at;
      if (a.p_starts_at !== undefined) portal.flagStart = a.p_starts_at;
    }
    portal.flags.set(a.p_key, name === "flag_emergency_off" ? false : Boolean(a.p_enabled));
    audit(state.staff.get(me.id), name, "flags", "flag", a.p_key, String(a.p_reason));
    return { ok: true, enabled: portal.flags.get(a.p_key) };
  }
  if (name === "staff_staff_list") {
    const refused = gate();
    if (refused) return refused;
    return { items: [...state.staff.entries()].map(([id, row]) => ({
      userId: id, email: state.users.get(id)?.email ?? "staff@demo.test", role: row.role,
      status: row.status, refundLimitCents: row.refundLimitCents,
      refundDailyLimitCents: row.refundDailyLimitCents, lastSignInAt: row.lastSignInAt ?? null,
    })) };
  }
  if (name === "staff_set_role_status") {
    const refused = gate(true);
    if (refused) return refused;
    const row = state.staff.get(a.p_user);
    if (!row) return { ok: false, code: "config_not_found" };
    if (a.p_user === me.id) return { ok: false, code: "staff_self_change" };
    if (a.p_role) row.role = a.p_role;
    if (a.p_status) row.status = a.p_status;
    audit(state.staff.get(me.id), "staff_role_status", "staff", "staff", a.p_user, String(a.p_reason ?? ""));
    return { ok: true, role: row.role, status: row.status };
  }
  if (name === "staff_set_refund_limit") {
    const refused = gate(true);
    if (refused) return refused;
    const row = state.staff.get(a.p_user);
    if (!row) return { ok: false, code: "config_not_found" };
    row.refundLimitCents = Number(a.p_limit ?? 0);
    row.refundDailyLimitCents = Number(a.p_daily ?? 0);
    audit(state.staff.get(me.id), "refund_limit", "staff", "staff", a.p_user, String(a.p_reason ?? ""));
    return { ok: true };
  }
  if (name === "staff_audit") {
    const refused = gate();
    if (refused) return refused;
    const limit = Math.min(Number(a.p_limit ?? 50), 200);
    return { items: portal.audit.filter((r) => !a.p_module || a.p_module === "all" || r.module === a.p_module).slice(-limit).reverse() };
  }
  if (name === "staff_health") {
    const refused = gate(true);
    if (refused) return refused;
    return { items: [
      { name: "Scheduled configuration", status: "ok", detail: "0 due versions, 2 active", runNow: true, rpc: "staff_run_config_versions" },
      { name: "Cron jobs", status: "ok", detail: "4 active cron jobs", runNow: false },
      { name: "Webhook backlog", status: "ok", detail: "12 events, 0 failed, last 2 minutes ago", runNow: false },
      { name: "Email queue", status: "ok", detail: "3 queued, 0 failed", runNow: false },
      { name: "Stripe reconciliation", status: "ok", detail: "0 expired open checkout sessions", runNow: false },
    ] };
  }
  if (name === "staff_decide_approval") {
    const refused = gate(true);
    if (refused) return refused;
    const item = portal.approvals.find((r) => r.id === a.p_request);
    if (!item) return { ok: false, code: "config_not_found" };
    if (item.status !== "pending") return { ok: false, code: "version_not_pending" };
    item.status = a.p_approve ? "approved" : "denied";
    audit(state.staff.get(me.id), a.p_approve ? "approve" : "deny", "approvals", "approval", item.id, String(a.p_reason ?? ""));
    return { ok: true, status: item.status };
  }

  return null;
}

// ---- search fixtures: 14 published listings around Omaha ----
const CENTER = { lat: 41.2565, lng: -95.9345 };
const PAGE_SIZE = 12;
const RECENT_PLACES_MAX = 3;
const CATEGORIES = [
  { slug: "tools", name: "Tools" },
  { slug: "outdoors", name: "Outdoors" },
  { slug: "party", name: "Party" },
];
const lid = (n) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// [title, rate USD, lat, lng, category, delivery, bidding, days old, area]
// Local calendar dates, like the browser and the app server on this machine (not UTC).
const daysFromNow = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA");
const CATALOG = [
  ["Cordless drill", 15, 41.259, -95.978, "tools", false, false, 5, "Dundee"],
  ["Pressure washer", 40, 41.3, -95.95, "tools", true, true, 3, "Benson"],
  ["Tile saw", 35, 41.263, -95.949, "tools", true, false, 8, "Midtown"],
  ["Extension ladder", 25, 41.256, -95.933, "tools", true, false, 2, "Old Market"],
  ["Camping tent", 20, 41.29, -96.24, "outdoors", false, false, 1, "Elkhorn"],
  ["Two person kayak", 45, 41.154, -95.9145, "outdoors", true, true, 10, "Bellevue"],
  ["Pop-up canopy", 18, 41.2398, -95.9715, "outdoors", true, false, 6, "Aksarben"],
  ["Camp stove kit", 12, 41.1957, -96.1136, "outdoors", false, false, 7, "Millard"],
  ["Folding tables", 30, 41.2605, -95.9561, "party", true, false, 4, "Blackstone"],
  ["Bounce house", 120, 41.2655, -96.1226, "party", true, true, 9, "West Omaha"],
  ["Karaoke machine", 35, 41.3358, -95.9506, "party", false, false, 11, "Florence"],
  ["Movie projector", 50, 41.1544, -96.042, "party", true, true, 12, "Papillion"],
  ["Drill press", 60, 40.8136, -96.7026, "tools", false, false, 2, "Lincoln"],
  ["Hedge trimmer", 22, 41.27, -95.94, "tools", false, false, 13, "Midtown"],
  ["Vintage canoe", 30, 41.25, -95.95, "outdoors", false, false, 14, "Dundee"],
].map(([title, rate, lat, lng, cat, delivery, bidding, days, area], i) => ({
  id: lid(i + 1),
  title,
  rate: rate * 100,
  lat,
  lng,
  cat,
  delivery,
  bidding,
  created: Date.now() - days * 86_400_000,
  area,
  blocked: i === 1 ? ["2027-03-10", "2027-03-12"] : null,
  units: i === 0 || i === 8 ? 3 : 1,
  // Folding tables: installation $10, 10% round-trip discount (screen 05 state).
  installationFeeCents: i === 8 ? 1000 : null,
  roundTripDiscountBps: i === 8 ? 1000 : null,
  // Hedge trimmer opens next month ("Available from"); the canoe's window has ended (closed, not searchable).
  opensOn: i === 13 ? daysFromNow(30) : null,
  closesOn: i === 13 ? daysFromNow(60) : i === 14 ? daysFromNow(-5) : null,
  closed: i === 14,
  ratingAvg: {
    "Cordless drill": 4.7,
    "Pressure washer": 4.9,
    "Camping tent": 4.3,
    "Pop-up canopy": 5,
    "Camp stove kit": 4.8,
  }[title] ?? null,
  ratingCount: {
    "Cordless drill": 6,
    "Pressure washer": 3,
    "Camping tent": 2,
    "Pop-up canopy": 4,
    "Camp stove kit": 10,
  }[title] ?? 0,
}));

// ---- listing detail / quote fixtures (stand-ins for get_listing_detail / get_quote_inputs) ----
const MOCK_CONFIG = {
  serviceFeeBps: 1000,
  taxRateBps: 700,
  taxBase: "rental_and_service_fee",
  taxIncludesProtection: false,
  taxIncludesInstallation: false,
  holdAmountCents: 1500,
  maxRentalDays: 30,
  maxDeliveryFeeCents: 2500,
  protectionRateBps: 1000,
  serviceFeeMinCents: 0,
  protectionOffered: true,
  protectionPricingMode: "rental_bps",
  protectionItemValueBps: 300,
  protectionMinCents: 500,
  damageWaiverDeductibleCents: 5000,
  protectionCoverageCents: 15000,
  bookingHoldMinutes: 35,
  cancelFullRefundHours: 48,
  holdLeadHours: 24,
};
const DELIVERY_RADIUS_MILES = 10;
const MOCK_TIERS = [
  { minDays: 3, percentOffBps: 500 },
  { minDays: 7, percentOffBps: 1000 },
];

/** Mirrors public.rental_last_day: rental days run from pickup up to (not including) return. */
function blockedOnRentalDays([blockStart, blockEnd], start, end) {
  const dayBefore = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const lastDay = dayBefore > start ? dayBefore : start;
  return blockStart <= lastDay && blockEnd >= start;
}

function listingDetail(id) {
  const l = CATALOG.find((x) => x.id === id);
  if (!l) return null;
  const cat = CATEGORIES.find((c) => c.slug === l.cat);
  return {
    id: l.id,
    title: l.title,
    description: `A well-kept ${l.title.toLowerCase()}, cleaned after every rental.`,
    biddingEnabled: l.bidding,
    area: l.area,
    lat: Math.round(l.lat * 100) / 100,
    lng: Math.round(l.lng * 100) / 100,
    publishedAt: new Date(l.created).toISOString(),
    updatedAt: new Date(l.created).toISOString(),
    category: cat ?? null,
    photos: [
      { path: `${l.id}/a`, alt: null },
      { path: `${l.id}/b`, alt: null },
    ],
    dailyRateCents: l.rate,
    totalUnits: l.units,
    discountTiers: MOCK_TIERS,
    status: l.closed ? "closed" : "published",
    opensOn: l.opensOn ?? null,
    closesOn: l.closesOn ?? null,
    noticeDays: l.opensOn || l.closesOn ? 0 : null,
    handoff: {
      pickupArea: `Near ${l.area}`,
      deliveryEnabled: l.delivery,
      tripFeeCents: l.delivery ? 1500 : null,
      deliveryRadiusMiles: l.delivery ? DELIVERY_RADIUS_MILES : null,
      installationOffered: l.installationFeeCents !== null,
      installationFeeCents: l.installationFeeCents,
    },
    blockedRanges: l.blocked ? [{ startsOn: l.blocked[0], endsOn: l.blocked[1] }] : [],
    owner: {
      firstName: "Maya",
      lastInitial: "L",
      avatarPath: null,
      city: "Omaha",
      memberSince: "2026-01-15T00:00:00Z",
    },
    holdAmountCents: MOCK_CONFIG.holdAmountCents,
    maxRentalDays: MOCK_CONFIG.maxRentalDays,
    similar: CATALOG.filter((x) => x.cat === l.cat && x.id !== l.id && !x.closed)
      .slice(0, 4)
      .map((x) => ({
        id: x.id,
        title: x.title,
        area: x.area,
        dailyRateCents: x.rate,
        photoPath: null,
      })),
  };
}

function quoteInputs({ target, start_date, end_date, delivery_zip }) {
  const l = CATALOG.find((x) => x.id === target);
  if (!l) return null;
  const blocked = state.quoteBlocked ?? l.blocked;
  const overlaps = blocked && blockedOnRentalDays(blocked, start_date, end_date);
  return {
    listingId: l.id,
    dailyRateCents: l.rate,
    // Above the deductible, so protection stays offered (Phase 9b).
    itemValueCents: 20000,
    totalUnits: l.units,
    unitsAvailable: state.unitsAvailable[l.id] ?? l.units,
    discountTiers: MOCK_TIERS,
    deliveryEnabled: l.delivery,
    tripFeeCents: l.delivery ? 1500 : null,
    roundTripDiscountBps: l.roundTripDiscountBps,
    installationOffered: l.installationFeeCents !== null,
    installationFeeCents: l.installationFeeCents,
    deliveryZipCheck: delivery_zip ? zipCheck(l, delivery_zip) : null,
    blockedRanges: overlaps ? [{ startsOn: blocked[0], endsOn: blocked[1] }] : [],
    config: MOCK_CONFIG,
  };
}

/** Mirrors public.listing_delivery_zip_check (ZIP centroid vs pickup point, listing radius). */
function zipCheck(l, zip) {
  const z = ZIPS[zip];
  if (!z) return { zip, known: false, withinRadius: false };
  const miles = haversine(l.lat, l.lng, z.lat, z.lng) / 1609.344;
  return { zip, known: true, withinRadius: l.delivery && miles <= DELIVERY_RADIUS_MILES };
}

// Three windows a day; the 9am drop-off window and the 12pm return window are full (screen 05).
const WINDOWS = [
  ["09:00", "12:00"],
  ["12:00", "15:00"],
  ["15:00", "18:00"],
];
function deliverySlots({ target, start_date, end_date }) {
  const l = CATALOG.find((x) => x.id === target);
  if (!l || !l.delivery) return [];
  const dates = start_date === end_date ? [start_date] : [start_date, end_date];
  return dates.flatMap((date, d) =>
    WINDOWS.map(([windowStart, windowEnd], w) => {
      const key = `${target}|${date}|${windowStart}`;
      if (!state.slotIds.has(key)) state.slotIds.set(key, randomUUID());
      const id = state.slotIds.get(key);
      const taken = state.bookings.some((b) => b.slots.includes(id));
      return { id, date, windowStart, windowEnd, timezone: l.timezone ?? "America/Chicago", full: w === d || taken };
    }),
  );
}

const PRESETS = [
  { id: "morning", label: "Mornings", open: "08:00", close: "12:00" },
  { id: "afternoon", label: "Afternoons", open: "12:00", close: "17:00" },
  { id: "evening", label: "Evenings", open: "17:00", close: "21:00" },
];
/** A finished listing (every step saved), as the wizard would leave it. Window: today .. +29 days unless given. */
function completeListing(b) {
  return {
    description: "Cleaned after every rental.",
    opens_on: b.opensOn ?? daysFromNow(0),
    closes_on: b.closesOn ?? daysFromNow(29),
    notice_days: 0,
    available_weekdays: [0, 1, 2, 3, 4, 5, 6],
    pricing: { daily_rate_cents: 2500, quantity: 1, weekly_discount_bps: 1000, monthly_discount_bps: 2500 },
    blocked: [],
    hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open_time: "08:00:00", close_time: "12:00:00", capacity: 1 })),
    handoff: {
      pickup_area: "Near Dundee", pickup_zip: "68132", delivery_enabled: false, delivery_fee_cents: null,
      delivery_radius_miles: null, slot_capacity: 1, installation_offered: false, installation_fee_cents: null,
    },
    address: { street_address: "100 Dodge St", unit: null, city: "Omaha", region: "NE", google_place_id: null },
    photos: ["photo-1"],
  };
}
const OWNER_BIDDING_MIN_START_DAYS = 2;
const OWNER_CATEGORY = "0c0c0c0c-0000-4000-8000-000000000001";
const OWNER_TIERS = [
  { label: "Standard", min_value_cents: 0, max_value_cents: 100001, outcome: "publish" },
  { label: "High value", min_value_cents: 100001, max_value_cents: 500001, outcome: "review" },
  { label: "Over the limit", min_value_cents: 500001, max_value_cents: null, outcome: "reject" },
];
const OWNER_CONFIG = {
  checkout_session_minutes: 30,
  min_listing_photos: 3, max_listing_photos: 8, max_photo_bytes: 3145728, max_rental_days: 30,
  max_discount_tiers: 3, max_discount_bps: 5000, max_blocked_ranges: 50, max_delivery_fee_cents: 5000,
  default_delivery_radius_miles: 10, max_delivery_radius_miles: 25, delivery_slot_minutes: 180,
  default_slot_capacity: 2, max_slot_capacity: 10, max_installation_fee_cents: 10000,
  auction_min_duration_minutes: 60, auction_max_duration_minutes: 10080,
  auction_min_end_before_cutoff_minutes: 90, auction_floor_enabled: false, auction_cap_enabled: false,
  auction_floor_bps: 3000, auction_cap_bps: 13000,
};
const pgError = (message, details = null) => ({ code: "P0001", message, details, hint: null });

/** Stand-in for public.create_booking: the real rules are covered by supabase/tests/bookings. */
function createBooking(b) {
  const l = CATALOG.find((x) => x.id === b.target);
  if (!l) return [400, pgError("listing_not_found")];
  const owner = state.safety.listingOwners.get(b.target);
  if (state.safety.blocks.get(b.renter)?.has(owner) || state.safety.blocks.get(owner)?.has(b.renter)) {
    return [400, pgError("blocked_pair")];
  }
  // Phase 9d: the real block is in public.create_booking (supabase/tests/renter-balances).
  if (state.balances.some((x) => x.renterId === b.renter && x.status === "open")) return [400, pgError("unpaid_balance")];
  if (state.owned.has(b.target)) return [400, pgError("own_listing")];
  const slots = [b.drop_off_slot, b.return_slot].filter(Boolean);
  const all = deliverySlots(b);
  if (slots.some((id) => all.find((s) => s.id === id)?.full !== false)) {
    return [400, pgError("slot_full")];
  }
  const row = {
    id: randomUUID(),
    status: "pending_payment",
    expiresAt: new Date(Date.now() + MOCK_CONFIG.bookingHoldMinutes * 60_000).toISOString(),
    renter: b.renter,
    paymentStatus: "unpaid",
    sessionId: null, // Checkout Session recorded by record_checkout_session
    args: b,
    slots,
  };
  state.bookings.push(row);
  return [200, { id: row.id, status: row.status, expiresAt: row.expiresAt }];
}

// ---- Stripe stand-in (API at /v1/*, hosted checkout at /__mock/stripe/pay/:id) ----
// Phase 4b. The app's Stripe SDK points here via STRIPE_API_BASE. Paying sends a signed
// checkout.session.completed webhook to the app, like Stripe; it can be deferred to test that
// the success page waits for the webhook.
const APP_URL = process.env.MOCK_APP_URL ?? "http://localhost:3100";
const WEBHOOK_SECRET = process.env.MOCK_STRIPE_WEBHOOK_SECRET ?? "whsec_mock";
const isHoldActive = (bk) => bk.status === "pending_payment" && Date.parse(bk.expiresAt) > Date.now();
const findBooking = (id) => state.bookings.find((x) => x.id === id);

function stripeSession(s) {
  return {
    id: s.id,
    object: "checkout.session",
    url: `http://localhost:${PORT}/__mock/stripe/pay/${s.id}`,
    amount_total: s.amountTotal,
    currency: "usd",
    payment_method_types: ["card"],
    customer: s.customer,
    client_reference_id: s.bookingId,
    metadata: s.metadata,
    expires_at: s.expiresAt,
    status: s.status,
    payment_status: s.status === "complete" ? "paid" : "unpaid",
    payment_intent: s.paymentIntent,
    success_url: s.successUrl,
    cancel_url: s.cancelUrl,
  };
}

function createStripeSession(form) {
  let amountTotal = 0;
  for (const [k, v] of form) {
    const m = /^line_items\[(\d+)\]\[price_data\]\[unit_amount\]$/.exec(k);
    if (m) amountTotal += Number(v) * Number(form.get(`line_items[${m[1]}][quantity]`) ?? 1);
  }
  const s = {
    id: `cs_test_mock_${randomBytes(6).toString("hex")}`,
    bookingId: form.get("metadata[booking_id]"),
    balanceId: form.get("metadata[balance_id]"),
    metadata: Object.fromEntries([...form]
      .filter(([k]) => k.startsWith("metadata["))
      .map(([k, v]) => [k.slice(9, -1), v])),
    paymentIntentMetadata: Object.fromEntries([...form]
      .filter(([k]) => k.startsWith("payment_intent_data[metadata]["))
      .map(([k, v]) => [k.slice("payment_intent_data[metadata][".length, -1), v])),
    customer: form.get("customer"),
    amountTotal,
    expiresAt: Number(form.get("expires_at")),
    setupFutureUsage: form.get("payment_intent_data[setup_future_usage]"),
    transferGroup: form.get("payment_intent_data[transfer_group]"),
    lineItems: [...form].filter(([k]) => k.startsWith("line_items")).length,
    successUrl: form.get("success_url"),
    cancelUrl: form.get("cancel_url"),
    status: "open",
    paymentIntent: null,
    chargeId: null,
  };
  state.stripe.sessions.set(s.id, s);
  return s;
}

function signedEvent(type, s) {
  const payload = JSON.stringify({
    id: `evt_mock_${randomBytes(6).toString("hex")}`,
    object: "event",
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object: stripeSession(s) },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${payload}`).digest("hex");
  return { payload, signature: `t=${t},v1=${v1}` };
}

async function deliverEvent(ev) {
  const res = await fetch(`${APP_URL}/api/stripe/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": ev.signature },
    body: ev.payload,
  });
  state.stripe.deliveries.push({ status: res.status, body: await res.json().catch(() => null) });
}

/** Stand-in for public.apply_stripe_event: the real rules are covered by supabase/tests/payments. */
function applyStripeEvent(a) {
  if (state.stripe.applied.has(a.p_event_id)) return { outcome: "duplicate" };
  state.stripe.applied.add(a.p_event_id);
  const bk = findBooking(a.p_booking);
  if (!bk) return { outcome: "ignored" };
  if (a.p_type === "checkout.session.completed" && a.p_payment_status === "paid") {
    if (isHoldActive(bk) && bk.paymentStatus === "unpaid") {
      bk.status = "confirmed";
      bk.paymentStatus = "paid";
      const offer = offerFor(bk.id);
      if (offer) {
        offer.o.status = "paid";
        offer.a.status = "sold";
      }
      return { outcome: "confirmed", bookingId: bk.id };
    }
    if (bk.status === "pending_payment") bk.status = "expired";
    bk.paymentStatus = "refund_pending";
    return {
      outcome: "refund_required",
      bookingId: bk.id,
      paymentIntentId: a.p_payment_intent,
      amountCents: a.p_amount_cents,
      // Phase 9a: the payment_refunds row the app sends (Stripe key refund:<row id>).
      refundId: (bk.refundId ??= randomUUID()),
    };
  }
  if (a.p_type === "checkout.session.expired" && bk.status === "pending_payment") {
    bk.status = "expired";
    return { outcome: "released", bookingId: bk.id };
  }
  return { outcome: "ignored", bookingId: bk.id };
}

function checkoutContext({ target, renter }) {
  const bk = findBooking(target);
  if (!bk || bk.renter !== renter) return [400, pgError("booking_not_found")];
  if (bk.status === "pending_payment" && !isHoldActive(bk)) bk.status = "expired";
  const open = bk.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
  const listing = CATALOG.find((x) => x.id === bk.args.target);
  return [
    200,
    {
      booking: {
        id: bk.id,
        status: bk.status,
        expiresAt: bk.expiresAt,
        listingId: bk.args.target,
        listingTitle: listing?.title ?? "Listing",
        startDate: bk.args.start_date,
        endDate: bk.args.end_date,
        quantity: bk.args.quantity,
        handoff: bk.args.handoff,
        currency: "usd",
        amounts: bk.args.amounts,
      },
      openSession:
        open && open.status === "open"
          ? { id: open.id, url: stripeSession(open).url, expiresAt: new Date(open.expiresAt * 1000).toISOString() }
          : null,
      attempt: [...state.stripe.sessions.values()].filter((s) => s.bookingId === bk.id && s.recorded).length,
      customerId: state.stripe.customers.get(renter) ?? null,
      renterEmail: state.users.get(renter)?.email ?? null,
      sessionMinutes: 30,
      auctionId: bk.auctionId ?? null,
    },
  ];
}

function bookingStatus(user, target) {
  const bk = findBooking(target);
  if (!bk || bk.renter !== user.id) return null;
  const listing = CATALOG.find((x) => x.id === bk.args.target);
  const session = bk.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
  return {
    id: bk.id,
    status: bk.status === "pending_payment" && !isHoldActive(bk) ? "expired" : bk.status,
    expiresAt: bk.expiresAt,
    paymentStatus: bk.paymentStatus,
    sessionOpen: session?.status === "open",
    listingId: bk.args.target,
    listingTitle: listing?.title ?? "Listing",
    startDate: bk.args.start_date,
    endDate: bk.args.end_date,
    quantity: bk.args.quantity,
    handoff: bk.args.handoff,
    totalCents: bk.args.amounts.totalCents,
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---- Auctions (Phase 5b). Stand-ins for get_auction_state / place_bid / listing_auctions and
// the winner's payment RPCs; the real rules are covered by supabase/tests/auctions. ----
const AUCTION_RULES = {
  maxBidsPerBidder: 3,
  minIncrementCents: 100,
  extensionWindowSeconds: 120,
  extensionSeconds: 120,
  maxExtensionSeconds: 600,
  paymentMinutes: 60,
};
/** The simulated second bidder (never a signed-in e2e user). */
const OTHER_BIDDER = "0b1dde70-0000-4000-8000-000000000001";
const iso = (ms) => new Date(ms).toISOString();
const findAuction = (id) => state.auctions.find((a) => a.id === id);

function auctionPhase(a) {
  if (a.status !== "open") return a.status;
  const t = Date.now();
  if (t < a.startsAt) return "scheduled";
  if (t < a.endsAt) return "live";
  return "ended";
}

const rankedBids = (a) =>
  [...a.bids].sort((x, y) => y.amount - x.amount || x.placedAt - y.placedAt || x.seq - y.seq);

/** Closes a due auction lazily (like get_auction_state): the leader gets a 60-minute offer. */
function advanceAuction(a) {
  if (a.status !== "open" || Date.now() < a.endsAt) return;
  const leader = rankedBids(a)[0];
  if (!leader) {
    a.status = "unsold";
    return;
  }
  const days = 2;
  const rental = leader.amount * days;
  const fee = Math.round(rental * 0.1);
  const tax = Math.round((rental + fee) * 0.07);
  const booking = {
    id: randomUUID(),
    status: "pending_payment",
    expiresAt: iso(Date.now() + AUCTION_RULES.paymentMinutes * 60_000),
    renter: leader.bidder,
    paymentStatus: "unpaid",
    sessionId: null,
    auctionId: a.id,
    args: {
      target: a.listingId,
      start_date: a.startDate,
      end_date: a.endDate,
      quantity: 1,
      handoff: "pickup",
      protection: false,
      amounts: {
        rentalCents: rental, discountCents: 0, serviceFeeCents: fee, deliveryCents: 0,
        installationCents: 0, protectionCents: 0, taxCents: tax,
        totalCents: rental + fee + tax, holdCents: MOCK_CONFIG.holdAmountCents,
      },
    },
    slots: [],
  };
  state.bookings.push(booking);
  a.offers.push({
    bidder: leader.bidder,
    rank: 1,
    status: "pending",
    bookingId: booking.id,
    dailyRateCents: leader.amount,
    expiresAt: booking.expiresAt,
    paymentStartedAt: null,
  });
  a.status = "offered";
}

function auctionStateJson(a, user) {
  advanceAuction(a);
  const phase = auctionPhase(a);
  const ranked = rankedBids(a);
  const highest = ranked[0]?.amount ?? null;
  const order = [...new Set([...a.bids].sort((x, y) => x.seq - y.seq).map((b) => b.bidder))];
  const label = (bidder) => `Bidder ${order.indexOf(bidder) + 1}`;
  let viewer = null;
  if (user) {
    const mine = a.bids.filter((b) => b.bidder === user.id).length;
    const offer = [...a.offers].reverse().find((o) => o.bidder === user.id) ?? null;
    const bk = offer ? findBooking(offer.bookingId) : null;
    const session = bk?.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
    viewer = {
      isOwner: state.owned.has(a.listingId),
      bidsPlaced: mine,
      bidsRemaining: Math.max(AUCTION_RULES.maxBidsPerBidder - mine, 0),
      leading: ranked[0]?.bidder === user.id,
      offer: offer && {
        status: offer.status,
        expiresAt: offer.expiresAt,
        bookingId: offer.bookingId,
        dailyRateCents: offer.dailyRateCents,
        paymentStartedAt: offer.paymentStartedAt,
        finishPaymentBy:
          offer.paymentStartedAt && offer.status === "pending" && session?.status === "open"
            ? iso(session.expiresAt * 1000)
            : null,
        rank: offer.rank,
      },
    };
  }
  return {
    id: a.id,
    listingId: a.listingId,
    listingTitle: CATALOG.find((x) => x.id === a.listingId)?.title ?? null,
    status: a.status,
    phase,
    startDate: a.startDate,
    endDate: a.endDate,
    quantity: 1,
    startingPriceCents: a.startingPriceCents,
    startsAt: iso(a.startsAt),
    endsAt: iso(a.endsAt),
    originalEndsAt: iso(a.originalEndsAt),
    latestEndsAt: iso(a.originalEndsAt + AUCTION_RULES.maxExtensionSeconds * 1000),
    pickupCutoff: iso(a.endsAt + 86_400_000),
    serverNow: iso(Date.now()),
    highestBidCents: highest,
    minNextBidCents:
      phase === "scheduled" || phase === "live"
        ? highest !== null
          ? highest + AUCTION_RULES.minIncrementCents
          : a.startingPriceCents
        : null,
    maxBidCents: a.capCents ?? null,
    floorCents: a.floorCents ?? null,
    capCents: a.capCents ?? null,
    bidCount: a.bids.length,
    rules: {
      maxBidsPerBidder: AUCTION_RULES.maxBidsPerBidder,
      minIncrementCents: AUCTION_RULES.minIncrementCents,
      extensionWindowSeconds: AUCTION_RULES.extensionWindowSeconds,
      extensionSeconds: AUCTION_RULES.extensionSeconds,
      paymentMinutes: AUCTION_RULES.paymentMinutes,
    },
    bids: ranked.map((b) => ({
      id: b.id,
      label: label(b.bidder),
      amountCents: b.amount,
      placedAt: iso(b.placedAt),
      mine: Boolean(user && b.bidder === user.id),
    })),
    winner: null,
    viewer,
  };
}

/** Mirrors public.place_bid's checks (order and codes). Returns [status, body]. */
function placeBid(a, bidder, amount, { checkProfile = true } = {}) {
  if (!a) return [400, pgError("auction_not_found")];
  const t = Date.now();
  if (a.status !== "open" || t >= a.endsAt) return [400, pgError("ended")];
  if (t < a.startsAt) return [400, pgError("not_started")];
  if (checkProfile && state.owned.has(a.listingId)) return [400, pgError("own_auction")];
  if (checkProfile && !state.profiles.get(bidder)?.onboarding_completed_at) {
    return [400, pgError("not_eligible")];
  }
  if (a.bids.filter((b) => b.bidder === bidder).length >= AUCTION_RULES.maxBidsPerBidder) {
    return [400, pgError("max_bids")];
  }
  const highest = rankedBids(a)[0]?.amount ?? null;
  const min = highest !== null ? highest + AUCTION_RULES.minIncrementCents : a.startingPriceCents;
  if (!Number.isInteger(amount) || amount < min) {
    return [400, pgError("too_low", JSON.stringify({ minBidCents: min }))];
  }
  const bid = { id: randomUUID(), bidder, amount, placedAt: t, seq: (a.seq = (a.seq ?? 0) + 1) };
  a.bids.push(bid);
  // A bid at the Book now price ends bidding at once.
  if (a.capCents != null && amount >= a.capCents) {
    a.endsAt = a.originalEndsAt = t;
    return [200, bid];
  }
  if (a.endsAt - t <= AUCTION_RULES.extensionWindowSeconds * 1000) {
    a.endsAt = Math.min(
      a.endsAt + AUCTION_RULES.extensionSeconds * 1000,
      a.originalEndsAt + AUCTION_RULES.maxExtensionSeconds * 1000,
    );
  }
  return [200, bid];
}

function listingAuctions(ids) {
  const out = [];
  for (const listingId of ids ?? []) {
    const mine = state.auctions.filter((a) => a.listingId === listingId && a.status !== "cancelled");
    const a =
      mine.find((x) => x.status === "open" || x.status === "offered") ?? mine.at(-1) ?? null;
    if (!a) continue;
    const ranked = rankedBids(a);
    out.push({
      listingId,
      auctionId: a.id,
      phase: auctionPhase(a),
      startingPriceCents: a.startingPriceCents,
      highestBidCents: ranked[0]?.amount ?? null,
      bidCount: a.bids.length,
      startsAt: iso(a.startsAt),
      endsAt: iso(a.endsAt),
    });
  }
  return { serverNow: iso(Date.now()), auctions: out };
}

const offerFor = (bookingId) => {
  for (const a of state.auctions) {
    const o = a.offers.find((x) => x.bookingId === bookingId);
    if (o) return { a, o };
  }
  return null;
};

function hostedCheckoutPage(s) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mock Stripe Checkout</title></head>
<body><main><h1>Mock Stripe Checkout</h1>
<p data-testid="stripe-amount">Pay $${(s.amountTotal / 100).toFixed(2)}</p>
<form method="post" action="/__mock/stripe/pay/${escapeHtml(s.id)}/complete"><button type="submit">Pay</button>
<a href="${escapeHtml(s.cancelUrl)}" role="button" style="margin-left:1rem">Cancel</a></form>
<p><a href="${escapeHtml(s.cancelUrl)}">Back</a></p></main></body></html>`;
}

async function handleStripe(req, res, p, raw) {
  const form = new URLSearchParams(raw.toString());
  const key = req.headers["idempotency-key"];
  const reply = (status, body) => {
    if (key && status < 500) state.stripe.idempotent.set(key, [status, body]);
    return json(res, status, body);
  };
  if (key && state.stripe.idempotent.has(key)) {
    const [status, body] = state.stripe.idempotent.get(key);
    return json(res, status, body);
  }
  if (p === "/v1/customers" && req.method === "POST") {
    const id = `cus_mock_${randomBytes(4).toString("hex")}`;
    return reply(200, { id, object: "customer", email: form.get("email") });
  }
  if (p === "/v1/checkout/sessions" && req.method === "POST") {
    return reply(200, stripeSession(createStripeSession(form)));
  }
  const paymentIntent = /^\/v1\/payment_intents\/([^/]+)$/.exec(p);
  if (paymentIntent) {
    const s = [...state.stripe.sessions.values()].find((item) => item.paymentIntent === paymentIntent[1]);
    if (!s) return json(res, 404, { error: { type: "invalid_request_error", code: "resource_missing" } });
    return reply(200, {
      id: s.paymentIntent,
      object: "payment_intent",
      amount_received: s.amountTotal,
      latest_charge: {
        id: s.chargeId,
        object: "charge",
        payment_intent: s.paymentIntent,
        payment_method_details: { card: { last4: "4242" } },
        balance_transaction: { id: `txn_${s.chargeId}`, fee: 0 },
      },
      metadata: s.paymentIntentMetadata,
    });
  }
  const one = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(p);
  if (one) {
    const s = state.stripe.sessions.get(one[1]);
    if (!s) return json(res, 404, { error: { type: "invalid_request_error", code: "resource_missing" } });
    if (one[2]) {
      if (s.status !== "open")
        return json(res, 400, { error: { type: "invalid_request_error", message: "Session is not open." } });
      s.status = "expired";
    }
    return reply(200, stripeSession(s));
  }
  if (p === "/v1/refunds" && req.method === "POST") {
    const refund = { id: `re_mock_${randomBytes(4).toString("hex")}`, object: "refund", status: "succeeded", payment_intent: form.get("payment_intent") };
    state.stripe.refunds.push(refund);
    return reply(200, refund);
  }
  return json(res, 404, { error: { type: "invalid_request_error", message: `mock: ${p}` } });
}

function haversine(aLat, aLng, bLat, bLng) {
  const r = (d) => (d * Math.PI) / 180;
  const h =
    Math.sin(r(bLat - aLat) / 2) ** 2 +
    Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

const ZIPS = {
  68132: { lat: 41.2589, lng: -95.9784 },
  68102: { lat: 41.2562, lng: -95.9327 },
  68512: { lat: 40.7729, lng: -96.6459 },
  75038: { lat: 32.8734, lng: -96.968 },
};

function searchCatalog(a, userId = null) {
  const q = (a.q ?? "").trim().toLowerCase();
  const zip = a.center_lat == null && a.zip_code ? ZIPS[a.zip_code] : null;
  if (a.center_lat == null && a.zip_code && !zip) return [];
  const center = {
    lat: a.center_lat ?? zip?.lat ?? CENTER.lat,
    lng: a.center_lng ?? zip?.lng ?? CENTER.lng,
  };
  const radiusM = Math.min(a.radius_miles ?? 25, 100) * 1609.344;
  let rows = CATALOG.filter((l) => !l.closed && !state.safety.blocks.get(userId)?.has(state.safety.listingOwners.get(l.id))).map((l) => ({
    ...l,
    dist: haversine(center.lat, center.lng, l.lat, l.lng),
  })).filter(
    (l) =>
      l.dist <= radiusM &&
      (!q || l.title.toLowerCase().includes(q)) &&
      (a.min_price_cents == null || l.rate >= a.min_price_cents) &&
      (a.max_price_cents == null || l.rate <= a.max_price_cents) &&
      (!a.category_slug || l.cat === a.category_slug) &&
      (!a.delivery_only || l.delivery) &&
      (!a.bidding_only || l.bidding) &&
      (!a.start_date ||
        !a.end_date ||
        !l.blocked ||
        !blockedOnRentalDays(l.blocked, a.start_date, a.end_date)),
  );
  const by =
    {
      price_asc: (x, y) => x.rate - y.rate,
      price_desc: (x, y) => y.rate - x.rate,
      newest: (x, y) => y.created - x.created,
      rating: (x, y) =>
        (y.ratingAvg ?? -1) - (x.ratingAvg ?? -1) || y.ratingCount - x.ratingCount,
    }[a.sort_by] ?? ((x, y) => x.dist - y.dist);
  rows.sort((x, y) => by(x, y) || x.dist - y.dist);
  const size = Math.min(a.page_size ?? PAGE_SIZE, 48);
  const page = Math.max(a.page_number ?? 1, 1);
  const total = rows.length;
  return rows.slice((page - 1) * size, page * size).map((l) => ({
    id: l.id,
    title: l.title,
    category_slug_out: l.cat,
    category_name: CATEGORIES.find((c) => c.slug === l.cat)?.name ?? null,
    daily_rate_cents: l.rate,
    approx_area: l.area,
    approx_lat: Math.round(l.lat * 100) / 100,
    approx_lng: Math.round(l.lng * 100) / 100,
    distance_meters: l.dist,
    delivery_enabled: l.delivery,
    trip_fee_cents: l.delivery ? 1500 : null,
    bidding_enabled: l.bidding,
    photo_path: null,
    rating_avg: l.ratingAvg,
    rating_count: l.ratingCount,
    available_from: l.opensOn && l.opensOn > daysFromNow(0) ? l.opensOn : null,
    total_count: total,
  }));
}

const now = () => new Date().toISOString();
const token = (n = 24) => randomBytes(n).toString("hex");
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

function jwtFor(user, aal = "aal1") {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const claims = {
    sub: user.id,
    email: user.email,
    role: "authenticated",
    aud: "authenticated",
    exp,
    aal,
    amr: [
      { method: "email", timestamp: Math.floor(Date.now() / 1000) },
      ...(aal === "aal2"
        ? [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }]
        : []),
    ],
  };
  return `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(claims)}.${token(16)}`;
}

function userJson(u) {
  return {
    id: u.id,
    aud: "authenticated",
    role: "authenticated",
    email: u.email,
    email_confirmed_at: u.email_confirmed_at,
    phone: u.phone ?? "",
    phone_confirmed_at: u.phone_confirmed_at ?? null,
    new_email: u.new_email ?? undefined,
    app_metadata: { provider: u.provider, providers: [u.provider] },
    user_metadata: u.user_metadata,
    factors: u.factors ?? [],
    identities: [],
    created_at: u.created_at,
    updated_at: u.created_at,
  };
}

function session(u, aal = "aal1") {
  const access = jwtFor(u, aal);
  const refresh = token();
  state.sessions.set(access, { id: u.id, aal });
  state.refresh.set(refresh, u.id);
  return {
    access_token: access,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: refresh,
    user: userJson(u),
  };
}

function createUser({ email, provider, name, confirmed = true }) {
  const [first, ...rest] = (name ?? "").split(" ");
  const u = {
    id: randomUUID(),
    email,
    email_confirmed_at: confirmed ? now() : null,
    provider,
    user_metadata: name ? { full_name: name } : {},
    factors: [],
    created_at: now(),
  };
  state.users.set(u.id, u);
  // Mirrors the handle_new_user() trigger.
  state.profiles.set(u.id, {
    id: u.id,
    first_name: first || null,
    last_name: rest.join(" ") || null,
    avatar_path: null,
    city: null,
    postal_code: null,
    phone: null,
    recent_places: [],
    intended_use: null,
    active_mode: "renting",
    owner_enabled_at: null,
    accepted_terms_version: null,
    terms_accepted_at: null,
    onboarding_completed_at: null,
  });
  return u;
}

const findByEmail = (email) =>
  [...state.users.values()].find((u) => u.email?.toLowerCase() === email.toLowerCase());

function sendEmail(to, type, redirectTo, userId) {
  const mail = {
    to,
    type,
    token: String(Math.floor(100000 + Math.random() * 900000)),
    token_hash: token(16),
    redirect_to: redirectTo,
    expired: false,
    used: false,
    userId,
  };
  state.emails.push(mail);
  return mail;
}

// Mirrors profiles_before_update(): server-stamped fields + onboarding completion.
const WRITABLE = [
  "first_name",
  "last_name",
  "avatar_path",
  "city",
  "postal_code",
  "intended_use",
  "active_mode",
  "accepted_terms_version",
];
function updateProfile(id, patch) {
  const old = state.profiles.get(id);
  const row = { ...old };
  for (const k of Object.keys(patch)) {
    if (!WRITABLE.includes(k))
      return {
        error: { code: "42501", message: `permission denied for column ${k}` },
        status: 401,
      };
    row[k] = patch[k];
  }
  if (row.accepted_terms_version !== old.accepted_terms_version) row.terms_accepted_at = now();
  if (!row.owner_enabled_at && row.active_mode === "owning") row.owner_enabled_at = now();
  const user = state.users.get(id);
  if (
    !old.onboarding_completed_at &&
    user?.email_confirmed_at &&
    row.first_name &&
    row.last_name &&
    row.city &&
    row.postal_code &&
    row.terms_accepted_at
  ) {
    row.onboarding_completed_at = now();
  }
  state.profiles.set(id, row);
  return { row };
}

// ---------------------------------------------------------------------------------------------
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}
function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
function bearerSession(req) {
  const auth = req.headers.authorization ?? "";
  const entry = state.sessions.get(auth.replace(/^Bearer\s+/i, ""));
  return entry ? { user: state.users.get(entry.id) ?? null, aal: entry.aal } : null;
}
function bearerUser(req) {
  return bearerSession(req)?.user ?? null;
}
function addParams(url, params) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}
function filePart(buf, contentType) {
  const m = /boundary=(.+)$/.exec(contentType ?? "");
  if (!m) return { type: contentType, bytes: buf };
  const boundary = Buffer.from(`--${m[1]}`);
  let start = 0;
  while ((start = buf.indexOf(boundary, start)) !== -1) {
    const headerEnd = buf.indexOf("\r\n\r\n", start);
    if (headerEnd === -1) break;
    const header = buf.subarray(start, headerEnd).toString();
    const next = buf.indexOf(boundary, headerEnd);
    const ct = /content-type:\s*([^\r\n]+)/i.exec(header);
    if (ct && ct[1].startsWith("image/")) {
      return { type: ct[1].trim(), bytes: buf.subarray(headerEnd + 4, next - 2) };
    }
    start = headerEnd;
  }
  return { type: "application/octet-stream", bytes: buf };
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      req.headers["access-control-request-headers"] ?? "*",
    );
    res.setHeader("access-control-expose-headers", "content-range, x-supabase-api-version");
  }
  if (req.method === "OPTIONS") return res.writeHead(204).end();

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (process.env.MOCK_LOG === "1")
    console.log(
      `[mock] ${req.method} ${url.pathname}${url.search} auth=${(req.headers.authorization ?? "").slice(0, 30)} apikey=${req.headers.apikey ?? ""}`,
    );
  const p = url.pathname;
  const raw = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBody(req);
  const body = () => (raw.length ? JSON.parse(raw.toString()) : {});

  try {
    // ---------------- control ----------------
    if (p === "/__mock/health") return json(res, 200, { ok: true });
    if (p === "/__mock/search-fail")
      return ((state.searchFailures = body().count ?? 1), json(res, 200, { ok: true }));
    if (p === "/__mock/safety") {
      if (req.method === "GET") return json(res, 200, { reports: state.safety.reports });
      for (const [listingId, ownerId] of Object.entries(body().listingOwners ?? {}))
        state.safety.listingOwners.set(listingId, ownerId);
      for (const [requestId, ownerId] of Object.entries(body().requestOwners ?? {}))
        state.safety.requestOwners.set(requestId, ownerId);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/quote-fail")
      return ((state.quoteFailures = body().count ?? 1), json(res, 200, { ok: true }));
    if (p === "/__mock/units") {
      const b = body();
      state.unitsAvailable[b.listingId] = b.unitsAvailable;
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/quote-blocked") {
      const b = body();
      state.quoteBlocked = b.startsOn ? [b.startsOn, b.endsOn] : null;
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/own") {
      state.owned.add(body().listingId);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/bookings") return json(res, 200, state.bookings);
    // ---- Auction control (Phase 5b) ----
    if (p === "/__mock/auction") {
      const b = body();
      const t = Date.now();
      const a = {
        id: randomUUID(),
        listingId: b.listingId,
        startDate: "2027-03-10",
        endDate: "2027-03-12",
        startingPriceCents: b.startingPriceCents ?? 1000,
        capCents: b.capCents ?? null,
        floorCents: b.floorCents ?? null,
        startsAt: t + (b.startsIn ?? -3600) * 1000,
        endsAt: t + (b.endsIn ?? 3600) * 1000,
        originalEndsAt: t + (b.endsIn ?? 3600) * 1000,
        status: "open",
        bids: [],
        offers: [],
      };
      state.auctions.push(a);
      return json(res, 200, { id: a.id });
    }
    if (p === "/__mock/auction/bid") {
      const b = body();
      const [status, out] = placeBid(findAuction(b.auctionId), OTHER_BIDDER, b.amountCents, {
        checkProfile: false,
      });
      return json(res, status, out);
    }
    if (p === "/__mock/auction/end") {
      const a = findAuction(body().auctionId);
      if (!a) return json(res, 404, { error: "no such auction" });
      a.endsAt = a.originalEndsAt = Date.now() - 1000;
      return json(res, 200, { ok: true });
    }
    // ---- Stripe mock control ----
    if (p.startsWith("/v1/") && !p.startsWith("/v1/places")) return handleStripe(req, res, p, raw);
    if (p === "/__mock/stripe/state") {
      return json(res, 200, {
        sessions: [...state.stripe.sessions.values()],
        refunds: state.stripe.refunds,
        deliveries: state.stripe.deliveries,
      });
    }
    if (p === "/__mock/stripe/defer") {
      state.stripe.defer = body().on !== false;
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/stripe/deliver") {
      const events = state.stripe.deferred.splice(0);
      for (const ev of events) await deliverEvent(ev);
      return json(res, 200, { delivered: events.length });
    }
    if (p === "/__mock/stripe/expire-hold") {
      const bk = state.bookings.at(-1);
      if (bk) bk.expiresAt = new Date(Date.now() - 1000).toISOString();
      return json(res, 200, { ok: Boolean(bk) });
    }
    const pay = /^\/__mock\/stripe\/pay\/([^/]+)(\/complete)?$/.exec(p);
    if (pay) {
      const s = state.stripe.sessions.get(pay[1]);
      if (!s) return json(res, 404, { error: "no such session" });
      if (!pay[2]) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(hostedCheckoutPage(s));
      }
      if (s.status === "open") {
        s.status = "complete";
        s.paymentIntent = `pi_mock_${randomBytes(4).toString("hex")}`;
        s.chargeId = `ch_mock_${randomBytes(4).toString("hex")}`;
        const ev = signedEvent("checkout.session.completed", s);
        if (state.stripe.defer) state.stripe.deferred.push(ev);
        else await deliverEvent(ev);
      }
      res.writeHead(303, { location: s.successUrl.replace("{CHECKOUT_SESSION_ID}", s.id) });
      return res.end();
    }
    if (p === "/__mock/reset") return (reset(), json(res, 200, { ok: true }));
    if (p === "/__mock/portal" && req.method === "POST") {
      const b = body();
      const portal = state.portal;
      if (b.savedReplies) portal.savedReplies = b.savedReplies;
      if (b.timeOff) portal.timeOff = b.timeOff;
      if (b.adminRequests) portal.adminRequests = b.adminRequests;
      if (b.moderation) portal.moderation = b.moderation;
      if (b.listingReviewEvents) portal.listingReviewEvents = b.listingReviewEvents;
      for (const t of b.tickets ?? []) {
        const item = {
          id: t.id ?? randomUUID(),
          publicCode: t.publicCode ?? code("SP"),
          subject: t.subject ?? "Help with a booking",
          customer: t.customer ?? "Claire B.",
          emailMasked: t.emailMasked ?? "c***@example.com",
          status: t.status ?? "open",
          priority: t.priority ?? "normal",
          tags: t.tags ?? ["Booking"],
          assignee: t.assignee ?? null,
          createdAt: t.createdAt ?? now(),
          waitingSince: t.waitingSince ?? now(),
          customerId: t.customerId ?? null,
          kind: t.kind ?? "contact",
          message: t.message ?? "",
          queue: t.queue ?? "general",
          triageReasons: t.triageReasons ?? [],
          escalationReason: t.escalationReason ?? null,
          // Staff apps: case fields (type, stage, people, booking, evidence, events) pass straight through.
          ...Object.fromEntries(["caseType", "category", "channel", "stage", "customerSide", "otherParty", "bookingCode", "booking", "evidence",
            "events", "amountCents", "caseTags", "decision", "linked", "legalHold", "waitUntil", "waitParty", "firstReplyAt", "respondBy",
            "resolveBy", "phoneMasked", "appeal", "appealUntil", "satisfaction"].filter((k) => t[k] !== undefined).map((k) => [k, t[k]])),
        };
        portal.tickets.push(item);
        portal.ticketMessages.push({
          id: randomUUID(), ticketId: item.id, at: now(), author: item.customer, authorId: item.customerId,
          channel: "email", body: t.message ?? "I need help with my booking.", from: "customer",
        });
      }
      for (const message of b.ticketMessages ?? []) {
        portal.ticketMessages.push({ id: randomUUID(), ...message });
      }
      for (const d of b.disputes ?? []) {
        const item = {
          id: d.id ?? randomUUID(),
          publicCode: d.publicCode ?? code("DP"),
          bookingId: d.bookingId ?? "70000000-0000-4000-8000-000000000001",
          bookingCode: d.bookingCode ?? code("BK"),
          listingTitle: d.listingTitle ?? "Folding tables",
          subject: d.subject ?? "Item not as described",
          stage: d.stage ?? "open",
          side: d.side ?? "renter",
          requestedCents: d.requestedCents ?? 5000,
          respondBy: d.respondBy ?? new Date(Date.now() + 48 * 3600_000).toISOString(),
          openedBy: d.openedBy ?? null,
          openedByName: d.openedByName ?? "Claire B.",
          emailMasked: d.emailMasked ?? "c***@example.com",
          assignee: null,
          decision: null,
          decisionCents: null,
          createdAt: now(),
        };
        portal.disputes.push(item);
        portal.disputeMessages.push({
          id: randomUUID(), disputeId: item.id, at: now(), author: item.openedByName,
          body: d.message ?? "I am reporting a problem with this booking.", internal: false, attachments: [],
        });
      }
      for (const r of b.rewards ?? []) {
        portal.rewards.push({
          userId: r.userId ?? randomUUID(), name: r.name ?? "Claire B.",
          emailMasked: r.emailMasked ?? "c***@example.com", points: r.points ?? 500,
          heldPoints: r.heldPoints ?? 0, lifetimePoints: r.lifetimePoints ?? r.points ?? 500,
          referrals: r.referrals ?? 0, lastActivity: now(), status: r.status ?? "active",
        });
      }
      for (const a of b.approvals ?? []) {
        const item = { id: a.id ?? randomUUID(), ...a, status: a.status ?? "pending" };
        portal.approvals.push(item);
        portal.audit.push({
          id: randomUUID(), at: item.createdAt ?? now(), staffEmail: "avery@demo.test",
          action: "approval_requested", module: "approvals", entityType: "approval",
          entityId: item.id, result: "pending", reason: item.reason ?? "",
        });
      }
      for (const [key, value] of Object.entries(b.config ?? {})) portal.config.set(key, value);
      return json(res, 200, { ok: true, tickets: portal.tickets.length, disputes: portal.disputes.length });
    }
    if (p === "/__mock/scenario")
      return ((state.scenario = { ...state.scenario, ...body() }), json(res, 200, state.scenario));
    if (p === "/__mock/seed-user") {
      const b = body();
      const u = createUser({
        email: b.email,
        provider: b.provider ?? "google",
        name: b.name ?? "Seed User",
      });
      if (b.owner) {
        Object.assign(state.profiles.get(u.id), { owner_enabled_at: now(), active_mode: "owning" });
      }
      if (b.staffRole) {
        state.staff.set(u.id, {
          role: b.staffRole,
          status: "active",
          refundLimitCents: b.refundLimitCents ?? null,
          refundDailyLimitCents: b.refundDailyLimitCents ?? null,
          lastSignInAt: null,
          team: b.team ?? (b.staffRole === "super_admin" ? "leadership" : "support"),
          switchRoles: b.switchRoles ?? [],
          title: b.title ?? "",
          managerEmail: b.managerEmail ?? null,
          queues: b.queues ?? (b.staffRole === "agent" ? ["general", "callbacks", "disputes"] : []),
          skills: b.skills ?? {},
          shift: b.shift ?? null,
          capacity: b.capacity ?? 12,
        });
      }
      if (b.onboarded) {
        Object.assign(state.profiles.get(u.id), {
          city: "Omaha",
          postal_code: "68132",
          intended_use: "renting",
          accepted_terms_version: "2026-11",
          terms_accepted_at: now(),
          onboarding_completed_at: now(),
        });
      }
      return json(res, 200, { id: u.id });
    }
    // Demo mode only (scripts/demo): a real pending_payment booking the checkout API can pay.
    if (p === "/__mock/demo/pending-booking") {
      const b = body();
      const row = {
        id: randomUUID(), status: "pending_payment", expiresAt: iso(Date.now() + 7 * 86_400_000),
        renter: b.renterId, paymentStatus: "unpaid", sessionId: null, slots: [],
        args: {
          target: b.listingId, start_date: b.startDate, end_date: b.endDate, quantity: 1,
          handoff: "pickup", protection: false,
          amounts: { rentalCents: 5000, discountCents: 0, serviceFeeCents: 500, deliveryCents: 0,
            installationCents: 0, protectionCents: 0, taxCents: 390, totalCents: 5890, holdCents: MOCK_CONFIG.holdAmountCents },
        },
      };
      state.bookings.push(row);
      return json(res, 200, { id: row.id });
    }
    if (p === "/__mock/last-email") {
      const to = url.searchParams.get("to");
      const mail = [...state.emails].reverse().find((m) => !to || m.to === to);
      return mail ? json(res, 200, mail) : json(res, 404, { error: "no email" });
    }
    if (p === "/__mock/expire-emails")
      return (state.emails.forEach((m) => (m.expired = true)), json(res, 200, { ok: true }));
    if (p === "/__mock/state") {
      return json(res, 200, {
        users: [...state.users.values()].map(userJson),
        profiles: [...state.profiles.values()],
        deleted: state.deleted,
        objects: [...state.objects.keys()],
      });
    }

    // ---------------- auth ----------------
    if (p === "/auth/v1/authorize") {
      const redirectTo = url.searchParams.get("redirect_to");
      const provider = url.searchParams.get("provider");
      const sc = state.scenario;
      if (sc.outcome === "cancel") {
        res.writeHead(302, {
          location: addParams(redirectTo, {
            error: "access_denied",
            error_code: "access_denied",
            error_description: "User cancelled login",
          }),
        });
        return res.end();
      }
      if (sc.outcome === "no_email") {
        res.writeHead(302, {
          location: addParams(redirectTo, {
            error: "server_error",
            error_description: "Error getting user email from external provider",
          }),
        });
        return res.end();
      }
      let user = findByEmail(sc.email);
      if (sc.outcome === "duplicate" || !user) {
        // "duplicate": provider returned an unverified copy of an existing email → new user.
        // "unverified": first sign-in whose provider email isn't verified (e.g. some Facebook accounts).
        const confirmed = sc.outcome !== "duplicate" && sc.outcome !== "unverified";
        user = createUser({ email: sc.email, provider, name: sc.name, confirmed });
      }
      const code = token(12);
      state.codes.set(code, user.id);
      res.writeHead(302, { location: addParams(redirectTo, { code }) });
      return res.end();
    }

    if (p === "/auth/v1/token") {
      const grant = url.searchParams.get("grant_type");
      const b = body();
      if (grant === "pkce") {
        const id = state.codes.get(b.auth_code);
        if (!id || !b.code_verifier)
          return json(res, 400, { code: "flow_state_not_found", msg: "invalid flow state" });
        state.codes.delete(b.auth_code);
        return json(res, 200, session(state.users.get(id)));
      }
      if (grant === "refresh_token") {
        const id = state.refresh.get(b.refresh_token);
        if (!id)
          return json(res, 400, { code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
        return json(res, 200, session(state.users.get(id)));
      }
      return json(res, 400, { code: "unsupported_grant_type" });
    }

    if (p === "/auth/v1/otp") {
      const b = body();
      if (b.gotrue_meta_security?.captcha_token !== "XXXX.DUMMY.TOKEN.XXXX") {
        return json(res, 400, { code: "captcha_failed", msg: "CAPTCHA verification failed" });
      }
      if (b.create_user === false && !findByEmail(b.email)) {
        return json(res, 400, { code: "user_not_found", msg: "User not found" });
      }
      const domain = domainToASCII(String(b.email).split("@").pop().toLowerCase());
      if (!findByEmail(b.email) && (disposableDomains.has(domain) ||
        wildcardDomains.some((wildcard) => domain === wildcard || domain.endsWith(`.${wildcard}`)))) {
        return json(res, 400, { code: "hook_rejected", msg: "Please use a permanent email address." });
      }
      if (String(b.email).includes("ratelimit")) {
        return json(res, 429, {
          code: "over_email_send_rate_limit",
          msg: "email rate limit exceeded",
        });
      }
      sendEmail(b.email, "email", url.searchParams.get("redirect_to"), null);
      return json(res, 200, {});
    }

    if (p === "/auth/v1/verify") {
      const b = body();
      if (b.type === "phone_change") {
        const u = [...state.users.values()].find((user) => user.phone_change === b.phone);
        if (!u || u.phone_change !== b.phone || b.token !== "654321") {
          return json(res, 403, { code: "otp_expired", msg: "SMS code is invalid or expired" });
        }
        if ([...state.users.values()].some((other) => other.id !== u.id && other.phone === b.phone && other.phone_confirmed_at)) {
          return json(res, 422, { code: "phone_exists", msg: "This number is already on another account" });
        }
        u.phone = b.phone;
        u.phone_confirmed_at = now();
        u.phone_change = null;
        state.profiles.get(u.id).phone = b.phone;
        if (u.email_confirmed_at && !state.rewardPhoneClaims.has(b.phone) && !state.signupRewards.has(u.id)) {
          state.rewardPhoneClaims.set(b.phone, u.id);
          if (state.rewardConfig.enabled) {
            state.signupRewards.set(u.id, {
              id: randomUUID(), points: state.rewardConfig.signupPoints,
              creditCents: Math.round(state.rewardConfig.signupPoints * state.rewardConfig.valueOf100PointsCents / 100),
            });
          }
        }
        return json(res, 200, session(u));
      }
      const mail = [...state.emails]
        .reverse()
        .find((m) =>
          b.token_hash ? m.token_hash === b.token_hash : m.to === b.email && m.token === b.token,
        );
      if (!mail || mail.used || mail.expired) {
        return json(res, 403, { code: "otp_expired", msg: "Email link is invalid or has expired" });
      }
      mail.used = true;
      if (mail.type === "email_change") {
        const u = state.users.get(mail.userId);
        u.email = u.new_email;
        u.new_email = null;
        u.email_confirmed_at = now();
        return json(res, 200, session(u));
      }
      let user = findByEmail(mail.to);
      if (!user) user = createUser({ email: mail.to, provider: "email", name: "" });
      user.email_confirmed_at ??= now();
      return json(res, 200, session(user));
    }

    // TOTP MFA. Code values are not checked in the mock; the real Auth server verifies them.
    if (p === "/auth/v1/factors" && req.method === "POST") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "bad_jwt", msg: "invalid JWT" });
      const b = body();
      const secret = token(10).toUpperCase();
      const factor = {
        id: randomUUID(),
        type: "totp",
        factor_type: "totp",
        status: "unverified",
        friendly_name: b.friendly_name ?? "YBuy staff",
        created_at: now(),
        updated_at: now(),
        totp: {
          secret,
          uri: `otpauth://totp/${encodeURIComponent(b.issuer ?? "YBuy")}:${encodeURIComponent(user.email)}?secret=${secret}&issuer=${encodeURIComponent(b.issuer ?? "YBuy")}`,
        },
      };
      user.factors.push(factor);
      return json(res, 200, factor);
    }

    const factorRoute = /^\/auth\/v1\/factors\/([^/]+)(?:\/(challenge|verify))?$/.exec(p);
    if (factorRoute) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "bad_jwt", msg: "invalid JWT" });
      const factor = user.factors.find((f) => f.id === factorRoute[1]);
      if (!factor) return json(res, 404, { code: "mfa_factor_not_found", msg: "Factor not found" });
      if (req.method === "DELETE") {
        user.factors = user.factors.filter((f) => f.id !== factor.id);
        return json(res, 200, { id: factor.id });
      }
      if (req.method === "POST" && factorRoute[2] === "challenge") {
        const id = token(8);
        state.challenges.set(id, { userId: user.id, factorId: factor.id });
        return json(res, 200, { id, type: "totp", expires_at: iso(Date.now() + 300_000) });
      }
      if (req.method === "POST" && factorRoute[2] === "verify") {
        const b = body();
        const challenge = state.challenges.get(b.challenge_id);
        state.challenges.delete(b.challenge_id);
        if (!challenge || challenge.userId !== user.id || challenge.factorId !== factor.id) {
          return json(res, 400, { code: "invalid_challenge_id", msg: "Invalid challenge" });
        }
        if (!/^\d{6}$/.test(String(b.code ?? ""))) {
          return json(res, 400, { code: "invalid_totp", msg: "Invalid TOTP code" });
        }
        factor.status = "verified";
        factor.updated_at = now();
        return json(res, 200, session(user, "aal2"));
      }
    }

    if (p === "/auth/v1/user") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "bad_jwt", msg: "invalid JWT" });
      if (req.method === "PUT") {
        const b = body();
        if (b.phone) {
          if ([...state.users.values()].some((other) => other.id !== user.id && other.phone === b.phone && other.phone_confirmed_at)) {
            return json(res, 422, { code: "phone_exists", msg: "This number is already on another account" });
          }
          user.phone_change = b.phone;
        }
        if (b.email) {
          const other = findByEmail(b.email);
          if (other && other.id !== user.id)
            return json(res, 422, {
              code: "email_exists",
              msg: "A user with this email address has already been registered",
            });
          user.new_email = b.email;
          sendEmail(b.email, "email_change", url.searchParams.get("redirect_to"), user.id);
        }
      }
      return json(res, 200, userJson(user));
    }

    if (p === "/auth/v1/logout") {
      const auth = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const entry = state.sessions.get(auth);
      state.sessions.delete(auth);
      if (entry) {
        for (const [access, value] of state.sessions) {
          if (value.id === entry.id) state.sessions.delete(access);
        }
      }
      return res.writeHead(204).end();
    }

    const adminUser = /^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(p);
    if (adminUser && req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
      return json(res, 401, { msg: "not admin" });
    }
    // auth-js deleteUser() first GETs the user, then DELETEs it.
    if (adminUser && req.method === "GET") {
      const u = state.users.get(adminUser[1]);
      return u ? json(res, 200, userJson(u)) : json(res, 404, { code: "user_not_found" });
    }
    const adminDelete = adminUser;
    if (adminDelete && req.method === "DELETE") {
      state.users.delete(adminDelete[1]);
      state.profiles.delete(adminDelete[1]);
      state.deleted.push(adminDelete[1]);
      return json(res, 200, {});
    }

    // ---------------- PostgREST ----------------
    if (p === "/rest/v1/rpc/staff_me") {
      const sessionInfo = bearerSession(req);
      if (!sessionInfo?.user) return json(res, 401, { code: "42501", message: "permission denied" });
      const staff = state.staff.get(sessionInfo.user.id);
      if (!staff || staff.status !== "active") return json(res, 200, { ok: false, code: "forbidden" });
      if (sessionInfo.aal !== "aal2") return json(res, 200, { ok: false, code: "mfa_required" });
      return json(res, 200, {
        userId: sessionInfo.user.id,
        role: staff.role,
        status: staff.status,
        refundLimitCents: staff.refundLimitCents,
        refundDailyLimitCents: staff.refundDailyLimitCents,
        switchRoles: staff.switchRoles ?? [],
      });
    }
    if (p === "/rest/v1/rpc/staff_record_sign_in") {
      const sessionInfo = bearerSession(req);
      const staff = sessionInfo?.user && state.staff.get(sessionInfo.user.id);
      if (!staff || sessionInfo?.aal !== "aal2") return json(res, 200, { ok: false, code: "forbidden" });
      staff.lastSignInAt = now();
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/staff_search") {
      const sessionInfo = bearerSession(req);
      const staff = sessionInfo?.user && state.staff.get(sessionInfo.user.id);
      if (!staff || staff.status !== "active") return json(res, 200, { ok: false, code: "forbidden" });
      if (sessionInfo.aal !== "aal2") return json(res, 200, { ok: false, code: "mfa_required" });
      const q = String(body().q ?? "").trim().toLowerCase();
      if (q.length < 2) return json(res, 200, { ok: true, results: [] });
      const results = [...state.users.values()]
        .filter((u) => `${u.email} ${u.user_metadata?.full_name ?? ""}`.toLowerCase().includes(q))
        .slice(0, 10)
        .map((u) => {
          const masked = u.email?.replace(/^([^@])[^@]*/, "$1***") ?? "No contact details";
          return {
            kind: "customer",
            id: u.id,
            title: u.user_metadata?.full_name || masked,
            subtitle: masked,
            emailMasked: masked,
            phoneMasked: null,
            reference: null,
            route: `/admin/customers/${u.id}`,
            masked: true,
          };
        });
      return json(res, 200, { ok: true, results });
    }
    if (p.startsWith("/rest/v1/rpc/")) {
      const portalResult = portalRpc(req, p.slice("/rest/v1/rpc/".length), body());
      if (portalResult !== null) return json(res, 200, portalResult?.__null ? null : portalResult);
    }
    if (p === "/rest/v1/rpc/account_email_conflict") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const conflict = [...state.users.values()].some(
        (u) => u.id !== user.id && u.email?.toLowerCase() === user.email?.toLowerCase(),
      );
      return json(res, 200, conflict);
    }

    if (p === "/rest/v1/rpc/account_has_related_data") {
      // The e2e accounts own nothing; the real rule is covered by the PGlite tests.
      return json(res, 200, false);
    }

    if (p === "/rest/v1/profiles") {
      const user = bearerUser(req);
      if (!user)
        return json(res, 401, { code: "42501", message: "permission denied for table profiles" });
      const idFilter = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      // RLS: own row only.
      const visible = idFilter === user.id ? [state.profiles.get(user.id)].filter(Boolean) : [];
      let rows = visible;
      if (req.method === "PATCH") {
        if (!visible.length) rows = [];
        else {
          const result = updateProfile(user.id, body());
          if (result.error) return json(res, result.status, result.error);
          rows = [result.row];
        }
      }
      if (wantsObject) {
        if (rows.length !== 1)
          return json(res, 406, {
            code: "PGRST116",
            message: "JSON object requested, multiple (or no) rows returned",
          });
        return json(res, 200, rows[0]);
      }
      return json(res, 200, rows);
    }

    if (p === "/rest/v1/rpc/list_reviews") {
      return json(res, 200, { average: null, count: 0, items: [], ownerId: state.safety.listingOwners.get(body().p_id) ?? null, owner: null });
    }
    if (p === "/rest/v1/rpc/public_profile") {
      const user = state.users.get(body().p_id);
      const profile = user && state.profiles.get(user.id);
      if (!profile?.onboarding_completed_at) return json(res, 200, null);
      const viewer = bearerUser(req);
      const hidden = state.safety.blocks.get(viewer?.id)?.has(user.id);
      return json(res, 200, {
        id: user.id, firstName: profile.first_name, lastInitial: profile.last_name?.[0] ?? null,
        avatarPath: profile.avatar_path, city: profile.city, memberSince: user.created_at,
        emailVerified: Boolean(user.email_confirmed_at), owner: null, renter: null,
        liveListings: hidden ? [] : CATALOG.filter((l) => !l.closed && state.safety.listingOwners.get(l.id) === user.id)
          .map((l) => ({ id: l.id, title: l.title, dailyRateCents: l.rate, area: l.area, photoPath: null })),
      });
    }
    const safetyRpc = /^\/rest\/v1\/rpc\/(blocked_pair_bookings|block_user|unblock_user|my_blocked_users|report_user)$/.exec(p);
    if (safetyRpc) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, pgError("unauthorized"));
      const a = body();
      const blocks = state.safety.blocks.get(user.id) ?? new Set();
      state.safety.blocks.set(user.id, blocks);
      if (safetyRpc[1] === "my_blocked_users") {
        return json(res, 200, [...blocks].map((id) => {
          const profile = state.profiles.get(id);
          return { id, firstName: profile.first_name, lastInitial: profile.last_name?.[0] ?? null, avatarPath: profile.avatar_path };
        }));
      }
      if (safetyRpc[1] === "report_user") {
        state.safety.reports.push({ target_type: a.p_target_type, target_id: a.p_target_id, reason: a.p_reason, details: a.p_details });
        return json(res, 200, { ok: true });
      }
      if (!state.profiles.has(a.p_user)) return json(res, 400, pgError("profile_not_found"));
      if (safetyRpc[1] === "block_user") blocks.add(a.p_user);
      if (safetyRpc[1] === "unblock_user") {
        blocks.delete(a.p_user);
        return json(res, 200, { ok: true });
      }
      const bookings = [...state.msg.threads.entries()].filter(([, thread]) => thread.otherUserId === a.p_user)
        .map(([id, thread]) => ({ id, listingTitle: thread.listingTitle }));
      return json(res, 200, { ok: true, blockedByViewer: blocks.has(a.p_user), bookings });
    }
    // ---------------- Public config (stand-in for get_app_config) ----------------
    if (p === "/rest/v1/rpc/get_app_config") {
      return json(res, 200, {
        environment: "development",
        auth: {
          providers: [
            { id: "google", enabled: true },
            { id: "facebook", enabled: false },
            { id: "email", enabled: true },
            { id: "apple", enabled: false },
          ],
          emailResendSeconds: 60,
        },
        legal: { termsVersion: "2026-11", termsUrl: "/legal/terms", privacyUrl: "/legal/privacy" },
        features: { bidMaxCap: false, bidStartFloor: false, aiListingDraft: false },
        featureFlags: {},
        rewards: state.rewardConfig,
        support: {
          phone: null, timezone: "America/Chicago", holidays: [], callbackEnabled: true,
          slotsPerWindow: 4, windowMinutes: 120, businessDays: 2,
          hours: Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday"].map((day) => [day, { open: "09:00", close: "17:00" }])),
        },
        avatar: { maxInputBytes: 10 * 1024 * 1024, minEdgePx: 320, outputPx: 512, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
        places: { minChars: 3, debounceMs: 250, countries: ["us"] },
        listing: {
          photos: { min: 1, max: 4, maxBytes: 3 * 1024 * 1024, minEdgePx: 320, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
          pricing: {
            maxRentalDays: 30, weeklyDiscountMinDays: 7, monthlyDiscountMinDays: 30, maxDiscountBps: 5000,
            suggestedRateBps: 400, suggestedRateMinCents: 500,
          },
          window: {
            maxAdvanceDays: 180, maxOpenDays: 30, noticeOptions: [0, 1, 2], sameDayMinLeadMinutes: 120,
            closeReminderDays: 3, maxBlockedRanges: 50,
          },
          handoff: {
            presets: PRESETS,
            pickupSlotMinutes: 60, deliverySlotMinutes: 120, defaultSlotCapacity: 1, maxSlotCapacity: 10,
            maxTurnaroundDays: 2, maxDeliveryFeeCents: 5000, defaultDeliveryRadiusMiles: 10,
            maxDeliveryRadiusMiles: 25, maxInstallationFeeCents: 10000,
          },
          bidding: {
            minStartDays: 2, floorBps: 7000, capBps: 13000, incrementCents: 100, closeBeforePickupHours: 24,
            antiSnipeWindowSeconds: 120, antiSnipeExtensionSeconds: 120, antiSnipeMaxSeconds: 600, paymentMinutes: 60,
          },
        },
      });
    }

    // ---------------- Search (stand-in for search_listings / search_filter_options) ----------------
    if (p === "/rest/v1/rpc/my_signup_reward_status") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { message: "Sign in to view signup rewards" });
      const grant = state.signupRewards.get(user.id) ?? null;
      const claimant = state.rewardPhoneClaims.get(user.phone);
      const status = !user.phone_confirmed_at ? "unverified"
        : !state.rewardConfig.enabled ? "rewards_off"
        : claimant && claimant !== user.id ? "already_claimed"
        : grant ? "granted" : "pending";
      return json(res, 200, { userId: user.id, status, grant, balancePoints: grant?.points ?? 0 });
    }
    if (p === "/rest/v1/rpc/search_filter_options") {
      return json(res, 200, {
        categories: CATEGORIES,
        defaultCenter: { lat: CENTER.lat, lng: CENTER.lng, label: "Omaha, NE" },
        defaultRadiusMiles: 25,
        maxRadiusMiles: 100,
        pageSize: PAGE_SIZE,
        maxDailyRateCents: Math.max(...CATALOG.filter((l) => !l.closed).map((l) => l.rate)),
        defaultPlace: { city: "Omaha", zip: "68102" },
        recentPlacesMax: RECENT_PLACES_MAX,
      });
    }
    if (p === "/rest/v1/rpc/search_listings") {
      if (state.searchFailures > 0) {
        state.searchFailures -= 1;
        return json(res, 500, { message: "mock: search failure" });
      }
      return json(res, 200, searchCatalog(body(), bearerUser(req)?.id));
    }

    // ---------------- Listing detail and quotes ----------------
    if (p === "/rest/v1/rpc/get_listing_detail") {
      return json(res, 200, listingDetail(body().target));
    }
    if (p === "/rest/v1/rpc/get_quote_inputs") {
      if (state.quoteFailures > 0) {
        state.quoteFailures -= 1;
        return json(res, 500, { message: "mock: quote failure" });
      }
      return json(res, 200, quoteInputs(body()));
    }
    if (p === "/rest/v1/rpc/listing_unavailable_days") {
      // Stand-in: owner-blocked days only (the DB tests cover bookings, holds and quantities).
      const { target, p_from, p_to } = body();
      const l = CATALOG.find((x) => x.id === target);
      const days = [];
      if (l?.blocked) {
        for (let d = new Date(`${l.blocked[0]}T00:00:00Z`); d <= new Date(`${l.blocked[1]}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
          const iso = d.toISOString().slice(0, 10);
          if (iso >= p_from && iso <= p_to) days.push(iso);
        }
      }
      return json(res, 200, days);
    }
    if (p === "/rest/v1/rpc/get_delivery_slots") {
      return json(res, 200, deliverySlots(body()));
    }
    if (p === "/rest/v1/rpc/viewer_owns_listing") {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, state.owned.has(body().target));
    }
    // ---------------- Renter balances (Phase 9d) ----------------
    if (p === "/__mock/balances") {
      const b = body();
      state.balances.push(...b.items.map((x) => ({ status: "open", canOffset: false, ...x, renterId: b.userId })));
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/balances/state") return json(res, 200, state.balances);
    if (p === "/rest/v1/rpc/my_balances" || p === "/rest/v1/rpc/my_unpaid_balance_cents" || p === "/rest/v1/rpc/offset_renter_balance") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const open = state.balances.filter((x) => x.renterId === user.id && x.status === "open");
      const total = open.reduce((n, x) => n + x.remainingCents, 0);
      if (p.endsWith("my_unpaid_balance_cents")) return json(res, 200, total);
      if (p.endsWith("my_balances")) {
        return json(res, 200, {
          totalCents: total,
          offsetAvailableCents: 0,
          items: open.map(({ renterId: _r, status: _s, ...x }) => x),
        });
      }
      const bal = open.find((x) => x.id === body().target);
      if (!bal) return json(res, 400, pgError("balance_not_found"));
      if (!bal.canOffset) return json(res, 400, pgError("offset_unavailable"));
      bal.status = "offset";
      return json(res, 200, { status: "offset", amountCents: bal.remainingCents });
    }
    if (p === "/rest/v1/rpc/balance_checkout_start" || p === "/rest/v1/rpc/balance_checkout_opened") {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      if (p.endsWith("opened")) return json(res, 200, null);
      const bal = state.balances.find((x) => x.id === a.p_balance && x.renterId === a.p_renter);
      if (!bal) return json(res, 400, pgError("balance_not_found"));
      if (bal.status !== "open") return json(res, 400, pgError("balance_settled"));
      bal.attempts = (bal.attempts ?? 0) + 1;
      return json(res, 200, {
        balanceId: bal.id, bookingId: bal.bookingId, kind: bal.kind, amountCents: bal.remainingCents,
        idempotencyKey: `balance:${bal.id}:${bal.attempts}`, expiresMinutes: 60, listingTitle: bal.listingTitle, customerId: null,
      });
    }
    if (p === "/rest/v1/rpc/apply_stripe_money_event") {
      // Stand-in for the balance branch only; the real rules are in supabase/tests/renter-balances.
      const a = body();
      if (state.stripe.applied.has(a.p_event_id)) return json(res, 200, { outcome: "duplicate" });
      state.stripe.applied.add(a.p_event_id);
      const bal = state.balances.find((x) => x.id === a.p_object?.metadata?.balance_id);
      if (a.p_type === "checkout.session.completed" && bal && a.p_object.payment_status === "paid") {
        if (bal.status !== "open") return json(res, 200, { outcome: "already_applied", bookingId: bal.bookingId });
        bal.status = "paid";
        return json(res, 200, { outcome: "balance_paid", bookingId: bal.bookingId });
      }
      return json(res, 200, { outcome: "ignored" });
    }
    if (p === "/rest/v1/rpc/create_booking") {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(res, 401, {
          code: "42501",
          message: "permission denied for function create_booking",
        });
      }
      const [status, out] = createBooking(body());
      return json(res, status, out);
    }
    if (p === "/rest/v1/rpc/reply_to_item_request") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const owner = state.safety.requestOwners.get(a.p_request);
      if (!owner) return json(res, 400, pgError("request_not_found"));
      if (state.safety.listingOwners.get(a.p_listing) !== user.id) return json(res, 400, pgError("not_allowed"));
      if (state.safety.blocks.get(user.id)?.has(owner) || state.safety.blocks.get(owner)?.has(user.id)) {
        return json(res, 400, pgError("blocked_pair"));
      }
      return json(res, 200, { ok: true });
    }

    // ---------------- Auctions (Phase 5b) ----------------
    if (p === "/rest/v1/rpc/listing_auctions") {
      return json(res, 200, listingAuctions(body().p_listings));
    }
    if (p === "/rest/v1/rpc/get_auction_state") {
      const a = findAuction(body().target);
      return json(res, 200, a ? auctionStateJson(a, bearerUser(req)) : null);
    }
    if (p === "/rest/v1/rpc/place_bid") {
      const user = bearerUser(req);
      if (!user) return json(res, 400, pgError("not_eligible"));
      const a = findAuction(body().target);
      const [status, out] = placeBid(a, user.id, body().p_amount_cents);
      if (status !== 200) return json(res, status, out);
      return json(res, 200, {
        ...auctionStateJson(a, user),
        bid: { id: out.id, amountCents: out.amount, placedAt: iso(out.placedAt) },
      });
    }

    // ---------------- Payments (Phase 4b) ----------------
    const serviceOnly = [
      "auction_offer_context",
      "auction_rebook",
      "auction_start_payment",
      "checkout_context",
      "save_payment_customer",
      "record_checkout_session",
      "apply_stripe_event",
      "payment_session_completed",
      "payment_session_closed",
      "record_refund_result",
      "record_refund_result_by_id",
      "claim_notification_emails",
      "mark_notification_email",
      "payment_reconcile_candidates",
    ];
    const rpcName = p.startsWith("/rest/v1/rpc/") ? p.slice("/rest/v1/rpc/".length) : null;
    if (rpcName && serviceOnly.includes(rpcName)) {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(res, 401, { code: "42501", message: `permission denied for function ${rpcName}` });
      }
      const a = body();
      if (rpcName === "auction_offer_context") {
        const auction = findAuction(a.target);
        if (!auction) return json(res, 400, pgError("auction_not_found"));
        advanceAuction(auction);
        const o = [...auction.offers].reverse().find((x) => x.bidder === a.renter);
        if (!o) return json(res, 400, pgError("no_offer"));
        const bk = findBooking(o.bookingId);
        if (bk && o.status === "pending" && !isHoldActive(bk)) {
          bk.status = "expired";
          o.status = "lapsed";
        }
        const session = bk?.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
        return json(res, 200, {
          auctionId: auction.id,
          listingId: auction.listingId,
          startDate: auction.startDate,
          endDate: auction.endDate,
          quantity: 1,
          offer: {
            status: o.status,
            expiresAt: o.expiresAt,
            dailyRateCents: o.dailyRateCents,
            bookingId: o.bookingId,
          },
          bookingStatus: bk?.status ?? null,
          sessionStarted: session?.status === "open",
        });
      }
      if (rpcName === "auction_rebook") {
        const auction = findAuction(a.target);
        const o = auction?.offers.find((x) => x.bidder === a.renter && x.status === "pending");
        const bk = o ? findBooking(o.bookingId) : null;
        if (!bk) return json(res, 400, pgError("no_offer"));
        bk.args = { ...bk.args, amounts: a.amounts, protection: a.protection, installation: a.installation };
        return json(res, 200, { id: bk.id });
      }
      if (rpcName === "auction_start_payment") {
        const bk = findBooking(a.target);
        const found = offerFor(a.target);
        if (!bk || !found || bk.renter !== a.renter) return json(res, 400, pgError("no_offer"));
        if (found.o.status !== "pending" || !isHoldActive(bk)) return json(res, 400, pgError("offer_expired"));
        const session = Date.parse(a.p_session_expires_at);
        if (found.o.paymentStartedAt) {
          if (session > Date.parse(bk.expiresAt)) return json(res, 400, pgError("hold_ending"));
        } else {
          found.o.paymentStartedAt = iso(Date.now());
          bk.expiresAt = found.o.expiresAt = iso(Math.max(session + 120_000, Date.parse(bk.expiresAt)));
        }
        return json(res, 200, { expiresAt: bk.expiresAt, paymentStartedAt: found.o.paymentStartedAt });
      }
      if (rpcName === "checkout_context") {
        const [status, out] = checkoutContext(a);
        return json(res, status, out);
      }
      if (rpcName === "save_payment_customer") {
        if (!state.stripe.customers.has(a.renter)) state.stripe.customers.set(a.renter, a.customer_id);
        return json(res, 200, null);
      }
      if (rpcName === "record_checkout_session") {
        const bk = findBooking(a.target);
        const s = state.stripe.sessions.get(a.p_session_id);
        if (!bk || !s) return json(res, 400, pgError("booking_not_found"));
        if (a.p_amount_cents !== bk.args.amounts.totalCents) return json(res, 400, pgError("amount_mismatch"));
        s.recorded = true;
        bk.sessionId = s.id;
        return json(res, 200, { id: s.id, url: stripeSession(s).url, expiresAt: a.p_expires_at });
      }
      if (rpcName === "apply_stripe_event") return json(res, 200, applyStripeEvent(a));
      if (rpcName === "payment_session_closed") {
        const bk = findBooking(a.p_booking);
        if (bk && bk.status === "pending_payment") {
          bk.status = "expired";
          return json(res, 200, { outcome: "released", bookingId: bk.id });
        }
        return json(res, 200, { outcome: "ignored" });
      }
      if (rpcName === "record_refund_result" || rpcName === "record_refund_result_by_id") {
        const bk = state.bookings.find((x) => x.paymentStatus === "refund_pending");
        if (bk && a.p_ok) bk.paymentStatus = "refunded";
        return json(res, 200, null);
      }
      if (rpcName === "claim_notification_emails") return json(res, 200, []);
      if (rpcName === "payment_reconcile_candidates")
        return json(res, 200, { pending: [], stale: [], refunds: [] });
      return json(res, 200, { outcome: "ignored" });
    }
    if (p === "/rest/v1/rpc/get_booking_payment_status") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, bookingStatus(user, body().target));
    }
    if (p === "/rest/v1/rpc/cancel_booking") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const bk = findBooking(body().target);
      if (!bk || bk.renter !== user.id || !isHoldActive(bk)) return json(res, 200, false);
      bk.status = "cancelled";
      return json(res, 200, true);
    }

    // ---------------- Pickup windows and handoff (Phase 8a). Stand-ins for the SECURITY DEFINER functions;
    // the real rules (roles, windows, PINs, holds) are covered by supabase/tests/handoff.test.ts. ----
    if (p === "/__mock/pickup-slots") {
      const b = body();
      state.pickup.set(b.listingId, b.slots);
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/pickup_slots") return json(res, 200, state.pickup.get(body().target) ?? []);
    if (p === "/rest/v1/listing_pickup_hours") {
      const n = state.pickup.has((url.searchParams.get("listing_id") ?? "").replace(/^eq\./, "")) ? 1 : 0;
      res.setHeader("content-range", n ? "0-0/1" : "*/0");
      return json(res, 200, n ? [{ id: "hours" }] : []);
    }
    if (p === "/__mock/handoff") {
      const b = body();
      state.handoff.set(b.bookingId, b.state);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/handoff/patch") {
      const b = body();
      const cur = state.handoff.get(b.bookingId);
      if (!cur) return json(res, 404, { error: "no_handoff" });
      Object.assign(cur, b.patch ?? {});
      if (b.leg) Object.assign(cur.legs.find((l) => l.leg === b.leg.leg) ?? {}, b.leg.patch);
      return json(res, 200, cur);
    }
    // Phase 9c damage claims: stand-ins (caps, windows, split and settlement are covered by
    // supabase/tests/damage-claims.test.ts and damage-waiver.test.ts).
    const claimRpc = /^\/rest\/v1\/rpc\/(file_damage_claim|respond_damage_claim|withdraw_damage_claim)$/.exec(p);
    if (claimRpc) {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const st = state.handoff.get(a.target);
      if (!st) return json(res, 400, pgError("booking_not_found"));
      const now = new Date().toISOString();
      if (claimRpc[1] === "file_damage_claim") {
        const lim = st.claimLimits;
        if (!lim) return json(res, 400, pgError("not_allowed"));
        if (a.p_amount > lim.maxCents) return json(res, 400, pgError("claim_above_max"));
        const renterCents = lim.protected ? Math.min(a.p_amount, lim.deductibleCents) : a.p_amount;
        st.damageReportedAt = now;
        st.actions = st.actions.filter((x) => !["complete_review", "report_damage", "return_review"].includes(x));
        st.claimLimits = null;
        st.damageClaim = {
          id: randomUUID(), status: "open", amountCents: a.p_amount, maxCents: lim.maxCents, itemValueCents: lim.itemValueCents,
          protected: lim.protected, deductibleCents: lim.deductibleCents, renterCents, waiverCents: a.p_amount - renterCents,
          payableCents: null, needsEvidence: a.p_amount > lim.autoMaxCents, lossKind: a.p_loss_kind, description: a.p_description,
          respondBy: new Date(Date.now() + 48 * 3600_000).toISOString(), respondedAt: null, renterResponse: null, renterNote: null,
          settledAt: null, photos: a.p_photos, evidence: [], actions: ["withdraw", "add_evidence"],
        };
      } else if (claimRpc[1] === "respond_damage_claim") {
        const c = st.damageClaim;
        if (!c || !c.actions.includes("respond")) return json(res, 400, pgError("not_allowed"));
        Object.assign(c, {
          status: a.p_response === "accept" ? "accepted" : "manual_review", renterResponse: a.p_response, respondedAt: now,
          payableCents: a.p_response === "accept" ? c.amountCents : null, actions: a.p_response === "accept" ? [] : ["add_note"],
        });
        if (a.p_response === "accept") st.status = "completed";
      } else {
        if (!st.damageClaim) return json(res, 400, pgError("claim_not_found"));
        Object.assign(st.damageClaim, { status: "withdrawn", actions: [] });
        st.status = "completed";
      }
      return json(res, 200, st);
    }
    if (p === "/__mock/extension") {
      const fixture = body();
      state.extensions.set(fixture.bookingId, { ...fixture, pending: null });
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/begin_extension_checkout") {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const extension = [...state.extensions.values()].find((x) => x.pending?.id === a.p_extension);
      if (!extension?.pending || extension.pending.chargeClass !== "charge") return json(res, 400, pgError("extension_closed"));
      if (extension.pending.approvalRequired && !extension.pending.approved) {
        return json(res, 400, pgError("extension_approval_required"));
      }
      if (extension.pending.checkoutSessionId && Date.parse(extension.pending.checkoutExpiresAt) > Date.now()) {
        return json(res, 400, pgError("extension_payment_in_progress"));
      }
      extension.pending.checkoutSessionId = a.p_session_id;
      extension.pending.checkoutExpiresAt = a.p_session_expires_at;
      return json(res, 200, { id: a.p_extension, expiresAt: a.p_session_expires_at });
    }
    if (p === "/rest/v1/rpc/apply_extension_payment") {
      const { o } = body();
      const extensionId = o?.metadata?.extension_id;
      const extension = [...state.extensions.values()].find((x) => x.paidExtensionIds?.has(extensionId) || x.pending?.id === extensionId);
      if (!extension) return json(res, 200, { outcome: "ignored" });
      extension.paidExtensionIds ??= new Set();
      if (extension.paidExtensionIds.has(extensionId)) {
        return json(res, 200, { outcome: "already_applied", bookingId: extension.bookingId });
      }
      const pending = extension.pending;
      if (!pending || o.payment_status !== "paid") return json(res, 200, { outcome: "ignored" });
      if (o.amount_total !== pending.totalCents || Date.parse(pending.expiresAt) <= Date.now()) {
        const refundId = (pending.refundId ??= randomUUID());
        return json(res, 200, {
          outcome: "refund_required",
          bookingId: extension.bookingId,
          paymentIntentId: o.payment_intent,
          amountCents: o.amount_total,
          refundId,
          refundStripeKey: `extension_refund:${extensionId}`,
        });
      }
      extension.paidExtensionIds.add(extensionId);
      for (const d of state.dash.values()) {
        if (d.details?.[extension.bookingId]) d.details[extension.bookingId].endDate = pending.newEndDate;
      }
      extension.pending = null;
      return json(res, 200, { outcome: "confirmed", bookingId: extension.bookingId });
    }
    if ([
      "/rest/v1/rpc/claim_notification_emails",
      "/rest/v1/rpc/claim_ops_alert_emails",
      "/rest/v1/rpc/claim_support_emails",
    ].includes(p)) {
      return json(res, 200, []);
    }
    const extensionRpc = /^\/rest\/v1\/rpc\/(pending_booking_extension|quote_booking_extension|submit_booking_extension|respond_booking_extension)$/.exec(p);
    if (extensionRpc) {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const extension = state.extensions.get(a.p_booking);
      if (extensionRpc[1] === "pending_booking_extension") {
        if (!extension?.pending) return json(res, 200, null);
        const { approved = false, checkoutSessionId = null, checkoutExpiresAt = null, ...pending } = extension.pending;
        return json(res, 200, { ...pending, approved, checkoutSessionId, checkoutExpiresAt });
      }
      if (!extension) return json(res, 400, pgError("booking_not_found"));
      if (extensionRpc[1] === "quote_booking_extension") {
        return json(res, 200, { ...extension.quote, newEndDate: a.p_new_end });
      }
      if (extensionRpc[1] === "submit_booking_extension") {
        if (a.p_expected_total !== extension.quote.totalCents) return json(res, 400, pgError("price_changed"));
        const id = randomUUID();
        if (extension.quote.approvalRequired || extension.quote.chargeClass === "charge") {
          extension.pending = { id, newEndDate: a.p_new_end, totalCents: extension.quote.totalCents,
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            chargeClass: extension.quote.chargeClass, approvalRequired: extension.quote.approvalRequired,
            approved: !extension.quote.approvalRequired };
          return json(res, 200, { id, status: "pending" });
        }
        for (const d of state.dash.values()) {
          if (d.details?.[a.p_booking]) d.details[a.p_booking].endDate = a.p_new_end;
        }
        return json(res, 200, { id, status: "confirmed" });
      }
      if (!extension.pending || extension.pending.id !== a.p_extension) return json(res, 400, pgError("extension_closed"));
      if (!a.p_approve) {
        extension.pending = null;
        return json(res, 200, { status: "released" });
      }
      if (extension.pending.chargeClass === "charge") {
        extension.pending.approved = true;
        return json(res, 200, { id: extension.pending.id, status: "pending", expiresAt: extension.pending.expiresAt });
      }
      const endDate = extension.pending.newEndDate;
      extension.pending = null;
      for (const d of state.dash.values()) {
        if (d.details?.[a.p_booking]) d.details[a.p_booking].endDate = endDate;
      }
      return json(res, 200, { status: "confirmed" });
    }
    const handoffRpc = /^\/rest\/v1\/rpc\/(get_handoff_state|mark_arrived|mark_on_my_way|issue_handoff_pin|respond_condition|confirm_installation|running_late_options|send_running_late)$/.exec(p);
    if (handoffRpc) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const bookingId = a.target ?? [...state.handoff.keys()].find((k) => state.handoff.get(k).legs.some((l) => l.id === a.p_leg));
      const st = state.handoff.get(bookingId);
      if (!st) return json(res, 400, pgError("booking_not_found"));
      const leg = st.legs.find((l) => l.id === a.p_leg);
      const now = new Date().toISOString();
      const fn = handoffRpc[1];
      if (fn === "running_late_options") return json(res, 200, {
        available: true, options: [15, 30, 60, -1], graceMinutes: 60, dailyRateBps: 10000, maxDays: 30,
      });
      if (fn === "send_running_late") {
        const label = a.p_minutes === -1 ? "60+" : String(a.p_minutes);
        const message = { id: 1, body: `Running ${label} minutes late.${a.p_note ? ` ${a.p_note}` : ""}`,
          redacted: false, createdAt: now, readAt: null, photoPath: null, mine: true, role: "renter", senderName: "You" };
        const thread = state.msg.threads.get(bookingId);
        if (thread) thread.messages = [...(thread.messages ?? []), message];
        state.msg.notes.push({ type: "booking_update", bookingId, payload: { event: "running_late" }, readAt: null });
        return json(res, 200, message);
      }
      if (fn === "mark_arrived" && leg) {
        leg.youArrivedAt = now;
        leg.actions = leg.actions.filter((x) => x !== "arrived" && x !== "on_my_way").concat(["issue_pin", "fallback"]);
      }
      if (fn === "mark_on_my_way" && leg) {
        leg.status = "en_route";
        leg.onMyWayAt = now;
        leg.actions = leg.actions.filter((x) => x !== "on_my_way");
      }
      if (fn === "issue_handoff_pin" && leg) {
        const expiresAt = new Date(Date.now() + 3600_000).toISOString();
        leg.pin = { expiresAt, attemptsLeft: 5 };
        return json(res, 200, { pin: "123456", expiresAt, attemptsLeft: 5 });
      }
      if (fn === "respond_condition") st.actions = st.actions.filter((x) => x !== "respond_condition");
      if (fn === "confirm_installation") st.actions = st.actions.filter((x) => x !== "confirm_installation");
      return json(res, 200, st);
    }

    // ---------------- Messaging and notifications (Phase 8b). Stand-ins for the SECURITY DEFINER functions;
    // the real rules (parties, redaction, rate limit, mapping, priority) are covered by
    // supabase/tests/messaging.test.ts and notifications.test.ts. ----
    if (p === "/__mock/messaging") {
      const b = body();
      state.msg.threads.set(b.bookingId, { threadId: "90000000-0000-4000-8000-000000000001", viewerRole: "renter", otherName: "Olivia", otherUserId: "00000000-0000-4000-8000-000000000001", listingTitle: "Folding tables", unread: 0, ...b.thread });
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/messaging/seen") {
      const th = state.msg.threads.get(body().bookingId);
      if (!th) return json(res, 404, { error: "thread not found" });
      for (const message of th.messages ?? []) if (message.mine) message.readAt = new Date().toISOString();
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/notifications") {
      const b = body();
      state.msg.notes = b.items ?? [];
      state.msg.prefs = b.prefs ?? [];
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/messaging/reports") return json(res, 200, state.msg.reports);
    const msgRpc = /^\/rest\/v1\/rpc\/(get_viewer_unread|list_messages|mark_thread_read|mark_message_thread_read|send_message|send_message_photo|report_message|list_threads|list_notifications|mark_notifications_read|get_notification_preferences|set_notification_preference)$/.exec(p);
    if (msgRpc) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const th = state.msg.threads.get(a.target);
      const blockedByViewer = th ? Boolean(state.safety.blocks.get(user.id)?.has(th.otherUserId)) : false;
      const blocked = blockedByViewer || (th ? Boolean(state.safety.blocks.get(th.otherUserId)?.has(user.id)) : false);
      switch (msgRpc[1]) {
        case "get_viewer_unread":
          return json(res, 200, {
            messages: [...state.msg.threads.values()].reduce((n, t) => n + t.unread, 0),
            notifications: state.msg.notes.filter((n) => !n.readAt).length,
          });
        case "list_messages":
          if (!th) return json(res, 400, pgError("thread_closed"));
          return json(res, 200, {
            threadId: th.threadId,
            viewerRole: th.viewerRole,
            otherRole: th.viewerRole === "renter" ? "owner" : "renter",
            otherName: th.otherName,
            otherAvatarPath: null,
            otherUserId: th.otherUserId,
            blocked,
            blockedByViewer,
            listingTitle: th.listingTitle,
            listingPhotoPath: null,
            bookingStatus: "confirmed",
            startDate: "2099-01-01",
            endDate: "2099-01-03",
            photoMaxBytes: 3000000,
            messageMaxChars: 2000,
            messages: (th.messages ?? []).map((message) => ({ readAt: null, photoPath: null, ...message })),
            hasMore: false,
          });
        case "mark_thread_read":
          if (th) th.unread = 0;
          return json(res, 200, null);
        case "mark_message_thread_read": {
          const target = [...state.msg.threads.values()].find((thread) => thread.threadId === a.p_thread);
          if (!target) return json(res, 400, pgError("booking_not_found"));
          target.unread = 0;
          for (const message of target.messages ?? []) if (!message.mine) message.readAt ??= new Date().toISOString();
          return json(res, 200, null);
        }
        case "send_message": {
          if (!th) return json(res, 400, pgError("thread_closed"));
          if (blocked) return json(res, 400, pgError("blocked_pair"));
          const text = String(a.p_body ?? "").trim();
          if (!text) return json(res, 400, pgError("invalid_message"));
          const hidden = text.replace(/(?<!\d)(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g, "[phone hidden]");
          const m = { id: (th.messages ?? []).length + 1, body: hidden, redacted: hidden !== text, createdAt: new Date().toISOString(), readAt: null, photoPath: null, mine: true, role: th.viewerRole, senderName: "You" };
          th.messages = [...(th.messages ?? []), m];
          return json(res, 200, m);
        }
        case "send_message_photo": {
          if (!th) return json(res, 400, pgError("thread_closed"));
          if (blocked) return json(res, 400, pgError("blocked_pair"));
          if (!state.objects.has(`message-photos/${a.p_path}`)) return json(res, 400, pgError("invalid_request"));
          const m = { id: (th.messages ?? []).length + 1, body: "Photo", redacted: false,
            createdAt: new Date().toISOString(), readAt: null, photoPath: a.p_path,
            mine: true, role: th.viewerRole, senderName: "You" };
          th.messages = [...(th.messages ?? []), m];
          return json(res, 200, m);
        }
        case "report_message":
          state.msg.reports.push({ messageId: a.p_message, reason: a.p_reason });
          return json(res, 200, null);
        case "list_threads":
          return json(res, 200, [...state.msg.threads.entries()].filter(([, thread]) => thread.messages?.length).map(([bookingId, thread]) => {
            const last = thread.messages.at(-1);
            return { bookingId, threadId: thread.threadId, listingTitle: thread.listingTitle,
              otherRole: thread.viewerRole === "renter" ? "owner" : "renter", otherUserId: thread.otherUserId,
              otherName: thread.otherName, otherAvatarPath: null, listingPhotoPath: null,
              blocked: Boolean(state.safety.blocks.get(user.id)?.has(thread.otherUserId) || state.safety.blocks.get(thread.otherUserId)?.has(user.id)),
              lastAt: last.createdAt, lastBody: last.body, lastMine: last.mine, unread: thread.unread };
          }));
        case "list_notifications":
          return json(res, 200, { items: state.msg.notes });
        case "mark_notifications_read": {
          const now = new Date().toISOString();
          let n = 0;
          for (const it of state.msg.notes) if (!it.readAt && (!a.p_ids || a.p_ids.includes(it.id))) { it.readAt = now; n += 1; }
          return json(res, 200, n);
        }
        case "get_notification_preferences":
          return json(res, 200, state.msg.prefs);
        case "set_notification_preference": {
          const pref = state.msg.prefs.find((x) => x.type === a.p_type);
          if (!pref) return json(res, 400, pgError("invalid_request"));
          if (pref.critical) return json(res, 400, pgError("critical_locked"));
          pref.inApp = a.p_in_app;
          return json(res, 200, null);
        }
      }
    }

    // ---------------- Dashboards (Phase 7). Stand-ins for the dashboard_* RPCs: they serve what a
    // test seeded for the signed-in user and nothing else, so a second user sees empty lists. The real
    // scoping rules (RLS, address hiding) are covered by supabase/tests/dashboards.test.ts. ----
    if (p === "/__mock/dashboard") {
      const b = body();
      state.dash.set(b.userId, b);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/receipt") {
      const b = body();
      state.receipts.set(b.userId, b.receipts);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/account") {
      const b = body();
      state.paidReceiptLists.set(b.userId, b.paidReceipts ?? []);
      if (b.payoutAccount) state.payoutAccounts.set(b.userId, b.payoutAccount);
      else state.payoutAccounts.delete(b.userId);
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/booking_receipt") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, state.receipts.get(user.id)?.[body().p_booking] ?? null);
    }
    if (p === "/rest/v1/rpc/my_paid_booking_receipts") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const rows = state.paidReceiptLists.get(user.id) ?? [];
      const pageSize = 20;
      const page = Math.min(Number(body().p_page) || 1, Math.max(1, Math.ceil(rows.length / pageSize)));
      const start = (page - 1) * pageSize;
      return json(res, 200, { items: rows.slice(start, start + pageSize), page, pageSize, total: rows.length });
    }
    if (p === "/rest/v1/rpc/payout_account_for") {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(res, 401, { code: "42501", message: "permission denied" });
      }
      return json(res, 200, state.payoutAccounts.get(body().p_owner) ?? null);
    }
    // ---------------- Paid cancellations and owner earnings (Phase 9b). Stand-ins; the real tiers, fees
    // and buckets are covered by supabase/tests/cancellation, owner-cancel and earnings. ----
    if (p === "/__mock/cancel") {
      const b = body();
      state.cancel.set(b.bookingId, { quote: b.quote, ownerRow: b.ownerRow ?? null, nextTier: b.nextTier ?? null });
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/cancel/advance") {
      // The policy moves on (e.g. the clock passed a tier boundary) before the user confirms.
      const c = state.cancel.get(body().bookingId);
      if (c?.nextTier) c.quote = { ...c.quote, ...c.nextTier };
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/owner-data") {
      const b = body();
      state.ownerData.set(b.userId, b);
      return json(res, 200, { ok: true });
    }
    if (
      p === "/rest/v1/rpc/owner_booking_earnings" || p === "/rest/v1/rpc/owner_listing_metrics" ||
      p === "/rest/v1/rpc/owner_listing_calendar" || p === "/rest/v1/rpc/owner_earnings_history"
    ) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const d = state.ownerData.get(user.id) ?? {};
      const a = body();
      if (p.endsWith("owner_booking_earnings")) return json(res, 200, d.bookingEarnings?.[a.p_booking] ?? null);
      if (p.endsWith("owner_listing_metrics")) return json(res, 200, d.metrics ?? []);
      if (p.endsWith("owner_listing_calendar")) {
        const cal = d.calendars?.[a.p_listing] ?? { bookings: [], requests: [], blocked: [] };
        const inRange = (s, e) => s <= a.p_to && e >= a.p_from;
        return json(res, 200, {
          bookings: cal.bookings.filter((x) => inRange(x.startDate, x.endDate)),
          requests: cal.requests.filter((x) => inRange(x.startDate, x.endDate)),
          blocked: cal.blocked.filter((x) => inRange(x.startsOn, x.endsOn)),
        });
      }
      const months = Array.from({ length: a.p_months ?? 6 }, (_, i) => {
        const dt = new Date();
        dt.setUTCDate(1);
        dt.setUTCMonth(dt.getUTCMonth() - ((a.p_months ?? 6) - 1 - i));
        return { month: dt.toISOString().slice(0, 7), paidOutCents: 0 };
      });
      return json(res, 200, d.history ?? { timeZone: "UTC", months, items: [] });
    }
    if (p === "/rest/v1/damage_claims" && req.method === "GET") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, state.ownerData.get(user.id)?.claims ?? []);
    }
    if (p === "/__mock/earnings") {
      const b = body();
      state.earnings.set(b.userId, { summary: b.summary, pages: b.pages ?? {}, deductions: b.deductions ?? [] });
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/booking_cancel_quote" || p === "/rest/v1/rpc/booking_cancel_paid") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const c = state.cancel.get(a.target);
      if (!c) return json(res, 400, { code: "P0001", message: "booking_not_found" });
      if (c.cancelled) return json(res, 400, { code: "P0001", message: "already_cancelled" });
      if (p.endsWith("booking_cancel_quote")) return json(res, 200, c.quote);
      if (a.p_expected_tier !== c.quote.tier) {
        return json(res, 400, { code: "P0001", message: "tier_changed", details: JSON.stringify({ tier: c.quote.tier }) });
      }
      c.cancelled = true;
      for (const d of state.dash.values()) {
        if (d.details?.[a.target]) d.details[a.target] = { ...d.details[a.target], status: "cancelled", nextAction: "none" };
      }
      if (c.ownerRow) c.ownerRow = { ...c.ownerRow, status: "cancelled" };
      return json(res, 200, {
        status: "cancelled", tier: c.quote.tier, refundCents: c.quote.refundCents,
        ownerFeeCents: c.quote.role === "owner" ? (c.quote.ownerFeeCents ?? 0) : null,
        listingsPaused: false, refund: null,
      });
    }
    if (p === "/rest/v1/bookings" && req.method === "GET") {
      // Owner side of /bookings/[id] (owner-view.tsx): ?id=eq.<uuid>, maybeSingle.
      const id = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      const row = state.cancel.get(id)?.ownerRow ?? null;
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      if (wantsObject) return row ? json(res, 200, row) : json(res, 406, { code: "PGRST116", message: "no rows" });
      return json(res, 200, row ? [row] : []);
    }
    if (p === "/rest/v1/rpc/owner_earnings_summary" || p === "/rest/v1/rpc/owner_earnings_bookings") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const e = state.earnings.get(user.id);
      if (!e) return json(res, 400, { code: "P0001", message: "no earnings fixture" });
      if (p.endsWith("summary")) return json(res, 200, e.summary);
      const a = body();
      const pg = e.pages[a.p_tab] ?? { total: 0, rows: [] };
      const per = 10;
      const page = a.p_page ?? 1;
      return json(res, 200, {
        tab: a.p_tab, page, pageSize: per, total: pg.rows.length,
        rows: pg.rows.slice((page - 1) * per, page * per), deductions: e.deductions ?? pg.deductions ?? [],
      });
    }
    if (p === "/rest/v1/rpc/activity_overview") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const overview = state.dash.get(user.id)?.overview;
      if (overview?.error) return json(res, 500, { code: "P0001", message: "activity failed" });
      return json(res, 200, overview ?? {
        rentingNow: 0, lendingNow: 0, paidOutThisMonthCents: 0,
        monthStart: `${new Date().toISOString().slice(0, 7)}-01`, timeZone: "UTC", actions: [], comingUp: [],
      });
    }
    if (p.startsWith("/rest/v1/rpc/dashboard_") || p === "/rest/v1/rpc/get_renter_booking_detail") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const d = state.dash.get(user.id) ?? {};
      const page = (rows) => {
        const off = a.p_offset ?? 0;
        return { total: rows.length, items: rows.slice(off, off + (a.p_limit ?? 10)) };
      };
      const name = p.split("/").pop();
      const bookings = d.bookings ?? [];
      if (name === "dashboard_renter_bookings") return json(res, 200, page(bookings.filter((x) => x.tab === a.p_tab)));
      if (name === "dashboard_renter_bids") return json(res, 200, page(d.bids ?? []));
      if (name === "dashboard_renter_saved") return json(res, 200, page(d.saved ?? []));
      if (name === "dashboard_renter_counts") {
        const n = (t) => bookings.filter((x) => x.tab === t).length;
        return json(res, 200, {
          upcoming: n("upcoming"), active: n("active"), past: n("past"),
          saved: (d.saved ?? []).length, bids: (d.bids ?? []).length,
        });
      }
      if (name === "get_renter_booking_detail") return json(res, 200, (d.details ?? {})[a.target] ?? null);
      if (name === "dashboard_owner_listings") {
        const rows = [...state.owner.listings.values()]
          .filter((l) => l.owner_id === user.id)
          .map((l) => ({
            id: l.id, title: l.title, status: l.status, photoPath: null, pausedReason: l.paused_reason ?? null,
            reviewNote: null, biddingEnabled: Boolean(l.bidding_enabled), updatedAt: l.updated_at,
          }));
        return json(res, 200, page(rows));
      }
      if (name === "dashboard_owner_bookings") return json(res, 200, page(d.ownerBookings ?? []));
      if (name === "dashboard_owner_auctions") return json(res, 200, page(d.ownerAuctions ?? []));
      if (name === "dashboard_owner_summary") {
        const by = { draft: 0, pending_review: 0, published: 0, paused: 0, closed: 0, archived: 0 };
        for (const l of state.owner.listings.values()) if (l.owner_id === user.id) by[l.status] += 1;
        return json(res, 200, {
          upcomingBookings: (d.ownerBookings ?? []).filter((x) => x.status === "confirmed").length,
          listingsByStatus: by,
          auctionsRunning: (d.ownerAuctions ?? []).filter((x) => x.phase === "live").length,
          pendingEarningsCents: d.pendingEarningsCents ?? 0,
          earningsNote: d.earningsNote ?? "Payouts start once enabled",
        });
      }
      if (name === "dashboard_badges") return json(res, 200, d.badges ?? { renting: 0, owning: 0 });
      return json(res, 404, { code: "PGRST202", message: "no such function" });
    }

    // ---------------- Owner listing wizard (Phase 6). Stand-ins for the 6a RPCs and tables; the real
    // rules are covered by supabase/tests/listing-wizard. One in-memory listing per seeded id. ----
    if (p === "/__mock/owner-listing") {
      const b = body();
      const id = b.id ?? randomUUID();
      state.owner.listings.set(id, {
        id,
        owner_id: b.ownerId,
        status: b.status ?? "draft",
        wizard_step: 7,
        updated_at: now(),
        review_note: null,
        bidding_enabled: false,
        title: b.title ?? "Cordless drill",
        description: "",
        category_id: OWNER_CATEGORY,
        item_value_cents: b.valueCents ?? 5000,
        approx_area: "Dundee",
        paused_reason: b.status === "paused" ? "owner" : null,
        upcoming: b.upcoming ?? 0,
        openAuction: Boolean(b.openAuction),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        turnaround_days: 0,
        ...(b.complete === false ? {} : completeListing(b)),
      });
      if (b.payouts !== undefined)
        state.owner.payouts.set(b.ownerId, { details_submitted: b.payouts, payouts_enabled: b.payouts });
      return json(res, 200, { id });
    }
    if (p === "/__mock/owner-state")
      return json(res, 200, {
        listings: [...state.owner.listings.values()],
        deleted: state.owner.deleted,
      });
    const ownerUser = p.startsWith("/rest/v1/") ? bearerUser(req) : null;
    const eq = (k) => (url.searchParams.get(k) ?? "").replace(/^eq\./, "");
    const ownerRows = (rows) =>
      (req.headers.accept ?? "").includes("vnd.pgrst.object")
        ? rows.length === 1
          ? json(res, 200, rows[0])
          : json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" })
        : json(res, 200, rows);
    if (p === "/rest/v1/platform_config") return ownerRows([OWNER_CONFIG]);
    if (p === "/rest/v1/booking_extensions") {
      const extension = [...state.extensions.values()].find((x) =>
        x.bookingId === eq("booking_id") && x.pending?.id === eq("id"),
      );
      return ownerRows(extension
        ? [{ approved_at: extension.pending.approved ? new Date().toISOString() : null }]
        : []);
    }
    if (p === "/rest/v1/categories") return json(res, 200, [{ id: OWNER_CATEGORY, name: "Tools" }]);
    if (p === "/rest/v1/listing_value_tiers") return json(res, 200, OWNER_TIERS);
    if (p === "/rest/v1/owner_payout_accounts") {
      const row = ownerUser && state.owner.payouts.get(ownerUser.id);
      return json(res, 200, row ? [{ requirements_due: [], ...row }] : []);
    }
    if (p === "/rest/v1/listings" && req.method === "GET") {
      if (!ownerUser) return json(res, 401, { code: "42501", message: "permission denied" });
      const rows = [...state.owner.listings.values()].filter(
        (l) =>
          l.owner_id === ownerUser.id &&
          (!eq("id") || l.id === eq("id")) &&
          (!eq("status") || l.status === eq("status")),
      );
      return ownerRows(rows);
    }
    {
      const table = /^\/rest\/v1\/(listing_[a-z_]+)$/.exec(p)?.[1];
      const l = table ? state.owner.listings.get(eq("listing_id")) : null;
      const rowsOf = {
        listing_pricing: () => (l?.pricing ? [l.pricing] : []),
        listing_handoff: () => (l?.handoff ? [l.handoff] : []),
        listing_pickup_hours: () => l?.hours ?? [],
        listing_availability: () => (l?.blocked ?? []).map((r) => ({ starts_on: r.startsOn, ends_on: r.endsOn, kind: "blocked" })),
        listing_private_address: () => (l?.address ? [l.address] : []),
        listing_photos: () => (l?.photos ?? []).map((storage_path, position) => ({ storage_path, position })),
      }[table];
      if (rowsOf) return ownerRows(rowsOf());
      if (["listing_discount_tiers", "listing_auction_drafts"].includes(table)) return ownerRows([]);
    }
    // Google Places API (New) stand-in plus the server-side helpers it feeds. The mock only knows two
    // places: a street address ("dodge") and a city ("omaha"); anything else has no suggestions.
    // POST /__mock/google { mode: "ok" | "fail" } switches it; GET shows the calls.
    if (p === "/__mock/google") {
      if (req.method === "POST") state.google = { mode: body().mode ?? "ok", calls: [] };
      return json(res, 200, state.google);
    }
    if (p === "/v1/places:autocomplete") {
      const g = state.google;
      const input = String(body().input ?? "").toLowerCase();
      g.calls.push({ kind: "autocomplete", input });
      if (g.mode === "fail") return json(res, 500, { error: { message: "mock outage" } });
      const hit = (id, main, secondary) => ({
        placePrediction: {
          placeId: id,
          text: { text: `${main}, ${secondary}` },
          structuredFormat: { mainText: { text: main }, secondaryText: { text: secondary } },
        },
      });
      const suggestions = [];
      if (input.includes("dodge")) suggestions.push(hit("mock-place-dodge-st", "4812 Dodge St", "Omaha, NE, USA"));
      if (input.includes("omaha")) suggestions.push(hit("mock-place-omaha-city", "Omaha", "NE, USA"));
      return json(res, 200, { suggestions });
    }
    if (p === "/v1/places:searchText") {
      const g = state.google;
      const zip = String(body().textQuery ?? "");
      g.calls.push({ kind: "searchText", input: zip });
      if (g.mode === "fail") return json(res, 500, { error: { message: "mock outage" } });
      const city = { 68102: "Omaha", 68132: "Omaha", 68512: "Lincoln" }[zip];
      const part = (longText, types) => ({ longText, shortText: longText, types });
      return json(res, 200, {
        places: city ? [{ addressComponents: [part(zip, ["postal_code"]), part(city, ["locality"])] }] : [],
      });
    }
    const googlePlace = /^\/v1\/places\/(mock-place-[a-z-]+)$/.exec(p);
    if (googlePlace) {
      const g = state.google;
      g.calls.push({ kind: "details", id: googlePlace[1] });
      if (g.mode === "fail") return json(res, 500, { error: { message: "mock outage" } });
      const part = (longText, types, shortText = longText) => ({ longText, shortText, types });
      const city = [part("Omaha", ["locality"]), part("Nebraska", ["administrative_area_level_1"], "NE")];
      return json(
        res,
        200,
        googlePlace[1] === "mock-place-dodge-st"
          ? {
              id: googlePlace[1],
              addressComponents: [
                part("4812", ["street_number"]),
                part("Dodge Street", ["route"], "Dodge St"),
                part("Dundee", ["neighborhood"]),
                ...city,
                part("68132", ["postal_code"]),
              ],
              location: { latitude: 41.2565, longitude: -95.9345 },
            }
          : { id: googlePlace[1], addressComponents: city, location: { latitude: 41.2565, longitude: -95.9345 } },
      );
    }
    if (p === "/rest/v1/rpc/places_rate_hit") return json(res, 200, true);
    if (p === "/rest/v1/rpc/nearest_zip") return json(res, 200, "68132");
    // ---------------- Location (mirrors remember_place / merge_recent_places / clear_recent_places) ----------------
    if (p === "/rest/v1/rpc/remember_place" || p === "/rest/v1/rpc/merge_recent_places" || p === "/rest/v1/rpc/clear_recent_places") {
      const user = bearerUser(req);
      const row = user && state.profiles.get(user.id);
      if (!row) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body() ?? {};
      const recentOf = (list) => {
        const seen = new Set();
        return list
          .filter((x) => x && /^\d{5}$/.test(x.zip) && !seen.has(x.zip) && seen.add(x.zip))
          .map((x) => ({ city: x.city ?? null, zip: x.zip }))
          .slice(0, RECENT_PLACES_MAX);
      };
      const current = row.recent_places ?? [];
      if (p.endsWith("clear_recent_places")) {
        row.recent_places = [];
        return json(res, 204, undefined);
      }
      if (p.endsWith("merge_recent_places")) {
        row.recent_places = recentOf([...(a.p_places ?? []), ...current]);
        return json(res, 200, row.recent_places);
      }
      if (!ZIPS[a.p_zip]) return json(res, 400, { code: "P0001", message: "unknown zip" });
      const city = typeof a.p_city === "string" && a.p_city.trim().length >= 2 ? a.p_city.trim().slice(0, 60) : null;
      row.postal_code = a.p_zip;
      row.city = city ?? row.city;
      if (a.p_add_recent !== false) row.recent_places = recentOf([{ city, zip: a.p_zip }, ...current]);
      else row.recent_places = current;
      return json(res, 200, row.recent_places);
    }
    if (p === "/rest/v1/rpc/listing_delivery_point_check") return json(res, 200, true);
    // AI listing draft: the OpenRouter stand-in plus the usage RPCs (real limits: route.test.ts).
    // POST /__mock/ai { mode: "ok" | "fail" | "invalid" | "limit" } picks the next answers.
    if (p === "/__mock/ai") {
      if (req.method === "POST") state.owner.ai = { mode: body().mode ?? "ok", calls: 0, lastBody: null };
      return json(res, 200, state.owner.ai);
    }
    if (p === "/api/v1/chat/completions") {
      const ai = state.owner.ai;
      ai.calls += 1;
      ai.lastBody = body();
      if (ai.mode === "fail") return json(res, 500, { error: { message: "provider down" } });
      const content =
        ai.mode === "invalid"
          ? "Sorry, I can't help with that."
          : JSON.stringify({
              title: "Cordless drill with case",
              description: "A cordless drill shown with its battery and carry case.",
              category: "Tools",
            });
      return json(res, 200, { choices: [{ message: { role: "assistant", content } }] });
    }
    if (p === "/rest/v1/rpc/ai_draft_reserve" && bearerUser(req)) {
      if (state.owner.ai.mode === "limit") return json(res, 400, pgError("ai_daily_limit"));
      return json(res, 200, { usageId: randomUUID(), model: "mock/vision", timeoutSeconds: 10 });
    }
    if (p === "/rest/v1/rpc/ai_draft_finish") return json(res, 204, undefined);
    const ownerRpc = /^\/rest\/v1\/rpc\/(listing_[a-z_]+)$/.exec(p);
    if (ownerRpc && ownerUser) {
      const a = body();
      const l = state.owner.listings.get(a.target);
      const fn = ownerRpc[1];
      if (fn === "listing_draft_create") {
        const id = randomUUID();
        state.owner.listings.set(id, {
          id,
          owner_id: ownerUser.id,
          status: "draft",
          wizard_step: 1,
          updated_at: now(),
          title: "",
          description: "",
          category_id: null,
          item_value_cents: 0,
          approx_area: "",
          upcoming: 0,
        });
        return json(res, 200, { id });
      }
      if (!l || l.owner_id !== ownerUser.id) return json(res, 400, pgError("listing_not_found"));
      const tier = (c) =>
        OWNER_TIERS.find((t) => c >= t.min_value_cents && (t.max_value_cents == null || c < t.max_value_cents));
      if (fn === "listing_edit_locks")
        return json(res, 200, {
          upcomingBookings: l.upcoming,
          minQuantity: l.upcoming > 0 ? 1 : 0,
          quantityLocked: l.upcoming > 0,
          itemValueLocked: l.upcoming > 0,
          deliveryLocked: false,
          installationLocked: false,
          auctionLocked: l.openAuction,
          lockedRanges: [],
          archiveBlockedBy: l.upcoming > 0 ? "has_upcoming_bookings" : l.openAuction ? "auction_open" : null,
        });
      if (fn === "listing_save_basics") {
        const t = tier(a.p_item_value_cents);
        if (t.outcome === "reject") return json(res, 400, pgError("value_too_high"));
        if (l.upcoming > 0 && a.p_item_value_cents !== l.item_value_cents)
          return json(res, 400, pgError("locked_item_value"));
        Object.assign(l, {
          title: a.p_title, description: a.p_description ?? l.description, category_id: a.p_category_id ?? l.category_id,
          item_value_cents: a.p_item_value_cents, updated_at: now(),
        });
        if (l.status === "published" && t.outcome === "review") l.status = "pending_review";
        return json(res, 200, { status: l.status, outcome: t.outcome, tierLabel: t.label, updatedAt: l.updated_at });
      }
      if (fn === "listing_photos_commit") {
        Object.assign(l, { photos: a.p_paths, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pricing") {
        const w = a.p_weekly_discount_bps;
        const m = a.p_monthly_discount_bps;
        if (w > OWNER_CONFIG.max_discount_bps || m > OWNER_CONFIG.max_discount_bps) return json(res, 400, pgError("discount_over_max"));
        if (m < w) return json(res, 400, pgError("monthly_below_weekly"));
        l.pricing = { daily_rate_cents: a.p_daily_rate_cents, quantity: a.p_quantity, weekly_discount_bps: w, monthly_discount_bps: m };
        l.updated_at = now();
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_availability") {
        if (a.p_weekdays.length === 0) return json(res, 400, pgError("invalid_weekdays"));
        Object.assign(l, {
          opens_on: a.p_opens_on, closes_on: a.p_closes_on, notice_days: a.p_notice_days,
          available_weekdays: a.p_weekdays, blocked: a.p_ranges, updated_at: now(),
        });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pickup_hours") {
        const days = l.available_weekdays ?? [0, 1, 2, 3, 4, 5, 6];
        const per = a.p_presets
          ? a.p_presets.map((id) => PRESETS.find((x) => x.id === id)).filter(Boolean).map((x) => [x.open, x.close])
          : [...new Set((a.p_hours ?? []).map((h) => `${h.open}|${h.close}`))].map((k) => k.split("|"));
        if (per.length === 0) return json(res, 400, pgError("invalid_hours"));
        l.hours = days.flatMap((weekday) =>
          per.map(([o, c]) => ({ weekday, open_time: `${o.slice(0, 5)}:00`, close_time: `${c.slice(0, 5)}:00`, capacity: a.p_capacity ?? 1 })),
        );
        l.updated_at = now();
        return json(res, 200, {
          updatedAt: l.updated_at,
          hours: l.hours.map((h) => ({ weekday: h.weekday, open: h.open_time.slice(0, 5), close: h.close_time.slice(0, 5) })),
        });
      }
      if (fn === "listing_save_handoff") {
        if (a.p_delivery_enabled && a.p_delivery_fee_cents > OWNER_CONFIG.max_delivery_fee_cents)
          return json(res, 400, pgError("fee_over_max"));
        l.handoff = {
          pickup_area: a.p_pickup_area, pickup_zip: a.p_zip, delivery_enabled: a.p_delivery_enabled,
          delivery_fee_cents: a.p_delivery_fee_cents, delivery_radius_miles: a.p_delivery_radius_miles,
          slot_capacity: a.p_slot_capacity, installation_offered: a.p_installation_offered,
          installation_fee_cents: a.p_installation_fee_cents,
        };
        Object.assign(l, { approx_area: a.p_area, turnaround_days: a.p_turnaround_days, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pickup_address") {
        l.address = { street_address: a.p_street, unit: a.p_unit, city: a.p_city, region: a.p_region, google_place_id: a.p_place_id };
        return json(res, 200, { ok: true });
      }
      if (fn === "listing_save_bidding") {
        if (l.status !== "published") return json(res, 400, pgError("not_published"));
        if (!a.p_enabled) {
          l.bidding_enabled = false;
          l.openAuction = false;
          return json(res, 200, { updatedAt: l.updated_at, biddingEnabled: false });
        }
        if (a.p_start_date < daysFromNow(OWNER_BIDDING_MIN_START_DAYS)) return json(res, 400, pgError("start_too_soon"));
        const daily = l.pricing?.daily_rate_cents ?? 2500;
        const floor = Math.round((daily * 7000) / 10000);
        const cap = Math.round((daily * 13000) / 10000);
        if (a.p_min_bid_cents != null && (a.p_min_bid_cents < floor || a.p_min_bid_cents > cap))
          return json(res, 400, pgError("invalid_min_bid"));
        const t = Date.now();
        const ends = Date.parse(`${a.p_start_date}T00:00:00Z`) - 24 * 3_600_000;
        state.auctions.push({
          id: randomUUID(), listingId: l.id, startDate: a.p_start_date, endDate: a.p_end_date,
          startingPriceCents: a.p_min_bid_cents ?? floor, floorCents: floor, capCents: cap,
          startsAt: t - 1000, endsAt: ends, originalEndsAt: ends, status: "open", bids: [], offers: [],
        });
        Object.assign(l, { bidding_enabled: true, openAuction: true, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at, biddingEnabled: true });
      }
      if (fn === "listing_reopen") {
        if (l.status !== "closed") return json(res, 400, pgError("not_closed"));
        const length = Math.round((Date.parse(l.closes_on) - Date.parse(l.opens_on)) / 86_400_000);
        Object.assign(l, { status: "published", opens_on: daysFromNow(0), closes_on: daysFromNow(length), updated_at: now() });
        return json(res, 200, { status: "published", opensOn: l.opens_on, closesOn: l.closes_on });
      }
      if (fn === "listing_publish") {
        // Publishing never waits for payout setup; the live screen offers it afterwards.
        const t = tier(l.item_value_cents);
        l.status = t.outcome === "review" ? "pending_review" : "published";
        const payouts = state.owner.payouts.get(ownerUser.id);
        return json(res, 200, {
          status: l.status, outcome: t.outcome, tierLabel: t.label,
          payoutsReady: Boolean(payouts?.details_submitted && payouts.payouts_enabled),
        });
      }
      if (fn === "listing_delete_draft") {
        if (l.status !== "draft") return json(res, 400, pgError("not_draft"));
        state.owner.listings.delete(l.id);
        state.owner.deleted.push(l.id);
        return json(res, 200, { deleted: true, objects: [] });
      }
      if (fn === "listing_archive") {
        if (l.upcoming > 0) return json(res, 400, pgError("has_upcoming_bookings"));
        if (l.openAuction) return json(res, 400, pgError("auction_open"));
        l.status = "archived";
        return json(res, 200, { status: "archived" });
      }
      if (fn === "listing_set_paused") {
        l.status = a.p_paused ? "paused" : "published";
        return json(res, 200, { status: l.status });
      }
    }

    if (p === "/rest/v1/zip_centroids") {
      const zip = (url.searchParams.get("zip") ?? "").replace(/^eq\./, "");
      return json(res, 200, ZIPS[zip] ? [{ zip, ...ZIPS[zip] }] : []);
    }

    if (p === "/rest/v1/saved_listings") {
      const user = bearerUser(req);
      if (!user)
        return json(res, 401, {
          code: "42501",
          message: "permission denied for table saved_listings",
        });
      const mine = state.saved.get(user.id) ?? new Set();
      state.saved.set(user.id, mine);
      if (req.method === "GET")
        return json(
          res,
          200,
          [...mine].map((listing_id) => ({ listing_id })),
        );
      if (req.method === "POST") {
        const rows = [].concat(body());
        for (const r of rows) {
          if (r.user_id !== user.id)
            return json(res, 403, {
              code: "42501",
              message: "new row violates row-level security policy",
            });
          mine.add(r.listing_id);
        }
        return json(res, 201, undefined);
      }
      if (req.method === "DELETE") {
        const id = (url.searchParams.get("listing_id") ?? "").replace(/^eq\./, "");
        mine.delete(id);
        return json(res, 204, undefined);
      }
    }

    // ---------------- Storage ----------------
    // Listing photos: accept uploads from the signed-in owner; downloads (the AI route) get the stored bytes.
    const photoObj = /^\/storage\/v1\/object\/(?:authenticated\/)?listing-photos\/(.+)$/.exec(p);
    if (photoObj && bearerUser(req)) {
      const key = `listing-photos/${decodeURIComponent(photoObj[1])}`;
      if (req.method === "POST" || req.method === "PUT") {
        state.objects.set(key, filePart(raw, req.headers["content-type"]));
        return json(res, 200, { Key: key, Id: randomUUID() });
      }
      const obj = state.objects.get(key);
      if (!obj) return json(res, 404, { message: "Object not found" });
      res.writeHead(200, { "content-type": obj.type ?? "image/webp" });
      return res.end(obj.bytes);
    }
    const privateUpload = /^\/storage\/v1\/object\/(handoff-photos|claim-evidence|dispute-evidence|message-photos)\/(.+)$/.exec(p);
    if (privateUpload && (req.method === "POST" || req.method === "PUT")) {
      if (!bearerUser(req)) return json(res, 403, { statusCode: "403", error: "Unauthorized", message: "denied" });
      const key = `${privateUpload[1]}/${decodeURIComponent(privateUpload[2])}`;
      state.objects.set(key, filePart(raw, req.headers["content-type"]));
      return json(res, 200, { Key: key, Id: randomUUID() });
    }
    const privatePhoto = /^\/storage\/v1\/object\/(?:authenticated\/)?message-photos\/(.+)$/.exec(p);
    if (privatePhoto && req.method === "GET" && bearerUser(req)) {
      const obj = state.objects.get(`message-photos/${decodeURIComponent(privatePhoto[1])}`);
      if (!obj) return json(res, 404, { message: "Object not found" });
      res.writeHead(200, { "content-type": obj.type ?? "image/png" });
      return res.end(obj.bytes);
    }
    const upload = /^\/storage\/v1\/object\/(avatars)\/(.+)$/.exec(p);
    if (upload && (req.method === "POST" || req.method === "PUT")) {
      const user = bearerUser(req);
      const path = decodeURIComponent(upload[2]);
      if (!user || path.split("/")[0] !== user.id) {
        return json(res, 403, {
          statusCode: "403",
          error: "Unauthorized",
          message: "new row violates row-level security policy",
        });
      }
      state.objects.set(`avatars/${path}`, filePart(raw, req.headers["content-type"]));
      return json(res, 200, { Key: `avatars/${path}`, Id: randomUUID() });
    }
    const pub = /^\/storage\/v1\/object\/public\/(avatars\/.+)$/.exec(p);
    if (pub) {
      const obj = state.objects.get(decodeURIComponent(pub[1]));
      if (!obj) return json(res, 404, { message: "Object not found" });
      res.writeHead(200, { "content-type": obj.type });
      return res.end(obj.bytes);
    }

    return json(res, 404, { message: `mock: no route for ${req.method} ${p}` });
  } catch (err) {
    console.error("[mock-supabase]", err);
    return json(res, 500, { message: String(err) });
  }
});

// Idle Realtime: accepts /realtime/v1/websocket, acks joins and heartbeats, never pushes events.
// MOCK_REALTIME=down refuses the upgrade so one spec can prove navigation works without it.
function wsFrame(text) {
  const p = Buffer.from(text);
  const head =
    p.length < 126
      ? Buffer.from([0x81, p.length])
      : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
}
server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!String(req.url).startsWith("/realtime/") || !key || process.env.MOCK_REALTIME === "down") {
    socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    return;
  }
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const reply = (ref, joinRef, topic, event) =>
    wsFrame(JSON.stringify([joinRef ?? null, ref, topic, "phx_reply", { status: "ok", response: event === "phx_join" ? { postgres_changes: [] } : {} }]));
  socket.on("data", (buf) => {
    // Client frames are masked, text, and small; ignore anything else (close, ping).
    let i = 0;
    while (i + 6 <= buf.length) {
      const op = buf[i] & 15;
      let len = buf[i + 1] & 127;
      let off = i + 2;
      if (len === 126) { len = buf.readUInt16BE(off); off += 2; }
      else if (len === 127) return;
      const mask = buf.subarray(off, off + 4);
      off += 4;
      const body = Buffer.from(buf.subarray(off, off + len));
      for (let k = 0; k < body.length; k++) body[k] ^= mask[k % 4];
      i = off + len;
      if (op === 8) return void socket.end();
      if (op !== 1) continue;
      try {
        const m = JSON.parse(body.toString());
        const [joinRef, ref, topic, event] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event];
        if (event === "phx_join" || event === "heartbeat") {
          if (Array.isArray(m)) socket.write(reply(ref, joinRef, topic, event));
          else socket.write(wsFrame(JSON.stringify({ topic, event: "phx_reply", ref, join_ref: joinRef, payload: { status: "ok", response: event === "phx_join" ? { postgres_changes: [] } : {} } })));
        }
      } catch {}
    }
  });
  socket.on("error", () => {});
});

server.listen(PORT, "127.0.0.1", () => console.log(`[mock-supabase] listening on ${PORT}`));
