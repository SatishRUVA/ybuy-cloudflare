"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { OUTCOME_LABEL, ago, fmtDate, money } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Why = "own" | "over_limit" | "admin_only" | null;
type Item = {
  id: string; kind: "refund" | "dispute_payout" | "account_action" | "config_change"; requestedCents: number | null; reason: string;
  requestedBy: string | null; requesterRole: string | null; requesterLimitCents: number | null; outcome: string | null; createdAt: string;
  bookingCode: string | null; caseId: string | null; caseCode: string | null; customer: string | null; changes: string[] | null;
  canDecide: boolean; why: Why;
};
type Appeal = {
  kind: "account" | "case"; id: string; who: string | null; message: string | null; at: string; what: string; caseId?: string;
  caseCode?: string; subject?: string; originalBy: string | null; reviewer?: string | null; canDecide: boolean; why: "own_decision" | null;
};
type Data = { role: string; limitCents: number | null; appealDays: number | null; items: Item[]; appeals: Appeal[] };

const KIND: Record<Item["kind"], string> = {
  refund: "Refund", dispute_payout: "Dispute decision", account_action: "Account request", config_change: "Settings change",
};
const limit = (cents: number | null) => cents == null ? "No limit" : `$${(cents / 100).toLocaleString("en-US")}`;
const decisionOf = (i: Item) => (i.kind === "dispute_payout" && i.outcome ? OUTCOME_LABEL[i.outcome] : null) ?? KIND[i.kind];
const KEEP_NOTE = "The evidence supports the original decision, so it stays as it is.";

