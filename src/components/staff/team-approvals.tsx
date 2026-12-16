"use client";

import { toast } from "sonner";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminTime } from "@/components/ui/local-time";
import { Skeleton } from "@/components/ui/skeleton";
import { ReasonCodeDialog, type ReasonOption } from "@/components/portal/reason-code-dialog";
import { useStaffAction } from "@/components/portal/use-staff-action";
import { useStaffData } from "@/components/portal/use-staff-data";
import { formatCents } from "@/lib/search/format";
import { hasRole } from "@/lib/staff/roles";
import type { Overview, TeamMember } from "./types";

const card = "rounded-lg border border-border bg-card p-5";

/** Team load, capacity and on call. Supervisors set capacity; Admins set who is on call. */
export function TeamView() {
  const { data, loading, error, refresh } = useStaffData<Overview>("staff_support_overview");
  const save = useStaffAction("staff_set_team");
  const [caps, setCaps] = useState<Record<string, string>>({});
  if (loading && !data) return <Skeleton className="h-72 w-full" />;
  if (error || !data) return <Banner tone="error" title={error ?? "Team is unavailable."} />;
  const admin = hasRole(data.role, "admin");

  async function apply(m: TeamMember, patch: { p_capacity?: number; p_on_call?: boolean }) {
    if (await save.run({ p_user: m.userId, p_capacity: null, p_on_call: null, p_reason: "Team settings", ...patch })) {
      toast.success("Team updated.");
      await refresh();
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {save.error ? <Banner tone="error" title={save.error} /> : null}
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-left text-body-md">
          <thead className="border-b border-border text-muted-foreground">
            <tr>
              <th scope="col" className="p-4">Name</th>
              <th scope="col" className="p-4">Role</th>
              <th scope="col" className="p-4">Status</th>
              <th scope="col" className="p-4 text-right">Open cases</th>
              <th scope="col" className="p-4">Capacity</th>
              {admin ? <th scope="col" className="p-4">On call</th> : null}
            </tr>
          </thead>
          <tbody>
            {data.team.map((m) => (
              <tr key={m.userId} className="border-b border-border last:border-0">
                <td className="p-4">{m.name}</td>
                <td className="p-4">{m.roleLabel}</td>
                <td className="p-4">
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden="true" className={m.available ? "size-2.5 rounded-full bg-success" : "size-2.5 rounded-full bg-border"} />
                    {m.available ? "Available" : "Away"}
                  </span>
                </td>
                <td className="p-4 text-right tabular-nums">
                  <span className={m.load >= m.capacity ? "text-destructive" : undefined}>{m.load}</span>
                </td>
                <td className="p-4">
                  <span className="flex items-center gap-2">
                    <Input type="number" min={1} max={100} aria-label={`Capacity for ${m.name}`} className="w-24"
                      value={caps[m.userId] ?? String(m.capacity)} onChange={(e) => setCaps((c) => ({ ...c, [m.userId]: e.target.value }))} />
                    <Button size="sm" variant="secondary" disabled={save.pending || Number(caps[m.userId] ?? m.capacity) === m.capacity}
                      onClick={() => void apply(m, { p_capacity: Number(caps[m.userId]) })}>Save</Button>
                  </span>
                </td>
                {admin ? (
                  <td className="p-4">
                    <Button size="sm" variant={m.onCall ? "primary" : "ghost"} disabled={save.pending}
                      onClick={() => void apply(m, { p_on_call: !m.onCall })}>{m.onCall ? "On call" : "Make on call"}</Button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`${card} text-body-md text-muted-foreground`}>
        New cases in queues with automatic assignment go to the available person with the fewest open cases who still has room.
        Urgent cases outside support hours page the person on call.
      </p>
    </div>
  );
}

type Approval = {
  id: string;
  kind: string;
  entityType: string;
  requestedCents: number | null;
  reason: string;
  requestedBy: string;
  requesterRole: string;
  createdAt: string;
  bookingCode: string | null;
  canDecide: boolean;
};

const DECISION_REASONS: ReasonOption[] = [
  { value: "policy", label: "Within policy" },
  { value: "evidence", label: "Evidence supports it" },
  { value: "goodwill", label: "Goodwill" },
  { value: "insufficient", label: "Not enough evidence" },
  { value: "other", label: "Other" },
];

/** Pending approvals. Supervisors decide agents' refunds up to their own limit; Admins decide all. */
export function ApprovalsView() {
  const { data, loading, error, refresh } = useStaffData<{ items: Approval[] }>("staff_my_approvals");
  const decide = useStaffAction("staff_decide_money_approval");
  const [pending, setPending] = useState<{ item: Approval; approve: boolean } | null>(null);
  if (loading && !data) return <Skeleton className="h-60 w-full" />;
  if (error || !data) return <Banner tone="error" title={error ?? "Approvals are unavailable."} />;
  const items = data.items;

  return (
    <div className="flex flex-col gap-4">
      {decide.error ? <Banner tone="error" title={decide.error} /> : null}
      {items.length === 0 ? (
        <p className={`${card} text-body-md text-muted-foreground`}>Nothing is waiting for approval.</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="approvals">
          {items.map((a) => (
            <li key={a.id} className={`${card} flex flex-wrap items-center justify-between gap-3`}>
              <div className="min-w-0">
                <p className="text-title-md">
                  {a.kind === "refund" ? "Refund" : a.kind === "dispute_payout" ? "Dispute payout" : "Change"}
                  {a.requestedCents !== null ? ` · ${formatCents(a.requestedCents)}` : ""}
                  {a.bookingCode ? ` · ${a.bookingCode}` : ""}
                </p>
                <p className="text-body-sm text-muted-foreground">
                  {a.requestedBy} ({a.requesterRole}) · <AdminTime iso={a.createdAt} />
                </p>
                <p className="mt-1 text-body-md">{a.reason}</p>
              </div>
              {a.canDecide ? (
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => setPending({ item: a, approve: true })}>Approve</Button>
                  <Button size="sm" variant="secondary" onClick={() => setPending({ item: a, approve: false })}>Deny</Button>
                </div>
              ) : (
                <span className="text-body-sm text-muted-foreground">Needs an Admin</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {pending ? (
        <ReasonCodeDialog open title={pending.approve ? "Approve this request" : "Deny this request"}
          description={pending.approve ? "An approved refund goes to the refund queue." : "The requester sees your reason."}
          confirmLabel={pending.approve ? "Approve" : "Deny"} options={DECISION_REASONS}
          onCancel={() => setPending(null)}
          onConfirm={(r) => void (async () => {
            const ok = await decide.run({ p_request: pending.item.id, p_approve: pending.approve, p_reason: r.note, p_code: r.code });
            setPending(null);
            if (ok) {
              toast.success(pending.approve ? "Approved." : "Denied.");
              await refresh();
            }
          })()} />
      ) : null}
    </div>
  );
}
