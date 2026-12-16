"use client";

import { AlertTriangle, ArrowLeft, Lock, Send, UserPlus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AdminTime } from "@/components/ui/local-time";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDateSpan } from "@/components/booking/format";
import { ReasonCodeDialog, type ReasonOption } from "@/components/portal/reason-code-dialog";
import { useStaffAction } from "@/components/portal/use-staff-action";
import { useStaffData } from "@/components/portal/use-staff-data";
import { formatCents } from "@/lib/search/format";
import { hasRole } from "@/lib/staff/roles";
import { cn } from "@/lib/utils/cn";
import { SlaChip } from "./sla-chip";
import { PRIORITY_LABEL, STATUS_LABEL, STREAM_LABEL, type CaseDetail, type CaseSummary, type Overview } from "./types";

const VIEWS = [
  { value: "all_open", label: "All open" },
  { value: "mine", label: "Mine" },
  { value: "unassigned", label: "Unassigned" },
  { value: "overdue", label: "Overdue" },
  { value: "waiting", label: "Waiting on customer" },
  { value: "escalated", label: "Asked for help", supervisor: true },
  { value: "resolved", label: "Resolved" },
] as const;

const CAUSES: ReasonOption[] = [
  { value: "answered", label: "Answered" },
  { value: "changed_booking", label: "Changed a booking" },
  { value: "refunded", label: "Refunded" },
  { value: "fixed_account", label: "Fixed account" },
  { value: "passed_to_engineering", label: "Passed to engineering" },
];

const PRIORITIES = (Object.keys(PRIORITY_LABEL) as Array<keyof typeof PRIORITY_LABEL>).map((p) => ({ value: p, label: PRIORITY_LABEL[p] }));
const STATUS_TONE: Record<CaseSummary["status"], string> = {
  open: "bg-selected text-selected-foreground",
  waiting: "bg-warning-container text-warning-foreground",
  resolved: "bg-success-container text-success-foreground",
  closed: "bg-surface-low text-muted-foreground",
};

function Pill({ className, children }: { className?: string; children: React.ReactNode }) {
  return <span className={cn("inline-flex min-h-6 items-center rounded-full px-2 text-label-sm whitespace-nowrap", className)}>{children}</span>;
}

function CaseRow({ c, active, openNow, selectable, checked, onCheck, href }: {
  c: CaseSummary; active: boolean; openNow: boolean; selectable: boolean; checked: boolean; onCheck: (v: boolean) => void; href: string;
}) {
  return (
    <li className={cn("flex border-l-2 border-transparent", active && "border-primary bg-selected")}>
      {selectable ? (
        <label className="grid w-11 shrink-0 place-items-center">
          <input type="checkbox" className="size-4" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`Select ${c.publicCode ?? c.subject}`} />
        </label>
      ) : null}
      <Link href={href} scroll={false} aria-current={active ? "true" : undefined} className={cn("flex min-w-0 flex-1 flex-col gap-1 px-3 py-3 hover:bg-surface-low", selectable && "pl-0")}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-label-sm text-muted-foreground">{c.publicCode ?? "Case"} · {c.customerName}</span>
          <SlaChip c={c} supportOpen={openNow} />
        </span>
        <span className="truncate text-label-lg text-foreground">{c.subject}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill>
          {c.priority === "urgent" || c.priority === "high" ? <Pill className="bg-destructive-container text-destructive-foreground">{PRIORITY_LABEL[c.priority]}</Pill> : null}
          {c.escalated ? <Pill className="bg-warning-container text-warning-foreground">Asked for help</Pill> : null}
          <span className="text-body-sm text-muted-foreground">{c.queueName} · {c.assigneeName ?? <strong className="font-semibold text-warning-foreground">Unassigned</strong>}</span>
        </span>
      </Link>
    </li>
  );
}

/**
 * The case inbox (agents and supervisors) and the triage queue (supervisors). The list and the
 * open case live in the URL, so a case can be linked and the back button works.
 */
