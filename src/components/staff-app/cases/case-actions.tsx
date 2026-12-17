"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Field, SInput, SSelect, STextarea, type ModalSpec } from "@/components/staff-app/ui";
import { OUTCOME_LABEL, REASON_LABEL, CALL_OUTCOME_LABEL, money } from "@/lib/staff/format";
import type { CaseDetail } from "./types";

/**
 * The dialogs behind the case screen's buttons (scenarios A17–A24). Each returns a ModalSpec: the
 * fields, the live "What happens" list, and the RPC it runs.
 */
export type Run = (rpc: "staff_case_update" | "staff_case_action", action: string, payload?: Record<string, unknown>, reason?: string | null, done?: string) => Promise<boolean>;

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const partyName = (d: CaseDetail, side: string) =>
  side === "both" ? "both sides" : d.people.find((p) => p.side === side)?.name ?? (side === "customer" ? "the customer" : `the ${side}`);

export function askInfoSpec(d: CaseDetail, run: Run): ModalSpec {
  const sides = d.booking ? ["renter", "owner", "both"] : ["customer"];
  return {
    title: `Ask for information on ${d.case.publicCode ?? "this case"}`,
    body: (
      <>
        <Field label="Who to ask">
          <SSelect name="party" defaultValue={d.case.customerSide ?? "customer"}>
            {sides.map((s) => <option key={s} value={s}>{s === "both" ? "Both sides" : partyName(d, s)}{s === "renter" || s === "owner" ? ` (${s})` : ""}</option>)}
          </SSelect>
        </Field>
        <Field label="Reply within">
          <SSelect name="hours" defaultValue="48"><option value="24">24 hours</option><option value="48">48 hours</option><option value="72">72 hours</option></SSelect>
        </Field>
        <Field label="Message"><STextarea name="body" rows={4} required placeholder="What do you need from them?" /></Field>
      </>
    ),
    what: [
      "They get an email and an in-app message with the reply-by time.",
      "Status becomes Waiting on customer or Waiting on other party.",
      `A reminder goes out ${d.settings.reminderHours} hours before the deadline.`,
      d.case.caseType === "dispute" && d.settings.noResponse === "default"
        ? "If no one replies in time, the case comes back to you to decide with the evidence you have."
        : "If no one replies in time, the case resolves with a “closed: no reply” message.",
    ],
    confirm: "Send request",
    onConfirm: (f) => run("staff_case_update", "ask_info", { party: str(f, "party"), hours: Number(str(f, "hours")), body: str(f, "body") }, null, "Request sent."),
  };
}

