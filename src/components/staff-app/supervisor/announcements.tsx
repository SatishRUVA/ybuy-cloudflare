"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Field, Pill, SBtn, SInput, SSelect, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { ago, fmtShort } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Item = { id: string; title: string | null; body: string; team: string | null; by: string; createdAt: string; endsAt: string; active: boolean };

const AUDIENCE = [["all", "All support"], ["support", "Customer support"], ["finance", "Finance"], ["trust", "Trust & safety"]] as const;
const audienceOf = (team: string | null) => AUDIENCE.find(([v]) => v === (team ?? "all"))?.[1] ?? team;

/** Announcements (X14, prototype vAnnounce): notices at the top of agents' My work until they expire. */
export function Announcements() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Item[] | null>(null);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => setItems((await rpc<{ items: Item[] }>("staff_announcements_list"))?.items ?? null), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function create() {
    modal.open({
      title: "New announcement",
      body: (
        <>
          <Field label="Title"><SInput name="title" required maxLength={60} /></Field>
          <Field label="Message"><STextarea name="body" rows={2} required maxLength={200} /></Field>
          <Field label="Who sees it">
            <SSelect name="audience" defaultValue="all">{AUDIENCE.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</SSelect>
          </Field>
          <Field label="Show for">
            <SSelect name="hours" defaultValue="72"><option value="24">1 day</option><option value="72">3 days</option><option value="168">1 week</option></SSelect>
          </Field>
        </>
      ),
      what: ["It shows at the top of My work for those people.", "It ends automatically."],
      confirm: "Post",
      onConfirm: async (f) => {
        const r = await rpc("staff_announcement_save", {
          p_title: String(f.get("title") ?? ""), p_body: String(f.get("body") ?? ""), p_audience: String(f.get("audience") ?? "all"), p_hours: Number(f.get("hours")),
        });
        if (!r) return false;
        toast.success("Posted.");
        void load();
      },
    });
  }

  function end(a: Item) {
    modal.open({
      title: `End “${a.title ?? a.body}”?`,
      what: ["It disappears from My work right away.", "It stays in this list as expired."],
      confirm: "End now",
      danger: true,
      onConfirm: async () => {
        const r = await rpc("staff_announcement_end", { p_id: a.id });
        if (!r) return false;
        toast.success("Ended.");
        void load();
      },
    });
  }

  return (
    <>
      <StaffPageHeader title="Announcements" sub="Short notices that show at the top of agents’ My work page until they expire."
        actions={<SBtn variant="primary" onClick={create}>New announcement…</SBtn>} />
      <STable head={["Title", "Message", "Who sees it", "Posted", "Shows until", ""]} empty={items ? "No announcements yet." : "Loading…"}>
        {(items ?? []).map((a) => (
          <tr key={a.id}>
            <Td><b>{a.title ?? "—"}</b></Td>
            <Td>{a.body}</Td>
            <Td>{audienceOf(a.team)}</Td>
            <Td>{ago(a.createdAt, now)} · {a.by}</Td>
            <Td>{a.active ? fmtShort(a.endsAt) : <Pill>Expired</Pill>}</Td>
            <Td>{a.active ? <SBtn size="sm" onClick={() => end(a)}>End now…</SBtn> : null}</Td>
          </tr>
        ))}
      </STable>
      {modal.node}
    </>
  );
}
