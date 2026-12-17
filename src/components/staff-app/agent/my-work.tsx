"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { StaffCase } from "@/components/staff-app/cases/types";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { Banner, EmptyNote, Kpi, KpiRow, Pill, SBtn, SCard, SCardHeader } from "@/components/staff-app/ui";
import { PRIORITY_LABEL, PRIORITY_TONE, STAGE_LABEL, STAGE_TONE, TEAM_LABEL, ago, dueLabel } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type MyWork = {
  counts: { mine: number; dueSoon: number; waiting: number; awaitingApproval: number };
  next: StaffCase | null;
  mine: StaffCase[];
  unassigned: StaffCase[];
  unassignedCount: number;
  announcements: Array<{ id: string; title: string | null; body: string; by: string; endsAt: string }>;
  me: { name: string; team: string; available: boolean };
};

/** Agent home (A1–A4, X14). */
export function MyWork() {
  const { frame, reload } = useFrame();
  const rpc = useStaffRpc();
  const router = useRouter();
  const [w, setW] = useState<MyWork | null>(null);
  const now = Date.now();
  const load = useCallback(async () => setW(await rpc<MyWork>("staff_my_work")), [rpc]);
  useEffect(() => { void load(); }, [load]);

  async function take(c: StaffCase, open: boolean) {
    const r = await rpc("staff_case_action", { p_ticket: c.id, p_action: "assign", p_payload: {}, p_reason: null });
    if (!r) return;
    toast.success(`${c.publicCode} is assigned to you.`);
    reload();
    if (open) router.push(`/support/cases?case=${c.id}`);
    else void load();
  }

  const sub = w ? `${w.me.name} · ${TEAM_LABEL[w.me.team] ?? w.me.team} · ${w.me.available ? "available" : "away"}. You see cases assigned to you and unassigned cases in your team’s queues.` : undefined;
  return (
    <>
      <StaffPageHeader title="My work" sub={sub} />
      {w?.announcements.map((a) => (
        <div key={a.id} className="mb-3"><Banner tone="blue"><b>{a.title ?? a.by}:</b> {a.body} <span className="text-label-sm text-muted-foreground">· {a.by}</span></Banner></div>
      ))}
      <KpiRow>
        <Kpi label="Assigned to me" value={w?.counts.mine ?? "—"} note="open cases" onClick={() => router.push("/support/cases?view=mine")} />
        <Kpi label="Due soon or overdue" value={w?.counts.dueSoon ?? "—"} note="within 2 support hours" />
        <Kpi label="Waiting on customers" value={w?.counts.waiting ?? "—"} note="timer paused" onClick={() => router.push("/support/cases?view=waiting")} />
        <Kpi label="My decisions awaiting approval" value={w?.counts.awaitingApproval ?? "—"} note="a supervisor approves these" />
      </KpiRow>
      <SCard className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <h2 className="text-title-md">Next case</h2>
          <p className="text-body-md text-muted-foreground">
            {w?.next ? <>Oldest unassigned case in your team’s queues: <b className="text-foreground">{w.next.publicCode}</b> · {w.next.subject} ({w.next.queueName}, {ago(w.next.createdAt, now)})</>
              : w ? "No unassigned cases in your team’s queues." : "Loading…"}
          </p>
        </div>
        {w?.next ? <SBtn variant="primary" onClick={() => void take(w.next!, true)}>Assign {w.next.publicCode} to me and open it</SBtn> : null}
      </SCard>
      <div className="grid gap-4 lg:grid-cols-2">
        <SCard>
          <SCardHeader title="My cases, by deadline" />
          {!w ? <EmptyNote>Loading…</EmptyNote> : w.mine.length ? (
            <ul className="divide-y divide-border">{w.mine.map((c) => <CaseLine key={c.id} c={c} now={now} open={frame?.supportOpen ?? true} />)}</ul>
          ) : <EmptyNote>Nothing assigned to you.</EmptyNote>}
        </SCard>
        <SCard>
          <SCardHeader title={`Unassigned in my team (${w?.unassignedCount ?? 0})`} />
          {!w ? <EmptyNote>Loading…</EmptyNote> : w.unassigned.length ? (
            <ul className="divide-y divide-border">
              {w.unassigned.map((c) => (
                <CaseLine key={c.id} c={c} now={now} open={frame?.supportOpen ?? true}
                  action={<SBtn size="sm" onClick={() => void take(c, false)}>Assign to me</SBtn>} />
              ))}
            </ul>
          ) : <EmptyNote>None.</EmptyNote>}
        </SCard>
      </div>
    </>
  );
}

export function CaseLine({ c, now, open, action, href }: { c: StaffCase; now: number; open: boolean; action?: React.ReactNode; href?: string }) {
  const due = dueLabel(c, now, open);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <Link href={href ?? `/support/cases?case=${c.id}`} className="min-w-0 flex-1 hover:underline-offset-2">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-label-lg"><span className="text-muted-foreground">{c.publicCode}</span> · {c.subject}</span>
          <span className={cn("shrink-0 text-label-md", due.tone === "late" ? "text-destructive" : "text-muted-foreground")}>{due.text}</span>
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-label-md text-muted-foreground">
          <Pill tone={STAGE_TONE[c.stage]}>{STAGE_LABEL[c.stage]}</Pill>
          {c.priority !== "normal" ? <Pill tone={PRIORITY_TONE[c.priority]}>{PRIORITY_LABEL[c.priority]}</Pill> : null}
          {c.queueName}
        </span>
      </Link>
      {action}
    </li>
  );
}
