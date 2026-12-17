"use client";

import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Pick, TrustNoAccess, TrustStatus, useTrustList } from "@/components/staff-app/trust/shared";
import { EmptyNote, Pill, SBtn, STable, Td, useModal } from "@/components/staff-app/ui";
import { ago, fmtDate, fmtTime } from "@/lib/staff/format";

type Row = {
  userId: string; account: string | null; status: "restricted" | "suspended"; reason: string | null; since: string; until: string | null;
  appeal: { id: string; message: string; at: string } | null; pending: string[] | null;
};
type Data = { lockoutMonths: number; items: Row[] };

/** Restrictions and appeals (X11): limited accounts. Restrictions are temporary and ours to set; suspensions need a supervisor. */
export function Restrictions() {
  const { rpc, data, denied, load, now } = useTrustList<Data>("staff_trust_restrictions");
  const modal = useModal();

  function lift(r: Row) {
    const name = r.account ?? "this account";
    const suspended = r.status === "suspended";
    modal.open({
      title: suspended ? `Ask to lift the suspension for ${name}` : `Lift restriction on ${name}`,
      body: <ReasonField placeholder={suspended ? "Why…" : "e.g. Investigation found nothing"} />,
      what: suspended
        ? ["A supervisor reviews it in Approvals."]
        : [`${name} can book and list again right away.`, "They get an email saying the account is back to normal."],
      confirm: suspended ? "Send" : "Lift",
      onConfirm: async (f) => {
        const res = await rpc("staff_trust_restriction_lift", { p_user: r.userId, p_reason: String(f.get("why") ?? "") });
        if (!res) return false;
        toast.success(suspended ? "Sent to a supervisor." : "Lifted.");
        void load();
      },
    });
  }

  function decideAppeal(r: Row, lockoutMonths: number) {
    const name = r.account ?? "this account";
    modal.open({
      title: `Appeal from ${name}`,
      body: (
        <>
          <p className="text-body-md">“{r.appeal?.message}”</p>
          <Pick name="decision" legend="Decision" options={[
            { value: "keep", label: `Keep the ${r.status} in place` },
            { value: "lift", label: "Lift it" },
          ]} />
          <ReasonField placeholder="Why…" />
        </>
      ),
      what: ["The customer gets an email with the decision.", `Appeals are final; they can’t appeal again for ${lockoutMonths} months.`],
      confirm: "Send decision",
      onConfirm: async (f) => {
        const res = await rpc<{ needsApproval: boolean }>("staff_trust_appeal_decide", {
          p_user: r.userId, p_decision: String(f.get("decision")), p_reason: String(f.get("why") ?? ""),
        });
        if (!res) return false;
        toast.success(res.needsApproval ? "Sent to a supervisor." : "Decision sent.");
        void load();
      },
    });
  }

  if (denied) return <TrustNoAccess />;
  return (
    <>
      <StaffPageHeader
        title="Restrictions and appeals"
        sub="Accounts that are limited. Restrictions are temporary and yours to set; suspensions need a supervisor’s approval."
      />
      {data === null ? <EmptyNote>Loading restrictions…</EmptyNote> : (
        <STable head={["Account", "Status", "Reason", "Since", "Until", "Appeal", ""]} empty="No accounts are limited.">
          {data.items.map((r) => (
            <tr key={r.userId}>
              <Td><b>{r.account ?? "Customer"}</b></Td>
              <Td>
                <TrustStatus status={r.status} />
                {r.pending ? <Pill tone="purple" className="mt-1">Waiting for approval</Pill> : null}
              </Td>
              <Td>{r.reason}</Td>
              <Td>{ago(r.since, now)}</Td>
              <Td>{r.until ? fmtTime(r.until) : "Until lifted"}</Td>
              <Td>{r.appeal ? <span className="text-label-lg">“{r.appeal.message}” Submitted {fmtDate(r.appeal.at)}</span> : "—"}</Td>
              <Td>
                <div className="flex flex-wrap justify-end gap-1.5">
                  {r.appeal ? <SBtn size="sm" variant="primary" onClick={() => decideAppeal(r, data.lockoutMonths)}>Decide appeal…</SBtn> : null}
                  <SBtn size="sm" onClick={() => lift(r)}>Lift…</SBtn>
                </div>
              </Td>
            </tr>
          ))}
        </STable>
      )}
      {modal.node}
    </>
  );
}
