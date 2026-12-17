"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { Chip, EmptyNote, Field, Pill, SBtn, SSelect, useModal } from "@/components/staff-app/ui";
import { STREAMS } from "@/lib/staff/apps";
import { PRIORITY_LABEL, PRIORITY_TONE, STAGE_LABEL, STAGE_TONE, TEAM_LABEL, TYPE_LABEL, dueLabel } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";
import { CaseDetailView } from "./case-detail";
import type { Run } from "./case-actions";
import type { CaseCounts, CaseDetail, StaffCase } from "./types";

type View = keyof CaseCounts | "triage" | "escalated";
const AGENT_VIEWS: Array<[View, string]> = [
  ["all_open", "All open"], ["mine", "Mine"], ["overdue", "Overdue"], ["high", "High priority"],
  ["waiting", "Waiting"], ["resolved", "Resolved & closed"], ["unassigned", "Unassigned in my team"],
];
const SUPERVISOR_VIEWS: Array<[View, string]> = [
  ["all_open", "All open"], ["mine", "Mine"], ["unassigned", "Unassigned"], ["overdue", "Overdue"], ["high", "High priority"],
  ["waiting", "Waiting"], ["resolved", "Resolved & closed"],
];

/** Cases (A5, A6) with the case screen beside the list. URL: ?view=&queue=&stream=&q=&case= */
export function CasesWorkspace({ supervisor = false }: { supervisor?: boolean }) {
  const { frame, reload } = useFrame();
  const rpc = useStaffRpc();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = (params.get("view") as View | null) ?? "all_open";
  const queue = params.get("queue") ?? "";
  const stream = params.get("stream") ?? "";
  const q = params.get("q") ?? "";
  const sel = params.get("case");
  const [items, setItems] = useState<StaffCase[] | null>(null);
  const [counts, setCounts] = useState<CaseCounts | null>(null);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const modal = useModal();
  const setParam = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [params, pathname, router]);

  const loadList = useCallback(async () => {
    const r = await rpc<{ items: StaffCase[]; counts: CaseCounts }>("staff_cases", {
      p_view: view, p_queue: stream ? `stream:${stream}` : queue || null, p_search: q || null,
    });
    if (r) { setItems(r.items); setCounts(r.counts); setNow(Date.now()); } else setItems([]);
  }, [rpc, view, queue, stream, q]);

  const loadDetail = useCallback(async () => {
    if (!sel) { setDetail(null); return; }
    const r = await rpc<CaseDetail>("staff_case_detail", { p_ticket: sel });
    setDetail(r);
  }, [rpc, sel]);

  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);
  useEffect(() => {
    const t = window.setInterval(() => { void loadList(); }, 60_000);
    return () => window.clearInterval(t);
  }, [loadList]);

  const run: Run = useCallback(async (name, action, payload = {}, reason = null, done) => {
    if (!sel) return false;
    const r = await rpc<{ ok: boolean }>(name, { p_ticket: sel, p_action: action, p_payload: payload, p_reason: reason });
    if (!r) return false;
    if (done) toast.success(done);
    await Promise.all([loadDetail(), loadList()]);
    reload();
    return true;
  }, [rpc, sel, loadDetail, loadList, reload]);

  const views = supervisor ? SUPERVISOR_VIEWS : AGENT_VIEWS;
  const queueInfo = frame?.queues.find((x) => x.id === queue);
  const streamInfo = STREAMS.find((s) => s.id === stream);
  const title = queueInfo?.name ?? streamInfo?.label ?? (supervisor ? "All cases" : "Cases");
  const sub = queueInfo ? `Cases in ${queueInfo.name}.` : streamInfo ? `Every open case in the ${streamInfo.label.toLowerCase()} stream.` : "Help & support, tech issues and disputes";
  const supportOpen = frame?.supportOpen ?? true;

  const rows = useMemo(() => items ?? [], [items]);
  const ids = useMemo(() => rows.filter((c) => picked.has(c.id)).map((c) => c.id), [rows, picked]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function bulk(action: "assign" | "transfer" | "priority", payload: Record<string, unknown>, reason: string | null) {
    const r = await rpc<{ done: number; failed: number }>("staff_cases_bulk", { p_tickets: ids, p_action: action, p_payload: payload, p_reason: reason });
    if (!r) return false;
    toast.success(`${action === "transfer" ? "Moved" : "Updated"} ${r.done} ${r.done === 1 ? "case" : "cases"}${r.failed ? `, ${r.failed} couldn’t be changed` : ""}.`);
    setPicked(new Set());
    await Promise.all([loadList(), loadDetail()]);
    reload();
  }

  const nCases = `${ids.length} ${ids.length === 1 ? "case" : "cases"}`;

  async function bulkAssign() {
    const team = await rpc<{ people: Array<{ userId: string; name: string | null; role: string; status: string; team: string; load: number; capacity: number; available: boolean }> }>("staff_team_overview");
    const people = (team?.people ?? []).filter((p) => p.role !== "super_admin" && p.status === "active");
    modal.open({
      title: `Assign ${nCases}`,
      body: (
        <Field label="Assign to">
          <SSelect name="to" defaultValue={people.find((p) => p.available)?.userId}>
            {people.map((p) => <option key={p.userId} value={p.userId}>{p.name} · {TEAM_LABEL[p.team] ?? p.team} · {p.load}/{p.capacity}{p.available ? "" : " · away"}</option>)}
          </SSelect>
        </Field>
      ),
      what: ["Each selected case is assigned to that person.", "Each change is saved on the case and in the activity log.", "The customers aren’t messaged."],
      confirm: "Assign",
      onConfirm: (f) => bulk("assign", { assignee: String(f.get("to")) }, "Assigned in bulk"),
    });
  }

  function bulkTransfer() {
    modal.open({
      title: `Transfer ${nCases}`,
      body: (
        <>
          <Field label="Move to queue">
            <SSelect name="queue">{frame?.queues.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</SSelect>
          </Field>
          <Field label="Reason">
            <SSelect name="why" defaultValue="Wrong queue">
              {["Wrong queue", "Rebalancing workload", "Other"].map((r) => <option key={r} value={r}>{r}</option>)}
            </SSelect>
          </Field>
          <label className="flex items-center gap-2 text-body-md"><input type="checkbox" name="notify" />Tell customers</label>
        </>
      ),
      what: ["Each selected case moves to that queue and keeps its priority.", "Cases lose their current assignee and wait for the team.", "If you tick the box, each customer is told the team and when to expect a reply.", "Each move is saved on the case and in the activity log."],
      confirm: "Transfer",
      onConfirm: (f) => bulk("transfer", { queue: String(f.get("queue")), notify: f.get("notify") === "on" }, `Transferred in bulk: ${String(f.get("why") ?? "")}`),
    });
  }

  function bulkPriority() {
    modal.open({
      title: `Set priority on ${nCases}`,
      body: (
        <Field label="Priority">
          <SSelect name="priority" defaultValue="high">
            {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </SSelect>
        </Field>
      ),
      what: ["Each selected case gets that priority.", "Cases that haven’t had a first reply get new due times.", "Each change is saved on the case and in the activity log."],
      confirm: "Save",
      onConfirm: (f) => bulk("priority", { priority: String(f.get("priority")) }, "Priority set in bulk"),
    });
  }

  return (
    <>
      <StaffPageHeader
        title={title}
        sub={<>{sub}{q ? <> · results for “{q}” <SBtn size="sm" onClick={() => setParam({ q: null })}>Clear</SBtn></> : null}</>}
        actions={
          <SSelect aria-label="Queue" className="w-auto min-w-44" value={queue} onChange={(e) => setParam({ queue: e.target.value || null, stream: null, case: null })}>
            <option value="">All queues</option>
            {frame?.queues.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </SSelect>
        }
      />
      <div className="mb-3 hidden flex-wrap gap-2 sm:flex" role="group" aria-label="Views">
        {views.map(([v, label]) => (
          <Chip key={v} pressed={view === v} count={counts?.[v as keyof CaseCounts]} onClick={() => setParam({ view: v === "all_open" ? null : v, case: null })}>{label}</Chip>
        ))}
      </div>
      <SSelect aria-label="View" className="mb-3 sm:hidden" value={view} onChange={(e) => setParam({ view: e.target.value, case: null })}>
        {views.map(([v, label]) => <option key={v} value={v}>{label} ({counts?.[v as keyof CaseCounts] ?? 0})</option>)}
      </SSelect>

      <div className={cn("grid gap-4", sel ? "md:grid-cols-case-split" : "md:grid-cols-case-split")}>
        <div className={cn("min-w-0 self-start overflow-hidden rounded-staff-card border border-border bg-card shadow-staff", sel && "hidden md:block")}>
          {supervisor && ids.length ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-selected px-4 py-2" role="group" aria-label="Bulk actions">
              <span className="text-label-lg text-selected-foreground">{ids.length} selected</span>
              <SBtn size="sm" onClick={() => void bulkAssign()}>Assign</SBtn>
              <SBtn size="sm" onClick={bulkTransfer}>Transfer</SBtn>
              <SBtn size="sm" onClick={bulkPriority}>Set priority</SBtn>
              <SBtn size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</SBtn>
            </div>
          ) : null}
          {items === null ? <EmptyNote>Loading cases…</EmptyNote> : rows.length === 0 ? <EmptyNote>No cases in this view.</EmptyNote> : (
            <ul aria-label="Cases" className="divide-y divide-border">
              {rows.map((c) => {
                const due = dueLabel(c, now, supportOpen);
                const on = c.id === sel;
                return (
                  <li key={c.id} className="flex items-stretch">
                    {supervisor ? (
                      <label className="flex shrink-0 items-center pl-4">
                        <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.publicCode}`} />
                      </label>
                    ) : null}
                    <button type="button" aria-current={on ? "true" : undefined} onClick={() => setParam({ case: c.id })}
                      className={cn("block min-w-0 flex-1 border-l-2 px-4 py-3 text-left hover:bg-surface-low", on ? "border-primary bg-selected" : "border-transparent")}>
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="text-label-md text-muted-foreground"><b className="text-foreground/80">{c.publicCode}</b> · {TYPE_LABEL[c.caseType] ?? c.caseType}</span>
                        <span className={cn("text-label-md", due.tone === "late" ? "text-destructive" : "text-muted-foreground")}>{due.text}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-label-lg">{c.subject}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-1.5 text-label-md text-muted-foreground">
                        <Pill tone={STAGE_TONE[c.stage]}>{STAGE_LABEL[c.stage] ?? c.stage}</Pill>
                        {c.priority !== "normal" ? <Pill tone={PRIORITY_TONE[c.priority]}>{PRIORITY_LABEL[c.priority]}</Pill> : null}
                        {c.sameBooking.length ? <Pill tone="amber">Same booking</Pill> : null}
                        {c.legalHold ? <Pill tone="red">Legal hold</Pill> : null}
                        <span>{c.queueName} · {c.assigneeName ?? "Unassigned"}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {sel ? (
          detail ? (
            <CaseDetailView d={detail} run={run} onBack={() => setParam({ case: null })} onOpen={(id) => setParam({ case: id })} onChanged={() => { void Promise.all([loadDetail(), loadList()]).then(reload); }} />
          ) : (
            <div className="rounded-staff-card border border-border bg-card p-10 text-center text-muted-foreground shadow-staff">Loading case…</div>
          )
        ) : (
          <div className="hidden rounded-staff-card border border-border bg-card p-10 text-center text-body-md text-muted-foreground shadow-staff md:block">
            Choose a case to see the conversation, evidence and actions.
          </div>
        )}
      </div>
      {modal.node}
    </>
  );
}
