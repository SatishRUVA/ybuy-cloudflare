"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { reasonSpec, reviewSpec, money0, type ChangeRow } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { OrgChart, SkillsTab, LEVEL, lvl, type Coverage } from "@/components/staff-app/supervisor/team";
import { EmptyNote, Field, Pill, SBtn, SInput, SSelect, STable, Td, useModal } from "@/components/staff-app/ui";
import { TEAM_LABEL } from "@/lib/staff/format";
import { ROLE_LABEL } from "@/lib/staff/roles";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Role = "agent" | "admin" | "super_admin";
type Person = {
  userId: string; name: string | null; role: Role; status: "active" | "invited"; roleLabel: string; title: string; team: string;
  managerId: string | null; managerName: string | null; queues: string[]; skills: Record<string, number>; shift: string | null;
  capacity: number; available: boolean; onCall: boolean; refundLimitCents: number | null; canApprove: boolean; load: number;
};
type Data = { me: string; people: Person[]; queues: Array<Coverage & { supervisorOnly: boolean }> };

const TABS = [["people", "People"], ["skills", "Skills and coverage"], ["org", "Org chart"]] as const;
type Tab = (typeof TABS)[number][0];
const ROLES: Role[] = ["agent", "admin", "super_admin"];
const TEAMS = Object.keys(TEAM_LABEL);
const limitText = (cents: number | null, role: string) => (role === "super_admin" || cents == null ? "No limit" : money0(cents));

