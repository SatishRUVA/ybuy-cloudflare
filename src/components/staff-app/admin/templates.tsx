"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { reviewSpec } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Pill, SBtn, SCard, SInput, STable, STextarea, Td, useModal } from "@/components/staff-app/ui";
import { fmtDate } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Template = {
  event: string; type: string; typeLabel: string; title: string; body: string; audience: string;
  required: boolean; channels: string; defaultOn: boolean; version: number; changedAt: string | null;
  versions: Array<{ version: number; title: string; body: string; changedAt: string; reason: string | null }>;
};

/** Message templates (X17, prototype vTemplates): the words customers get when something happens. */
export function Templates() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [items, setItems] = useState<Template[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const load = useCallback(async () => setItems((await rpc<{ items: Template[] }>("staff_templates_list"))?.items ?? null), [rpc]);
  useEffect(() => { void load(); }, [load]);
  const t = items?.find((x) => x.event === editing) ?? null;
  const [draft, setDraft] = useState({ title: "", body: "" });

  function open(x: Template) {
    setEditing(x.event);
    setDraft({ title: x.title, body: x.body });
  }

  function publish(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!t) return;
    const f = new FormData(e.currentTarget);
    const title = String(f.get("title") ?? "").trim();
    const body = String(f.get("body") ?? "").trim();
    const defaultOn = t.required ? null : f.get("defaultOn") === "on";
    const rows = [];
    if (title !== t.title) rows.push({ label: "Subject / title", from: t.title, to: title });
    if (body !== t.body) rows.push({ label: "Message", from: t.body, to: body });
    if (defaultOn !== null && defaultOn !== t.defaultOn) rows.push({ label: "On by default for customers", from: t.defaultOn ? "Yes" : "No", to: defaultOn ? "Yes" : "No" });
    if (!rows.length) return void toast("Nothing changed.");
    const wording = rows.some((r) => r.label !== "On by default for customers");
    modal.open(reviewSpec({
      title: wording ? `Publish ${t.title} v${t.version + 1}?` : `Save ${t.title}?`,
      rows,
      what: [
        wording ? "Messages sent from now on use the new version." : "",
        wording ? "Earlier versions stay in the activity log with the reason." : "",
        defaultOn !== null && defaultOn !== t.defaultOn ? `This applies to every “${t.typeLabel}” message. Customers who already chose keep their choice.` : "",
      ],
      confirm: wording ? "Publish" : "Save",
      done: wording ? "Published." : "Saved.",
      save: async (reason) => {
        const r = await rpc("staff_template_save", { p_event: t.event, p_title: title, p_body: body, p_default_on: defaultOn, p_reason: reason });
        if (r) { setEditing(null); void load(); }
        return Boolean(r);
      },
    }));
  }

  function restore(version: Template["versions"][number]) {
    if (!t) return;
    modal.open(reviewSpec({
      title: `Restore ${t.title} v${version.version}?`,
      rows: [
        { label: "Subject / title", from: t.title, to: version.title },
        { label: "Message", from: t.body, to: version.body },
      ],
      what: ["Restoring publishes a new version; no existing version is replaced or deleted.", "Messages sent from now on use the restored wording.", "Your reason is saved in the activity log."],
      confirm: "Restore",
      done: `Restored as version ${t.version + 1}.`,
      save: async (reason) => {
        const result = await rpc("staff_template_restore", { p_event: t.event, p_version: version.version, p_reason: reason });
        if (result) { setEditing(null); void load(); }
        return Boolean(result);
      },
    }));
  }

  return (
    <>
      <StaffPageHeader title="Message templates" sub="The words customers get in emails, texts and app notifications. Required messages always send, even if a customer turns notifications off." />
      {items === null ? <EmptyNote>Loading…</EmptyNote> : (
        <div className="flex flex-col gap-4">
          {t ? (
            <SCard key={t.event} className="p-4">
              <div className="text-label-sm font-semibold text-muted-foreground">{t.channels} · version {t.version}</div>
              <h2 className="text-title-md">{t.title}</h2>
              <form onSubmit={publish} className="mt-2 flex flex-col gap-2.5">
                <Field label="Subject / title"><SInput name="title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required maxLength={80} /></Field>
                <Field label="Message"><STextarea name="body" rows={3} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} required maxLength={300} /></Field>
                {t.required ? (
                  <p className="text-body-md text-muted-foreground">Required message: it always sends, even if a customer turns notifications off. It can’t be turned off.</p>
                ) : (
                  <label className="flex items-center gap-2 text-body-md">
                    <input type="checkbox" name="defaultOn" defaultChecked={t.defaultOn} /> On by default for customers (they can turn it off in their settings)
                  </label>
                )}
                <div className="rounded-staff-card border border-border bg-surface-low px-4 py-3">
                  <div className="text-label-sm font-semibold text-muted-foreground">Preview</div>
                  <b>{draft.title}</b>
                  <div className="text-body-md">{draft.body}</div>
                </div>
                <details className="rounded-staff-card border border-border px-3 py-2">
                  <summary className="cursor-pointer text-label-md font-semibold">Version history</summary>
                  <ul className="mt-2 divide-y divide-border">
                    {t.versions.map((version) => (
                      <li key={version.version} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body-md">
                        <span><b>Version {version.version}</b> · {fmtDate(version.changedAt)}{version.reason ? <span className="block text-label-sm text-muted-foreground">{version.reason}</span> : null}</span>
                        {version.version !== t.version ? <SBtn size="sm" onClick={() => restore(version)}>Restore…</SBtn> : <Pill tone="blue">Current</Pill>}
                      </li>
                    ))}
                  </ul>
                </details>
                <div className="flex gap-2">
                  <SBtn type="submit" variant="primary">Review changes…</SBtn>
                  <SBtn onClick={() => setEditing(null)}>Close</SBtn>
                </div>
              </form>
            </SCard>
          ) : null}
          <STable head={["Template", "Channels", "Required", "Version", "Last changed", ""]} empty="No message templates.">
            {items.map((x) => (
              <tr key={x.event}>
                <Td><b>{x.title}</b><div className="text-label-sm text-muted-foreground">{x.typeLabel}</div></Td>
                <Td>{x.channels}</Td>
                <Td>{x.required ? <Pill tone="blue">Always sends</Pill> : <Pill>Customer can turn off</Pill>}</Td>
                <Td className="tabular-nums">{x.version}</Td>
                <Td>{x.changedAt ? fmtDate(x.changedAt) : "Original"}</Td>
                <Td><SBtn size="sm" aria-label={`Edit ${x.title}`} onClick={() => open(x)}>Edit</SBtn></Td>
              </tr>
            ))}
          </STable>
        </div>
      )}
      {modal.node}
    </>
  );
}
