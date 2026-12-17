"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { Chip, EmptyNote, Field, Pill, SBtn, SCard, SCardHeader, SInput, SSelect, STable, Td, useModal, type Tone } from "@/components/staff-app/ui";
import { TEAM_LABEL, initials, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type OpenCase = { id: string; publicCode: string | null; subject: string; priority: string; stage: string; queue: string };
type Person = {
  userId: string; name: string | null; role: string; roleLabel: string; status: "active" | "invited"; title: string; team: string;
  managerId: string | null; managerName: string | null; directReport: boolean; queues: string[]; skills: Record<string, number>; shift: string | null;
  capacity: number; available: boolean; onCall: boolean; refundLimitCents: number | null; load: number; overdue: number; cases: OpenCase[];
};
export type Coverage = { id: string; name: string; team: string; skilled: number; availableSkilled: number };
type Data = { me: string; role: string; people: Person[]; queues: Coverage[]; unassigned: Array<{ id: string; name: string; team: string; count: number }> };

const TABS = [["workload", "Workload"], ["people", "People"], ["skills", "Skills and coverage"], ["org", "Org chart"]] as const;
type Tab = (typeof TABS)[number][0];
export const LEVEL: Array<[string, Tone]> = [["None", "neutral"], ["Learning", "blue"], ["Can handle", "green"], ["Expert", "purple"]];
export const lvl = (n: number) => LEVEL[n] ?? LEVEL[0]!;
const limit = (cents: number | null) => cents == null ? "No limit" : `$${(cents / 100).toLocaleString("en-US")}`;
const cut = (s: string) => (s.length > 200 ? `${s.slice(0, 197)}...` : s);

/** Spread cases over the least busy available agents on the same team; cases nobody has room for go back to their queue. */
function share(from: Person, cases: OpenCase[], people: Person[]) {
  const pool = people
    .filter((x) => x.userId !== from.userId && x.role === "agent" && x.status === "active" && x.team === from.team && x.available)
    .map((x) => ({ id: x.userId, load: x.load, capacity: x.capacity }));
  const give = new Map<string, string[]>();
  const back: OpenCase[] = [];
  for (const c of cases) {
    const pick = pool.filter((x) => x.load < x.capacity).sort((a, b) => a.load - b.load)[0];
    if (!pick) { back.push(c); continue; }
    pick.load += 1;
    give.set(pick.id, [...(give.get(pick.id) ?? []), c.id]);
  }
  return { give, back };
}

/** Team (S10–S13, prototype vTeamHub and vTeamBoard): workload, people, skills and coverage, and the org chart. */
export function Team() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [tab, setTab] = useState<Tab>("workload");
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => setData(await rpc<Data>("staff_team_overview")), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const queueName = useMemo(() => new Map(data?.queues.map((q) => [q.id, q.name])), [data]);
  const qn = (id: string) => queueName.get(id) ?? id;
  const refresh = () => { void load(); reload(); };

  /** Hand cases to people through staff_cases_bulk: assign groups to a person, transfer the rest back to their queue. */
  async function handOver(why: string, give: Map<string, string[]>, back: OpenCase[]) {
    let done = 0;
    let failed = 0;
    for (const [to, ids] of give) {
      const r = await rpc<{ done: number; failed: number }>("staff_cases_bulk", { p_tickets: ids, p_action: "assign", p_payload: { assignee: to }, p_reason: cut(why) });
      if (!r) return null;
      done += r.done; failed += r.failed;
    }
    const byQueue = new Map<string, OpenCase[]>();
    for (const c of back) byQueue.set(c.queue, [...(byQueue.get(c.queue) ?? []), c]);
    for (const [queue, list] of byQueue) {
      const r = await rpc<{ done: number; failed: number }>("staff_cases_bulk", { p_tickets: list.map((c) => c.id), p_action: "transfer", p_payload: { queue }, p_reason: cut(why) });
      if (!r) return null;
      done += r.done; failed += r.failed;
    }
    return { done, failed };
  }

  function moveCases(p: Person) {
    const others = (data?.people ?? []).filter((x) => x.userId !== p.userId && x.role !== "super_admin" && x.status === "active");
    modal.open({
      title: `Move cases from ${p.name}`,
      body: (
        <>
          <fieldset className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
            <legend className="mb-1 text-label-md">Cases to move</legend>
            {p.cases.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="case" value={c.id} defaultChecked />
                <span className="truncate"><b>{c.publicCode}</b> · {c.subject}</span>
              </label>
            ))}
          </fieldset>
          <Field label="Move them to">
            <SSelect name="to" defaultValue="auto">
              <option value="auto">Next available person in {TEAM_LABEL[p.team] ?? p.team}</option>
              <option value="none">Leave unassigned in their queues</option>
              {others.map((x) => <option key={x.userId} value={x.userId}>{x.name} · {x.load}/{x.capacity}{x.available ? "" : " · away"}</option>)}
            </SSelect>
          </Field>
        </>
      ),
      what: ["Each selected case is reassigned.", `${p.name} has fewer open cases afterwards.`, "Customers aren’t told; the case history and the activity log record the change."],
      confirm: "Move cases",
      onConfirm: async (f) => {
        const ids = new Set(f.getAll("case").map(String));
        if (!ids.size) return "Pick at least one case.";
        const picked = p.cases.filter((c) => ids.has(c.id));
        const to = String(f.get("to"));
        const why = `Moved by supervisor from ${p.name}`;
        const plan = to === "auto" ? share(p, picked, data?.people ?? []) : to === "none" ? { give: new Map<string, string[]>(), back: picked } : { give: new Map([[to, picked.map((c) => c.id)]]), back: [] };
        const r = await handOver(why, plan.give, plan.back);
        if (!r) return false;
        toast.success(`Moved ${r.done} case(s)${r.failed ? `, ${r.failed} couldn’t be moved` : ""}.`);
        refresh();
      },
    });
  }

  function setAvailability(p: Person, available: boolean) {
    if (available) {
      modal.open({
        title: `Set ${p.name} available?`,
        what: ["Automatic assignment can give them new cases again.", `${p.name} gets an alert.`, "The change is saved in the activity log."],
        confirm: "Set available",
        onConfirm: async () => {
          const r = await rpc("staff_set_member_available", { p_user: p.userId, p_available: true, p_note: null });
          if (!r) return false;
          toast.success(`${p.name} is available.`);
          refresh();
        },
      });
      return;
    }
    const others = (data?.people ?? []).filter((x) => x.userId !== p.userId && x.role === "agent" && x.status === "active");
    const first = (p.name ?? "them").split(" ")[0];
    modal.open({
      title: `Set ${p.name} away?`,
      body: p.cases.length ? (
        <>
          <p className="text-body-md"><b>{p.name}</b> has <b>{p.load}</b> open {p.load === 1 ? "case" : "cases"}.</p>
          <Field label="Their open cases">
            <SSelect name="handoff" defaultValue="hand">
              <option value="hand">Hand them to teammates in {TEAM_LABEL[p.team] ?? p.team}</option>
              {others.map((x) => <option key={x.userId} value={`to:${x.userId}`}>Give them all to {x.name} · {x.load}/{x.capacity}{x.available ? "" : " · away"}</option>)}
              <option value="queue">Put them back in their queues</option>
              <option value="keep">Keep them with {first}</option>
            </SSelect>
          </Field>
        </>
      ) : <p className="text-body-md">{p.name} has no open cases to hand over.</p>,
      what: [
        `${p.name} is set to away, so automatic assignment skips them.`,
        p.cases.length ? "Their open cases move the way you chose: shared among available teammates (anything nobody has room for goes back to its queue), given to one person, put back in their queues, or left with them." : "",
        "Customers aren’t told; the case history and the activity log record any move.",
        `${p.name} gets an alert.`,
      ].filter(Boolean),
      confirm: "Set away",
      onConfirm: async (f) => {
        const mode = String(f.get("handoff") ?? "keep");
        const moving = p.cases.length > 0 && mode !== "keep";
        const r = await rpc("staff_set_member_available", { p_user: p.userId, p_available: false, p_note: moving ? "Open cases handed over" : null });
        if (!r) return false;
        let moved = 0;
        if (moving) {
          const why = `Handed over: ${p.name} is away`;
          const plan = mode === "hand" ? share(p, p.cases, data?.people ?? [])
            : mode === "queue" ? { give: new Map<string, string[]>(), back: p.cases }
              : { give: new Map([[mode.slice(3), p.cases.map((c) => c.id)]]), back: [] as OpenCase[] };
          const h = await handOver(why, plan.give, plan.back);
          moved = h?.done ?? 0;
        }
        toast.success(`${p.name} is away.${moving ? ` ${moved} case(s) handed over.` : ""}`);
        refresh();
      },
    });
  }

  function edit(p: Person) {
    modal.open({
      title: `Edit ${p.name}`,
      body: (
        <>
          <p className="text-body-md text-muted-foreground">{p.roleLabel} · {TEAM_LABEL[p.team] ?? p.team} · limit {limit(p.refundLimitCents)}. An admin changes these.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Most open cases at once"><SInput name="capacity" type="number" min={1} max={100} defaultValue={p.capacity} required /></Field>
            <Field label="Shift"><SInput name="shift" defaultValue={p.shift ?? ""} maxLength={80} placeholder="e.g. Mon–Fri 9–5 CT" /></Field>
          </div>
          <fieldset className="grid grid-cols-2 gap-1.5">
            <legend className="mb-1 text-label-md">Queues they work</legend>
            {data?.queues.map((q) => (
              <label key={q.id} className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="queue" value={q.id} defaultChecked={p.queues.includes(q.id)} />{q.name}
              </label>
            ))}
          </fieldset>
          <fieldset className="grid gap-1.5 sm:grid-cols-2">
            <legend className="mb-1 text-label-md">Skills</legend>
            {data?.queues.map((q) => (
              <label key={q.id} className="flex items-center justify-between gap-2 text-body-md">
                {q.name}
                <SSelect name={`skill-${q.id}`} className="w-32" defaultValue={String(p.skills[q.id] ?? 0)}>
                  {LEVEL.map(([l], i) => <option key={l} value={i}>{l}</option>)}
                </SSelect>
              </label>
            ))}
          </fieldset>
        </>
      ),
      confirm: "Review changes",
      onConfirm: (f) => {
        const capacity = Number(f.get("capacity"));
        const shift = String(f.get("shift") ?? "").trim();
        const queues = f.getAll("queue").map(String);
        const skills = Object.fromEntries((data?.queues ?? []).map((q) => [q.id, Number(f.get(`skill-${q.id}`) ?? 0)]));
        const changes: string[] = [];
        if (capacity !== p.capacity) changes.push(`Most open cases: ${p.capacity} → ${capacity}`);
        if (shift !== (p.shift ?? "")) changes.push(`Shift: ${p.shift ?? "Not set"} → ${shift || "Not set"}`);
        for (const q of queues.filter((x) => !p.queues.includes(x))) changes.push(`Added to queue: ${qn(q)}`);
        for (const q of p.queues.filter((x) => !queues.includes(x))) changes.push(`Removed from queue: ${qn(q)}`);
        for (const q of data?.queues ?? []) {
          if ((skills[q.id] ?? 0) !== (p.skills[q.id] ?? 0)) changes.push(`${q.name}: ${lvl(p.skills[q.id] ?? 0)[0]} → ${lvl(skills[q.id] ?? 0)[0]}`);
        }
        if (!changes.length) return "Nothing changed.";
        const added = queues.some((x) => !p.queues.includes(x));
        const removed = p.queues.some((x) => !queues.includes(x));
        setTimeout(() => modal.open({
          title: `Save changes for ${p.name}?`,
          body: (
            <div className="rounded-staff-card border border-border bg-surface-low px-4 py-3">
              <p className="text-label-lg">Changes</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-body-md">{changes.map((c) => <li key={c}>{c}</li>)}</ul>
            </div>
          ),
          what: [
            removed ? "Their open cases in removed queues stay with them until finished or moved." : "",
            added ? "From now on, automatic assignment can give them new cases from the added queues." : "",
            "Takes effect the next time they open the app. They get an alert listing the changes.",
          ].filter(Boolean),
          confirm: "Save changes",
          onConfirm: async () => {
            const r = await rpc("staff_team_member_save", {
              p_user: p.userId, p_capacity: capacity, p_shift: shift, p_queues: queues, p_skills: skills, p_reason: cut(changes.join("; ")),
            });
            if (!r) return false;
            toast.success(`${p.name} updated.`);
            refresh();
          },
        }), 0);
      },
    });
  }

  function invite() {
    const queues = (data?.queues ?? []).filter((q) => q.team === "support");
    modal.open({
      title: "Invite a support agent",
      body: (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name"><SInput name="name" required maxLength={80} autoComplete="off" /></Field>
            <Field label="Work email"><SInput name="email" type="email" required autoComplete="off" /></Field>
            <Field label="Job title"><SInput name="title" defaultValue="Support agent" maxLength={80} /></Field>
          </div>
          <p className="text-body-md text-muted-foreground">Role: Support agent · Team: Customer support · Reports to you. Their refund limit is the standard agent limit. An admin can change these later.</p>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-label-md">Queues they’ll work</legend>
            {queues.map((q) => (
              <label key={q.id} className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="queue" value={q.id} defaultChecked={q.id === "general"} />{q.name}
              </label>
            ))}
          </fieldset>
        </>
      ),
      what: [
        "They’re added to your team as a Support agent who reports to you.",
        "They need a YBuy account with that email. They show in the org chart as “Invite sent”, and automatic assignment skips them.",
        "An Admin turns on their staff access, with 2-step verification, before they can sign in. The Admin gets an alert.",
        "Set their skills with Edit once they join.",
      ],
      confirm: "Send invite",
      onConfirm: async (f) => {
        const queuesPicked = f.getAll("queue").map(String);
        if (!queuesPicked.length) return "Pick at least one queue.";
        const name = String(f.get("name") ?? "").trim();
        const r = await rpc("staff_invite_member", {
          p_email: String(f.get("email") ?? "").trim(), p_name: name, p_title: String(f.get("title") ?? "").trim(), p_queues: queuesPicked,
        });
        if (!r) return false;
        toast.success(`${name} invited. An Admin turns on their access.`);
        refresh();
      },
    });
  }

  const workers = data?.people.filter((p) => p.role !== "super_admin" && p.status === "active") ?? [];
  const canEdit = (p: Person) => p.role !== "super_admin" && p.status === "active" && p.userId !== data?.me && (data?.role === "super_admin" || p.directReport);
  const topSkills = (p: Person) => Object.entries(p.skills).filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3);

  return (
    <>
      <StaffPageHeader
        title="Team"
        sub="Your team’s workload, skills and queues. You can change skills, queues and capacity for people who report to you."
        actions={<SBtn variant="primary" onClick={invite} disabled={!data}>Invite a support agent…</SBtn>}
      />
      <div role="tablist" aria-label="Team sections" className="mb-4 flex gap-1 border-b border-border">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={cn("-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-label-lg",
              tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {label}
          </button>
        ))}
      </div>
      {data === null ? <EmptyNote>Loading the team…</EmptyNote> : (
        <div role="tabpanel" className="flex flex-col gap-4">
          {tab === "workload" ? (
            <>
              <STable head={["Person", "Team", "Status", "Open cases", "Overdue", "Cases", ""]} empty="Nobody is on the team yet.">
                {workers.map((p) => {
                  const pct = Math.min(100, Math.round((p.load / p.capacity) * 100));
                  return (
                    <tr key={p.userId}>
                      <Td><b>{p.name}</b><div className="text-label-md text-muted-foreground">{p.roleLabel}{p.shift ? ` · ${p.shift}` : ""}</div></Td>
                      <Td>{TEAM_LABEL[p.team] ?? p.team}</Td>
                      <Td>
                        <Chip pressed={p.available} aria-label={`${p.name} is ${p.available ? "available. Set to away" : "away. Set to available"}`} onClick={() => setAvailability(p, !p.available)}>
                          <span aria-hidden="true" className={cn("size-2.5 rounded-full", p.available ? "bg-success" : "bg-surface-highest")} />
                          {p.available ? "Available" : "Away"}
                        </Chip>
                        {p.onCall ? <Pill tone="purple" className="ml-1">On call</Pill> : null}
                      </Td>
                      <Td>
                        <div className="text-body-md tabular-nums">{p.load} of {p.capacity}</div>
                        <progress value={p.load} max={p.capacity} aria-label={`${p.name} load`}
                          className={cn("h-1.5 w-24", pct >= 100 ? "accent-destructive" : pct >= 75 ? "accent-warning" : "accent-success")} />
                      </Td>
                      <Td className="tabular-nums">{p.overdue ? <Pill tone="red">{p.overdue} overdue</Pill> : 0}</Td>
                      <Td>
                        {p.cases.length ? p.cases.map((c, i) => (
                          <span key={c.id}>{i ? ", " : ""}<Link href={`/supervisor/cases?case=${c.id}`} className="text-primary hover:underline" title={c.subject}>{c.publicCode}</Link></span>
                        )) : "—"}
                      </Td>
                      <Td>{p.cases.length ? <SBtn size="sm" onClick={() => moveCases(p)}>Move cases…</SBtn> : null}</Td>
                    </tr>
                  );
                })}
              </STable>
              <SCard>
                <SCardHeader title="Unassigned by queue" />
                <ul className="divide-y divide-border">
                  {data.unassigned.map((q) => (
                    <li key={q.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span>
                        <Link href={q.id === "triage" ? "/supervisor/triage" : `/supervisor/cases?queue=${q.id}&view=unassigned`} className="text-label-lg hover:underline">{q.name}</Link>
                        <span className="ml-2 text-label-sm text-muted-foreground">{TEAM_LABEL[q.team] ?? q.team}</span>
                      </span>
                      <b className="tabular-nums">{q.count}</b>
                    </li>
                  ))}
                </ul>
              </SCard>
            </>
          ) : tab === "people" ? (
            <>
              <STable head={["Name", "Title", "Team", "Reports to", "Queues", "Top skills", "Refund limit", "Status", ""]} empty="Nobody is on the team yet.">
                {data.people.map((p) => (
                  <tr key={p.userId}>
                    <Td>
                      <b>{p.name}</b>
                      {p.status === "invited" ? <Pill tone="blue" className="ml-1">Invited</Pill> : null}
                      {p.userId === data.me ? <Pill tone="green" className="ml-1">You</Pill> : null}
                      <div className="text-label-md text-muted-foreground">{p.roleLabel}</div>
                    </Td>
                    <Td>{p.title}{p.shift ? <div className="text-label-md text-muted-foreground">{p.shift}</div> : null}</Td>
                    <Td>{TEAM_LABEL[p.team] ?? p.team}</Td>
                    <Td>{p.managerName ?? "—"}</Td>
                    <Td>{p.queues.length ? p.queues.map(qn).join(", ") : "—"}</Td>
                    <Td>{topSkills(p).map(([id]) => <Pill key={id} tone={p.skills[id] === 3 ? "green" : "neutral"} className="m-0.5">{qn(id)}</Pill>)}{topSkills(p).length ? null : "—"}</Td>
                    <Td className="tabular-nums">{p.role === "super_admin" ? "No limit" : money(p.refundLimitCents)}</Td>
                    <Td>
                      {p.status === "invited" ? <Pill tone="blue">Invite sent</Pill> : <Pill tone={p.available ? "green" : "neutral"}>{p.available ? "Available" : "Away"}</Pill>}
                    </Td>
                    <Td>{p.userId === data.me ? null : canEdit(p) ? <SBtn size="sm" onClick={() => edit(p)}>Edit…</SBtn> : <span className="text-label-md text-muted-foreground">View only</span>}</Td>
                  </tr>
                ))}
              </STable>
              <p className="text-label-md text-muted-foreground">Roles, teams, refund limits and approval rights are set by an admin.</p>
            </>
          ) : tab === "skills" ? (
            <SkillsTab people={data.people} queues={data.queues} />
          ) : <OrgChart people={data.people} me={data.me} note="Reporting lines are set by an admin." />}
        </div>
      )}
      {modal.node}
    </>
  );
}