/** Edit form: the limit field only applies to people who aren't Admins. */
function PersonFields({ p, people, queues }: { p: Person; people: Person[]; queues: Data["queues"] }) {
  const [role, setRole] = useState<Role>(p.role);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Role">
          <SSelect name="role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </SSelect>
        </Field>
        <Field label="Job title"><SInput name="title" defaultValue={p.title} required maxLength={80} /></Field>
        <Field label="Team">
          <SSelect name="team" defaultValue={p.team}>{TEAMS.map((t) => <option key={t} value={t}>{TEAM_LABEL[t]}</option>)}</SSelect>
        </Field>
        <Field label="Reports to">
          <SSelect name="manager" defaultValue={p.managerId ?? ""}>
            <option value="">No manager (top of chart)</option>
            {people.filter((x) => x.userId !== p.userId).map((x) => <option key={x.userId} value={x.userId}>{x.name}</option>)}
          </SSelect>
        </Field>
        <Field label="Refund limit ($)" hint={role === "super_admin" ? "Admins have no limit." : undefined}>
          <SInput name="limit" type="number" min={1} step={1} disabled={role === "super_admin"}
            defaultValue={p.refundLimitCents == null ? "" : p.refundLimitCents / 100} />
        </Field>
        <Field label="Most open cases at once"><SInput name="capacity" type="number" min={1} max={100} defaultValue={p.capacity} required /></Field>
      </div>
      <label className="flex items-center gap-2 text-body-md">
        <input type="checkbox" name="approve" defaultChecked={p.canApprove} /> Can approve other people’s decisions
      </label>
      <Field label="Shift"><SInput name="shift" defaultValue={p.shift ?? ""} maxLength={80} placeholder="e.g. Mon–Fri 9–5 CT" /></Field>
      <fieldset className="grid grid-cols-2 gap-1.5">
        <legend className="mb-1 text-label-md">Queues they work</legend>
        {queues.map((q) => (
          <label key={q.id} className="flex items-center gap-2 text-body-md">
            <input type="checkbox" name="queue" value={q.id} defaultChecked={p.queues.includes(q.id)} />{q.name}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-1.5 sm:grid-cols-2">
        <legend className="mb-1 text-label-md">Skills</legend>
        {queues.filter((q) => !q.supervisorOnly).map((q) => (
          <label key={q.id} className="flex items-center justify-between gap-2 text-body-md">
            {q.name}
            <SSelect name={`skill-${q.id}`} className="w-32" defaultValue={String(p.skills[q.id] ?? 0)}>
              {LEVEL.map(([l], i) => <option key={l} value={i}>{l}</option>)}
            </SSelect>
          </label>
        ))}
      </fieldset>
    </>
  );
}

/** Staff and org chart (D9, prototype vTeamHub for Admins): everyone's role, limit, queues, skills and manager. */
export function AdminStaff() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [tab, setTab] = useState<Tab>("people");
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => setData(await rpc<Data>("staff_admin_people")), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const queueName = useMemo(() => new Map(data?.queues.map((q) => [q.id, q.name])), [data]);
  const qn = (id: string) => queueName.get(id) ?? id;
  const topSkills = (p: Person) => Object.entries(p.skills).filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3);

  function edit(p: Person) {
    if (!data) return;
    const people = data.people;
    modal.open({
      title: `Edit ${p.name}`,
      body: <PersonFields p={p} people={people} queues={data.queues} />,
      confirm: "Review changes",
      onConfirm: (f) => {
        const changes: Record<string, unknown> = {};
        const rows: ChangeRow[] = [];
        const role = String(f.get("role")) as Role;
        const title = String(f.get("title") ?? "").trim();
        const team = String(f.get("team"));
        const manager = String(f.get("manager") ?? "") || null;
        if (role !== p.role) { changes.role = role; rows.push({ label: "Role", from: ROLE_LABEL[p.role], to: ROLE_LABEL[role] }); }
        if (title !== p.title) { changes.title = title; rows.push({ label: "Title", from: p.title, to: title }); }
        if (team !== p.team) { changes.team = team; rows.push({ label: "Team", from: TEAM_LABEL[p.team], to: TEAM_LABEL[team] }); }
        if (manager !== p.managerId) {
          for (let x = manager ? people.find((y) => y.userId === manager) : undefined, guard = 0; x && guard < 30; guard++) {
            if (x.userId === p.userId) return "That would make a loop in the org chart.";
            x = x.managerId ? people.find((y) => y.userId === x!.managerId) : undefined;
          }
          changes.managerId = manager;
          rows.push({ label: "Reports to", from: p.managerName ?? "No one", to: manager ? people.find((y) => y.userId === manager)?.name ?? "—" : "No one" });
        }
        const limit = String(f.get("limit") ?? "");
        if (role !== "super_admin" && limit !== "") {
          const cents = Math.round(Number(limit) * 100);
          if (cents !== p.refundLimitCents) { changes.refundLimitCents = cents; rows.push({ label: "Refund limit", from: limitText(p.refundLimitCents, p.role), to: money0(cents) }); }
        }
        const approve = f.get("approve") === "on";
        if (approve !== p.canApprove) {
          changes.canApprove = approve;
          rows.push({ label: "Approving decisions", from: p.canApprove ? "Can approve" : "Can’t approve", to: approve ? "Can approve" : "Can’t approve" });
        }
        const capacity = Number(f.get("capacity"));
        if (capacity !== p.capacity) { changes.capacity = capacity; rows.push({ label: "Most open cases", from: String(p.capacity), to: String(capacity) }); }
        const shift = String(f.get("shift") ?? "").trim();
        if (shift !== (p.shift ?? "")) { changes.shift = shift || null; rows.push({ label: "Shift", from: p.shift ?? "Not set", to: shift || "Not set" }); }
        const picked = f.getAll("queue").map(String);
        const added = picked.filter((q) => !p.queues.includes(q));
        const removed = p.queues.filter((q) => !picked.includes(q));
        if (added.length || removed.length) {
          changes.queues = [...p.queues.filter((q) => picked.includes(q)), ...added];
          for (const q of added) rows.push({ label: `Queue · ${qn(q)}`, from: "Not in the queue", to: "Added" });
          for (const q of removed) rows.push({ label: `Queue · ${qn(q)}`, from: "In the queue", to: "Removed" });
        }
        const skills: Record<string, number> = {};
        let skillsChanged = false;
        for (const q of data.queues.filter((x) => !x.supervisorOnly)) {
          const v = Number(f.get(`skill-${q.id}`) ?? 0);
          if (v) skills[q.id] = v;
          if (v !== (p.skills[q.id] ?? 0)) {
            skillsChanged = true;
            rows.push({ label: `Skill · ${q.name}`, from: lvl(p.skills[q.id] ?? 0)[0], to: lvl(v)[0] });
          }
        }
        for (const [k, v] of Object.entries(p.skills)) if (!data.queues.some((q) => q.id === k && !q.supervisorOnly) && v) skills[k] = v;
        if (skillsChanged) changes.skills = skills;
        if (!rows.length) return "Nothing changed.";
        setTimeout(() => modal.open(reviewSpec({
          title: `Save changes for ${p.name}?`,
          rows,
          what: [
            removed.length ? "Their open cases in removed queues stay with them until finished or moved." : "",
            added.length ? "From now on, automatic assignment can give them new cases from the added queues." : "",
            changes.role ? "Their permissions follow the new role the next time they open the app." : "",
            "Takes effect the next time they open the app. They get an alert listing the changes.",
          ],
          done: "Saved.",
          save: async (reason) => {
            const r = await rpc("staff_member_update", { p_user: p.userId, p_changes: changes, p_reason: reason });
            if (r) void load();
            return Boolean(r);
          },
        })), 0);
      },
    });
  }

  function invite() {
    if (!data) return;
    const boss = data.people.find((x) => x.role === "admin" && x.team === "support" && x.status === "active");
    modal.open({
      title: "Invite a staff member",
      body: (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name"><SInput name="name" required maxLength={80} autoComplete="off" /></Field>
            <Field label="Work email"><SInput name="email" type="email" required autoComplete="off" /></Field>
            <Field label="Job title"><SInput name="title" defaultValue="Support agent" maxLength={80} /></Field>
            <Field label="Role">
              <SSelect name="role" defaultValue="agent">{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</SSelect>
            </Field>
            <Field label="Team">
              <SSelect name="team" defaultValue="support">{TEAMS.map((t) => <option key={t} value={t}>{TEAM_LABEL[t]}</option>)}</SSelect>
            </Field>
            <Field label="Reports to">
              <SSelect name="manager" defaultValue={boss?.userId ?? ""}>
                <option value="">No manager (top of chart)</option>
                {data.people.map((x) => <option key={x.userId} value={x.userId}>{x.name}</option>)}
              </SSelect>
            </Field>
            <Field label="Refund limit ($)" hint="Leave empty for the role’s standard limit. Admins have no limit.">
              <SInput name="limit" type="number" min={1} step={1} placeholder="Standard for the role" />
            </Field>
          </div>
          <fieldset className="grid grid-cols-2 gap-1.5">
            <legend className="mb-1 text-label-md">Queues they’ll work</legend>
            {data.queues.map((q) => (
              <label key={q.id} className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="queue" value={q.id} defaultChecked={q.id === "general"} />{q.name}
              </label>
            ))}
          </fieldset>
        </>
      ),
      what: [
        "They need a YBuy account with that email. Their staff access stays off until you turn it on.",
        "They show in the org chart as “Invite sent”, and automatic assignment skips them.",
        "They can’t see customer data until you turn on their access and they sign in with 2-step verification.",
        "Set their skills with Edit once they join.",
      ],
      confirm: "Send invite",
      onConfirm: async (f) => {
        const role = String(f.get("role"));
        const limit = String(f.get("limit") ?? "");
        const name = String(f.get("name") ?? "").trim();
        const r = await rpc("staff_admin_invite", {
          p_email: String(f.get("email") ?? "").trim(), p_name: name, p_title: String(f.get("title") ?? "").trim(), p_role: role,
          p_team: String(f.get("team")), p_manager: String(f.get("manager") ?? "") || null,
          p_refund_limit_cents: limit && role !== "super_admin" ? Math.round(Number(limit) * 100) : null, p_queues: f.getAll("queue").map(String),
        });
        if (!r) return false;
        toast.success(`Invite sent to ${String(f.get("email") ?? "").trim()}.`);
        void load();
        return undefined;
      },
    });
  }

  function turnOn(p: Person) {
    modal.open(reasonSpec({
      title: `Turn on staff access for ${p.name}?`,
      what: [
        `${p.name} can sign in to ${p.role === "super_admin" ? "YBuy Admin" : "YBuy Support"} with 2-step verification.`,
        "Automatic assignment can give them cases from their queues.",
        "The person who invited them gets an alert.",
      ],
      confirm: "Turn on access",
      done: `${p.name} now has access.`,
      save: async (reason) => {
        const r = await rpc("staff_member_access", { p_user: p.userId, p_on: true, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  function remove(p: Person) {
    const reports = data?.people.filter((x) => x.managerId === p.userId).length ?? 0;
    modal.open(reasonSpec({
      title: `Remove ${p.name}’s access?`,
      what: [
        "They’re signed out of every YBuy staff app and can’t sign back in.",
        p.load ? `${p.load} open case${p.load === 1 ? "" : "s"} go back to their queues unassigned.` : "They have no open cases.",
        reports ? `Their ${reports === 1 ? "direct report moves" : `${reports} direct reports move`} up to their manager.` : "",
        "Their past actions stay in the activity log.",
      ],
      confirm: "Remove access",
      danger: true,
      done: "Access removed.",
      save: async (reason) => {
        const r = await rpc("staff_member_access", { p_user: p.userId, p_on: false, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  return (
    <>
      <StaffPageHeader
        title="Staff and org chart"
        sub="Everyone on the YBuy staff: roles, limits, skills, queues and who reports to whom."
        actions={<SBtn variant="primary" onClick={invite} disabled={!data}>Invite a staff member…</SBtn>}
      />
      <div role="tablist" aria-label="Staff sections" className="mb-4 flex gap-1 border-b border-border">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={cn("-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-label-lg",
              tab === k ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {label}
          </button>
        ))}
      </div>
      {data === null ? <EmptyNote>Loading the staff…</EmptyNote> : (
        <div role="tabpanel" className="flex flex-col gap-4">
          {tab === "people" ? (
            <STable head={["Name", "Title", "Team", "Reports to", "Queues", "Top skills", "Refund limit", "Status", ""]} empty="Nobody is on the staff yet.">
              {data.people.map((p) => (
                <tr key={p.userId}>
                  <Td>
                    <b>{p.name}</b>
                    {p.status === "invited" ? <Pill tone="blue" className="ml-1">Invited</Pill> : null}
                    {p.userId === data.me ? <Pill tone="green" className="ml-1">You</Pill> : null}
                    <div className="text-label-md text-muted-foreground">{p.roleLabel}</div>
                  </Td>
                  <Td>{p.title}</Td>
                  <Td>{TEAM_LABEL[p.team] ?? p.team}</Td>
                  <Td>{p.managerName ?? "—"}</Td>
                  <Td>{p.queues.length ? p.queues.map(qn).join(", ") : "—"}</Td>
                  <Td>{topSkills(p).map(([id]) => <Pill key={id} tone={p.skills[id] === 3 ? "green" : "neutral"} className="m-0.5">{qn(id)}</Pill>)}{topSkills(p).length ? null : "—"}</Td>
                  <Td className="tabular-nums">{limitText(p.refundLimitCents, p.role)}</Td>
                  <Td>{p.status === "invited" ? <Pill tone="blue">Invite sent</Pill> : <Pill tone={p.available ? "green" : "neutral"}>{p.available ? "Available" : "Away"}</Pill>}</Td>
                  <Td>
                    {p.userId === data.me ? null : (
                      <span className="flex flex-wrap gap-1.5">
                        {p.status === "invited" ? <SBtn size="sm" variant="primary" onClick={() => turnOn(p)}>Turn on access…</SBtn> : null}
                        <SBtn size="sm" onClick={() => edit(p)}>Edit…</SBtn>
                        <SBtn size="sm" variant="danger" onClick={() => remove(p)}>Remove access…</SBtn>
                      </span>
                    )}
                  </Td>
                </tr>
              ))}
            </STable>
          ) : tab === "skills" ? (
            <SkillsTab
              people={data.people}
              queues={data.queues.filter((q) => !q.supervisorOnly)}
            />
          ) : <OrgChart people={data.people} me={data.me} note="Change someone’s manager with Edit on the People tab." />}
        </div>
      )}
      {modal.node}
    </>
  );
}
