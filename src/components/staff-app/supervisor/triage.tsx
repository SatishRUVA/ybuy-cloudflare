"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { StaffCase } from "@/components/staff-app/cases/types";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, SCard, SSelect, useModal } from "@/components/staff-app/ui";
import { STREAMS } from "@/lib/staff/apps";
import { CHANNEL_LABEL, PRIORITY_LABEL, TEAM_LABEL, ago, dueLabel } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Queue = { id: string; name: string; team: string; stream: string; supervisorOnly: boolean; firstReplyHours: number; next: string | null };
type Person = { userId: string; name: string | null; team: string; queues: string[]; available: boolean; capacity: number; load: number };
type Item = { case: StaffCase; message: string; suggested: string };
type Data = { mode: "unclear" | "all" | "off"; items: Item[]; queues: Queue[]; staff: Person[] };

const MODE: Record<Data["mode"], string> = { unclear: "Only unclear cases", all: "All cases", off: "Off" };
const INTRO: Record<Data["mode"], string> = {
  all: "Every new request lands here first.",
  unclear: "Only cases that need a person’s judgment land here. Clear ones go straight to their team.",
  off: "Triage is off. New cases go straight to their team.",
};
const EMPTY: Record<Data["mode"], string> = {
  off: "Triage is off.", unclear: "Unclear cases will show up here.", all: "New requests will show up here.",
};

