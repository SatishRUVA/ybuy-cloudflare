"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, SBtn, SCard, SInput, SSelect, STextarea, useModal, type ModalSpec } from "@/components/staff-app/ui";
import { FAQ } from "@/lib/help/faq";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Mine = { id: string; publicCode: string | null; subject: string; customerName: string | null };
type Article = { id: string; section: string; q: string; a: string };

const ARTICLES: Article[] = FAQ.flatMap((s) => s.items.map((i) => ({ id: `${s.id}/${i.id}`, section: s.title, q: i.q, a: i.a })));

/** Help articles (X4): the same articles customers see; one can be sent in a case. */
export function HelpArticles() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [term, setTerm] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [mine, setMine] = useState<Mine[]>([]);
  useEffect(() => {
    void rpc<{ items: Mine[] }>("staff_cases", { p_view: "mine" }, { quiet: true }).then((r) => setMine(r?.items ?? []));
  }, [rpc]);

  const shown = useMemo(() => {
    const t = term.trim().toLowerCase();
    return t ? ARTICLES.filter((a) => `${a.q} ${a.a} ${a.section}`.toLowerCase().includes(t)) : ARTICLES;
  }, [term]);
  const article = ARTICLES.find((a) => a.id === sel) ?? null;

  function send(a: Article): ModalSpec {
    return {
      title: "Send this article in a case",
      body: (
        <>
          <Field label="Case">
            <SSelect name="case" required>
              {mine.length ? mine.map((c) => <option key={c.id} value={c.id}>{c.publicCode} · {c.subject}{c.customerName ? ` (${c.customerName})` : ""}</option>)
                : <option value="">You have no open cases</option>}
            </SSelect>
          </Field>
          <Field label="Message" hint="Change it if it needs your own words.">
            <STextarea name="body" rows={6} required defaultValue={`${a.q}\n\n${a.a}`} />
          </Field>
        </>
      ),
      what: ["The customer gets this as a reply, by email and in the app.", "It’s added to the case conversation."],
      confirm: "Send reply",
      onConfirm: async (f) => {
        const id = String(f.get("case") ?? "");
        if (!id) return "Take a case first, then send the article from here.";
        const r = await rpc("staff_case_update", { p_ticket: id, p_action: "message", p_payload: { party: "customer", body: String(f.get("body") ?? "") }, p_reason: null });
        if (!r) return false;
        toast.success("Article sent.");
      },
    };
  }

  return (
    <>
      <StaffPageHeader title="Help articles" sub="The same articles customers see in the app. Send one in a reply so answers stay consistent." />
      <SCard className="mb-4 p-4">
        <Field label="Search articles">
          <SInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. refund, PIN, payout" autoComplete="off" />
        </Field>
      </SCard>
      {article ? (
        <SCard className="mb-4 p-4">
          <p className="text-label-md text-muted-foreground">{article.section}</p>
          <h2 className="mt-1 text-title-lg">{article.q}</h2>
          <p className="mt-2 text-body-lg">{article.a}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <SBtn variant="primary" onClick={() => modal.open(send(article))}>Send in a case…</SBtn>
            <SBtn onClick={() => setSel(null)}>Close</SBtn>
          </div>
        </SCard>
      ) : null}
      {shown.length === 0 ? <EmptyNote>No articles match.</EmptyNote> : (
        <ul aria-label="Articles" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((a) => (
            <li key={a.id} className="flex">
              <button type="button" onClick={() => setSel(a.id)}
                className="flex w-full flex-col items-start gap-1 rounded-staff-card border border-border bg-card p-4 text-left shadow-staff hover:bg-surface-low">
                <span className="text-label-md text-muted-foreground">{a.section}</span>
                <span className="text-label-lg">{a.q}</span>
                <span className="text-body-md text-muted-foreground">{a.a.slice(0, 90)}…</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {modal.node}
    </>
  );
}
