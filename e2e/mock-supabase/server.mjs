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

  if (name === "customer_help") {
    if (!me) return { ok: false, code: "forbidden" };
    const b = a.p_booking ? [a.p_booking] : null;
    return {
      // customer_help() shape: the customer sees topic, kind, status, message and when it was opened.
      tickets: portal.tickets.filter((t) => !t.customerId || t.customerId === me.id).map((t) => ({
        id: t.id, publicCode: t.publicCode, topic: t.subject, kind: t.kind ?? "contact", status: t.status,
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
  const caseJson = (t) => {
    const q = QUEUES.find((x) => x[0] === queueOf(t)) ?? QUEUES[1];
    const st = t.status === "overdue" ? "open" : (t.status ?? "open");
    return {
      id: t.id, publicCode: t.publicCode, subject: t.subject, kind: t.kind ?? "contact",
      status: st, priority: t.priority ?? "normal", queue: q[0], queueName: q[1], stream: q[2],
      assignee: t.assignee ?? null, assigneeName: t.assignee ? who(t.assignee) : null, mine: Boolean(me && t.assignee === me.id),
      customerName: t.customer ?? who(t.customerId), bookingId: t.bookingId ?? null, bookingCode: t.bookingCode ?? null,
      triageReasons: t.triageReasons ?? [], escalated: Boolean(t.escalationReason) && st !== "resolved",
      escalationReason: t.escalationReason ?? null, escalatedBy: t.escalatedBy ? who(t.escalatedBy) : null,
      createdAt: t.createdAt ?? now(), firstReplyAt: t.firstReplyAt ?? null,
      respondBy: t.respondBy ?? (t.status === "overdue" ? new Date(Date.now() - 3_600_000).toISOString() : new Date(Date.now() + 3 * 3_600_000).toISOString()),
      resolveBy: t.resolveBy ?? new Date(Date.now() + 20 * 3_600_000).toISOString(),
      waitingSince: t.waitingSince ?? null, lastCustomerAt: t.createdAt ?? null, resolvedAt: null,
    };
  };
  const visible = (t) => !isAgent() || !QUEUES.find((x) => x[0] === queueOf(t))?.[3] || t.assignee === me.id || t.escalatedBy === me.id;
  const team = () => [...state.staff.entries()].filter(([, r]) => r.status === "active").map(([id, r]) => ({
    userId: id, name: who(id), role: r.role,
    roleLabel: r.role === "agent" ? "Support agent" : r.role === "admin" ? "Support supervisor" : "Admin",
    available: r.available ?? true, capacity: r.capacity ?? 12, onCall: portal.onCall === id,
    load: portal.tickets.filter((t) => t.assignee === id && t.status !== "resolved").length,
  }));
  if (name === "staff_callback_queue") {
    const refused = gate();
    if (refused) return refused;
    return { ok: true, items: [] };
  }
  if (name === "staff_support_overview") {
    const refused = gate();
    if (refused) return refused;
    const open = portal.tickets.filter((t) => t.status !== "resolved");
    return {
      ok: true, role: roleOf(), openNow: true, timeZone: "America/Chicago", onCall: portal.onCall ? who(portal.onCall) : null,
      streams: ["help", "tech", "disputes"].map((id) => ({
        id, open: open.filter((t) => caseJson(t).stream === id).length,
        triage: open.filter((t) => queueOf(t) === "triage" && caseJson(t).stream === id).length,
        overdue: open.filter((t) => t.status === "overdue" && caseJson(t).stream === id).length,
        resolved: portal.tickets.filter((t) => t.status === "resolved" && caseJson(t).stream === id).length, disputesOpen: 0,
      })),
      counts: {
        open: open.length, unassigned: open.filter((t) => !t.assignee).length, overdue: open.filter((t) => t.status === "overdue").length,
        mine: open.filter((t) => t.assignee === me.id).length, triage: open.filter((t) => queueOf(t) === "triage").length,
        escalated: open.filter((t) => t.escalationReason).length, approvals: portal.approvals.filter((x) => x.status === "pending").length,
        satisfaction: 4.6,
      },
      queues: QUEUES.map(([id, qname]) => ({ id, name: qname, team: "support", open: open.filter((t) => queueOf(t) === id).length, overdue: 0 })),
      attention: open.filter((t) => t.status === "overdue" && visible(t)).map(caseJson),
      escalations: isAgent() ? [] : open.filter((t) => t.escalationReason).map(caseJson),
      team: team(),
    };
  }
  if (name === "staff_cases") {
    const refused = gate();
    if (refused) return refused;
    const v = String(a.p_view ?? "all_open");
    if (isAgent() && (v === "triage" || v === "escalated")) return { ok: false, code: "invalid_view" };
    const items = portal.tickets.filter(visible).filter((t) => !a.p_queue || queueOf(t) === a.p_queue).filter((t) => {
      const st = caseJson(t).status;
      if (v === "mine") return t.assignee === me.id && st !== "resolved";
      if (v === "unassigned") return !t.assignee && st !== "resolved";
      if (v === "overdue") return t.status === "overdue";
      if (v === "waiting") return st === "waiting";
      if (v === "escalated") return Boolean(t.escalationReason) && st !== "resolved";
      if (v === "triage") return queueOf(t) === "triage" && st !== "resolved";
      if (v === "resolved") return st === "resolved";
      return st !== "resolved";
    }).filter((t) => !a.p_search || match(`${t.publicCode} ${t.subject} ${t.customer}`, a.p_search));
    return { ok: true, items: items.map(caseJson) };
  }
  if (name === "staff_case_detail") {
    const refused = gate();
    if (refused) return refused;
    const t = portal.tickets.find((x) => x.id === a.p_ticket);
    if (!t) return { ok: false, code: "not_found" };
    if (!visible(t)) return { ok: false, code: "forbidden" };
    return {
      ok: true, case: caseJson(t), ticket: { id: t.id, tags: t.tags ?? [], customerId: t.customerId },
      messages: [
        { id: `${t.id}-first`, at: t.createdAt ?? now(), author: t.customer ?? who(t.customerId), channel: "in_app", body: t.message ?? t.subject },
        ...portal.ticketMessages.filter((m) => m.ticketId === t.id),
      ],
      customer: { id: t.customerId, name: t.customer ?? who(t.customerId), status: "active", riskFlags: [], recentBookings: [], moneySummary: "Spent $0.00 · Held $0.00", otherTickets: 0, profileRoute: `/admin/customers/${t.customerId ?? ""}` },
      booking: null, savedReplies: portal.savedReplies ?? [],
      queues: QUEUES.map(([id, qname]) => ({ id, name: qname })), staff: team(), role: roleOf(),
      refundLimitCents: state.staff.get(me.id)?.refundLimitCents ?? null,
    };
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
    if (a.p_action === "reply") {
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), channel: "in_app", body: String(payload.body ?? ""), from: "staff" });
      t.status = "waiting"; t.firstReplyAt ??= now(); t.waitingSince = now();
      portal.customerNotices = [...(portal.customerNotices ?? []), { to: t.customerId, ticketId: t.id }];
    }
    if (a.p_action === "assign") t.assignee = payload.assignee ?? me.id;
    if (a.p_action === "transfer" || a.p_action === "triage") {
      t.queue = payload.queue; t.triageReasons = []; if (payload.assignee) t.assignee = payload.assignee;
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), channel: "internal", body: `Moved to ${QUEUES.find((x) => x[0] === payload.queue)?.[1]}` });
    }
    if (a.p_action === "escalate") {
      t.queue = "escalations"; t.assignee = null; t.escalationReason = String(a.p_reason ?? ""); t.escalatedBy = me.id;
      portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), channel: "internal", body: `Asked a supervisor: ${a.p_reason}` });
    }
    if (a.p_action === "priority") t.priority = payload.priority;
    if (a.p_action === "reopen") t.status = "open";
    audit(state.staff.get(me.id), a.p_action, "support", "ticket", t.id, String(a.p_reason ?? ""));
    return { ok: true, action: a.p_action, case: caseJson(t) };
  }
  if (name === "staff_cases_bulk") {
    const refused = gate();
    if (refused) return refused;
    if (isAgent()) return { ok: false, code: "forbidden" };
    let done = 0;
    for (const id of a.p_tickets ?? []) {
      const t = portal.tickets.find((x) => x.id === id);
      if (!t) continue;
      if (a.p_action === "assign") t.assignee = a.p_payload?.assignee;
      if (a.p_action === "transfer") t.queue = a.p_payload?.queue;
      done++;
    }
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
    const limit = state.staff.get(me.id)?.refundLimitCents ?? 0;
    return { ok: true, items: portal.approvals.filter((x) => x.status === "pending").map((x) => ({
      id: x.id, kind: x.kind ?? "refund", entityType: "booking", entityId: x.bookingId ?? "", requestedCents: x.amountCents ?? null,
      reason: x.reason ?? "", requestedBy: x.requestedBy ?? "Priya Shah", requesterRole: x.requesterRole ?? "Support agent",
      createdAt: x.createdAt ?? now(), bookingCode: x.bookingCode ?? null,
      canDecide: roleOf() === "super_admin" || ((x.requesterRole ?? "Support agent") === "Support agent" && (x.amountCents ?? 0) <= limit),
    })) };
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
    return refused ?? { ok: true };
  }
  if (name === "staff_routing_rule_save") {
    const refused = gate(true);
    if (refused) return refused;
    portal.rules ??= [];
    if (a.p_delete) portal.rules = portal.rules.filter((r) => r.id !== a.p_rule?.id);
    else if (a.p_rule?.id) portal.rules = portal.rules.map((r) => (r.id === a.p_rule.id ? a.p_rule : r));
    else portal.rules.push({ ...a.p_rule, id: randomUUID() });
    return { ok: true };
  }
  if (name === "my_support_thread" || name === "my_support_reply") {
    if (!me) return { ok: false, code: "forbidden" };
    const t = portal.tickets.find((x) => x.id === a.p_ticket && x.customerId === me.id);
    if (name === "my_support_thread") {
      if (!t) return { __null: true };
      return {
        id: t.id, publicCode: t.publicCode, topic: t.subject, kind: t.kind ?? "contact", status: t.status === "overdue" ? "open" : t.status,
        createdAt: t.createdAt ?? now(), bookingId: null, bookingCode: null, canReply: t.status !== "closed",
        messages: [
          { id: `${t.id}-first`, at: t.createdAt ?? now(), from: "customer", author: "You", body: t.message ?? t.subject },
          ...portal.ticketMessages.filter((m) => m.ticketId === t.id && m.channel !== "internal").map((m) => ({
            id: m.id, at: m.at, from: m.from === "customer" ? "customer" : "staff",
            author: m.from === "customer" ? "You" : `${String(m.author).split(" ")[0]} from YBuy support`, body: m.body,
          })),
        ],
      };
    }
    if (!t) return { ok: false, code: "not_found" };
    portal.ticketMessages.push({ id: randomUUID(), ticketId: t.id, at: now(), author: who(me.id), channel: "in_app", body: String(a.p_body ?? ""), from: "customer" });
    t.status = "open";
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
      { name: "Webhooks", status: "healthy", detail: "Last delivery 2 minutes ago", runNow: false },
      { name: "Payout cron", status: "healthy", detail: "Next run in 3 hours", runNow: true },
      { name: "Email queue", status: "degraded", detail: "3 retries in the last hour", runNow: true },
      { name: "Reconciliation", status: "healthy", detail: "Last run 06:00", runNow: true },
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
        };
        portal.tickets.push(item);
        portal.ticketMessages.push({
          id: randomUUID(), ticketId: item.id, at: now(), author: item.customer,
          channel: "email", body: t.message ?? "I need help with my booking.",
        });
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
