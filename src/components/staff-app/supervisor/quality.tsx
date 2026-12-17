"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Field, Kpi, KpiRow, Pill, SBtn, SCard, SInput, SSelect, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { ago, fmtDate } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Data = {
  agents: Array<{ userId: string; name: string; reviews: number; average: number | null }>;
  ready: Array<{ id: string; publicCode: string; subject: string; agentId: string; agentName: string }>;
  reviews: Array<{ id: string; code: string; publicCode: string; agentName: string; accuracy: number; tone: number; policy: number; resolution: number;
    note: string; acknowledged: boolean; createdAt: string }>;
  plans: Array<{ id: string; agentId: string; agentName: string; goal: string; dueOn: string | null; progress: number; lastNote: string | null }>;
};

const POINTS = [["accuracy", "Accuracy"], ["tone", "Tone"], ["policy", "Policy"], ["resolution", "Resolution"]] as const;
const SCORES = [[4, "4 · Excellent"], [3, "3 · Good"], [2, "2 · Needs work"], [1, "1 · Wrong"]] as const;

/** Quality reviews (X12, prototype vQA): score closed cases on four points, then coach. */
export function Quality() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [d, setD] = useState<Data | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => setD(await rpc<Data>("staff_quality_overview")), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function review(c: Data["ready"][number]) {
    modal.open({
      title: `Review ${c.publicCode}`,
      body: (
        <>
          <p className="text-body-md text-muted-foreground">{c.subject} · handled by {c.agentName}</p>
          <div className="grid grid-cols-2 gap-3">
            {POINTS.map(([k, label]) => (
              <Field key={k} label={label}>
                <SSelect name={k} defaultValue="3">{SCORES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</SSelect>
              </Field>
            ))}
          </div>
          <Field label="Coaching note for the agent">
            <STextarea name="note" rows={3} required maxLength={2000} placeholder="One thing that went well, one thing to try next time…" />
          </Field>
        </>
      ),
      what: ["The agent gets an alert and sees the review in My performance.", "Scores feed the team quality report."],
      confirm: "Save review",
      onConfirm: async (f) => {
        const r = await rpc("staff_quality_review_save", {
          p_ticket: c.id, p_accuracy: Number(f.get("accuracy")), p_tone: Number(f.get("tone")), p_policy: Number(f.get("policy")),
          p_resolution: Number(f.get("resolution")), p_note: String(f.get("note") ?? ""),
        });
        if (!r) return false;
        toast.success("Review saved.");
        void load();
      },
    });
  }

  function addNote(p: Data["plans"][number]) {
    modal.open({
      title: `Coaching note for ${p.agentName}`,
      body: (
        <>
          <Field label="Note"><STextarea name="note" rows={2} required maxLength={500} /></Field>
          <Field label="Progress (%)"><SInput type="number" name="progress" min={0} max={100} defaultValue={p.progress} /></Field>
        </>
      ),
      what: [`${p.agentName} gets an alert about the new note.`, "The plan’s progress is updated."],
      confirm: "Save",
      onConfirm: async (f) => {
        const r = await rpc("staff_coaching_note", { p_plan: p.id, p_note: String(f.get("note") ?? ""), p_progress: Number(f.get("progress")) });
        if (!r) return false;
        toast.success("Saved.");
        void load();
      },
    });
  }

  function newPlan() {
    modal.open({
      title: "New coaching plan",
      body: (
        <>
          <Field label="Agent">
            <SSelect name="agent" required>{(d?.agents ?? []).map((a) => <option key={a.userId} value={a.userId}>{a.name}</option>)}</SSelect>
          </Field>
          <Field label="Goal"><SInput name="goal" required maxLength={300} placeholder="Specific and measurable…" /></Field>
          <Field label="Due"><SInput type="date" name="due" /></Field>
        </>
      ),
      what: ["The agent gets an alert with the goal.", "You can add notes as they make progress."],
      confirm: "Create",
      onConfirm: async (f) => {
        const r = await rpc("staff_coaching_plan_save", { p_agent: String(f.get("agent") ?? ""), p_goal: String(f.get("goal") ?? ""), p_due: String(f.get("due") ?? "") || null });
        if (!r) return false;
        toast.success("Plan created.");
        void load();
      },
    });
  }

  return (
    <>
      <StaffPageHeader title="Quality reviews" sub="Score a sample of closed cases on four points, then coach. Agents see their reviews and can reply." />
      <KpiRow>
        {(d?.agents ?? []).map((a) => (
          <Kpi key={a.userId} label={a.name}
            value={<>{a.average ?? "—"}<span className="text-body-md text-muted-foreground"> / 4</span></>} note={`${a.reviews} reviews`} />
        ))}
      </KpiRow>
      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label="Ready to review" className="min-w-0">
          <h2 className="mb-2 text-title-md">Ready to review</h2>
          <STable head={["Case", "Agent", ""]} empty={d ? "Nothing waiting. Every closed case has a review." : "Loading…"}>
            {(d?.ready ?? []).map((c) => (
              <tr key={c.id}>
                <Td><b>{c.publicCode}</b><div className="text-label-sm text-muted-foreground">{c.subject}</div></Td>
                <Td>{c.agentName}</Td>
                <Td className="text-right"><SBtn size="sm" variant="primary" onClick={() => review(c)}>Review…</SBtn></Td>
              </tr>
            ))}
          </STable>
        </section>
        <section aria-label="Coaching plans" className="min-w-0">
          <h2 className="mb-2 text-title-md">Coaching plans</h2>
          <div className="space-y-3">
            {(d?.plans ?? []).map((p) => (
              <SCard key={p.id} className="p-4">
                <div className="flex justify-between gap-2"><b>{p.agentName}</b><span className="text-label-sm text-muted-foreground">{p.dueOn ? `Due ${fmtDate(p.dueOn)}` : "No due date"}</span></div>
                <p className="mt-1 mb-2 text-body-md">{p.goal}</p>
                <progress value={p.progress} max={100} aria-label={`${p.agentName} plan progress`} className="h-2 w-full accent-primary" />
                <p className="mt-1 text-label-sm text-muted-foreground">{p.progress}% · {p.lastNote ?? "No notes yet"}</p>
                <SBtn className="mt-2" onClick={() => addNote(p)}>Add a note…</SBtn>
              </SCard>
            ))}
            <SBtn onClick={newPlan} disabled={!d?.agents.length}>New coaching plan…</SBtn>
          </div>
        </section>
      </div>
      <h2 className="mt-4 mb-2 text-title-md">Past reviews</h2>
      <STable head={["Review", "Case", "Agent", "Scores", "Note", "Agent read it"]} empty={d ? "No reviews yet." : "Loading…"}>
        {(d?.reviews ?? []).map((q) => (
          <tr key={q.id}>
            <Td><b>{q.code}</b><div className="text-label-sm text-muted-foreground">{ago(q.createdAt, now)}</div></Td>
            <Td>{q.publicCode}</Td>
            <Td>{q.agentName}</Td>
            <Td>{POINTS.map(([k, label]) => `${label[0]} ${q[k]}`).join(" · ")}</Td>
            <Td>{q.note}</Td>
            <Td>{q.acknowledged ? <Pill tone="green">Yes</Pill> : <Pill>Not yet</Pill>}</Td>
          </tr>
        ))}
      </STable>
      {modal.node}
    </>
  );
}
