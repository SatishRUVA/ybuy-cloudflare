"use client";

import { ArrowRight, CircleDot, Headphones, Moon } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { hasRole } from "@/lib/staff/roles";
import { useStaffAction } from "@/components/portal/use-staff-action";
import { useStaffData } from "@/components/portal/use-staff-data";
import { SlaChip } from "./sla-chip";
import { STREAM_LABEL, type CaseSummary, type Overview } from "./types";

const card = "rounded-lg border border-border bg-card p-5";

function CaseLine({ c, openNow, note }: { c: CaseSummary; openNow: boolean; note?: string | null }) {
  return (
    <li>
      <Link href={`/admin/cases?case=${c.id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 hover:underline">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label-lg text-foreground">{c.publicCode ?? "Case"} · {c.subject}</span>
          <span className="block text-body-sm text-muted-foreground">
            {note ?? `${c.queueName} · ${c.assigneeName ?? "Unassigned"}`}
          </span>
        </span>
        <SlaChip c={c} supportOpen={openNow} />
      </Link>
    </li>
  );
}

/** Support overview for every staff role: the three streams, counts, what's due and the team. */
export function SupportOverview() {
  const { data, loading, error, refresh } = useStaffData<Overview>("staff_support_overview");
  const availability = useStaffAction("staff_set_available");
  if (loading && !data) return <Skeleton className="h-96 w-full" />;
  if (error || !data) return <Banner tone="error" title={error ?? "Support overview is unavailable."} action={<Button size="sm" onClick={() => void refresh()}>Try again</Button>} />;

  const supervisor = hasRole(data.role, "supervisor");
  const tiles: Array<[string, number | string, string]> = [
    ["Open cases", data.counts.open, "/admin/cases"],
    ["Assigned to me", data.counts.mine, "/admin/cases?view=mine"],
    ["Unassigned", data.counts.unassigned, "/admin/cases?view=unassigned"],
    ["Overdue", data.counts.overdue, "/admin/cases?view=overdue"],
    ...(supervisor ? ([["Approvals", data.counts.approvals, "/admin/approvals"]] as Array<[string, number, string]>) : []),
  ];

  async function setAvailable(available: boolean) {
    if (await availability.run({ p_available: available })) {
      toast.success(available ? "You're available for new cases." : "You won't get new cases.");
      await refresh();
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <p className="flex items-center gap-2 text-body-md">
          {data.openNow ? <CircleDot aria-hidden="true" className="size-5 text-success" /> : <Moon aria-hidden="true" className="size-5 text-muted-foreground" />}
          {data.openNow
            ? "Support is open now."
            : `Support is closed. Timers are paused except for urgent cases.${data.onCall ? ` On call: ${data.onCall}.` : ""}`}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={availability.pending} onClick={() => void setAvailable(true)}>I&apos;m available</Button>
          <Button size="sm" variant="ghost" disabled={availability.pending} onClick={() => void setAvailable(false)}>Pause new cases</Button>
        </div>
      </div>

      {supervisor && data.counts.triage > 0 ? (
        <Banner
          tone="info"
          title={`${data.counts.triage} new ${data.counts.triage === 1 ? "case is" : "cases are"} waiting for triage`}
          description="Send each one to the right team."
          action={<Button asChild size="sm"><Link href="/admin/triage">Go to triage</Link></Button>}
        />
      ) : null}

      <section aria-label="Streams" className="grid gap-4 md:grid-cols-3">
        {data.streams.map((s) => (
          <Link key={s.id} href={`/admin/cases?stream=${s.id}`} className={`${card} flex flex-col gap-3 hover:border-primary`}>
            <span>
              <span className="block text-title-md text-foreground">{STREAM_LABEL[s.id].title}</span>
              <span className="block text-body-sm text-muted-foreground">{STREAM_LABEL[s.id].detail}</span>
            </span>
            <dl className="grid grid-cols-4 gap-2 text-center">
              {[["open", s.open + (s.id === "disputes" ? s.disputesOpen : 0)], ["in triage", s.triage], ["overdue", s.overdue], ["resolved", s.resolved]].map(([label, n]) => (
                <div key={label}>
                  <dd className="text-title-lg tabular-nums text-foreground">{n}</dd>
                  <dt className="text-body-sm text-muted-foreground">{label}</dt>
                </div>
              ))}
            </dl>
          </Link>
        ))}
      </section>

      <section aria-label="Counts" className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles.map(([label, n, href]) => (
          <Link key={label} href={href} className={`${card} flex flex-col gap-1 hover:border-primary`} data-testid={`tile-${label}`}>
            <span className="text-label-md text-muted-foreground">{label}</span>
            <span className="text-headline-md tabular-nums text-foreground">{n}</span>
          </Link>
        ))}
      </section>

      {supervisor && data.escalations.length > 0 ? (
        <section aria-labelledby="escalations-h" className={`${card} border-warning`}>
          <h2 id="escalations-h" className="text-title-lg">Agents asking for help ({data.escalations.length})</h2>
          <ul className="mt-2 divide-y divide-border">
            {data.escalations.map((c) => (
              <CaseLine key={c.id} c={c} openNow={data.openNow} note={`${c.escalatedBy ?? "An agent"}: ${c.escalationReason ?? ""}`} />
            ))}
          </ul>
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="attention-h" className={card}>
          <h2 id="attention-h" className="text-title-lg">Needs attention</h2>
          {data.attention.length === 0 ? (
            <p className="mt-2 text-body-md text-muted-foreground">Nothing is close to its deadline.</p>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {data.attention.map((c) => <CaseLine key={c.id} c={c} openNow={data.openNow} />)}
            </ul>
          )}
        </section>
        <section aria-labelledby="queues-h" className={card}>
          <h2 id="queues-h" className="text-title-lg">Open by queue</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {data.queues.filter((q) => supervisor || !["triage", "escalations"].includes(q.id)).map((q) => (
              <li key={q.id}>
                <Link href={`/admin/cases?queue=${q.id}`} className="flex min-h-11 items-center justify-between gap-3 hover:underline">
                  <span className="text-body-md">{q.name}</span>
                  <span className="flex items-center gap-2 text-label-md tabular-nums">
                    {q.overdue > 0 ? <span className="rounded-full bg-destructive-container px-2 text-destructive-foreground">{q.overdue} overdue</span> : null}
                    {q.open}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="team-h" className={card}>
          <div className="flex items-center justify-between">
            <h2 id="team-h" className="text-title-lg">Team right now</h2>
            {supervisor ? <Link href="/admin/team" className="inline-flex min-h-11 items-center gap-1 text-label-md text-primary hover:underline">Team <ArrowRight aria-hidden="true" className="size-4" /></Link> : null}
          </div>
          <ul className="mt-2 flex flex-col gap-2">
            {data.team.map((m) => (
              <li key={m.userId} className="flex min-h-11 items-center justify-between gap-3 text-body-md">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={m.available ? "size-2.5 rounded-full bg-success" : "size-2.5 rounded-full bg-border"} />
                  <span>{m.name} <span className="text-body-sm text-muted-foreground">{m.roleLabel}{m.onCall ? " · on call" : ""}{m.available ? "" : " · away"}</span></span>
                </span>
                <span className="tabular-nums">{m.load} / {m.capacity}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="flow-h" className={card}>
          <h2 id="flow-h" className="text-title-lg">How cases move</h2>
          <ol className="mt-3 flex flex-col gap-3 text-body-md">
            <li className="flex gap-3"><Headphones aria-hidden="true" className="size-5 shrink-0 text-primary" />Customers write from Help, the help chat or a call back request.</li>
            <li className="flex gap-3"><span aria-hidden="true" className="w-5 text-center text-primary">→</span>Routing rules pick a queue. Risky cases go to triage for a supervisor first.</li>
            <li className="flex gap-3"><span aria-hidden="true" className="w-5 text-center text-primary">→</span>The team replies; the customer sees it in Help and by email.</li>
          </ol>
        </section>
      </div>
      {availability.error ? <Banner tone="error" title={availability.error} /> : null}
    </div>
  );
}
