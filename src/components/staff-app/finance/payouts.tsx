"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { NoAccess, ReasonField, StatusPill } from "@/components/staff-app/finance/shared";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, SBtn, STable, Td, useModal } from "@/components/staff-app/ui";
import { fmtDate, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Payout = {
  id: string; code: string; owner: string | null; amountCents: number; bookingCode: string | null; status: string;
  canPause: boolean; why: string | null; eligibleAt: string; paidAt: string | null; askedAt: string | null;
};

function when(p: Payout) {
  if (p.status === "held") return "When released";
  if (p.status === "failed") return p.askedAt ? "Waiting for owner" : "Needs new bank details";
  if (p.status === "paid") return `Paid ${fmtDate(p.paidAt)}`;
  return fmtDate(p.eligibleAt);
}

/** Payouts (X7): money going to owners. Release held ones, pause upcoming ones, ask for bank details. */
export function Payouts() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Payout[] | null>(null);
  const [denied, setDenied] = useState(false);
  const load = useCallback(async () => {
    const r = await rpc<{ items: Payout[] }>("staff_finance_payouts", {}, { quiet: true });
    if (r) setItems(r.items); else setDenied(true);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);
  const act = (p: Payout, action: string, reason: string | null, text: string) => async () => {
    const r = await rpc("staff_finance_payout_act", { p_transfer: p.id, p_action: action, p_reason: reason });
    if (!r) return false;
    toast.success(text);
    void load();
    reload();
  };

  function release(p: Payout) {
    modal.open({
      title: `Release payout ${p.code}`,
      body: (
        <>
          <p>{money(p.amountCents)} to {p.owner ?? "the owner"}. Paused because: {p.why ?? "—"}.</p>
          <ReasonField placeholder="e.g. Claim decided in owner’s favor" />
        </>
      ),
      what: ["The payout goes out in the next daily run."],
      confirm: "Release",
      onConfirm: (f) => act(p, "release", String(f.get("why") ?? ""), "Payout released.")(),
    });
  }
  function pause(p: Payout) {
    modal.open({
      title: `Pause payout ${p.code}`,
      body: <ReasonField placeholder="e.g. New claim opened on this booking" />,
      what: ["The payout won’t go out until someone releases it."],
      confirm: "Pause",
      onConfirm: (f) => act(p, "pause", String(f.get("why") ?? ""), "Payout paused.")(),
    });
  }
  function ask(p: Payout) {
    modal.open({
      title: `Ask ${p.owner ?? "the owner"} for bank details`,
      body: <p>The last payout failed: {p.why ?? "—"}.</p>,
      what: [
        "The owner gets an email to update their bank in Stripe.",
        "The payout retries automatically once the bank is updated.",
      ],
      confirm: "Send request",
      onConfirm: act(p, "ask_bank", null, `Request sent to ${p.owner ?? "the owner"}.`),
    });
  }

  if (denied) return <NoAccess />;
  return (
    <>
      <StaffPageHeader
        title="Payouts"
        sub="Money going to owners. Paused payouts wait for a claim decision; failed ones need new bank details from the owner."
      />
      {items === null ? <EmptyNote>Loading payouts…</EmptyNote> : (
        <STable head={["Payout", "Owner", "Amount", "Status", "Why", "When", ""]} empty="No payouts yet.">
          {items.map((p) => (
            <tr key={p.id}>
              <Td>
                <span className="text-label-md">{p.code}</span>
                {p.bookingCode ? <div className="text-label-md text-muted-foreground">{p.bookingCode}</div> : null}
              </Td>
              <Td>{p.owner ?? "—"}</Td>
              <Td className="tabular-nums">{money(p.amountCents)}</Td>
              <Td><StatusPill status={p.status} /></Td>
              <Td>{p.why ?? "—"}</Td>
              <Td>{when(p)}</Td>
              <Td>
                <div className="flex justify-end">
                  {p.status === "held" ? <SBtn size="sm" onClick={() => release(p)}>Release…</SBtn>
                    : p.status === "failed" ? <SBtn size="sm" onClick={() => ask(p)}>Ask for bank details…</SBtn>
                    : p.canPause ? <SBtn size="sm" onClick={() => pause(p)}>Pause…</SBtn> : null}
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