export function logCallSpec(d: CaseDetail, run: Run): ModalSpec {
  const tries = d.case.callAttempts;
  return {
    title: `Log a call to ${d.case.customerName ?? "the customer"}`,
    body: (
      <>
        <Field label="What happened">
          <SSelect name="outcome" defaultValue="reached">
            {Object.entries(CALL_OUTCOME_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </SSelect>
        </Field>
        <Field label="Notes" hint="Kept on the case so the next person knows what was said."><STextarea name="body" rows={3} /></Field>
      </>
    ),
    what: [
      "Reached: the case stays open with you.",
      `Not reached: they get a “missed call” message and the case waits 24 hours for them. Attempts so far: ${tries}.`,
      "After 3 missed calls the case resolves with a message telling them how to reopen it.",
    ],
    confirm: "Save call",
    onConfirm: (f) => run("staff_case_update", "log_call", { outcome: str(f, "outcome"), body: str(f, "body") }, null, "Call outcome saved."),
  };
}

export function resolveSpec(d: CaseDetail, run: Run): ModalSpec {
  const money_ = d.case.caseType === "dispute" && !d.case.decision;
  return {
    title: `Mark ${d.case.publicCode ?? "this case"} resolved`,
    body: (
      <>
        <Field label="Resolution">
          <SSelect name="resolution" defaultValue="Answered">
            {["Answered", "Fixed", "Refund sent", "Decision applied", "Duplicate", "Couldn’t reach the customer", "No action needed"].map((r) => <option key={r}>{r}</option>)}
          </SSelect>
        </Field>
        <Field label="Message to the customer" hint="Leave empty to send nothing."><STextarea name="body" rows={3} /></Field>
        <label className="flex items-center gap-2 text-body-md"><input type="checkbox" name="survey" defaultChecked /> Ask them to rate support</label>
      </>
    ),
    what: [
      money_ ? "No decision is recorded, so no money moves. Record a decision first if money should move." : null,
      `The case closes ${d.settings.autoCloseDays} days later${d.case.appealUntil ? ", or when the appeal window ends" : ""}. A reply before then reopens it.`,
      "If you write a message, they get it by email and in the app.",
    ].filter(Boolean) as ReactNode[],
    confirm: "Mark resolved",
    onConfirm: (f) => run("staff_case_update", "resolve", { resolution: str(f, "resolution"), body: str(f, "body"), survey: f.get("survey") === "on" }, null, "Case resolved."),
  };
}

function DecisionFields({ d, onChange }: { d: CaseDetail; onChange: (o: string, a: number) => void }) {
  return (
    <>
      <Field label="Outcome">
        <SSelect name="outcome" defaultValue="charge_renter" onChange={(e) => onChange(e.target.value, Number((e.currentTarget.form?.elements.namedItem("amount") as HTMLInputElement)?.value || 0))}>
          {Object.entries(OUTCOME_LABEL).filter(([k]) => k !== "charge_deposit" || (d.booking?.holdCents ?? 0) > 0)
            .map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </SSelect>
      </Field>
      <Field label="Amount ($)">
        <SInput name="amount" type="number" min="0" step="0.01" inputMode="decimal" defaultValue={((d.case.amountCents ?? 0) / 100).toFixed(2)}
          onChange={(e) => onChange(String((e.currentTarget.form?.elements.namedItem("outcome") as HTMLSelectElement)?.value), Number(e.target.value || 0))} />
      </Field>
      <Field label="Reason code">
        <SSelect name="reasonCode" defaultValue="damage">{Object.entries(REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</SSelect>
      </Field>
      <Field label="Reason shown to both sides and kept in the record"><STextarea name="note" rows={2} required /></Field>
    </>
  );
}

export function capFor(d: CaseDetail, outcome: string): { cents: number; label: string } {
  const b = d.booking;
  if (!b) return { cents: 0, label: "—" };
  if (outcome === "refund_renter" || outcome === "split") return { cents: (b.renterPaidCents ?? 0) - b.refundedCents, label: "what the renter paid" };
  if (outcome === "charge_deposit") return { cents: b.holdCents ?? 0, label: "the deposit hold" };
  if (b.waiver) return { cents: 5000, label: "$50 (damage waiver)" };
  return { cents: b.itemValueCents ?? 0, label: "the item value" };
}

export function decisionWhat(d: CaseDetail, outcome: string, dollars: number): ReactNode[] {
  const renter = d.people.find((p) => p.side === "renter")?.name ?? "the renter";
  const owner = d.people.find((p) => p.side === "owner")?.name ?? "the owner";
  const cap = capFor(d, outcome);
  const cents = Math.min(Math.round(dollars * 100), cap.cents);
  const limit = d.refundLimitCents ?? 0;
  const out: ReactNode[] = [];
  if (Math.round(dollars * 100) > cap.cents) out.push(`Amount capped at ${money(cap.cents)} (${cap.label}).`);
  if (outcome === "refund_renter") out.push(`Refund ${money(cents)} to ${renter}’s card.`);
  if (outcome === "charge_renter") out.push(`Charge ${money(cents)} to ${renter}’s card on file.`, `Add ${money(cents)} to ${owner}’s next payout.`);
  if (outcome === "charge_deposit") out.push(`Take ${money(cents)} from ${renter}’s deposit hold and release the rest.`, `Add ${money(cents)} to ${owner}’s next payout.`);
  if (outcome === "split") out.push(`Refund ${money(cents)} to ${renter}, the rest stays with ${owner}.`);
  if (outcome === "no_change") out.push("No money moves.");
  if (outcome !== "no_change" && cents > limit) out.push(`It’s over your limit (${money(limit)}), so a supervisor approves it before anything happens.`);
  out.push("Both get an email and in-app message with the outcome and reason.", `Either side can appeal within ${d.settings.appealDays} days.`);
  return out;
}

export function DecisionBody({ d }: { d: CaseDetail }) {
  const [state, setState] = useState({ outcome: "charge_renter", dollars: (d.case.amountCents ?? 0) / 100 });
  return (
    <>
      <DecisionFields d={d} onChange={(outcome, dollars) => setState({ outcome, dollars })} />
      <LiveWhat items={decisionWhat(d, state.outcome, state.dollars)} />
    </>
  );
}

function LiveWhat({ items }: { items: ReactNode[] }) {
  return (
    <div aria-live="polite" className="rounded-staff-card border border-border bg-surface-low px-4 py-3">
      <p className="text-label-lg">What happens</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-body-md">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}

export function decisionSpec(d: CaseDetail, run: Run): ModalSpec {
  return {
    title: `Record a decision for ${d.case.publicCode ?? "this case"}`,
    body: <DecisionBody d={d} />,
    confirm: "Record decision",
    onConfirm: (f) => {
      const outcome = str(f, "outcome");
      const cents = outcome === "no_change" ? 0 : Math.round(Number(str(f, "amount") || 0) * 100);
      const cap = capFor(d, outcome);
      if (cents > cap.cents) return `The most you can ${outcome.startsWith("refund") ? "refund" : "charge"} is ${money(cap.cents)} (${cap.label}).`;
      return run("staff_case_update", "decision", { outcome, amountCents: Math.min(cents, cap.cents), reasonCode: str(f, "reasonCode"), note: str(f, "note") },
        null, "Decision recorded.");
    },
  };
}

export function transferSpec(d: CaseDetail, run: Run): ModalSpec {
  const options = d.queues.filter((q) => q.id !== d.case.queue && (d.role !== "agent" || !q.supervisorOnly));
  return {
    title: `Move ${d.case.publicCode ?? "this case"} to another queue`,
    body: (
      <>
        <Field label="Queue"><SSelect name="queue" required>{options.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</SSelect></Field>
        <Field label="Reason"><SInput name="reason" required placeholder="Why it belongs there" /></Field>
        <Field label="Handover note" hint="Internal. The next person reads this first."><STextarea name="note" rows={2} /></Field>
      </>
    ),
    what: ["The case leaves your list and goes to that queue unassigned.", "First reply and resolve times follow that queue’s targets.", "Your reason and note are kept on the case."],
    confirm: "Move case",
    onConfirm: async (f) => {
      const ok = await run("staff_case_action", "transfer", { queue: str(f, "queue") }, str(f, "reason"), "Case moved.");
      if (ok && str(f, "note")) await run("staff_case_update", "note", { body: `Handover: ${str(f, "note")}` }, null);
      return ok;
    },
  };
}

export function assignSpec(d: CaseDetail, run: Run): ModalSpec {
  const team = d.staff.filter((s) => d.role !== "agent" || s.team === d.team);
  return {
    title: `Assign ${d.case.publicCode ?? "this case"} to a teammate`,
    body: (
      <>
        <Field label="Teammate">
          <SSelect name="assignee" required>
            {team.map((s) => <option key={s.userId} value={s.userId}>{s.name} · {s.load}/{s.capacity}{s.available ? "" : " · away"}</option>)}
          </SSelect>
        </Field>
        <Field label="Note for them"><STextarea name="note" rows={2} /></Field>
      </>
    ),
    what: ["They get an alert and the case moves to their list.", "Your note is kept on the case."],
    confirm: "Assign",
    onConfirm: async (f) => {
      const ok = await run("staff_case_action", "assign", { assignee: str(f, "assignee") }, str(f, "note") || "Assigned", "Assigned.");
      if (ok && str(f, "note")) await run("staff_case_update", "note", { body: str(f, "note"), mentions: [str(f, "assignee")] }, null);
      return ok;
    },
  };
}

export function escalateSpec(d: CaseDetail, run: Run): ModalSpec {
  return {
    title: "Ask a supervisor",
    body: (
      <>
        <Field label="Reason">
          <SSelect name="reason" defaultValue="Over my refund limit">
            {["Over my refund limit", "Customer asked for a supervisor", "Legal threat", "Policy question", "Safety concern", "Other"].map((r) => <option key={r}>{r}</option>)}
          </SSelect>
        </Field>
        <Field label="Details"><STextarea name="details" rows={3} required /></Field>
      </>
    ),
    what: ["Supervisors get an alert.", "Priority becomes High. The case stays with you.", "Your reason and details are kept on the case."],
    confirm: "Ask a supervisor",
    onConfirm: (f) => run("staff_case_action", "escalate", { details: str(f, "details") }, str(f, "reason"), "Supervisors alerted."),
  };
}

export function legalHoldSpec(d: CaseDetail, run: Run): ModalSpec {
  const on = !d.case.legalHold;
  return {
    title: on ? "Put this case on legal hold" : "Take this case off legal hold",
    body: <Field label="Reason"><SInput name="reason" required /></Field>,
    what: on ? ["The case won’t close automatically and its messages won’t be deleted.", "Only a supervisor or Admin can take it off."] : ["Normal closing and deletion rules apply again."],
    confirm: on ? "Put on hold" : "Take off hold",
    onConfirm: (f) => run("staff_case_update", "legal_hold", { on }, str(f, "reason"), on ? "Legal hold on." : "Legal hold off."),
  };
}

export function mergeSpec(d: CaseDetail, other: { id: string; publicCode: string | null }, run: Run): ModalSpec {
  return {
    title: `Combine ${other.publicCode ?? "that case"} into ${d.case.publicCode ?? "this case"}?`,
    what: [`${other.publicCode} closes and its messages move here.`, "Its customer gets a “Requests combined” message pointing here.", "One decision then covers both."],
    confirm: "Combine",
    onConfirm: () => run("staff_case_update", "merge", { from: other.id }, null, "Cases combined."),
  };
}

export function reopenSpec(d: CaseDetail, run: Run): ModalSpec {
  return {
    title: `Reopen ${d.case.publicCode ?? "this case"}?`,
    what: ["First reply and resolve times restart from now.", "It goes back to its assignee’s list."],
    confirm: "Reopen",
    onConfirm: () => run("staff_case_action", "reopen", {}, "Reopened", "Case reopened."),
  };
}

export function closeNowSpec(d: CaseDetail, run: Run): ModalSpec {
  return {
    title: `Close ${d.case.publicCode ?? "this case"} now?`,
    what: ["The appeal window ends now.", "A new message from the customer starts a new case."],
    confirm: "Close now",
    danger: true,
    onConfirm: () => run("staff_case_update", "close", {}, null, "Case closed."),
  };
}

export function copyCode(code: string | null) {
  if (!code) return;
  void navigator.clipboard?.writeText(code).then(() => toast.success(`Copied ${code}.`));
}
