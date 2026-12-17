"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CaseLine } from "@/components/staff-app/agent/my-work";
import type { StaffCase } from "@/components/staff-app/cases/types";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { Banner, EmptyNote, Kpi, Pill, SBtn, SCard, SCardHeader } from "@/components/staff-app/ui";
import { STREAMS } from "@/lib/staff/apps";
import { TEAM_LABEL, ago, dueLabel } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Hours = Record<string, { open: string; close: string } | null>;
type Overview = {
  openNow: boolean;
  timeZone: string;
  hours: Hours | null;
  onCall: string | null;
  streams: Array<{ id: string; open: number; triage: number; overdue: number; resolved: number }>;
  counts: { open: number; unassigned: number; overdue: number; mine: number; triage: number; escalated: number; approvals: number; satisfaction: number | null };
  queues: Array<{ id: string; name: string; team: string; open: number; overdue: number }>;
  attention: StaffCase[];
  escalations: StaffCase[];
  team: Array<{ userId: string; name: string | null; role: string; roleLabel: string; available: boolean; capacity: number; onCall: boolean; load: number }>;
  recent: Array<{ at: string; who: string | null; text: string; caseId: string; caseCode: string | null }>;
};

const DAYS = [["monday", "Mon"], ["tuesday", "Tue"], ["wednesday", "Wed"], ["thursday", "Thu"], ["friday", "Fri"], ["saturday", "Sat"], ["sunday", "Sun"]] as const;

