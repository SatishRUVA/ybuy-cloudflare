"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Field, Pill, SBtn, SInput, SSelect, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { ago, type Tone } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Item = { id: string; code: string; kind: string; title: string; why: string; from: string; createdAt: string; status: string };

const KIND: Record<string, string> = { policy: "Policy change", setting: "Setting change", bug: "Bug or system issue" };
const STATUS: Record<string, [string, Tone]> = { sent: ["Sent", "blue"], in_progress: ["In progress", "amber"], done: ["Done", "green"], declined: ["Declined", "red"] };

/** Requests to admin (X15, prototype vAdminReq): ask an Admin to change a policy or setting, or report a problem. */
export function AdminRequests() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Item[] | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => setItems((await rpc<{ items: Item[] }>("staff_admin_requests_list"))?.items ?? null), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function create() {
    modal.open({
      title: "New request to admin",
      body: (
        <>
          <Field label="Type">
            <SSelect name="kind" defaultValue="policy">{Object.entries(KIND).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</SSelect>
          </Field>
          <Field label="What do you need?"><SInput name="title" required maxLength={200} /></Field>
          <Field label="Why (examples help)"><STextarea name="why" rows={3} required maxLength={2000} /></Field>
        </>
      ),
      what: ["Admins see it on their Overview.", "You get an alert when the status changes."],
      confirm: "Send",
      onConfirm: async (f) => {
        const r = await rpc("staff_admin_request_create", { p_kind: String(f.get("kind") ?? ""), p_title: String(f.get("title") ?? ""), p_why: String(f.get("why") ?? "") });
        if (!r) return false;
        toast.success("Request sent.");
        void load();
      },
    });
  }

  return (
    <>
      <StaffPageHeader title="Requests to admin" sub="Ask an admin to change a policy or setting, or report a system problem. You’ll get an alert when they reply."
        actions={<SBtn variant="primary" onClick={create}>New request…</SBtn>} />
      <STable head={["Request", "Type", "What", "Sent", "Status"]} empty={items ? "No requests yet." : "Loading…"}>
        {(items ?? []).map((r) => {
          const [label, tone] = STATUS[r.status] ?? [r.status, "neutral" as Tone];
          return (
            <tr key={r.id}>
              <Td><b>{r.code}</b></Td><Td>{KIND[r.kind] ?? r.kind}</Td><Td>{r.title}</Td><Td>{ago(r.createdAt, now)} · {r.from}</Td><Td><Pill tone={tone}>{label}</Pill></Td>
            </tr>
          );
        })}
      </STable>
      {modal.node}
    </>
  );
}
