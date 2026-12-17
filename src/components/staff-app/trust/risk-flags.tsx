"use client";

import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { AccountLink, Pick, TrustNoAccess, TrustStatus, useTrustList } from "@/components/staff-app/trust/shared";
import { EmptyNote, SBtn, STable, Td, useModal } from "@/components/staff-app/ui";
import { ago } from "@/lib/staff/format";

type Flag = { id: string; code: string; userId: string; account: string | null; signal: string; score: number; status: string; at: string };
type Data = { restrictDays: number[]; items: Flag[] };

/** Risk flags (X8): automatic signals a person reviews; nothing happens to the customer until they act. */
export function RiskFlags() {
  const { rpc, data, denied, load, now } = useTrustList<Data>("staff_trust_flags");
  const modal = useModal();

  function dismiss(f: Flag) {
    modal.open({
      title: `Dismiss flag ${f.code}`,
      body: <ReasonField placeholder="e.g. Same family, confirmed by phone" />,
      what: ["The flag closes with your reason, kept in the activity log.", "Nothing changes for the customer."],
      confirm: "Dismiss",
      onConfirm: async (form) => {
        const r = await rpc("staff_trust_flag_decide", { p_flag: f.id, p_action: "dismiss", p_days: null, p_reason: String(form.get("why") ?? "") });
        if (!r) return false;
        toast.success("Flag dismissed.");
        void load();
      },
    });
  }

  function restrict(f: Flag, days: number[]) {
    const who = f.account ?? "This account";
    modal.open({
      title: `Restrict ${who}`,
      body: (
        <>
          <Pick name="days" legend="For how long?" options={days.map((d) => ({ value: String(d), label: `${d} days` }))} />
          <ReasonField placeholder="e.g. Card shared across new accounts" />
        </>
      ),
      what: [
        `${who} can’t book or list until the restriction ends. Existing bookings continue.`,
        "They get an email saying the account is under review, with how to appeal.",
        "To suspend permanently, ask a supervisor from Restrictions and appeals.",
      ],
      confirm: "Restrict",
      danger: true,
      onConfirm: async (form) => {
        const r = await rpc("staff_trust_flag_decide", {
          p_flag: f.id, p_action: "restrict", p_days: Number(form.get("days")), p_reason: String(form.get("why") ?? ""),
        });
        if (!r) return false;
        toast.success(`${who} is restricted.`);
        void load();
      },
    });
  }

  if (denied) return <TrustNoAccess />;
  return (
    <>
      <StaffPageHeader
        title="Risk flags"
        sub="Automatic signals that an account may be risky. Review each one; nothing happens to the customer until you act."
      />
      {data === null ? <EmptyNote>Loading risk flags…</EmptyNote> : (
        <STable head={["Flag", "Account", "Signal", "Risk", "Raised", "Status", ""]} empty="No risk flags.">
          {data.items.map((f) => (
            <tr key={f.id}>
              <Td><b>{f.code}</b></Td>
              <Td><AccountLink userId={f.userId}>{f.account ?? "Customer"}</AccountLink></Td>
              <Td>{f.signal}</Td>
              <Td className="whitespace-nowrap">
                <meter className="risk-meter" min={0} max={100} value={f.score} aria-label={`Risk ${f.score} of 100`} /> {f.score}
              </Td>
              <Td>{ago(f.at, now)}</Td>
              <Td><TrustStatus status={f.status} /></Td>
              <Td>
                {f.status === "open" ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <SBtn size="sm" onClick={() => dismiss(f)}>Dismiss…</SBtn>
                    <SBtn size="sm" variant="primary" onClick={() => restrict(f, data.restrictDays)}>Restrict…</SBtn>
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
