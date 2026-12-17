"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { reasonSpec } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, SCard, SInput, SSelect, STextarea, useModal } from "@/components/staff-app/ui";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Reply = { id: string; title: string; body: string; followUp: "none" | "wait" | "resolve" };

const AFTER: Array<[Reply["followUp"], string]> = [
  ["none", "After sending: nothing else"], ["wait", "After sending: set the case to wait for their reply"], ["resolve", "After sending: mark the case resolved"],
];

/** Saved replies (X16, prototype vMacros): the replies agents insert from the reply box. */
export function SavedReplies() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Reply[] | null>(null);
  const load = useCallback(async () => setItems((await rpc<{ items: Reply[] }>("staff_saved_replies_list"))?.items ?? null), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function remove(r: Reply) {
    modal.open(reasonSpec({
      title: `Delete the saved reply “${r.title}”?`,
      what: ["Agents can no longer insert it.", "Messages already sent with it aren’t changed."],
      confirm: "Delete saved reply",
      danger: true,
      done: "Saved reply deleted.",
      save: async (reason) => {
        const ok = await rpc("staff_saved_reply_save", { p_id: r.id, p_title: null, p_body: null, p_follow_up: null, p_delete: true, p_reason: reason });
        if (ok) void load();
        return Boolean(ok);
      },
    }));
  }

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const target = e.currentTarget;
    const f = new FormData(target);
    const title = String(f.get("title") ?? "").trim();
    const body = String(f.get("body") ?? "").trim();
    const followUp = String(f.get("after") ?? "none");
    modal.open(reasonSpec({
      title: `Add the saved reply “${title}”?`,
      what: [
        "Agents can insert it from the reply box right away.",
        "{amount} in the text is replaced with the case amount.",
        followUp === "wait" ? "After an agent sends it, the case waits for the customer’s reply." : followUp === "resolve" ? "After an agent sends it, the case is marked resolved." : "",
      ],
      confirm: "Add saved reply",
      done: "Saved reply added. Agents can use it now.",
      save: async (reason) => {
        const ok = await rpc("staff_saved_reply_save", { p_id: null, p_title: title, p_body: body, p_follow_up: followUp, p_delete: false, p_reason: reason });
        if (ok) { target.reset(); void load(); }
        return Boolean(ok);
      },
    }));
  }

  return (
    <>
      <StaffPageHeader title="Saved replies" sub="Agents insert these from the reply box. {amount} is replaced with the case amount. A saved reply can also mark the case resolved or set it to wait for the customer." />
      <SCard className="p-4">
        {items === null ? <EmptyNote>Loading…</EmptyNote> : items.length ? (
          <ul>
            {items.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3 border-b border-border py-2.5">
                <div className="min-w-0">
                  <b>{r.title}</b> {r.followUp !== "none" ? <Pill tone="green">then {r.followUp === "resolve" ? "resolve" : "wait"}</Pill> : null}
                  <div className="text-body-md text-muted-foreground">{r.body}</div>
                </div>
                <SBtn size="sm" variant="danger" onClick={() => remove(r)}>Delete…</SBtn>
              </li>
            ))}
          </ul>
        ) : <EmptyNote>No saved replies yet.</EmptyNote>}
        <form onSubmit={add} className="mt-3 grid max-w-xl gap-2">
          <Field label="Name"><SInput name="title" required maxLength={120} /></Field>
          <Field label="Reply text"><STextarea name="body" rows={3} required maxLength={3000} /></Field>
          <Field label="After sending">
            <SSelect name="after" defaultValue="none">{AFTER.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</SSelect>
          </Field>
          <div><SBtn type="submit" variant="primary">Add saved reply</SBtn></div>
        </form>
      </SCard>
      {modal.node}
    </>
  );
}