/** Approvals and appeals (S5, prototype vApprovals): decisions waiting for approval, account restrictions agents asked for, and appeals. */
export function Approvals() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [data, setData] = useState<Data | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => setData(await rpc<Data>("staff_my_approvals")), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const done = () => { void load(); reload(); };
  const myLimit = data?.limitCents ?? null;

  const whyText = (w: Why) => w === "own" ? "Your own decision" : w === "over_limit" ? `Above your ${money(myLimit ?? 0)} limit: an Admin decides` : "An Admin decides";

  function approve(i: Item) {
    const dispute = i.kind === "dispute_payout";
    const who = i.requestedBy ?? "The agent";
    modal.open({
      title: `Approve and apply: ${decisionOf(i)} ${money(i.requestedCents)}?`,
      body: (
        <>
          <p className="text-body-md">Recorded by {who}: “{i.reason}”</p>
          <p className="text-label-md text-muted-foreground">{i.customer ?? "The customer"}{i.bookingCode ? ` · ${i.bookingCode}` : ""}</p>
          {dispute ? <ReasonField placeholder="e.g. The photos back up the claim" /> : null}
        </>
      ),
      what: dispute
        ? [`The decision is applied and ${money(i.requestedCents)} is sent back to the customer’s card.`, "The dispute resolves and both sides get the decision.", "Either side can appeal within the appeal window.", `${who} is told.`]
        : [`${money(i.requestedCents)} goes back to the customer’s original card now.`, `${who} is told.`, "The approval is saved in the activity log."],
      confirm: "Approve and apply",
      onConfirm: async (f) => {
        const r = dispute
          ? await rpc("staff_decide_money_approval", { p_request: i.id, p_approve: true, p_reason: String(f.get("why") ?? ""), p_code: "dispute_decision" })
          : await rpc("staff_finance_refund_decide", { p_request: i.id, p_approve: true, p_reason: null });
        if (!r) return false;
        toast.success(dispute ? "Approved and applied. Both sides were notified." : "Refund sent.");
        done();
      },
    });
  }

  function returnToAgent(i: Item) {
    const dispute = i.kind === "dispute_payout";
    const who = i.requestedBy ?? "The agent";
    modal.open({
      title: `Return ${i.caseCode ?? "the request"} to ${who}`,
      body: <ReasonField label="What should change? (staff only)" placeholder="e.g. Need a clearer photo before we refund" />,
      what: ["No money moves.", dispute ? `The case goes back to Under review with ${who}, who gets an alert with your note.` : `${who} gets an alert with your note.`, "The customer isn’t told."],
      confirm: "Return to agent",
      danger: true,
      onConfirm: async (f) => {
        const why = String(f.get("why") ?? "");
        const r = dispute
          ? await rpc("staff_decide_money_approval", { p_request: i.id, p_approve: false, p_reason: why, p_code: "dispute_decision" })
          : await rpc("staff_finance_refund_decide", { p_request: i.id, p_approve: false, p_reason: why });
        if (!r) return false;
        toast.success(`Returned to ${who}.`);
        done();
      },
    });
  }

  function approveAccount(i: Item) {
    const changes = i.changes ?? [];
    const name = i.customer ?? "the customer";
    modal.open({
      title: `Approve for ${name}: ${changes.join(", ")}?`,
      body: (
        <>
          <p className="text-body-md text-muted-foreground">{i.reason}</p>
          <Field label="Note (optional, saved to the activity log)"><STextarea name="why" rows={2} /></Field>
        </>
      ),
      what: [
        `The change applies to ${name}’s account right away.`,
        changes.includes("suspended") ? "They can’t sign in. Their listings are hidden and future bookings are cancelled with full refunds." : "",
        changes.includes("restricted") ? "They can’t book or list. Existing bookings go ahead." : "",
        changes.includes("payouts blocked") ? "Their payouts stop until someone unblocks them." : "",
        "The customer gets an email with the reason if the agent chose to tell them.",
        "The agent who asked gets an alert.",
      ].filter(Boolean),
      confirm: "Approve change",
      onConfirm: async (f) => {
        const r = await rpc("staff_account_action_decide", { p_request: i.id, p_approve: true, p_reason: String(f.get("why") ?? "") || null });
        if (!r) return false;
        toast.success("Account request approved.");
        done();
      },
    });
  }

  function declineAccount(i: Item) {
    modal.open({
      title: `Decline account request for ${i.customer ?? "the customer"}`,
      body: <ReasonField placeholder="e.g. Not enough evidence yet" />,
      what: [`${i.requestedBy ?? "The agent"} gets an alert with your reason.`, "The account stays as it is.", "The customer isn’t messaged."],
      confirm: "Decline",
      danger: true,
      onConfirm: async (f) => {
        const r = await rpc("staff_account_action_decide", { p_request: i.id, p_approve: false, p_reason: String(f.get("why") ?? "") });
        if (!r) return false;
        toast.success("Declined.");
        done();
      },
    });
  }

  function decideAppeal(a: Appeal, decision: "keep" | "change") {
    const keep = decision === "keep";
    const account = a.kind === "account";
    modal.open({
      title: keep ? `Keep the original decision${a.caseCode ? ` on ${a.caseCode}` : ""}?` : account ? "Lift the limit on this account" : `Record a new decision${a.caseCode ? ` on ${a.caseCode}` : ""}`,
      body: (
        <>
          <p className="text-body-md">“{a.message}”</p>
          <p className="text-label-md text-muted-foreground">{a.who} · original: {a.what} · decided by {a.originalBy ?? "the system"}</p>
          {account ? <ReasonField placeholder={keep ? "e.g. The evidence supports the original decision" : "e.g. The new photos show the damage was already there"} /> : (
            <Field label="Explanation sent to both sides">
              <STextarea name="why" rows={3} required minLength={3} defaultValue={keep ? KEEP_NOTE : undefined} placeholder="e.g. The new photos show the damage was already there" />
            </Field>
          )}
        </>
      ),
      what: keep
        ? ["No money moves beyond the original decision.", account ? "The customer gets an email. Appeals are final for the lock-out period." : "Both sides get your explanation by email and in the app.", account ? "The appeal is closed." : "The case is resolved and can’t be appealed again.", "Your reason is saved in the activity log."]
        : account
          ? ["The restriction or suspension is lifted now; payout blocks and hidden listings stay as they are.", "The customer gets an email.", "Your reason is saved in the activity log."]
          : ["The case goes back under review, assigned to you, to record the new decision.", "Money doesn’t move until you record it on the case.", "Both sides are told the appeal was accepted."],
      confirm: keep ? "Keep original decision" : account ? "Lift" : "Reopen for a new decision",
      danger: keep,
      onConfirm: async (f) => {
        const r = await rpc("staff_appeal_decide", { p_kind: a.kind, p_id: a.id, p_decision: decision, p_reason: String(f.get("why") ?? "") });
        if (!r) return false;
        toast.success("Appeal decided.");
        done();
      },
    });
  }

  const waiting = data?.items.filter((i) => i.kind !== "account_action") ?? [];
  const accounts = data?.items.filter((i) => i.kind === "account_action") ?? [];
  const caseLink = (id: string | null, code: string | null) => id ? <Link href={`/supervisor/cases?case=${id}`} className="text-primary underline underline-offset-2">{code}</Link> : (code ?? "—");

  return (
    <>
      <StaffPageHeader
        title="Approvals and appeals"
        sub={`Decisions above an agent’s refund limit, account restrictions agents asked for, and appeals. You can approve up to ${data ? (data.limitCents == null ? "any amount" : limit(data.limitCents)) : "…"}.`}
      />
      {data === null ? <EmptyNote>Loading approvals…</EmptyNote> : (
        <div className="flex flex-col gap-4">
          <STable title="Waiting for approval" head={["Case", "Decision", "Amount", "Requested by", "Their limit", "Note", ""]} empty="Nothing waiting.">
            {waiting.map((i) => (
              <tr key={i.id}>
                <Td>
                  <b>{caseLink(i.caseId, i.caseCode)}</b>
                  <div className="text-label-md text-muted-foreground">{i.customer ?? "—"}{i.bookingCode ? ` · ${i.bookingCode}` : ""}</div>
                </Td>
                <Td>{decisionOf(i)}</Td>
                <Td className="tabular-nums"><b>{money(i.requestedCents)}</b></Td>
                <Td>{i.requestedBy ?? "—"}<div className="text-label-md text-muted-foreground">{ago(i.createdAt, now)}</div></Td>
                <Td>{limit(i.requesterLimitCents)}</Td>
                <Td className="text-body-md">{i.reason}</Td>
                <Td>
                  {i.canDecide ? (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <SBtn size="sm" variant="primary" onClick={() => approve(i)}>Approve and apply…</SBtn>
                      <SBtn size="sm" variant="danger" onClick={() => returnToAgent(i)}>Return to agent…</SBtn>
                    </div>
                  ) : <Pill tone="neutral" className="whitespace-normal">{whyText(i.why)}</Pill>}
                </Td>
              </tr>
            ))}
          </STable>

          <STable title="Account restrictions requested by agents" head={["Customer", "Requested change", "Reason", "Requested by", ""]} empty="Nothing waiting.">
            {accounts.map((i) => (
              <tr key={i.id}>
                <Td><b>{i.customer ?? "—"}</b><div className="text-label-md text-muted-foreground">{i.caseId ? <>Case {caseLink(i.caseId, i.caseCode)} · </> : null}{ago(i.createdAt, now)}</div></Td>
                <Td>{(i.changes ?? []).join(", ")}</Td>
                <Td className="text-body-md">{i.reason}</Td>
                <Td>{i.requestedBy ?? "—"}</Td>
                <Td>
                  {i.canDecide ? (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <SBtn size="sm" variant="primary" onClick={() => approveAccount(i)}>Approve…</SBtn>
                      <SBtn size="sm" variant="danger" onClick={() => declineAccount(i)}>Decline…</SBtn>
                    </div>
                  ) : <Pill tone="neutral" className="whitespace-normal">{whyText(i.why)}</Pill>}
                </Td>
              </tr>
            ))}
          </STable>

          <STable title="Appeals" head={["Case", "Appealed by", "Reason", "Original decision", "Reviewer", ""]}
            empty={`No open appeals. Either side can appeal${data.appealDays ? ` within ${data.appealDays} days` : ""} of a decision.`}>
            {data.appeals.map((a) => (
              <tr key={`${a.kind}-${a.id}`}>
                <Td>
                  <b>{a.kind === "case" ? caseLink(a.caseId ?? null, a.caseCode ?? null) : "Account"}</b>
                  <div className="text-label-md text-muted-foreground">{a.kind === "case" ? a.subject : fmtDate(a.at)}</div>
                </Td>
                <Td>{a.who ?? "Customer"}</Td>
                <Td className="text-body-md">“{a.message}”</Td>
                <Td>{a.what}<div className="text-label-md text-muted-foreground">by {a.originalBy ?? "the system"}</div></Td>
                <Td>{a.reviewer ?? "Unassigned"}</Td>
                <Td>
                  {a.canDecide ? (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <SBtn size="sm" onClick={() => decideAppeal(a, "keep")}>Keep original decision…</SBtn>
                      <SBtn size="sm" variant="primary" onClick={() => decideAppeal(a, "change")}>{a.kind === "account" ? "Lift the limit…" : "Record new decision…"}</SBtn>
                    </div>
                  ) : <Pill tone="neutral" className="whitespace-normal">You made the original decision, so someone else decides</Pill>}
                </Td>
              </tr>
            ))}
          </STable>
        </div>
      )}
      {modal.node}
    </>
  );
}
