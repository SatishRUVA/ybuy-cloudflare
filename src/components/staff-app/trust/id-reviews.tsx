"use client";

import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { AccountLink, TrustNoAccess, TrustStatus, useTrustList } from "@/components/staff-app/trust/shared";
import { EmptyNote, SBtn, STable, Td, useModal } from "@/components/staff-app/ui";
import { ago } from "@/lib/staff/format";

type Check = { id: string; code: string; userId: string; account: string | null; document: string; issue: string; status: string; at: string };

/** ID reviews (X9): Stripe Identity checks that need a person. YBuy never sees the ID image. */
export function IdReviews() {
  const { rpc, data, denied, load, now } = useTrustList<{ items: Check[] }>("staff_trust_id_checks");
  const modal = useModal();

  const decide = (c: Check, action: "approve" | "retry" | "reject", reason: string | null) =>
    rpc("staff_trust_id_decide", { p_check: c.id, p_action: action, p_reason: reason });

  function approve(c: Check) {
    modal.open({
      title: `Approve ID for ${c.account}`,
      body: (
        <>
          <p className="text-body-md text-muted-foreground">{c.issue}</p>
          <ReasonField placeholder="e.g. Full name matches; account uses a short name" />
        </>
      ),
      what: ["The account is marked “ID verified”.", "The customer can book higher-value items."],
      confirm: "Approve",
      onConfirm: async (f) => {
        if (!(await decide(c, "approve", String(f.get("why") ?? "")))) return false;
        toast.success("Approved.");
        void load();
      },
    });
  }

  function retry(c: Check) {
    modal.open({
      title: `Ask ${c.account} for a new photo`,
      what: ["The customer gets an email with a new Stripe link.", "Bookings of higher value stay blocked until it passes."],
      confirm: "Send request",
      onConfirm: async () => {
        if (!(await decide(c, "retry", null))) return false;
        toast.success("Request sent.");
        void load();
      },
    });
  }

  function reject(c: Check) {
    modal.open({
      title: `Reject ID for ${c.account}`,
      body: <ReasonField placeholder="e.g. Document appears altered" />,
      what: ["The customer can’t book higher-value items.", "They can contact support to try again with another document."],
      confirm: "Reject",
      danger: true,
      onConfirm: async (f) => {
        if (!(await decide(c, "reject", String(f.get("why") ?? "")))) return false;
        toast.success("Rejected.");
        void load();
      },
    });
  }

  if (denied) return <TrustNoAccess />;
  return (
    <>
      <StaffPageHeader
        title="ID reviews"
        sub="Stripe Identity checks that need a person to decide. YBuy sees Stripe’s result and the reason, never the ID image itself."
      />
      {data === null ? <EmptyNote>Loading ID checks…</EmptyNote> : (
        <STable head={["Check", "Account", "Document", "What needs review", "Status", ""]} empty="No ID checks.">
          {data.items.map((c) => (
            <tr key={c.id}>
              <Td><b>{c.code}</b><div className="text-label-sm text-muted-foreground">{ago(c.at, now)}</div></Td>
              <Td><AccountLink userId={c.userId}>{c.account ?? "Customer"}</AccountLink></Td>
              <Td>{c.document}</Td>
              <Td>{c.issue || "—"}</Td>
              <Td><TrustStatus status={c.status} /></Td>
              <Td>
                {c.status === "needs_review" ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <SBtn size="sm" variant="primary" onClick={() => approve(c)}>Approve…</SBtn>
                    <SBtn size="sm" onClick={() => retry(c)}>Ask for a new photo…</SBtn>
                    <SBtn size="sm" variant="danger" onClick={() => reject(c)}>Reject…</SBtn>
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