/** Triage (S2, prototype vTriage): a card per case with why it is here; the supervisor picks stream, team, priority and assignee. */
export function Triage() {
  const { frame, reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [data, setData] = useState<Data | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => setData(await rpc<Data>("staff_triage_list")), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const done = () => { void load(); reload(); };

  function send(item: Item, pick: { queue: Queue; priority: string; assignee: string }) {
    const c = item.case;
    const person = data?.staff.find((p) => p.userId === pick.assignee);
    modal.open({
      title: `Send ${c.publicCode} to ${pick.queue.name}`,
      body: <p className="text-body-md">{c.subject}</p>,
      what: [
        `${c.publicCode} moves from Triage to ${pick.queue.name} (${TEAM_LABEL[pick.queue.team] ?? pick.queue.team}).`,
        person ? `It is assigned to ${person.name}.` : "It waits in the queue for the team to take.",
        pick.priority !== c.priority ? `Priority changes from ${PRIORITY_LABEL[c.priority]} to ${PRIORITY_LABEL[pick.priority]}.` : `Priority stays ${PRIORITY_LABEL[c.priority]}.`,
        "The customer is told which team has their request and when to expect a reply.",
        "The move is saved on the case and in the activity log.",
      ],
      confirm: "Send to this team",
      onConfirm: async () => {
        if (pick.priority !== c.priority) {
          const p = await rpc("staff_case_action", { p_ticket: c.id, p_action: "priority", p_payload: { priority: pick.priority }, p_reason: "Set while triaging" });
          if (!p) return false;
        }
        const r = await rpc("staff_case_action", {
          p_ticket: c.id, p_action: "triage", p_payload: { queue: pick.queue.id, assignee: pick.assignee || null }, p_reason: `Sent to ${pick.queue.name}`,
        });
        if (!r) return false;
        toast.success(`${c.publicCode} → ${pick.queue.name}${person ? ` · ${person.name}` : ""}.`);
        done();
      },
    });
  }

  function merge(item: Item, into: { id: string; publicCode: string | null }) {
    const c = item.case;
    modal.open({
      title: `Merge ${c.publicCode} into ${into.publicCode}`,
      what: [
        `${c.publicCode} closes and its messages are copied into ${into.publicCode}.`,
        "The customer is told their requests were combined and where to follow it.",
        "Both cases keep a note of the merge.",
      ],
      confirm: "Merge cases",
      onConfirm: async () => {
        const r = await rpc("staff_case_update", { p_ticket: into.id, p_action: "merge", p_payload: { from: c.id }, p_reason: "Same booking" });
        if (!r) return false;
        toast.success(`${c.publicCode} merged into ${into.publicCode}.`);
        done();
      },
    });
  }

  return (
    <>
      <StaffPageHeader
        title="Triage"
        sub={`${data ? INTRO[data.mode] : "Cases waiting for you to choose a team."} For each case, check the stream, priority and team, then send it on. The customer gets a message naming the team and reply-by time.`}
        actions={data ? <Pill>Triage rule: {MODE[data.mode]} (set by an admin)</Pill> : null}
      />
      {data === null ? <EmptyNote>Loading triage…</EmptyNote> : data.items.length === 0 ? (
        <SCard className="p-4"><p className="text-body-md text-muted-foreground">Triage is empty. {EMPTY[data.mode]}</p></SCard>
      ) : (
        <ul aria-label="Cases in triage" className="flex flex-col gap-3">
          {data.items.map((item) => <TriageCard key={item.case.id} item={item} data={data} now={now} supportOpen={frame?.supportOpen ?? true} onSend={send} onMerge={merge} />)}
        </ul>
      )}
      {modal.node}
    </>
  );
}

function TriageCard({ item, data, now, supportOpen, onSend, onMerge }: {
  item: Item; data: Data; now: number; supportOpen: boolean;
  onSend: (item: Item, pick: { queue: Queue; priority: string; assignee: string }) => void;
  onMerge: (item: Item, into: { id: string; publicCode: string | null }) => void;
}) {
  const c = item.case;
  const suggested = data.queues.find((q) => q.id === item.suggested) ?? data.queues[0]!;
  const [stream, setStream] = useState(suggested.stream);
  const [queueId, setQueueId] = useState(suggested.id);
  const [priority, setPriority] = useState(c.priority);
  const [assignee, setAssignee] = useState("next");
  const [mergeInto, setMergeInto] = useState(c.sameBooking[0]?.id ?? "");
  const queues = data.queues.filter((q) => q.stream === stream);
  const queue = data.queues.find((q) => q.id === queueId) ?? queues[0]!;
  const people = data.staff.filter((p) => p.team === queue.team);
  const chosen = assignee === "next" ? (queue.next ?? "") : assignee;
  const due = dueLabel(c, now, supportOpen);
  const target = c.sameBooking.find((o) => o.id === mergeInto) ?? c.sameBooking[0];

  return (
    <li>
      <SCard className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 basis-80">
            <div className="text-label-md text-muted-foreground"><b>{c.publicCode}</b> · via {CHANNEL_LABEL[c.channel] ?? c.channel} · {ago(c.createdAt, now)}</div>
            <h2 className="my-0.5 text-title-md"><Link href={`/supervisor/cases?case=${c.id}`} className="hover:underline">{c.subject}</Link></h2>
            <p className="text-body-md">“{item.message}”</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="text-label-md text-muted-foreground">Why it’s here:</span>
              {(c.triageReasons.length ? c.triageReasons : ["Triage is on for all cases"]).map((r) => <Pill key={r} tone="amber">{r}</Pill>)}
            </div>
            <div className="mt-1 text-label-md text-muted-foreground">
              {c.customerName}{c.customerSide ? ` · ${c.customerSide}` : ""}{c.bookingCode ? ` · ${c.bookingCode}` : ""}
            </div>
          </div>
          <span className={cn("text-label-md", due.tone === "late" ? "text-destructive" : "text-muted-foreground")}>{due.text}</span>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Stream">
            <SSelect aria-label="Stream" value={stream} onChange={(e) => { setStream(e.target.value); setQueueId(data.queues.find((q) => q.stream === e.target.value)?.id ?? queueId); setAssignee("next"); }}>
              {STREAMS.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.label}</option>)}
            </SSelect>
          </Field>
          <Field label="Send to">
            <SSelect aria-label="Send to" value={queue.id} onChange={(e) => { setQueueId(e.target.value); setAssignee("next"); }}>
              {queues.map((q) => <option key={q.id} value={q.id}>{q.name}{q.id === item.suggested ? " (suggested)" : ""}</option>)}
            </SSelect>
          </Field>
          <Field label="Priority">
            <SSelect aria-label="Priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
              {Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </SSelect>
          </Field>
          <Field label="Assign" hint={assignee === "next" && !queue.next ? "No one on this team is free, so it waits in the queue." : undefined}>
            <SSelect aria-label="Assign" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="next">Next available{queue.next ? ` (${data.staff.find((p) => p.userId === queue.next)?.name})` : ""}</option>
              <option value="">Leave in queue</option>
              {people.map((p) => <option key={p.userId} value={p.userId}>{p.name} · {p.load}/{p.capacity}{p.available ? "" : " · away"}</option>)}
            </SSelect>
          </Field>
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-end gap-2">
          {c.sameBooking.length > 1 ? (
            <Field label="Same booking">
              <SSelect aria-label="Same booking" value={mergeInto} onChange={(e) => setMergeInto(e.target.value)}>
                {c.sameBooking.map((o) => <option key={o.id} value={o.id}>{o.publicCode} · {o.subject}</option>)}
              </SSelect>
            </Field>
          ) : null}
          {target ? <SBtn onClick={() => onMerge(item, target)}>Merge into {target.publicCode}…</SBtn> : null}
          <SBtn variant="primary" onClick={() => onSend(item, { queue, priority, assignee: chosen })}>Send to this team…</SBtn>
        </div>
      </SCard>
    </li>
  );
}
