"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { logCallSpec, type Run } from "@/components/staff-app/cases/case-actions";
import type { CaseDetail } from "@/components/staff-app/cases/types";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { Chip, EmptyNote, Field, Pill, SBtn, SInput, SSelect, STable, Td, useModal, type ModalSpec } from "@/components/staff-app/ui";
import { fmtShort } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Callback = {
  id: string;
  publicCode: string | null;
  subject: string;
  note: string | null;
  customerId: string;
  customerName: string | null;
  phoneMasked: string | null;
  start: string;
  end: string;
  attempts: number;
  stage: string;
  status: string;
  outcome: string | null;
  assignee: string | null;
  assigneeName: string | null;
  mine: boolean;
  overdue: boolean;
  bookingCode: string | null;
};

type Customer = { id: string; name: string | null };
type Rpc = ReturnType<typeof useStaffRpc>;

const OPEN = new Set(["open", "waiting"]);

export function CustomerPicker({ rpc, name = "customer" }: { rpc: Rpc; name?: string }) {
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Customer[]>([]);
  useEffect(() => {
    if (term.trim().length < 2) { setFound([]); return; }
    const timer = window.setTimeout(async () => {
      const r = await rpc<{ items: Customer[] }>("staff_customers_search", { p_term: term }, { quiet: true });
      setFound(r?.items ?? []);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [rpc, term]);
  return (
    <>
      <Field label="Find the customer" hint="Search by name, email or phone digits.">
        <SInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Name, email or phone" />
      </Field>
      <Field label="Customer">
        <SSelect name={name} required>
          {found.length ? null : <option value="">{term.trim().length < 2 ? "Search first" : "No match"}</option>}
          {found.map((c) => <option key={c.id} value={c.id}>{c.name ?? "Customer"}</option>)}
        </SSelect>
      </Field>
    </>
  );
}

/** "Schedule a call back…" (X1). Pass a customer to skip the search. */
export function scheduleCallbackSpec(rpc: Rpc, done: () => void, customer?: Customer): ModalSpec {
  return {
    title: customer ? `Schedule a call back for ${customer.name ?? "the customer"}` : "Schedule a call back",
    body: (
      <>
        {customer ? null : <CustomerPicker rpc={rpc} />}
        <Field label="Reason"><SInput name="reason" required minLength={3} maxLength={100} placeholder="What is the call about?" /></Field>
        <Field label="Call back">
          <SSelect name="when" defaultValue="1h">
            <option value="1h">In 1 hour</option><option value="3h">In 3 hours</option><option value="tomorrow">Tomorrow morning</option>
          </SSelect>
        </Field>
      </>
    ),
    what: [
      "The customer gets a text with the time window.",
      "A call back case is created and assigned to you.",
      "It stays on Call backs until you log the outcome.",
    ],
    confirm: "Schedule call back",
    onConfirm: async (f) => {
      const id = customer?.id ?? String(f.get("customer") ?? "");
      if (!id) return "Pick a customer first.";
      const r = await rpc("staff_callback_schedule", { p_customer: id, p_reason: String(f.get("reason") ?? ""), p_when: String(f.get("when") ?? "1h") });
      if (!r) return false;
      toast.success("Call back scheduled. The customer has been texted.");
      done();
    },
  };
}

/** Call backs (X1): customers who asked for a phone call. */
export function CallBacks() {
  const { reload } = useFrame();
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Callback[] | null>(null);
  const [show, setShow] = useState<"open" | "done">("open");
  const load = useCallback(async () => {
    const r = await rpc<{ items: Callback[] }>("staff_callbacks_list");
    setItems(r?.items ?? []);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);

  const open = (items ?? []).filter((c) => OPEN.has(c.status));
  const done = (items ?? []).filter((c) => !OPEN.has(c.status));
  const rows = show === "open" ? open : done;

  async function call(c: Callback) {
    const r = await rpc<{ phone: string }>("staff_callback_reveal", { p_ticket: c.id, p_reason: "Calling the customer back", p_code: "callback" });
    if (!r) return;
    toast.success(`Calling ${c.customerName ?? "the customer"}.`);
    window.location.href = `tel:${r.phone}`;
  }
  async function take(c: Callback) {
    const r = await rpc("staff_case_action", { p_ticket: c.id, p_action: "assign", p_payload: {}, p_reason: null });
    if (!r) return;
    toast.success(`${c.publicCode} is assigned to you.`);
    reload();
    void load();
  }
  function log(c: Callback) {
    const run: Run = async (name, action, payload = {}, reason = null, doneText) => {
      const r = await rpc(name, { p_ticket: c.id, p_action: action, p_payload: payload, p_reason: reason });
      if (!r) return false;
      if (doneText) toast.success(doneText);
      void load();
      reload();
      return true;
    };
    modal.open(logCallSpec({ case: { customerName: c.customerName, callAttempts: c.attempts } } as unknown as CaseDetail, run));
  }

  return (
    <>
      <StaffPageHeader
        title="Call backs"
        sub="Customers who asked for a phone call. Log every attempt so the next person knows what happened."
        actions={<SBtn variant="primary" onClick={() => modal.open(scheduleCallbackSpec(rpc, () => void load()))}>Schedule a call back…</SBtn>}
      />
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Views">
        <Chip pressed={show === "open"} count={open.length} onClick={() => setShow("open")}>Open</Chip>
        <Chip pressed={show === "done"} count={done.length} onClick={() => setShow("done")}>Done this week</Chip>
      </div>
      {items === null ? <EmptyNote>Loading call backs…</EmptyNote> : (
        <STable head={["Customer", "Reason", "When", "Attempts", "Status", ""]} empty={show === "open" ? "No call backs waiting." : "Nothing finished this week."}>
          {rows.map((c) => (
            <tr key={c.id}>
              <Td>
                <Link href={`/support/customers?customer=${c.customerId}`} className="text-label-lg hover:underline">{c.customerName ?? "Customer"}</Link>
                <div className="text-label-md text-muted-foreground">{c.phoneMasked ?? "Number removed"}</div>
              </Td>
              <Td>
                <Link href={`/support/cases?case=${c.id}`} className="hover:underline">{c.subject}</Link>
                <div className="text-label-md text-muted-foreground">{c.publicCode}{c.note ? ` · ${c.note}` : ""}</div>
              </Td>
              <Td className={cn(c.overdue && "text-destructive")}>
                {fmtShort(c.start)} – {fmtShort(c.end).split(", ").pop()}
                {c.overdue ? <div className="text-label-md">Window has passed</div> : null}
              </Td>
              <Td className="tabular-nums">{c.attempts}</Td>
              <Td>
                {OPEN.has(c.status)
                  ? <Pill tone={c.status === "waiting" ? "amber" : "blue"}>{c.status === "waiting" ? "Waiting on customer" : "To call"}</Pill>
                  : <Pill tone={c.outcome === "called" ? "green" : "neutral"}>{c.outcome === "called" ? "Reached" : c.outcome === "no_answer" ? "Not reached" : "Closed"}</Pill>}
                <div className="mt-1 text-label-md text-muted-foreground">{c.assigneeName ?? "Unassigned"}</div>
              </Td>
              <Td>
                {OPEN.has(c.status) ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {c.mine ? (
                      <>
                        <SBtn size="sm" variant="primary" onClick={() => void call(c)}>Call</SBtn>
                        <SBtn size="sm" onClick={() => log(c)}>Log outcome…</SBtn>
                      </>
                    ) : <SBtn size="sm" onClick={() => void take(c)}>Assign to me</SBtn>}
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
