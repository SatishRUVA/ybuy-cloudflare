export type Tone = "neutral" | "green" | "amber" | "red" | "blue" | "purple";

/** Wording and formatting shared by the staff apps (prototype labels, Central time). */

export const STAGE_LABEL: Record<string, string> = {
  new: "New",
  open: "Open",
  waiting_customer: "Waiting on customer",
  waiting_other: "Waiting on other party",
  under_review: "Under review",
  pending_approval: "Pending approval",
  appeal_review: "Appeal review",
  resolved: "Resolved",
  closed: "Closed",
};

export const STAGE_TONE: Record<string, Tone> = {
  new: "blue",
  open: "blue",
  waiting_customer: "amber",
  waiting_other: "amber",
  under_review: "purple",
  pending_approval: "purple",
  appeal_review: "red",
  resolved: "green",
  closed: "neutral",
};

export const PRIORITY_LABEL: Record<string, string> = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
export const PRIORITY_TONE: Record<string, Tone> = { urgent: "red", high: "amber", normal: "neutral", low: "neutral" };

export const TYPE_LABEL: Record<string, string> = {
  support: "Support", dispute: "Dispute", callback: "Call back", safety: "Safety", chargeback: "Chargeback", bug: "Bug",
};
export const CHANNEL_LABEL: Record<string, string> = {
  app: "App", help_chat: "Help chat", email: "Email", phone: "Phone", stripe: "Stripe",
};
export const TEAM_LABEL: Record<string, string> = {
  support: "Customer support", finance: "Finance", trust: "Trust & safety", engineering: "Engineering", leadership: "Leadership",
};
export const OUTCOME_LABEL: Record<string, string> = {
  refund_renter: "Refund renter", charge_renter: "Charge renter", charge_deposit: "Charge the deposit hold",
  split: "Split", no_change: "No change",
};
export const REASON_LABEL: Record<string, string> = {
  damage: "Damage confirmed", late_return: "Late return", not_working: "Item didn’t work", no_show: "No-show",
  no_response: "No response by deadline", insufficient_evidence: "Not enough evidence", goodwill: "Goodwill", chargeback: "Chargeback",
};
export const CALL_OUTCOME_LABEL: Record<string, string> = {
  reached: "Reached them", no_answer: "No answer", voicemail: "Left a voicemail", wrong_number: "Wrong number",
};

export const SUPPORT_TZ = "America/Chicago";

export function fmtTime(iso: string | null | undefined, tz = SUPPORT_TZ): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short",
  }).format(new Date(iso));
}

export function fmtShort(iso: string | null | undefined, tz = SUPPORT_TZ): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz })
    .format(new Date(iso));
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

export function fmtSince(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(iso));
}

export function money(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** "13h", "2d", "45m" between now and a time. */
export function span(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

export function ago(iso: string, now: number): string {
  const d = now - new Date(iso).getTime();
  return d < 60000 ? "just now" : `${span(d)} ago`;
}

export type DueCase = {
  status: string;
  stage: string;
  priority: string;
  firstReplyAt: string | null;
  respondBy: string | null;
  resolveBy: string | null;
  waitUntil: string | null;
};

/** The case list's right-hand timer: what's due next and when (paused while support is closed). */
export function dueLabel(c: DueCase, now: number, supportOpen: boolean): { text: string; tone: "normal" | "late" } {
  if (c.status === "resolved") return { text: "Resolved", tone: "normal" };
  if (c.status === "closed") return { text: "Closed", tone: "normal" };
  if (c.stage === "pending_approval") return { text: "Waiting for approval", tone: "normal" };
  const paused = !supportOpen && c.priority !== "urgent";
  if (c.status === "waiting" && c.waitUntil) {
    const left = new Date(c.waitUntil).getTime() - now;
    return left < 0 ? { text: "Waiting · reply overdue", tone: "late" } : { text: `Waiting · due ${span(left)}`, tone: "normal" };
  }
  const [what, at] = c.firstReplyAt ? ["Resolve", c.resolveBy] : ["First reply", c.respondBy];
  if (!at) return { text: what, tone: "normal" };
  const left = new Date(at).getTime() - now;
  if (left < 0) return { text: `${what} · overdue ${span(left)}`, tone: "late" };
  return { text: paused ? `${what} · paused, support closed` : `${what} · due ${span(left)}`, tone: "normal" };
}

export function initials(name: string | null | undefined): string {
  return (name ?? "").replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
}
