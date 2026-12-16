/** The SLA chip on a case: what is due next, and how urgent it looks. Times come from the server. */
export type SlaInput = {
  status: string;
  priority: string;
  firstReplyAt: string | null;
  respondBy: string | null;
  resolveBy: string | null;
};

export type Sla = { label: string; tone: "error" | "warning" | "neutral" | "success" };

function span(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return mins % 60 && hours < 10 ? `${hours}h ${mins % 60}m` : `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/**
 * Overdue and "under 2 hours" use the server's due times, which already skip closed support hours
 * (urgent cases run on the clock). While support is closed a non-urgent timer reads as paused.
 */
export function slaFor(c: SlaInput, now: number, supportOpen: boolean): Sla {
  if (c.status === "resolved" || c.status === "closed") return { label: "Resolved", tone: "success" };
  if (c.status === "waiting") return { label: "Waiting on customer", tone: "neutral" };
  const replied = Boolean(c.firstReplyAt);
  const due = replied ? c.resolveBy : c.respondBy;
  const what = replied ? "Resolve" : "First reply";
  if (!due) return { label: what, tone: "neutral" };
  const left = new Date(due).getTime() - now;
  if (left < 0) return { label: `${what} overdue`, tone: "error" };
  if (!supportOpen && c.priority !== "urgent") return { label: `${what} · paused, support closed`, tone: "neutral" };
  return { label: `${what} in ${span(left)}`, tone: left < 2 * 3600000 ? "warning" : "neutral" };
}