function clock(t: string) {
  const [h = 0, m = 0] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

function hoursLine(o: Overview) {
  const days = DAYS.filter(([k]) => o.hours?.[k]);
  const first = days[0] ? o.hours?.[days[0][0]] : null;
  const zone = o.timeZone === "America/Chicago" ? "CT" : o.timeZone;
  const when = first ? `${days.map(([, d]) => d).join(", ")}, ${clock(first.open)}–${clock(first.close)} ${zone}` : "closed all week";
  return `Support hours: ${when}. ${o.openNow ? "Open now." : `Outside support hours: SLA timers are paused except for Urgent cases. On call: ${o.onCall ?? "nobody set"}.`}`;
}

/** Supervisor home (S1, prototype vDash): where support stands right now, with every count one click from its case list. */
export function SupervisorOverview() {
  const { frame } = useFrame();
  const rpc = useStaffRpc();
  const router = useRouter();
  const [o, setO] = useState<Overview | null>(null);
  const [now] = useState(() => Date.now());
  useEffect(() => { void rpc<Overview>("staff_support_overview").then(setO); }, [rpc]);
  const open = o?.openNow ?? frame?.supportOpen ?? true;
  const go = (href: string) => () => router.push(href);
  const mostOpen = Math.max(1, ...(o?.queues.map((q) => q.open) ?? []));
  const triage = o?.counts.triage ?? 0;
  const flow: Array<[string, string]> = [
    ["Users", "raise a request"],
    ["Triage", `${triage} waiting for a supervisor`],
    ["Teams", "work it in their queue"],
    ["Resolution", "sent back to users"],
  ];

  return (
    <>
      <StaffPageHeader title="Overview" sub={o ? hoursLine(o) : "Support hours"} />
      {o?.escalations.length ? (
        <SCard className="mb-4 border-warning">
          <SCardHeader title={`Agents asking for help (${o.escalations.length})`} />
          <ul className="divide-y divide-border">
            {o.escalations.map((c) => (
              <CaseLine key={c.id} c={c} now={now} open={open} href={`/supervisor/cases?case=${c.id}`}
                action={<span className="max-w-56 text-label-md text-muted-foreground">{c.escalatedBy}: {c.escalationReason}</span>} />
            ))}
          </ul>
        </SCard>
      ) : null}

      <ol aria-label="How cases move" className="mb-4 flex flex-wrap items-stretch gap-2">
        {flow.map(([step, note], i) => (
          <li key={step} className="flex items-center gap-2">
            {i ? <span aria-hidden="true" className="text-muted-foreground">→</span> : null}
            <div className="rounded-staff-card border border-border bg-card px-3 py-2 shadow-staff">
              <b className="block text-label-lg">{step}</b>
              <span className="text-label-md text-muted-foreground">{note}</span>
            </div>
          </li>
        ))}
      </ol>

      {triage > 0 ? (
        <div className="mb-4">
          <Banner tone="blue" actions={<SBtn variant="primary" onClick={go("/supervisor/triage")}>Go to triage</SBtn>}>
            <b>{triage} new {triage === 1 ? "case" : "cases"} waiting for triage.</b> Send each one to the right team.
          </Banner>
        </div>
      ) : null}

      <div className="mb-4 grid gap-3 lg:grid-cols-3">
        {STREAMS.map((s, n) => {
          const x = o?.streams.find((y) => y.id === s.id);
          return (
            <SCard key={s.id} className="p-4">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-selected text-title-md text-selected-foreground">{n + 1}</span>
                <div className="min-w-0">
                  <h2 className="text-title-md"><Link href={`/supervisor/cases?stream=${s.id}`} className="hover:underline">{s.label}</Link></h2>
                  <p className="text-label-md text-muted-foreground">{s.sub}</p>
                </div>
              </div>
              <dl className="mt-3 grid grid-cols-4 gap-2">
                {([
                  ["open", x?.open, `/supervisor/cases?stream=${s.id}`, ""],
                  ["in triage", x?.triage, "/supervisor/triage", "text-info"],
                  ["overdue", x?.overdue, `/supervisor/cases?stream=${s.id}&view=overdue`, "text-destructive"],
                  ["resolved", x?.resolved, `/supervisor/cases?stream=${s.id}&view=resolved`, "text-success"],
                ] as const).map(([label, count, href, tone]) => (
                  <div key={label} className="flex flex-col-reverse">
                    <dt className="text-label-sm text-muted-foreground">{label}</dt>
                    <dd className={cn("text-headline-md tabular-nums", tone)}><Link href={href} className="hover:underline">{count ?? "—"}</Link></dd>
                  </div>
                ))}
              </dl>
            </SCard>
          );
        })}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Kpi label="Open cases" value={o?.counts.open ?? "—"} onClick={go("/supervisor/cases")} />
        <Kpi label="Unassigned" value={o?.counts.unassigned ?? "—"} onClick={go("/supervisor/cases?view=unassigned")} />
        <Kpi label="Overdue" value={o?.counts.overdue ?? "—"} onClick={go("/supervisor/cases?view=overdue")} />
        <Kpi label="Approvals & appeals" value={o?.counts.approvals ?? "—"} onClick={go("/supervisor/approvals")} />
        <Kpi label="Assigned to me" value={o?.counts.mine ?? "—"} onClick={go("/supervisor/cases?view=mine")} />
        <Kpi label="Satisfaction" value={<>{o?.counts.satisfaction ?? "—"}<span className="text-body-md text-muted-foreground"> / 5</span></>} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <SCard>
          <SCardHeader title="Open by queue" />
          {!o ? <EmptyNote>Loading…</EmptyNote> : (
            <ul className="divide-y divide-border">
              {o.queues.map((q) => (
                <li key={q.id} className="flex items-center gap-3 px-4 py-2.5">
                  <Link href={q.id === "triage" ? "/supervisor/triage" : `/supervisor/cases?queue=${q.id}`} className="min-w-0 flex-1 hover:underline">
                    <span className="block truncate text-label-lg">{q.name}</span>
                    <span className="block text-label-sm text-muted-foreground">{TEAM_LABEL[q.team] ?? q.team}</span>
                  </Link>
                  <progress value={q.open} max={mostOpen} aria-label={`${q.name} open cases`} className="h-1.5 w-24 shrink-0 accent-primary" />
                  <span className="flex min-w-12 shrink-0 items-center justify-end gap-2 tabular-nums">
                    <b>{q.open}</b>
                    {q.overdue ? <Pill tone="red">{q.overdue} overdue</Pill> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SCard>
        <SCard>
          <SCardHeader title="Needs attention" />
          {!o ? <EmptyNote>Loading…</EmptyNote> : o.attention.length ? (
            <ul className="divide-y divide-border">
              {o.attention.map((c) => {
                const due = dueLabel(c, now, open);
                return (
                  <li key={c.id}>
                    <Link href={`/supervisor/cases?case=${c.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-surface-low">
                      <span className="min-w-0">
                        <span className="block truncate text-label-lg">{c.publicCode} · {c.subject}</span>
                        <span className="block truncate text-label-md text-muted-foreground">{c.queueName} · {c.assigneeName ?? "Unassigned"}</span>
                      </span>
                      <span className={cn("shrink-0 text-label-md", due.tone === "late" ? "text-destructive" : "text-warning-foreground")}>{due.text}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : <EmptyNote>Nothing is close to its deadline.</EmptyNote>}
        </SCard>
        <SCard>
          <SCardHeader title="Team right now" aside={<Link href="/supervisor/team" className="text-label-md text-primary hover:underline">Open team</Link>} />
          {!o ? <EmptyNote>Loading…</EmptyNote> : (
            <ul className="divide-y divide-border">
              {o.team.filter((p) => p.role !== "super_admin").map((p) => (
                <li key={p.userId} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span className="flex min-w-0 items-center gap-2 text-label-lg">
                    <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", p.available ? "bg-success" : "bg-surface-highest")} />
                    <span className="sr-only">{p.available ? "Available:" : "Away:"}</span>
                    <span className="truncate">{p.name}</span>
                    <span className="truncate text-label-sm font-normal text-muted-foreground">{p.roleLabel}{p.onCall ? " · on call" : ""}</span>
                  </span>
                  <span className="shrink-0 text-body-md tabular-nums">{p.load} / {p.capacity}</span>
                </li>
              ))}
            </ul>
          )}
        </SCard>
        <SCard>
          <SCardHeader title="Recent activity" aside={<Link href="/supervisor/activity" className="text-label-md text-primary hover:underline">Activity log</Link>} />
          {!o ? <EmptyNote>Loading…</EmptyNote> : o.recent.length ? (
            <ul className="divide-y divide-border">
              {o.recent.map((r, i) => (
                <li key={i} className="flex items-start justify-between gap-3 px-4 py-2.5 text-body-md">
                  <Link href={`/supervisor/cases?case=${r.caseId}`} className="min-w-0 hover:underline"><b>{r.who ?? "System"}</b> {r.text} <span className="text-muted-foreground">({r.caseCode})</span></Link>
                  <span className="shrink-0 text-label-sm whitespace-nowrap text-muted-foreground">{ago(r.at, now)}</span>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>No activity yet.</EmptyNote>}
        </SCard>
      </div>
    </>
  );
}