export type SkillPerson = { userId: string; name: string | null; role: string; status: string; title: string; queues: string[]; skills: Record<string, number> };

/** Queue coverage and the skills matrix, shared by the supervisor's Team page and the Admin's Staff page. */
export function SkillsTab({ people, queues }: { people: SkillPerson[]; queues: Coverage[] }) {
  return (
    <>
      <STable title="Queue coverage" head={["Queue", "People in queue", "Can handle it", "Available now", ""]}>
        {queues.map((q) => {
          const risk = q.skilled < 2 ? `Only ${q.skilled} skilled person` : q.availableSkilled === 0 ? "No one skilled is available now" : "";
          const inQueue = people.filter((p) => p.status === "active" && p.queues.includes(q.id)).map((p) => p.name);
          return (
            <tr key={q.id}>
              <Td><b>{q.name}</b></Td>
              <Td>{inQueue.join(", ") || "—"}</Td>
              <Td className="tabular-nums">{q.skilled}</Td>
              <Td className="tabular-nums">{q.availableSkilled}</Td>
              <Td><Pill tone={risk ? (q.availableSkilled ? "amber" : "red") : "green"}>{risk || "Covered"}</Pill></Td>
            </tr>
          );
        })}
      </STable>
      <p className="-mt-2 text-label-md text-muted-foreground">Automatic assignment only picks people who work a queue and are available. A queue is at risk with fewer than 2 people who can handle it.</p>
      <STable title="Skills matrix" head={["Person", ...queues.map((q) => q.name)]}>
        {people.filter((p) => p.role === "agent").map((p) => (
          <tr key={p.userId}>
            <Td><b>{p.name}</b><div className="text-label-md text-muted-foreground">{p.title}</div></Td>
            {queues.map((q) => {
              const [label, tone] = lvl(p.skills[q.id] ?? 0);
              return <Td key={q.id}>{p.skills[q.id] ? <Pill tone={tone}>{label}</Pill> : <span className="text-muted-foreground">—</span>}</Td>;
            })}
          </tr>
        ))}
        <tr>
          <Td><b>Can handle or expert</b></Td>
          {queues.map((q) => {
            const n = people.filter((p) => p.role === "agent" && (p.skills[q.id] ?? 0) >= 2).length;
            return <Td key={q.id}><b className={cn(n < 2 && "text-destructive")}>{n}</b></Td>;
          })}
        </tr>
      </STable>
      <p className="-mt-2 text-label-md text-muted-foreground">Learning: needs a second check. Can handle: works cases alone. Expert: handles hard cases and coaches others.</p>
    </>
  );
}

