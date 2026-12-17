"use client";

import { useEffect, useState } from "react";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Pill, STable, Td } from "@/components/staff-app/ui";
import { fmtShort, type Tone } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Item = { id: number; at: string; to: string; caseCode: string | null; template: string; channels: string; text: string; status: string };
const TONE: Record<string, Tone> = { Opened: "green", Delivered: "blue", Failed: "red", Queued: "amber" };

/** Messages sent to customers (S15, D12, prototype vNotifs); shared by the supervisor and Admin apps. */
export function Messages() {
  const rpc = useStaffRpc();
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => { void rpc<{ items: Item[] }>("staff_messages_list").then((r) => setItems(r?.items ?? null)); }, [rpc]);
  return (
    <>
      <StaffPageHeader title="Messages sent to customers" sub="Every email, text and in-app message sent to a renter or owner, and which channels their settings allowed." />
      <STable head={["Sent", "To", "Case", "Template", "Channel", "Message", "Status"]} empty={items ? "Nothing has been sent yet." : "Loading…"}>
        {(items ?? []).map((n) => (
          <tr key={n.id}>
            <Td className="whitespace-nowrap">{fmtShort(n.at)}</Td><Td>{n.to}</Td><Td>{n.caseCode ?? "—"}</Td><Td>{n.template}</Td>
            <Td>{n.channels}</Td><Td>{n.text}</Td><Td><Pill tone={TONE[n.status] ?? "neutral"}>{n.status}</Pill></Td>
          </tr>
        ))}
      </STable>
    </>
  );
}