export function CasesWorkspace({ mode = "cases" }: { mode?: "cases" | "triage" }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const view = mode === "triage" ? "triage" : (params.get("view") ?? "all_open");
  const queue = params.get("queue") ?? "";
  const stream = params.get("stream") ?? "";
  const caseId = params.get("case");
  const [search, setSearch] = useState(params.get("q") ?? "");
  const overview = useStaffData<Overview>("staff_support_overview");
  const list = useStaffData<{ items: CaseSummary[] }>("staff_cases", { p_view: view, p_queue: queue || null, p_search: params.get("q") || null });
  const bulk = useStaffAction<{ done: number; failed: number }>("staff_cases_bulk");
  const [checked, setChecked] = useState<string[]>([]);
  const [bulkTarget, setBulkTarget] = useState({ assignee: "", queue: "" });
  const role = overview.data?.role ?? "agent";
  const supervisor = hasRole(role, "supervisor");
  const openNow = overview.data?.openNow ?? true;
  const items = useMemo(() => (list.data?.items ?? []).filter((c) => !stream || c.stream === stream), [list.data, stream]);

  const href = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  useEffect(() => setChecked([]), [view, queue, stream]);

  async function runBulk(action: "assign" | "transfer") {
    const payload = action === "assign" ? { assignee: bulkTarget.assignee } : { queue: bulkTarget.queue };
    const r = await bulk.run({ p_tickets: checked, p_action: action, p_payload: payload, p_reason: action === "transfer" ? "Bulk transfer" : null });
    if (!r) return;
    toast.success(`${r.done} updated${r.failed ? `, ${r.failed} could not be changed` : ""}.`);
    setChecked([]);
    await list.refresh();
  }

  const title = mode === "triage" ? "Triage" : queue ? (overview.data?.queues.find((q) => q.id === queue)?.name ?? "Cases") : stream ? STREAM_LABEL[stream as CaseSummary["stream"]]?.title ?? "Cases" : "Cases";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-title-lg text-foreground">{title}</h2>
          <p className="text-body-sm text-muted-foreground">
            {mode === "triage"
              ? "New cases a supervisor should look at first. Send each one to its team."
              : "Every case shows the customer's bookings and payments beside the conversation."}
          </p>
        </div>
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            router.replace(href({ q: search.trim() || null, case: null }), { scroll: false });
          }}
        >
          <Input aria-label="Search cases" placeholder="Case, subject or customer" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" />
          {mode === "cases" ? (
            <Select
              aria-label="Queue"
              value={queue || "all"}
              onValueChange={(v) => router.replace(href({ queue: v === "all" ? null : v, case: null }), { scroll: false })}
              options={[{ value: "all", label: "All queues" }, ...(overview.data?.queues ?? [])
                .filter((q) => supervisor || !["triage", "escalations"].includes(q.id))
                .map((q) => ({ value: q.id, label: q.name }))]}
              className="w-48"
            />
          ) : null}
        </form>
      </div>

      {mode === "cases" ? (
        <nav aria-label="Case views" className="no-scrollbar flex gap-2 overflow-x-auto">
          {VIEWS.filter((v) => !("supervisor" in v) || supervisor).map((v) => (
            <Link
              key={v.value}
              href={href({ view: v.value === "all_open" ? null : v.value, case: null })}
              scroll={false}
              aria-current={view === v.value ? "page" : undefined}
              className={cn("inline-flex min-h-11 shrink-0 items-center rounded-full border border-border px-4 text-label-md hover:border-primary",
                view === v.value && "border-primary bg-selected text-selected-foreground")}
            >
              {v.label}
            </Link>
          ))}
        </nav>
      ) : null}

      {supervisor && checked.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-low p-3" role="region" aria-label="Bulk actions">
          <strong className="text-label-lg">{checked.length} selected</strong>
          <Select aria-label="Assign to" placeholder="Assign to…" value={bulkTarget.assignee} onValueChange={(v) => setBulkTarget((b) => ({ ...b, assignee: v }))}
            options={(overview.data?.team ?? []).map((m) => ({ value: m.userId, label: `${m.name} (${m.load}/${m.capacity})` }))} className="w-56" />
          <Button size="sm" disabled={!bulkTarget.assignee || bulk.pending} onClick={() => void runBulk("assign")}>Assign</Button>
          <Select aria-label="Move to queue" placeholder="Move to…" value={bulkTarget.queue} onValueChange={(v) => setBulkTarget((b) => ({ ...b, queue: v }))}
            options={(overview.data?.queues ?? []).map((q) => ({ value: q.id, label: q.name }))} className="w-48" />
          <Button size="sm" variant="secondary" disabled={!bulkTarget.queue || bulk.pending} onClick={() => void runBulk("transfer")}>Move</Button>
          <Button size="sm" variant="ghost" onClick={() => setChecked([])}>Clear</Button>
        </div>
      ) : null}
      {bulk.error ? <Banner tone="error" title={bulk.error} /> : null}

      <div className="grid gap-4 lg:grid-cols-5">
        <section aria-label="Case list" className={cn("min-w-0 overflow-hidden rounded-lg border border-border bg-card lg:col-span-2", caseId && "hidden lg:block")}>
          {list.loading && !list.data ? (
            <div className="flex flex-col gap-2 p-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
          ) : list.error ? (
            <Banner tone="error" title={list.error} action={<Button size="sm" onClick={() => void list.refresh()}>Try again</Button>} />
          ) : items.length === 0 ? (
            <p className="p-6 text-center text-body-md text-muted-foreground">{mode === "triage" ? "Nothing waiting for triage." : "No cases in this view."}</p>
          ) : (
            <ul className="divide-y divide-border" data-testid="case-list">
              {items.map((c) => (
                <CaseRow
                  key={c.id}
                  c={c}
                  href={href({ case: c.id })}
                  active={c.id === caseId}
                  openNow={openNow}
                  selectable={supervisor}
                  checked={checked.includes(c.id)}
                  onCheck={(v) => setChecked((xs) => (v ? [...xs, c.id] : xs.filter((x) => x !== c.id)))}
                />
              ))}
            </ul>
          )}
        </section>
        <div className="min-w-0 lg:col-span-3">
          {caseId ? (
            <>
              <Link href={href({ case: null })} scroll={false} className="mb-2 inline-flex min-h-11 items-center gap-1 text-label-lg text-primary lg:hidden">
                <ArrowLeft aria-hidden="true" className="size-5" /> Back to the list
              </Link>
              <CasePane key={caseId} id={caseId} openNow={openNow} triage={mode === "triage"} onChanged={() => { void list.refresh(); void overview.refresh(); }} />
            </>
          ) : (
            <div className="grid min-h-64 place-items-center rounded-lg border border-dashed border-border p-8 text-center text-body-md text-muted-foreground">
              Choose a case to see the conversation, the customer and the actions.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type Dlg = null | "escalate" | "resolve" | "refund" | "transfer";

function CasePane({ id, openNow, triage, onChanged }: { id: string; openNow: boolean; triage: boolean; onChanged: () => void }) {
  const detail = useStaffData<CaseDetail>("staff_case_detail", { p_ticket: id });
  const act = useStaffAction("staff_case_action");
  const ticket = useStaffAction("staff_ticket_action");
  const refund = useStaffAction<{ allowed?: boolean; requestId?: string; needsApproval?: boolean }>("staff_refund_request");
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [body, setBody] = useState("");
  const [dlg, setDlg] = useState<Dlg>(null);
  const [note, setNote] = useState("");
  const [target, setTarget] = useState({ queue: "", assignee: "" });
  const [amount, setAmount] = useState("");

  if (detail.loading && !detail.data) return <Skeleton className="h-128 w-full" />;
  if (detail.error || !detail.data) {
    return <Banner tone="error" title={detail.error ?? "This case could not be opened."} action={<Button size="sm" onClick={() => void detail.refresh()}>Try again</Button>} />;
  }
  const d = detail.data;
  const c = d.case;
  const supervisor = hasRole(d.role, "supervisor");
  // An agent can read a case they handed to a supervisor, but a supervisor works it from here.
  const handedOver = !supervisor && !c.mine && (c.queue === "triage" || c.queue === "escalations");
  const closed = c.status === "resolved" || c.status === "closed" || handedOver;
  const error = act.error ?? ticket.error ?? refund.error;

  async function done(message: string) {
    toast.success(message);
    setDlg(null);
    setNote("");
    await detail.refresh();
    onChanged();
  }
  async function caseAction(action: string, payload: Record<string, unknown> = {}, reason: string | null = null, message = "Case updated.") {
    if (await act.run({ p_ticket: c.id, p_action: action, p_payload: payload, p_reason: reason })) await done(message);
  }
  async function send() {
    const text = body.trim();
    if (!text) return;
    const ok = mode === "reply"
      ? await act.run({ p_ticket: c.id, p_action: "reply", p_payload: { body: text } })
      : await ticket.run({ p_ticket: c.id, p_action: "internal_note", p_payload: { body: text } });
    if (!ok) return;
    setBody("");
    await done(mode === "reply" ? "Reply sent. The customer sees it in Help and gets an email." : "Note added.");
  }
  async function requestRefund() {
    if (!d.booking) return;
    const r = await refund.run({ p_booking: d.booking.id, p_cents: Math.round(Number(amount) * 100), p_reason: note.trim() });
    if (!r) return;
    setAmount("");
    await done(r.allowed === false || r.requestId || r.needsApproval
      ? "Over your limit: sent to a supervisor for approval."
      : "Refund authorised. It runs through the refund queue.");
  }

  return (
    <article className="flex flex-col gap-4" aria-labelledby="case-title">
      <header className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-label-sm text-muted-foreground">{c.publicCode ?? "Case"} · opened <AdminTime iso={c.createdAt} /></p>
            <h2 id="case-title" className="text-title-lg text-foreground">{c.subject}</h2>
          </div>
          <SlaChip c={c} supportOpen={openNow} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill className={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Pill>
          <Pill className="bg-surface-low text-muted-foreground">{PRIORITY_LABEL[c.priority]} priority</Pill>
          <Pill className="bg-surface-low text-muted-foreground">{c.queueName}</Pill>
          <span className="text-body-sm text-muted-foreground">{c.assigneeName ? `Assigned to ${c.assigneeName}` : "Unassigned"}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {!c.mine && !closed ? (
            <Button size="sm" disabled={act.pending} onClick={() => void caseAction("assign", {}, null, "Assigned to you.")}>
              <UserPlus aria-hidden="true" className="size-4" /> Assign to me
            </Button>
          ) : null}
          {supervisor && !closed ? (
            <Select aria-label="Assign to" placeholder="Assign to…" value=""
              onValueChange={(v) => void caseAction("assign", { assignee: v }, null, "Case assigned.")}
              options={d.staff.map((m) => ({ value: m.userId, label: `${m.name} · ${m.roleLabel} (${m.load}/${m.capacity})${m.available ? "" : " · away"}` }))}
              className="w-56" />
          ) : null}
          {!closed ? <Button size="sm" variant="secondary" onClick={() => setDlg("transfer")}>Move to queue</Button> : null}
          {!supervisor && !closed ? <Button size="sm" variant="secondary" onClick={() => setDlg("escalate")}>Ask a supervisor</Button> : null}
          {supervisor && !closed ? (
            <Select aria-label="Priority" value={c.priority} onValueChange={(v) => void caseAction("priority", { priority: v }, null, "Priority changed.")} options={PRIORITIES} className="w-36" />
          ) : null}
          {d.booking && !closed ? <Button size="sm" variant="secondary" onClick={() => setDlg("refund")}>Refund</Button> : null}
          {!closed ? <Button size="sm" variant="secondary" onClick={() => setDlg("resolve")}>Resolve</Button> : null}
          {closed && !handedOver ? <Button size="sm" variant="secondary" disabled={act.pending} onClick={() => void caseAction("reopen", {}, null, "Case reopened.")}>Reopen</Button> : null}
          {handedOver ? <p className="text-body-sm text-muted-foreground">A supervisor will pick this case up. You can still read it here.</p> : null}
        </div>
      </header>

      {error ? <Banner tone="error" title={error} /> : null}
      {c.triageReasons.length > 0 && c.queue === "triage" ? (
        <Banner tone="warning" title="Why this case is in triage" description={c.triageReasons.join(" · ")}
          action={supervisor || triage ? <Button size="sm" onClick={() => setDlg("transfer")}>Send to a team</Button> : undefined} />
      ) : null}
      {c.escalated ? <Banner tone="warning" icon={AlertTriangle} title={`${c.escalatedBy ?? "An agent"} asked for help`} description={c.escalationReason ?? undefined} /> : null}

      <div className="grid gap-4 xl:grid-cols-3">
        <section aria-label="Conversation" className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-5 xl:col-span-2">
          <ol className="flex flex-col gap-3" data-testid="case-thread">
            {d.messages.map((m, i) => {
              const internal = m.channel === "internal";
              const fromCustomer = i === 0 || m.author === d.customer.name;
              return (
                <li key={m.id} className={cn("rounded-lg border p-3", internal ? "border-warning bg-warning-container/40" : fromCustomer ? "border-border bg-surface-low" : "border-primary/30 bg-selected")}>
                  <p className="flex flex-wrap items-center gap-2 text-label-sm text-muted-foreground">
                    {internal ? <><Lock aria-hidden="true" className="size-3.5" /> Internal note ·</> : null}
                    <strong className="text-foreground">{m.author}</strong>
                    {!internal ? <span>· {m.channel === "email" ? "Email" : "In app"}</span> : null}
                    <span>· <AdminTime iso={m.at} /></span>
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-body-md text-foreground">{m.body}</p>
                </li>
              );
            })}
          </ol>
          {!closed ? (
            <div className="flex flex-col gap-2 border-t border-border pt-3">
              <div role="radiogroup" aria-label="Message type" className="flex gap-2">
                {(["reply", "note"] as const).map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                    className={cn("min-h-11 rounded-full border border-border px-4 text-label-md", mode === m && "border-primary bg-selected text-selected-foreground")}>
                    {m === "reply" ? "Reply to customer" : "Internal note"}
                  </button>
                ))}
                {mode === "reply" && d.savedReplies.length > 0 ? (
                  <Select aria-label="Saved reply" placeholder="Saved reply…" value=""
                    onValueChange={(v) => {
                      const r = d.savedReplies.find((x) => x.id === v);
                      if (r) setBody(r.body.replaceAll("{name}", d.customer.name.split(" ")[0] ?? ""));
                    }}
                    options={d.savedReplies.map((r) => ({ value: r.id, label: r.title }))} className="ml-auto w-48" />
                ) : null}
              </div>
              <Textarea aria-label={mode === "reply" ? "Reply to customer" : "Internal note"} rows={4} value={body} onChange={(e) => setBody(e.target.value)}
                placeholder={mode === "reply" ? "The customer sees this in Help and by email." : "Only staff see notes."} />
              <Button className="self-end" disabled={!body.trim() || act.pending || ticket.pending} onClick={() => void send()}>
                <Send aria-hidden="true" className="size-4" /> {mode === "reply" ? "Send reply" : "Add note"}
              </Button>
            </div>
          ) : null}
        </section>

        <aside className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="customer-h" className="rounded-lg border border-border bg-card p-5">
            <h3 id="customer-h" className="text-title-md">Customer</h3>
            <p className="mt-1 text-body-md">{d.customer.name}</p>
            <p className="text-body-sm text-muted-foreground">Account {d.customer.status ?? "active"}{d.customer.otherTickets ? ` · ${d.customer.otherTickets} other requests` : ""}</p>
            {d.customer.riskFlags.length ? <div className="mt-2 flex flex-wrap gap-1">{d.customer.riskFlags.map((f) => <Badge key={f} variant="outline">{f.replaceAll("_", " ")}</Badge>)}</div> : null}
            {d.customer.moneySummary ? <p className="mt-2 text-body-sm text-muted-foreground">{d.customer.moneySummary}</p> : null}
            {d.customer.profileRoute ? <Link href={d.customer.profileRoute} className="mt-2 inline-flex min-h-11 items-center text-label-md text-primary hover:underline">Open customer profile</Link> : null}
          </section>
          {d.booking ? (
            <section aria-labelledby="booking-h" className="rounded-lg border border-border bg-card p-5">
              <h3 id="booking-h" className="text-title-md">Booking {d.booking.publicCode}</h3>
              <p className="mt-1 text-body-md">{d.booking.title}</p>
              <dl className="mt-2 grid grid-cols-2 gap-2 text-body-sm">
                <div><dt className="text-muted-foreground">Dates</dt><dd>{formatDateSpan(d.booking.startDate, d.booking.endDate)}</dd></div>
                <div><dt className="text-muted-foreground">Total</dt><dd className="tabular-nums">{formatCents(d.booking.totalCents)}</dd></div>
                <div><dt className="text-muted-foreground">Renter</dt><dd>{d.booking.renterName}</dd></div>
                <div><dt className="text-muted-foreground">Owner</dt><dd>{d.booking.ownerName}</dd></div>
              </dl>
              <Link href={`/admin/bookings?q=${encodeURIComponent(d.booking.publicCode ?? d.booking.id)}`} className="mt-2 inline-flex min-h-11 items-center text-label-md text-primary hover:underline">Open in Bookings</Link>
            </section>
          ) : null}
          {d.customer.recentBookings.length ? (
            <section aria-labelledby="recent-h" className="rounded-lg border border-border bg-card p-5">
              <h3 id="recent-h" className="text-title-md">Recent bookings</h3>
              <ul className="mt-2 flex flex-col gap-1 text-body-sm">
                {d.customer.recentBookings.map((b) => <li key={b.id}>{b.publicCode} · {b.title ?? "Rental"} · {b.status.replaceAll("_", " ")}</li>)}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>

      <Dialog open={dlg === "transfer"} onOpenChange={(o) => !o && setDlg(null)}>
        <DialogContent title={triage ? "Send to a team" : "Move to another queue"} description="The case keeps its conversation. A note records the move." footer={
          <>
            <Button variant="secondary" onClick={() => setDlg(null)}>Cancel</Button>
            <Button disabled={!target.queue || act.pending}
              onClick={() => void caseAction(c.queue === "triage" && supervisor ? "triage" : "transfer", { queue: target.queue, assignee: target.assignee || null }, note.trim() || null, "Case moved.")}>
              Move case
            </Button>
          </>
        }>
          <div className="flex flex-col gap-3">
            <Select aria-label="Queue" placeholder="Queue…" value={target.queue} onValueChange={(v) => setTarget((t) => ({ ...t, queue: v }))}
              options={d.queues.filter((q) => supervisor || !["triage", "escalations"].includes(q.id)).map((q) => ({ value: q.id, label: q.name }))} />
            {supervisor ? (
              <Select aria-label="Assign to" placeholder="Assign to (optional)…" value={target.assignee} onValueChange={(v) => setTarget((t) => ({ ...t, assignee: v }))}
                options={d.staff.map((m) => ({ value: m.userId, label: `${m.name} (${m.load}/${m.capacity})` }))} />
            ) : null}
            <Textarea aria-label="Note" rows={2} placeholder="Why (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dlg === "escalate"} onOpenChange={(o) => !o && setDlg(null)}>
        <DialogContent title="Ask a supervisor" description="The case moves to Escalations and a supervisor picks it up. The customer doesn't see this." footer={
          <>
            <Button variant="secondary" onClick={() => setDlg(null)}>Cancel</Button>
            <Button disabled={note.trim().length < 3 || act.pending} onClick={() => void caseAction("escalate", {}, note.trim(), "Sent to a supervisor.")}>Ask for help</Button>
          </>
        }>
          <Textarea aria-label="What do you need help with?" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What do you need help with?" />
        </DialogContent>
      </Dialog>

      <Dialog open={dlg === "refund"} onOpenChange={(o) => !o && setDlg(null)}>
        <DialogContent title="Refund this booking" description={`Your limit is ${d.refundLimitCents === null ? "unlimited" : formatCents(d.refundLimitCents)} per refund. Larger refunds go to a supervisor or an Admin for approval.`} footer={
          <>
            <Button variant="secondary" onClick={() => setDlg(null)}>Cancel</Button>
            <Button disabled={!(Number(amount) > 0) || note.trim().length < 3 || refund.pending} onClick={() => void requestRefund()}>Request refund</Button>
          </>
        }>
          <div className="flex flex-col gap-3">
            <Input type="number" min="0.01" step="0.01" aria-label="Refund amount (USD)" placeholder="Amount (USD)" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Textarea aria-label="Reason" rows={2} placeholder="Reason" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </DialogContent>
      </Dialog>

      {dlg === "resolve" ? (
        <ReasonCodeDialog open title="Resolve this case" description="The customer gets a one-tap satisfaction survey." confirmLabel="Resolve"
          reasonLabel="What fixed it" options={CAUSES} onCancel={() => setDlg(null)}
          onConfirm={(r) => void (async () => {
            if (await ticket.run({ p_ticket: c.id, p_action: "resolve", p_reason: r.note, p_code: r.code, p_payload: { cause: r.code } })) await done("Case resolved.");
          })()} />
      ) : null}
    </article>
  );
}