export type OrgPerson = { userId: string; name: string | null; title: string; team: string; managerId: string | null; status: string; available: boolean; load: number };

export function OrgChart({ people, me, note }: { people: OrgPerson[]; me: string; note: string }) {
  const ids = new Set(people.map((p) => p.userId));
  const kids = (id: string | null) => people.filter((p) => (id === null ? !p.managerId || !ids.has(p.managerId) : p.managerId === id));
  const node = (p: OrgPerson, depth: number) => (
    <li key={p.userId}>
      <SCard className={cn("mb-2 flex items-center gap-3 p-3", p.userId === me && "border-primary")}>
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-selected text-label-md text-selected-foreground">{initials(p.name)}</span>
        <span className="min-w-0">
          <span className="block truncate text-label-lg">{p.name}</span>
          <span className="block truncate text-label-md text-muted-foreground">{p.title} · {TEAM_LABEL[p.team] ?? p.team}</span>
          <span className="flex items-center gap-1.5 text-label-sm">
            <span aria-hidden="true" className={cn("size-2 rounded-full", p.status === "invited" ? "bg-info" : p.available ? "bg-success" : "bg-surface-highest")} />
            {p.status === "invited" ? "Invite sent" : p.available ? "Available" : "Away"} · {p.load} open
          </span>
        </span>
      </SCard>
      {depth < 6 && kids(p.userId).length ? <ul className="ml-5 border-l border-border pl-4">{kids(p.userId).map((c) => node(c, depth + 1))}</ul> : null}
    </li>
  );
  const roots = kids(null);
  return (
    <SCard className="p-4">
      <h2 className="text-title-md">Org chart</h2>
      <p className="mb-3 text-body-md text-muted-foreground">Who reports to whom. {note}</p>
      {roots.length ? <ul aria-label="Org chart">{roots.map((p) => node(p, 0))}</ul> : <EmptyNote>No one is set up yet.</EmptyNote>}
    </SCard>
  );
}
