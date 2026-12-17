"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { NoAccess, StatusPill } from "@/components/staff-app/finance/shared";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Kpi, KpiRow, SBtn, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { fmtShort, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Evidence = { pin: boolean; receipt: boolean; msgs: boolean; photos: number };
type Chargeback = {
  id: string; payment: string | null; bookingCode: string | null; customer: string | null; amountCents: number;
  reason: string | null; status: string; due: string | null; closedAt: string | null; evidence: Evidence;
};

const SUMMARY = "The renter collected the item in person; the owner confirmed pickup with the renter’s one-time PIN. Return was completed and photographed.";
const reasonText = (r: string | null) => (r ? r.charAt(0).toUpperCase() + r.slice(1).replace(/_/g, " ") : "—");

/** Chargebacks (X6): disputes with the customer's bank, and the response before the deadline. */
export function Chargebacks() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Chargeback[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => {
    const r = await rpc<{ items: Chargeback[] }>("staff_finance_chargebacks", {}, { quiet: true });
    if (r) setItems(r.items); else setDenied(true);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);

  function respond(c: Chargeback) {
    const rows: Array<[keyof Evidence, string, boolean]> = [
      ["pin", "Pickup PIN confirmation (proves handover)", c.evidence.pin],
      ["receipt", "Receipt and terms the customer accepted", c.evidence.receipt],
      ["msgs", "Messages between renter and owner", c.evidence.msgs],
      ["photos", `Pickup and return photos (${c.evidence.photos})`, c.evidence.photos > 0],
    ];
    modal.open({
      title: `Respond to ${c.id}`,
      body: (
        <>
          <p className="text-body-md text-muted-foreground">
            {c.customer ?? "Customer"} · {money(c.amountCents)} · {reasonText(c.reason)} · due {fmtShort(c.due)}
          </p>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-label-lg">Evidence to send</legend>
            {rows.map(([k, label, have]) => (
              <label key={k} className="flex items-center gap-2 text-body-md">
                <input type="checkbox" name="evidence" value={k} defaultChecked={have} disabled={!have} className="size-4" />
                {label}{have ? "" : " · not available"}
              </label>
            ))}
          </fieldset>
          <Field label="Summary for the bank"><STextarea name="summary" rows={3} required minLength={10} defaultValue={SUMMARY} /></Field>
        </>
      ),
      what: [
        "YBuy saves this summary and evidence list into the dispute in Stripe as a draft. Nothing goes to the bank yet.",
        "Open the dispute in the Stripe dashboard, attach the photos and receipts, and press Submit before the deadline. Submitting is final.",
        "After you submit, the status changes to Under review. Banks usually decide within 60–75 days.",
      ],
      confirm: "Save evidence to Stripe",
      onConfirm: async (f) => {
        const r = await rpc("staff_finance_chargeback_respond", {
          p_dispute: c.id, p_evidence: f.getAll("evidence").map(String), p_summary: String(f.get("summary") ?? ""),
        });
        if (!r) return false;
        toast.success("Evidence saved to Stripe as a draft. Finish and submit it in the Stripe dashboard.");
        void load();
        reload();
      },
    });
  }

  if (denied) return <NoAccess />;
  const list = items ?? [];
  const open = list.filter((c) => c.status === "needs_response");
  const yearStart = new Date(new Date(now).getFullYear(), 0, 1).getTime();
  return (
    <>
      <StaffPageHeader
        title="Chargebacks"
        sub="When a customer disputes a charge with their bank. Respond before the deadline or the money is lost automatically."
      />
      <KpiRow>
        <Kpi label="Needs response" value={open.length} />
        <Kpi label="Under review" value={list.filter((c) => c.status === "under_review").length} />
        <Kpi label="Won this year" value={list.filter((c) => c.status === "won" && c.closedAt && new Date(c.closedAt).getTime() >= yearStart).length} />
        <Kpi label="At risk" value={money(open.reduce((sum, c) => sum + c.amountCents, 0))} />
      </KpiRow>
      {items === null ? <EmptyNote>Loading chargebacks…</EmptyNote> : (
        <STable head={["Dispute", "Customer", "Amount", "Reason", "Respond by", "Status", ""]} empty="No chargebacks.">
          {list.map((c) => (
            <tr key={c.id}>
              <Td>
                <span className="text-label-md font-semibold">{c.id}</span>
                <div className="text-label-md text-muted-foreground">{[c.bookingCode, c.payment].filter(Boolean).join(" · ")}</div>
              </Td>
              <Td>{c.customer ?? "—"}</Td>
              <Td className="tabular-nums">{money(c.amountCents)}</Td>
              <Td>{reasonText(c.reason)}</Td>
              <Td className={cn(c.due && new Date(c.due).getTime() - now < 36 * 60 * 60 * 1000 && "text-destructive")}>
                {c.due ? fmtShort(c.due) : "—"}
              </Td>
              <Td><StatusPill status={c.status} /></Td>
              <Td>{c.status === "needs_response" ? <div className="flex justify-end"><SBtn size="sm" variant="primary" onClick={() => respond(c)}>Build response…</SBtn></div> : null}</Td>
            </tr>
          ))}
        </STable>
      )}
      {modal.node}
    </>
  );
}
