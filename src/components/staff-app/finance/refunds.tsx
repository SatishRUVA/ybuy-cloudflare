"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { NoAccess, ReasonField, StatusPill } from "@/components/staff-app/finance/shared";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, SBtn, SInput, STable, Td, useModal } from "@/components/staff-app/ui";
import { ago, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Refund = {
  id: string; code: string; request: boolean; caseId: string | null; caseCode: string | null; customer: string | null;
  amountCents: number; reason: string; askedBy: string | null; askedById: string | null; status: string; at: string;
};
type Data = { limitCents: number; me: string; items: Refund[] };

/** Refunds (X5): requests above an agent's limit, and the refunds Finance issued. */
export function Refunds() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [data, setData] = useState<Data | null>(null);
  const [denied, setDenied] = useState(false);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => {
    const r = await rpc<Data>("staff_finance_refunds", {}, { quiet: true });
    if (r) setData(r); else setDenied(true);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);
  const done = () => { void load(); reload(); };

  function issue(limitCents: number) {
    modal.open({
      title: "Issue a refund",
      body: (
        <>
          <Field label="Case code" hint="The refund is recorded on this case.">
            <SInput name="case" required placeholder="e.g. CS-1042" autoComplete="off" />
          </Field>
          <Field label="Amount ($)"><SInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
          <ReasonField placeholder="e.g. Owner cancelled at pickup" />
        </>
      ),
      what: [
        `Up to your limit (${money(limitCents)}): refunded to the original card now.`,
        "Above it: sent to Leadership for approval.",
        "The customer gets the “Refund sent” email. Banks take 5–10 business days.",
      ],
      confirm: "Review and send",
      onConfirm: async (f) => {
        const cents = Math.round(Number(f.get("amount")) * 100);
        if (!Number.isFinite(cents) || cents <= 0) return "Enter an amount above $0.";
        const r = await rpc<{ needsApproval: boolean }>("staff_finance_refund_issue", {
          p_case_code: String(f.get("case") ?? ""), p_amount_cents: cents, p_reason: String(f.get("why") ?? ""),
        });
        if (!r) return false;
        toast.success(r.needsApproval ? "Sent for approval." : "Refund sent.");
        done();
      },
    });
  }

  function approve(r: Refund) {
    modal.open({
      title: `Approve refund ${r.code}`,
      body: (
        <>
          <p>{money(r.amountCents)} to {r.customer ?? "the customer"} · case {r.caseCode ?? "—"}</p>
          <p className="text-body-md text-muted-foreground">{r.reason}</p>
        </>
      ),
      what: [
        "The money goes back to the customer’s original card now.",
        `${r.askedBy ?? "The agent"} and the customer are told.`,
      ],
      confirm: "Approve and refund",
      onConfirm: async () => {
        const r2 = await rpc("staff_finance_refund_decide", { p_request: r.id, p_approve: true, p_reason: null });
        if (!r2) return false;
        toast.success("Refund sent.");
        done();
      },
    });
  }

  function decline(r: Refund) {
    modal.open({
      title: `Decline refund ${r.code}`,
      body: <ReasonField placeholder="e.g. Already refunded on another case" />,
      what: [
        `${r.askedBy ?? "The agent"} gets an alert with your reason.`,
        "The customer isn’t messaged; the agent replies on the case.",
      ],
      confirm: "Decline",
      danger: true,
      onConfirm: async (f) => {
        const r2 = await rpc("staff_finance_refund_decide", { p_request: r.id, p_approve: false, p_reason: String(f.get("why") ?? "") });
        if (!r2) return false;
        toast.success("Declined.");
        done();
      },
    });
  }

  if (denied) return <NoAccess />;
  const limit = data?.limitCents ?? 0;
  return (
    <>
      <StaffPageHeader
        title="Refunds"
        sub={`Refunds above an agent’s limit come here. Your limit: ${money(limit)}.`}
        actions={<SBtn variant="primary" disabled={!data} onClick={() => issue(limit)}>Issue a refund…</SBtn>}
      />
      {data === null ? <EmptyNote>Loading refunds…</EmptyNote> : (
        <STable head={["Request", "Customer", "Amount", "Reason", "Asked by", "Status", ""]} empty="No refund requests yet.">
          {data.items.map((r) => (
            <tr key={r.id}>
              <Td>
                <span className="text-label-lg">{r.code}</span>
                <div className="text-label-md text-muted-foreground">
                  Case {r.caseId ? <Link href={`/support/cases?case=${r.caseId}`} className="hover:underline">{r.caseCode}</Link> : (r.caseCode ?? "—")} · {ago(r.at, now)}
                </div>
              </Td>
              <Td>{r.customer ?? "—"}</Td>
              <Td className="tabular-nums">{money(r.amountCents)}</Td>
              <Td>{r.reason}</Td>
              <Td>{r.askedBy ?? "—"}</Td>
              <Td><StatusPill status={r.status} /></Td>
              <Td>
                {r.status === "needs_approval" && r.askedById !== data.me ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <SBtn size="sm" variant="primary" onClick={() => approve(r)}>Approve…</SBtn>
                    <SBtn size="sm" onClick={() => decline(r)}>Decline…</SBtn>
                  </div>
                ) : null}
              </Td>
            </tr>
          ))}
        </STable>
      )}
      {modal.node}
    </>
  );
}
