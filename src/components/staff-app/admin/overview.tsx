"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Bar, DAY_NAMES, money0, time12 } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Kpi, Pill, SBtn, SCard, SCardHeader, STextarea, useModal, type Tone } from "@/components/staff-app/ui";
import { ago } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Hours = Record<string, { open: string; close: string } | null>;
type Overview = {
  members: number; open: number; overdue: number; staffAvailable: number; staffTotal: number; canApprove: number; takeRateBps: number;
  marketplace: { ownerFeeBps: number; renterFeeBps: number; minPhotos: number; maxPhotos: number; requestHours: number };
  hours: Hours; timeZone: string; triageMode: string;
  days: Array<{ day: string; count: number }>;
  queues: Array<{ id: string; name: string; team: string; open: number; skilled: number; availableSkilled: number; supervisorOnly: boolean }>;
  changes: Array<{ id: number; action: string; at: string; who: string | null; reason: string | null; entityId: string | null }>;
};
type Request = { id: string; code: string; kind: string; title: string; why: string; from: string; createdAt: string; status: string };

const KIND: Record<string, string> = { policy: "Policy change", setting: "Setting change", bug: "Bug or system issue" };
const STATUS: Record<string, [string, Tone]> = { sent: ["Sent", "blue"], in_progress: ["In progress", "amber"], done: ["Done", "green"], declined: ["Declined", "red"] };
const TRIAGE: Record<string, string> = { unclear: "Only unclear cases", all: "All cases", off: "Off" };
const CHANGE: Record<string, string> = {
  support_hours_changed: "Changed support hours", case_rules_changed: "Changed case rules", holiday_saved: "Changed support holidays",
  category_routes_saved: "Changed where new cases go", queue_saved: "Changed a queue", routing_rule_saved: "Changed a routing rule",
  staff_member_updated: "Changed a staff member", staff_admin_invited: "Invited a staff member", staff_access_changed: "Changed a staff member’s access",
  saved_reply_saved: "Changed saved replies", template_saved: "Published a message template",
};
const WEEK = [["monday", 1], ["tuesday", 2], ["wednesday", 3], ["thursday", 4], ["friday", 5], ["saturday", 6], ["sunday", 0]] as const;
const percent = (bps: number) => `${bps / 100}%`;

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3 border-b border-border py-2 text-body-md last:border-b-0"><span>{label}</span><b className="text-right">{value}</b></div>;
}

