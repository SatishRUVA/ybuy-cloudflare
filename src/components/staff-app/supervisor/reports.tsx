"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Kpi, SBtn, SCard, SCardHeader, STable, Td } from "@/components/staff-app/ui";
import { STAGE_LABEL, TYPE_LABEL, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Data = {
  days: number; resolved: number; slaPct: number; open: number; refundsCents: number; satisfaction: number | null; ratings: number;
  people: Array<{ userId: string; name: string; open: number; resolved: number; overdue: number; rating: number | null }>;
  comments: Array<{ score: number; comment: string; publicCode: string }>;
  categories: Array<{ category: string; count: number }>;
};
type Row = {
  code: string | null; type: string; stream: string; category: string | null; stage: string; priority: string; queue: string;
  assignee: string | null; openedAt: string; resolution: string | null; rating: number | null;
};

const STREAM_LABEL: Record<string, string> = { help: "Help & support", tech: "Tech issues", disputes: "Disputes" };
const cell = (x: unknown) => `"${String(x ?? "").replace(/"/g, '""')}"`;

/** Reports (S14, prototype vReports): service levels, teammates, customer comments and categories for the last 30 days. */
export function Reports() {
  const rpc = useStaffRpc();
  const [d, setD] = useState<Data | null>(null);
  useEffect(() => { void rpc<Data>("staff_reports", { p_days: 30 }).then(setD); }, [rpc]);

  async function download() {
    const r = await rpc<{ items: Row[] }>("staff_cases_export", { p_days: 30 });
    if (!r) return;
    const head = ["Case", "Type", "Stream", "Category", "Status", "Priority", "Queue", "Assignee", "Opened", "Resolution", "Rating"];
    const rows = r.items.map((c) => [c.code, TYPE_LABEL[c.type] ?? c.type, STREAM_LABEL[c.stream] ?? c.stream, c.category, STAGE_LABEL[c.stage] ?? c.stage,
      c.priority, c.queue, c.assignee, c.openedAt, c.resolution, c.rating]);
    const csv = [head, ...rows].map((row) => row.map(cell).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "ybuy-cases.csv";
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Saved ybuy-cases.csv");
  }

  const most = Math.max(1, ...(d?.categories ?? []).map((c) => c.count));
  return (
    <>
      <StaffPageHeader title="Reports" sub="Cases from the last 30 days. Times count support hours only."
        actions={<SBtn onClick={() => void download()}>Download CSV</SBtn>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Resolved within SLA" value={d ? `${d.slaPct}%` : "—"} />
        <Kpi label="Cases resolved" value={d?.resolved ?? "—"} />
        <Kpi label="Open now" value={d?.open ?? "—"} />
        <Kpi label="Refunds paid" value={d ? money(d.refundsCents) : "—"} />
        <Kpi label="Satisfaction" value={d?.satisfaction ?? "—"} note={d ? `${d.ratings} ratings` : undefined} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <STable title="By teammate" head={["Name", "Open", "Resolved", "Overdue", "Rating"]} empty={d ? "No one yet." : "Loading…"}>
          {(d?.people ?? []).map((p) => (
            <tr key={p.userId}>
              <Td>{p.name}</Td><Td>{p.open}</Td><Td>{p.resolved}</Td><Td>{p.overdue}</Td><Td>{p.rating ?? "—"}</Td>
            </tr>
          ))}
        </STable>
        <SCard>
          <SCardHeader title="What customers said" />
          {d?.comments.length ? (
            <ul className="divide-y divide-border">
              {d.comments.map((c, i) => (
                <li key={i} className="flex items-start justify-between gap-3 px-4 py-3 text-body-md">
                  <span>“{c.comment}”<span className="block text-label-sm text-muted-foreground">{c.publicCode}</span></span><b>{c.score}/5</b>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>No comments yet. Customers can add one with their rating.</EmptyNote>}
        </SCard>
        <SCard>
          <SCardHeader title="By category" />
          {d?.categories.length ? (
            <ul className="space-y-2 p-4">
              {d.categories.map((c) => (
                <li key={c.category} className="grid grid-cols-category items-center gap-3 text-body-md">
                  <span>{c.category}</span>
                  <progress value={c.count} max={most} aria-label={`${c.category}: ${c.count} cases`} className="h-2 w-full accent-primary" />
                  <b className="tabular-nums">{c.count}</b>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>No cases in this period.</EmptyNote>}
        </SCard>
      </div>
    </>
  );
}
