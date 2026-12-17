"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { reasonSpec, reviewSpec } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, SCard, SInput, SSelect, STable, Td, useModal } from "@/components/staff-app/ui";
import { TEAM_LABEL } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Queue = { id: string; name: string; team: string; stream: string; firstReplyHours: number; resolveHours: number; autoAssign: boolean; supervisorOnly: boolean; position: number };
type Rule = { id: string; name: string; kind: string | null; pattern: string | null; queue: string; priority: string | null; position: number; enabled: boolean };
type Routing = { queues: Queue[]; routes: Array<{ category: string; queue: string }>; rules: Rule[] };

const TEAMS = Object.keys(TEAM_LABEL);
const KIND_TEXT: Record<string, string> = { contact: "A question", problem: "A booking problem", callback: "A call back request" };

function slug(name: string, taken: Set<string>) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9]+/, "").slice(0, 26) || "queue";
  let id = base.length < 2 ? `${base}_q` : base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`.slice(0, 31);
  return id;
}

/** Queues and routing (D4, prototype vRouting): who works each queue, reply targets and where new cases go. */
export function QueuesRouting() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [data, setData] = useState<Routing | null>(null);
  const load = useCallback(async () => setData(await rpc<Routing>("staff_routing_overview")), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const queueName = (id: string) => data?.queues.find((q) => q.id === id)?.name ?? id;

  function reviewQueues(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data) return;
    const f = new FormData(e.currentTarget);
    const edits: Queue[] = [];
    const rows: Array<{ label: string; from: string; to: string; key: string }> = [];
    for (const q of data.queues) {
      const next = {
        ...q,
        team: String(f.get(`team-${q.id}`) ?? q.team),
        firstReplyHours: Number(f.get(`first-${q.id}`)),
        resolveHours: Number(f.get(`resolve-${q.id}`)),
        autoAssign: f.get(`auto-${q.id}`) === "on",
      };
      const add = (setting: string, from: string, to: string) => rows.push({ label: `${q.name} · ${setting}`, from, to, key: q.id });
      if (next.team !== q.team) add("team", TEAM_LABEL[q.team] ?? q.team, TEAM_LABEL[next.team] ?? next.team);
      if (next.firstReplyHours !== q.firstReplyHours) add("first reply", `${q.firstReplyHours}h`, `${next.firstReplyHours}h`);
      if (next.resolveHours !== q.resolveHours) add("resolve", `${q.resolveHours}h`, `${next.resolveHours}h`);
      if (next.autoAssign !== q.autoAssign) add("automatic assignment", q.autoAssign ? "On" : "Off", next.autoAssign ? "On" : "Off");
      if (rows.some((r) => r.key === q.id)) edits.push(next);
    }
    if (!rows.length) return void toast("Nothing changed.");
    const settings = rows.map((r) => r.label);
    modal.open(reviewSpec({
      title: "Review changes",
      rows,
      what: [
        "New targets apply to cases that arrive or move into the queue after you save. Open cases keep their current due times.",
        settings.some((s) => s.endsWith("team")) ? "Changing a queue’s team doesn’t reassign its open cases." : "",
        settings.some((s) => s.endsWith("automatic assignment")) ? "Automatic assignment only affects new cases." : "",
      ],
      done: "Saved.",
      save: async (reason) => {
        for (const q of edits) {
          const r = await rpc("staff_queue_save", { p_queue: q, p_reason: reason });
          if (!r) { void load(); return false; }
        }
        void load();
        return true;
      },
    }));
  }

  function reviewRoutes(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!data) return;
    const f = new FormData(e.currentTarget);
    const changes: Record<string, string> = {};
    for (const r of data.routes) {
      const next = String(f.get(r.category) ?? r.queue);
      if (next !== r.queue) changes[r.category] = next;
    }
    if (!Object.keys(changes).length) return void toast("Nothing changed.");
    modal.open(reviewSpec({
      title: "Review changes",
      head: ["Customer picks", "Now goes to", "New"],
      rows: Object.entries(changes).map(([category, next]) => ({ label: category, from: queueName(data.routes.find((r) => r.category === category)!.queue), to: queueName(next) })),
      what: ["Applies to new cases only. Open cases stay in their current queue."],
      done: "Saved.",
      save: async (reason) => {
        const r = await rpc("staff_category_routes_save", { p_routes: changes, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  function addQueue() {
    if (!data) return;
    modal.open({
      title: "Add a queue",
      body: (
        <>
          <Field label="Name"><SInput name="name" required maxLength={60} /></Field>
          <Field label="Team that works it">
            <SSelect name="team" defaultValue="support">{TEAMS.map((t) => <option key={t} value={t}>{TEAM_LABEL[t]}</option>)}</SSelect>
          </Field>
          <Field label="First reply within (support hours)"><SInput type="number" name="first" defaultValue={8} min={1} max={168} required /></Field>
          <Field label="Resolve within (support hours)"><SInput type="number" name="resolve" defaultValue={24} min={1} max={720} required /></Field>
          <Field label="Reason (saved in the activity log)"><SInput name="reason" required minLength={3} maxLength={1000} placeholder="Why…" /></Field>
        </>
      ),
      what: ["The queue appears for that team right away, with automatic assignment on.", "No cases go to it until you point a category at it under “Where new cases go”, or staff move cases there."],
      confirm: "Add queue",
      onConfirm: async (f) => {
        const name = String(f.get("name") ?? "").trim();
        const team = String(f.get("team"));
        const queue: Queue = {
          id: slug(name, new Set(data.queues.map((q) => q.id))), name, team, stream: team === "engineering" ? "tech" : "help",
          firstReplyHours: Number(f.get("first")), resolveHours: Number(f.get("resolve")), autoAssign: true, supervisorOnly: false,
          position: Math.max(0, ...data.queues.map((q) => q.position)) + 1,
        };
        const r = await rpc("staff_queue_save", { p_queue: queue, p_reason: String(f.get("reason") ?? "").trim() });
        if (!r) return false;
        toast.success("Queue added.");
        void load();
      },
    });
  }

  function toggleRule(r: Rule) {
    modal.open(reasonSpec({
      title: `${r.enabled ? "Turn off" : "Turn on"} “${r.name}”?`,
      what: r.enabled
        ? ["New cases are no longer sent to a queue by this rule.", "Cases already routed stay where they are."]
        : [`New cases that match this rule go to ${queueName(r.queue)}.`, "Cases already routed stay where they are."],
      confirm: r.enabled ? "Turn off rule" : "Turn on rule",
      done: "Saved.",
      save: async (reason) => {
        const ok = await rpc("staff_routing_rule_save", { p_rule: { ...r, enabled: !r.enabled }, p_delete: false, p_reason: reason });
        if (ok) void load();
        return Boolean(ok);
      },
    }));
  }

  const open = data?.queues ?? [];
  return (
    <>
      <StaffPageHeader
        title="Queues and routing"
        sub="Which team works each queue, their reply targets, and where new cases go by category. Targets count support hours only; Urgent cases get half the time around the clock."
        actions={<SBtn variant="primary" onClick={addQueue} disabled={!data}>Add a queue</SBtn>}
      />
      {!data ? <EmptyNote>Loading…</EmptyNote> : (
        <div className="flex flex-col gap-4">
          <SCard key={`queues-${JSON.stringify(open)}`} className="overflow-x-auto p-4">
            <form onSubmit={reviewQueues} className="flex flex-col gap-3">
              <h2 className="text-title-md">Queues</h2>
              <table className="w-full border-collapse text-left text-body-md">
                <thead>
                  <tr>
                    {["Queue", "Team", "First reply within", "Resolve within", "Assign automatically to the least-busy available person"].map((h) => (
                      <th key={h} scope="col" className="bg-surface-low px-3 py-2.5 text-label-md font-semibold text-muted-foreground">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {open.map((q) => (
                    <tr key={q.id}>
                      <Td><b>{q.name}</b></Td>
                      <Td>
                        <SSelect name={`team-${q.id}`} aria-label={`Team for ${q.name}`} defaultValue={q.team} className="min-w-40">
                          {TEAMS.map((t) => <option key={t} value={t}>{TEAM_LABEL[t]}</option>)}
                        </SSelect>
                      </Td>
                      <Td>
                        <span className="flex items-center gap-1.5">
                          <SInput type="number" min={1} max={168} name={`first-${q.id}`} defaultValue={q.firstReplyHours} aria-label={`First reply hours for ${q.name}`} className="w-20" />h
                        </span>
                      </Td>
                      <Td>
                        <span className="flex items-center gap-1.5">
                          <SInput type="number" min={1} max={720} name={`resolve-${q.id}`} defaultValue={q.resolveHours} aria-label={`Resolve hours for ${q.name}`} className="w-20" />h
                        </span>
                      </Td>
                      <Td><input type="checkbox" name={`auto-${q.id}`} defaultChecked={q.autoAssign} aria-label={`Assign ${q.name} cases automatically`} className="size-5" /></Td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div><SBtn type="submit" variant="primary">Review changes</SBtn></div>
            </form>
          </SCard>

          <SCard key={`routes-${JSON.stringify(data.routes)}`} className="overflow-x-auto p-4">
            <form onSubmit={reviewRoutes} className="flex flex-col gap-3">
              <h2 className="text-title-md">Where new cases go</h2>
              <table className="w-full border-collapse text-left text-body-md">
                <thead>
                  <tr>
                    {["When the customer picks", "Send to queue"].map((h) => <th key={h} scope="col" className="bg-surface-low px-3 py-2.5 text-label-md font-semibold text-muted-foreground">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.routes.map((r) => (
                    <tr key={r.category}>
                      <Td>{r.category}</Td>
                      <Td>
                        <SSelect name={r.category} aria-label={`Queue for ${r.category}`} defaultValue={r.queue} className="max-w-64">
                          {open.filter((q) => q.id !== "triage").map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
                        </SSelect>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-label-md text-muted-foreground">Safety reports always go to Trust & safety as Urgent. Call back requests go to Call backs. Stripe chargebacks go to Payments & payouts. Unclear cases go to Triage first (Case rules).</p>
              <div><SBtn type="submit" variant="primary">Review changes</SBtn></div>
            </form>
          </SCard>

          <STable
            title="Other routing rules"
            head={["Rule", "When", "Send to queue", "Priority", "Status", ""]}
            empty="No routing rules."
          >
            {data.rules.map((r) => (
              <tr key={r.id}>
                <Td><b>{r.name}</b></Td>
                <Td className="text-muted-foreground">{r.pattern ? <code className="break-all text-label-md">{r.pattern}</code> : KIND_TEXT[r.kind ?? ""] ?? r.kind}</Td>
                <Td>{queueName(r.queue)}</Td>
                <Td>{r.priority ?? "—"}</Td>
                <Td><Pill tone={r.enabled ? "green" : "neutral"}>{r.enabled ? "On" : "Off"}</Pill></Td>
                <Td><SBtn size="sm" variant={r.enabled ? "danger" : "default"} onClick={() => toggleRule(r)}>{r.enabled ? "Turn off…" : "Turn on…"}</SBtn></Td>
              </tr>
            ))}
          </STable>
          <p className="-mt-2 text-label-md text-muted-foreground">Rules are used when the category above doesn’t decide. The first matching rule, in this order, wins.</p>
        </div>
      )}
      {modal.node}
    </>
  );
}