/** Admin home (D1, prototype vAdminHome): how the marketplace and support are doing, and requests from support. */
export function AdminOverview() {
  const rpc = useStaffRpc();
  const router = useRouter();
  const modal = useModal();
  const [o, setO] = useState<Overview | null>(null);
  const [requests, setRequests] = useState<Request[]>([]);
  const [idCheckOverCents, setIdCheckOverCents] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => {
    setO(await rpc<Overview>("staff_admin_overview"));
    setRequests((await rpc<{ items: Request[] }>("staff_admin_requests_list", {}, { quiet: true }))?.items ?? []);
    const marketplace = await rpc<{ config?: { idCheckOverCents?: number } }>("staff_admin_console_data", { p_view: "listing-rules" }, { quiet: true });
    setIdCheckOverCents(marketplace?.config?.idCheckOverCents ?? null);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);

  const risk = (q: Overview["queues"][number]) => (q.supervisorOnly ? "" : q.skilled < 2 ? `Only ${q.skilled} skilled person` : q.availableSkilled === 0 ? "No one skilled is available now" : "");
  const atRisk = o?.queues.filter((q) => risk(q)).length ?? 0;
  const mostOpen = Math.max(1, ...(o?.queues.map((q) => q.open) ?? []));
  const maxDay = Math.max(1, ...(o?.days.map((d) => d.count) ?? []));
  const open = requests.filter((r) => r.status !== "done" && r.status !== "declined");
  const days = o ? WEEK.filter(([k]) => o.hours[k]) : [];
  const first = days[0] && o ? o.hours[days[0][0]] : null;
  const go = (href: string) => () => router.push(href);

  function markDone(r: Request) {
    modal.open({
      title: `Mark ${r.code} as done`,
      body: (
        <>
          <p className="text-body-md">{r.title}</p>
          <Field label={`Reply to ${r.from}`}><STextarea name="reply" rows={2} required minLength={3} maxLength={1000} /></Field>
        </>
      ),
      what: [`${r.from} gets an alert with your reply.`, "The request shows as Done for them and for you.", "Your reply is saved in the activity log."],
      confirm: "Mark done",
      onConfirm: async (f) => {
        const ok = await rpc("staff_admin_request_done", { p_id: r.id, p_reply: String(f.get("reply") ?? "").trim() });
        if (!ok) return false;
        toast.success("Done.");
        void load();
      },
    });
  }

  const W0 = 560;
  const H0 = 150;
  const bw = W0 / 14;

  return (
    <>
      <StaffPageHeader title="Overview" sub="How the marketplace and the support team are doing. Admins change settings here; they don’t work on cases." />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Members" value={o ? o.members.toLocaleString("en-US") : "—"} onClick={go("/admin/accounts")} />
        <Kpi label="Open cases" value={o?.open ?? "—"} />
        <Kpi label="Overdue" value={<span className={cn(o?.overdue && "text-destructive")}>{o?.overdue ?? "—"}</span>} />
        <Kpi label="Staff available now" value={o ? `${o.staffAvailable} / ${o.staffTotal}` : "—"} onClick={go("/admin/staff")} />
        <Kpi label="Queues at risk" value={<span className={cn(atRisk > 0 && "text-warning-foreground")}>{o ? atRisk : "—"}</span>} onClick={go("/admin/staff")} />
        <Kpi label="Take rate" value={o ? percent(o.takeRateBps) : "—"} onClick={go("/admin/fees")} />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <SCard className="lg:col-span-2">
          <SCardHeader title="Cases opened" aside={<span className="text-label-sm text-muted-foreground">Last 14 days</span>} />
          <div className="p-4">
            {o ? (
              <svg viewBox={`0 0 ${W0} ${H0 + 22}`} role="img" aria-label="Cases opened per day, last 14 days" className="h-auto w-full">
                {[0, 0.5, 1].map((f) => <line key={f} x1="0" x2={W0} y1={H0 - f * H0 * 0.92} y2={H0 - f * H0 * 0.92} className="stroke-border" />)}
                {o.days.map((d, i) => {
                  const h = (d.count / maxDay) * H0 * 0.92;
                  const label = new Date(`${d.day}T00:00:00Z`);
                  const name = `${label.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${label.getUTCDate()}`;
                  return (
                    <g key={d.day}>
                      <title>{`${name}: ${d.count} cases`}</title>
                      <rect x={i * bw + bw * 0.18} y={H0 - h} width={bw * 0.64} height={h} rx="3" className={i === 13 ? "fill-primary" : "fill-primary/60"} />
                      {i % 2 === 1 || i === 13 ? <text x={i * bw + bw / 2} y={H0 + 16} textAnchor="middle" className="fill-muted-foreground text-label-sm">{label.getUTCDate()}</text> : null}
                    </g>
                  );
                })}
              </svg>
            ) : <EmptyNote>Loading…</EmptyNote>}
          </div>
        </SCard>
        <SCard>
          <SCardHeader title="Open cases by queue" aside={<Link href="/admin/routing" className="text-label-md text-primary hover:underline">Queues and routing</Link>} />
          <ul className="px-4 py-2">
            {o?.queues.map((q) => (
              <li key={q.id} className="flex items-center gap-2.5 py-1.5 text-body-md">
                <span className="w-32 shrink-0 truncate">{q.name}</span>
                <Bar value={q.open} max={mostOpen} label={`${q.name}: ${q.open} open`} />
                <b className="w-6 text-right tabular-nums">{q.open}</b>
                {risk(q) ? <span title={risk(q)}><Pill tone="amber" className="w-16 justify-center">At risk</Pill></span> : <span className="w-16" />}
              </li>
            ))}
          </ul>
        </SCard>
      </div>

      <SCard className="mb-4">
        <SCardHeader title="Requests from support" aside={<span className="text-label-sm text-muted-foreground">{open.length} open</span>} />
        {requests.length ? (
          <ul className="divide-y divide-border">
            {requests.map((r) => {
              const [label, tone] = STATUS[r.status] ?? [r.status, "neutral" as Tone];
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-body-md">
                  <span className="w-28 shrink-0 text-label-sm font-semibold text-muted-foreground">{KIND[r.kind] ?? r.kind}</span>
                  <span className="min-w-0 flex-1">{r.title}<span className="block text-label-sm text-muted-foreground">{r.code} · {r.from} · {ago(r.createdAt, now)}</span></span>
                  <Pill tone={tone}>{label}</Pill>
                  {r.status !== "done" && r.status !== "declined" ? <SBtn size="sm" onClick={() => markDone(r)}>Mark done…</SBtn> : <span className="w-24" />}
                </li>
              );
            })}
          </ul>
        ) : <EmptyNote>No requests from support.</EmptyNote>}
      </SCard>

      <div className="grid gap-4 lg:grid-cols-3">
        <SCard className="p-4">
          <h2 className="text-title-md">Marketplace</h2>
          {o ? (
            <>
              <Line label="Owner fee / renter fee" value={`${percent(o.marketplace.ownerFeeBps)} / ${percent(o.marketplace.renterFeeBps)}`} />
              <Line label="Photos per listing" value={`${o.marketplace.minPhotos}–${o.marketplace.maxPhotos}`} />
              <Line label="Owners answer requests within" value={`${o.marketplace.requestHours} hours`} />
              <Line label="ID check for items over" value={idCheckOverCents == null ? "—" : money0(idCheckOverCents)} />
              <Line label="Minimum age" value="18" />
            </>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <SBtn onClick={go("/admin/fees")}>Change fees</SBtn>
            <SBtn onClick={go("/admin/listing-rules")}>Change listing rules</SBtn>
          </div>
        </SCard>
        <SCard className="p-4">
          <h2 className="text-title-md">Support</h2>
          {o ? (
            <>
              <Line label="Hours" value={first ? `${days.map(([, d]) => DAY_NAMES[d]).join(", ")} · ${time12(first.open)}–${time12(first.close)} ${o.timeZone === "America/Chicago" ? "CT" : o.timeZone}` : "Closed all week"} />
              <Line label="Triage" value={TRIAGE[o.triageMode] ?? o.triageMode} />
              <Line label="Queues" value={o.queues.length} />
              <Line label="Staff" value={`${o.staffTotal} (${o.canApprove} can approve)`} />
              <Line label="Open cases / overdue" value={`${o.open} / ${o.overdue}`} />
            </>
          ) : null}
        </SCard>
        <SCard className="p-4">
          <h2 className="text-title-md">Recent setting changes</h2>
          {o?.changes.length ? (
            <ul>
              {o.changes.map((c) => (
                <li key={c.id} className="border-b border-border py-2 text-body-md last:border-b-0">
                  {CHANGE[c.action] ?? c.action}
                  <span className="block text-label-sm text-muted-foreground">{c.who ?? "System"} · {ago(c.at, now)}{c.reason ? ` · ${c.reason}` : ""}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mt-2 text-body-md text-muted-foreground">No changes yet. Changes you save show up here and in the activity log.</p>}
        </SCard>
      </div>
      {modal.node}
    </>
  );
}
