"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Kpi, KpiRow, Pill, SBtn, SCard, SCardHeader, SInput, STextarea, useModal } from "@/components/staff-app/ui";
import { fmtShort } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Perf = {
  resolved: number; open: number; rating: number | null; ratings: number; decisions: number; decisionsPending: number;
  comments: Array<{ score: number; comment: string; publicCode: string }>;
  reviews: Array<{ id: string; publicCode: string; subject: string; accuracy: number; tone: number; policy: number; resolution: number;
    note: string; reviewer: string; reply: string | null; acknowledged: boolean; createdAt: string }>;
};

const SCORE = ["", "Wrong", "Needs work", "Good", "Excellent"];

/** My performance (A28) with quality reviews from supervisors (X12). */
export function MyPerformance() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [p, setP] = useState<Perf | null>(null);
  const load = useCallback(async () => setP(await rpc<Perf>("staff_my_performance")), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function requestTimeOff() {
    const today = new Date().toISOString().slice(0, 10);
    modal.open({
      title: "Request time off",
      body: (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From"><SInput name="from" type="date" min={today} defaultValue={today} required /></Field>
            <Field label="To"><SInput name="to" type="date" min={today} defaultValue={today} required /></Field>
          </div>
          <Field label="Reason"><STextarea name="reason" rows={2} required maxLength={300} placeholder="e.g. Family event" /></Field>
        </>
      ),
      what: ["Your supervisors get an alert with the dates.", "You get an alert when they approve or decline it.", "Nothing changes on your shifts until it’s approved."],
      confirm: "Send request",
      onConfirm: async (f) => {
        const from = String(f.get("from") ?? "");
        const to = String(f.get("to") ?? "");
        if (to < from) return "The last day can’t be before the first day.";
        const r = await rpc("staff_time_off_request", { p_from: from, p_to: to, p_reason: String(f.get("reason") ?? "").trim() });
        if (!r) return false;
        toast.success("Time off requested.");
      },
    });
  }

  return (
    <>
      <StaffPageHeader title="My performance" sub="Cases you handled, what customers said, and quality reviews from your supervisor."
        actions={<SBtn onClick={requestTimeOff}>Request time off…</SBtn>} />
      <KpiRow>
        <Kpi label="Resolved by me" value={p?.resolved ?? "—"} />
        <Kpi label="Open now" value={p?.open ?? "—"} />
        <Kpi label="Customer rating" value={p?.rating != null ? `${p.rating} / 5` : "—"} note={`${p?.ratings ?? 0} ratings`} />
        <Kpi label="Decisions recorded" value={p?.decisions ?? "—"} note={`${p?.decisionsPending ?? 0} waiting for approval`} />
      </KpiRow>
      <div className="grid gap-4 lg:grid-cols-2">
        <SCard>
          <SCardHeader title="What customers said about my cases" />
          {p?.comments.length ? (
            <ul className="divide-y divide-border">
              {p.comments.map((c, i) => (
                <li key={i} className="flex items-start justify-between gap-3 px-4 py-3 text-body-md">
                  <span>“{c.comment}”<span className="block text-label-sm text-muted-foreground">{c.publicCode}</span></span><b>{c.score}/5</b>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>No comments yet.</EmptyNote>}
        </SCard>
        <SCard>
          <SCardHeader title="Quality reviews" />
          {p?.reviews.length ? (
            <ul className="divide-y divide-border">
              {p.reviews.map((r) => (
                <li key={r.id} className="flex flex-col gap-1.5 px-4 py-3 text-body-md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b>{r.publicCode} · {r.subject}</b>
                    {r.acknowledged ? <Pill tone="green">Read</Pill> : <Pill tone="amber">New</Pill>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {([["Accuracy", r.accuracy], ["Tone", r.tone], ["Policy", r.policy], ["Resolution", r.resolution]] as const).map(([k, v]) => (
                      <Pill key={k} tone={v >= 3 ? "green" : v === 2 ? "amber" : "red"}>{k}: {SCORE[v]}</Pill>
                    ))}
                  </div>
                  <p>{r.note}</p>
                  <p className="text-label-sm text-muted-foreground">{r.reviewer} · {fmtShort(r.createdAt)}</p>
                  {r.reply ? <p className="rounded-staff-control bg-surface-low px-3 py-2"><b>Your reply:</b> {r.reply}</p> : null}
                  <div>
                    <SBtn size="sm" onClick={() => modal.open({
                      title: `Reply to ${r.reviewer}`,
                      body: <Field label="Your reply (optional)"><STextarea name="reply" rows={3} /></Field>,
                      what: ["The review is marked as read.", `If you write a reply, ${r.reviewer} gets an alert.`],
                      confirm: r.acknowledged ? "Send reply" : "Mark as read",
                      onConfirm: async (f) => {
                        const ok = await rpc("staff_quality_reply", { p_review: r.id, p_reply: String(f.get("reply") ?? "") });
                        if (!ok) return false;
                        toast.success("Saved.");
                        void load();
                      },
                    })}>{r.acknowledged ? "Reply…" : "Read and reply…"}</SBtn>
                  </div>
                </li>
              ))}
            </ul>
          ) : <EmptyNote>No quality reviews yet.</EmptyNote>}
        </SCard>
      </div>
      {modal.node}
    </>
  );
}
