"use client";

import { useCallback, useEffect, useState } from "react";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Pill, SBtn, STable, Td } from "@/components/staff-app/ui";
import { REASON_LABEL, fmtShort } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Item = {
  id: number; at: string; who: string; action: string; module: string; entityType: string | null; entityId: string | null;
  reason: string | null; result: string;
};
type Page = { items: Item[]; hasMore: boolean };

const words = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Activity log (S16, D12, prototype vAudit); shared by the supervisor and Admin apps. Entries are read-only. */
export function Activity() {
  const rpc = useStaffRpc();
  const [items, setItems] = useState<Item[] | null>(null);
  const [more, setMore] = useState(false);
  const first = useCallback(async () => {
    const r = await rpc<Page>("staff_audit_list", { p_before: null });
    if (r) { setItems(r.items); setMore(r.hasMore); }
  }, [rpc]);
  useEffect(() => { void first(); }, [first]);

  async function older() {
    const last = items?.at(-1);
    if (!last) return;
    const r = await rpc<Page>("staff_audit_list", { p_before: last.id });
    if (r) { setItems([...(items ?? []), ...r.items]); setMore(r.hasMore); }
  }

  return (
    <>
      <StaffPageHeader title="Activity log" sub="Every staff action and setting change, who made it and why. Entries can’t be edited or deleted." />
      <STable head={["When", "Who", "What", "Reason"]} empty={items ? "Nothing has been logged yet." : "Loading…"}>
        {(items ?? []).map((a) => (
          <tr key={a.id}>
            <Td className="whitespace-nowrap">{fmtShort(a.at)}</Td>
            <Td>{a.who}</Td>
            <Td>
              {words(a.action)}
              {a.entityType ? <span className="text-muted-foreground"> · {words(a.entityType)}</span> : null}
              {a.result !== "ok" ? <Pill tone="red" className="ml-1.5">{words(a.result)}</Pill> : null}
            </Td>
            <Td className="text-muted-foreground">{a.reason ? (REASON_LABEL[a.reason] ?? a.reason) : "—"}</Td>
          </tr>
        ))}
      </STable>
      {more ? <div className="mt-3 flex justify-center"><SBtn onClick={() => void older()}>Load older entries</SBtn></div> : null}
    </>
  );
}
