"use client";

import { toast } from "sonner";
import { Banner, Field, SSelect, STextarea, type ModalSpec } from "@/components/staff-app/ui";
import type { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import type { CaseDetail, CasePerson } from "./types";

type Rpc = ReturnType<typeof useStaffRpc>;

function Check({ name, defaultChecked, children }: { name: string; defaultChecked: boolean; children: string }) {
  return (
    <label className="flex items-center gap-2 text-body-md">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} />
      {children}
    </label>
  );
}

/**
 * "Account actions" on the People card (X11). Warnings and ID checks apply now; restricting,
 * suspending, blocking payouts and hiding listings wait for a supervisor when an agent asks.
 */
export function accountActionsSpec(d: CaseDetail, p: CasePerson, rpc: Rpc, onDone: () => void): ModalSpec {
  const name = p.name ?? "the customer";
  const enforces = d.role === "admin";
  const lbl = (t: string) => (enforces ? t : `${t} · needs Trust & safety`);
  const current = p.status === "restricted" || p.status === "suspended" ? p.status : p.warned ? "warned" : "active";
  return {
    title: `Account actions · ${name}`,
    body: (
      <>
        {p.pending ? <Banner tone="purple">A request is already waiting for Trust &amp; safety.</Banner> : null}
        <Field label="Account status">
          <SSelect name="status" defaultValue={current}>
            <option value="active">No restriction</option>
            <option value="warned">Warn (sends a policy reminder)</option>
            <option value="restricted">{lbl("Restrict: can’t book or list")}</option>
            <option value="suspended">{lbl("Suspend account")}</option>
          </SSelect>
        </Field>
        <Check name="payouts" defaultChecked={p.payoutsBlocked}>{lbl("Block payouts")}</Check>
        <Check name="listings" defaultChecked={p.listingsHidden}>{lbl("Hide their listings from search")}</Check>
        <Check name="id" defaultChecked={p.idCheck}>Ask them to verify ID again</Check>
        <Field label="Reason (goes in the audit log)">
          <STextarea name="why" rows={2} required minLength={3} />
        </Field>
        <Check name="notify" defaultChecked>Tell them what changed and why</Check>
        {enforces ? null : (
          <p className="text-label-md text-warning-foreground">
            Warnings and ID checks apply now. Restrictions, suspensions, payout blocks and hiding listings wait for Trust &amp; safety to approve.
          </p>
        )}
      </>
    ),
    what: enforces
      ? ["Every change applies now and is saved on the case and in the activity log."]
      : ["Anything that waits for approval changes nothing until someone else approves it.", "Each change is saved on the case and in the activity log."],
    confirm: enforces ? "Apply changes" : "Apply warnings and send the rest for approval",
    danger: true,
    onConfirm: async (f) => {
      const r = await rpc<{ applied: string[]; pending: string[] }>("staff_account_action", {
        p_case: d.case.id, p_user: p.id, p_status: String(f.get("status")),
        p_block_payouts: f.get("payouts") === "on", p_hide_listings: f.get("listings") === "on", p_id_check: f.get("id") === "on",
        p_reason: String(f.get("why") ?? ""), p_notify: f.get("notify") === "on",
      });
      if (!r) return false;
      toast.success(r.pending.length ? "Sent to Trust & safety for approval." : `${name}: ${r.applied.join(", ")}.`);
      onDone();
    },
  };
}
