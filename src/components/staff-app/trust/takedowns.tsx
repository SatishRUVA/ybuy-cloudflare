"use client";

import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { TrustNoAccess, TrustStatus, useTrustList } from "@/components/staff-app/trust/shared";
import { EmptyNote, Pill, SBtn, STable, Td, useModal } from "@/components/staff-app/ui";
import { ago } from "@/lib/staff/format";

type Report = {
  id: string; kind: "user" | "review"; code: string; type: string; what: string; by: string | null; why: string;
  copyright: boolean; status: string; at: string;
};
type Data = { restrictDays: number; items: Report[] };

/** Reports and takedowns (X10): listings, reviews, messages and people reported by customers or checks. */
export function Takedowns() {
  const { rpc, data, denied, load, now } = useTrustList<Data>("staff_trust_reports");
  const modal = useModal();

  const decide = (r: Report, action: "remove" | "dismiss", reason: string) =>
    rpc("staff_trust_report_decide", { p_kind: r.kind, p_report: r.id, p_action: action, p_reason: reason });

  function remove(r: Report, restrictDays: number) {
    const person = r.type === "Person";
    modal.open({
      title: `${person ? "Restrict" : "Remove"} ${r.what}`,
      body: <ReasonField placeholder={r.copyright ? "Valid copyright notice" : "e.g. Banned item"} />,
      what: [
        person ? `The account is restricted for ${restrictDays} days and can appeal.` : "It’s hidden from customers right away.",
        r.copyright
          ? "The owner gets the notice and can send a counter-notice. If they do, it can come back in 10–14 business days."
          : "The owner gets an email with the reason and how to appeal.",
        "The reporter is told it was handled (not what action).",
      ],
      confirm: person ? "Restrict" : "Remove",
      danger: true,
      onConfirm: async (f) => {
        if (!(await decide(r, "remove", String(f.get("why") ?? "")))) return false;
        toast.success("Done.");
        void load();
      },
    });
  }

  function noAction(r: Report) {
    modal.open({
      title: `No action on ${r.code}`,
      body: <ReasonField placeholder="e.g. Within the rules" />,
      what: ["The report closes. The reporter is told it was reviewed."],
      confirm: "Close report",
      onConfirm: async (f) => {
        if (!(await decide(r, "dismiss", String(f.get("why") ?? "")))) return false;
        toast.success("Closed.");
        void load();
      },
    });
  }

  if (denied) return <TrustNoAccess />;
  return (
    <>
      <StaffPageHeader
        title="Reports and takedowns"
        sub="Listings, photos, reviews and people reported by customers, rights holders or automatic checks."
      />
      {data === null ? <EmptyNote>Loading reports…</EmptyNote> : (
        <STable head={["Report", "Type", "What", "Reported by", "Reason", "Status", ""]} empty="No reports.">
          {data.items.map((r) => (
            <tr key={r.id}>
              <Td><b>{r.code}</b><div className="text-label-sm text-muted-foreground">{ago(r.at, now)}</div></Td>
              <Td>{r.type}{r.copyright ? <> <Pill tone="blue">Copyright</Pill></> : null}</Td>
              <Td>{r.what}</Td>
              <Td>{r.by ?? "—"}</Td>
              <Td>{r.why}</Td>
              <Td><TrustStatus status={r.status} /></Td>
              <Td>
                {r.status === "open" ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <SBtn size="sm" variant="danger" onClick={() => remove(r, data.restrictDays)}>{r.type === "Person" ? "Restrict…" : "Remove…"}</SBtn>
                    <SBtn size="sm" onClick={() => noAction(r)}>No action…</SBtn>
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
