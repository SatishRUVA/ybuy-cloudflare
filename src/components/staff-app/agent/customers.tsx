"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { scheduleCallbackSpec } from "@/components/staff-app/agent/call-backs";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, Kpi, KpiRow, Pill, SBtn, SCard, SInput, SSelect, STable, STextarea, Td, useModal, type ModalSpec } from "@/components/staff-app/ui";
import { STAGE_LABEL, fmtDate, fmtShort, fmtSince, initials, money } from "@/lib/staff/format";
import { CASES_PATH } from "@/lib/staff/apps";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Found = {
  id: string; name: string | null; email: string | null; phone: string | null; contactMasked: boolean;
  joinedAt: string; verified: string[]; status: string; openCases: number;
};

type Card = {
  customer: {
    id: string; name: string; joinedAt: string; email: string | null; phone: string | null;
    contactMasked: boolean; status: string; hasOpenCallback: boolean; rentals: number; listings: number;
    rating: { avg: number; count: number } | null;
  };
  verifications: Array<{ label: string; ok: boolean; na?: boolean }>;
  bookings: Array<{ id: string; publicCode: string | null; title: string | null; startDate: string; endDate: string; totalCents: number }>;
  payments: Array<{ bookingId: string; bookingCode: string | null; amountCents: number; refundedCents: number; status: string }>;
  payouts: Array<{ bookingCode: string | null; kind: string; amountCents: number; status: string }>;
  categories: string[];
  cases: Array<{ id: string; publicCode: string | null; subject: string; stage: string; createdAt: string }>;
};

const CLOSED = new Set(["resolved", "closed"]);
const notLabel = (s: string) => (s.endsWith("set up") ? s.replace("set up", "not set up") : s.replace(/ (\w+)$/, " not $1"));

/** Customers (X2): a table of customers; opening one shows their page. URL: ?customer= */
export function Customers() {
  const { app } = useFrame();
  const rpc = useStaffRpc();
  const router = useRouter();
  const casesPath = CASES_PATH[app] ?? "/support/cases";
  const params = useSearchParams();
  const sel = params.get("customer");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const modal = useModal();

  const go = useCallback((customer: string | null) => {
    router.replace(customer ? `/${app}/customers?customer=${customer}` : `/${app}/customers`, { scroll: false });
  }, [router, app]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void rpc<{ items: Found[] }>("staff_customers_search", { p_term: term.trim() }, { quiet: true }).then((r) => setFound(r?.items ?? []));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [rpc, term]);
  const loadCard = useCallback(async () => {
    if (!sel) { setCard(null); return; }
    setCard(await rpc<Card>("staff_customer_card", { p_user: sel }));
  }, [rpc, sel]);
  useEffect(() => { void loadCard(); }, [loadCard]);

  function openCase(c: Card): ModalSpec {
    return {
      title: `Open a case for ${c.customer.name}`,
      body: (
        <>
          <Field label="Subject"><SInput name="subject" required minLength={3} maxLength={120} placeholder="What do they need help with?" /></Field>
          <Field label="Category" hint="Decides which queue it goes to.">
            <SSelect name="category" defaultValue=""><option value="">Let routing decide</option>{c.categories.map((x) => <option key={x}>{x}</option>)}</SSelect>
          </Field>
          <Field label="Booking">
            <SSelect name="booking" defaultValue=""><option value="">Not about a booking</option>
              {c.bookings.map((b) => <option key={b.id} value={b.id}>{b.publicCode} · {b.title ?? "Booking"}</option>)}</SSelect>
          </Field>
          <Field label="What they told you"><STextarea name="message" rows={4} required /></Field>
        </>
      ),
      what: [
        "A case is opened for them, with phone as the channel.",
        app === "support" ? "It goes to the queue for its category and is assigned to you." : "It goes to the queue for its category, where you can assign it.",
        "They can follow it under Help requests.",
      ],
      confirm: "Open case",
      onConfirm: async (f) => {
        const r = await rpc<{ id: string; publicCode: string | null }>("staff_case_create", {
          p_customer: c.customer.id, p_subject: String(f.get("subject") ?? ""), p_message: String(f.get("message") ?? ""),
          p_category: String(f.get("category") ?? "") || null, p_booking: String(f.get("booking") ?? "") || null,
        });
        if (!r) return false;
        toast.success(`${r.publicCode ?? "Case"} opened.`);
        router.push(`${casesPath}?case=${r.id}`);
      },
    };
  }

  if (sel) {
    const c = card?.customer;
    return (
      <>
        <SBtn className="mb-3" onClick={() => go(null)}>← All customers</SBtn>
        {!card || !c ? <SCard><EmptyNote>Loading customer…</EmptyNote></SCard> : (
          <div className="space-y-4">
            <SCard className="flex flex-wrap items-center gap-4 p-4">
              <span aria-hidden="true" className="inline-flex size-15 shrink-0 items-center justify-center rounded-full bg-selected text-title-lg text-selected-foreground">{initials(c.name)}</span>
              <div className="min-w-0 flex-1 basis-64">
                <h1 className="text-title-lg">{c.name}</h1>
                <p className="text-body-md text-muted-foreground">{c.email ?? "No email"} · {c.phone ?? "No phone"} · member since {fmtSince(c.joinedAt)}{c.rating ? ` · ★ ${c.rating.avg.toFixed(1)}` : ""}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {card.verifications.filter((v) => !v.na).map((v) => <Pill key={v.label} tone={v.ok ? "green" : "neutral"}>{v.ok ? v.label : notLabel(v.label)}</Pill>)}
                  {c.status !== "active" ? <Pill tone="red">Account {c.status}</Pill> : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <SBtn variant="primary" onClick={() => modal.open(openCase(card))}>Open a case…</SBtn>
                <SBtn disabled={c.hasOpenCallback} title={c.hasOpenCallback ? "They already have a call back waiting" : undefined}
                  onClick={() => modal.open(scheduleCallbackSpec(rpc, () => void loadCard(), { id: c.id, name: c.name }))}>Schedule a call back…</SBtn>
              </div>
            </SCard>
            <KpiRow>
              <Kpi label="Rentals" value={c.rentals} />
              <Kpi label="Listings" value={c.listings} />
              <Kpi label="Support cases" value={card.cases.length} />
              <Kpi label="Open cases" value={card.cases.filter((x) => !CLOSED.has(x.stage)).length} />
            </KpiRow>
            <div className="grid gap-4 lg:grid-cols-2">
              <section aria-label="Bookings" className="min-w-0">
                <h2 className="mb-2 text-title-md">Bookings</h2>
                <STable head={["Booking", "Item", "Dates", "Total"]} empty="No bookings yet.">
                  {card.bookings.map((b) => (
                    <tr key={b.id}>
                      <Td>{b.publicCode}</Td><Td>{b.title ?? "—"}</Td>
                      <Td>{fmtDate(b.startDate)} – {fmtDate(b.endDate)}</Td><Td className="tabular-nums">{money(b.totalCents)}</Td>
                    </tr>
                  ))}
                </STable>
              </section>
              <section aria-label="Payments" className="min-w-0">
                <h2 className="mb-2 text-title-md">Payments</h2>
                <STable head={["Payment", "Booking", "Amount", "Status"]} empty="No payments yet.">
                  {[
                    ...card.payments.map((p) => (
                      <tr key={`p-${p.bookingId}`}>
                        <Td>Paid by card{p.refundedCents ? ` · ${money(p.refundedCents)} refunded` : ""}</Td><Td>{p.bookingCode}</Td>
                        <Td className="tabular-nums">{money(p.amountCents)}</Td><Td>{p.status.replace(/_/g, " ")}</Td>
                      </tr>
                    )),
                    ...card.payouts.map((p, i) => (
                      <tr key={`t-${i}`}><Td>Payout · {p.kind.replace(/_/g, " ")}</Td><Td>{p.bookingCode}</Td><Td className="tabular-nums">{money(p.amountCents)}</Td><Td>{p.status.replace(/_/g, " ")}</Td></tr>
                    )),
                  ]}
                </STable>
              </section>
            </div>
            <section aria-label="Support history">
              <h2 className="mb-2 text-title-md">Support history</h2>
              <STable head={["Case", "Subject", "Status", "Opened", ""]} empty="No cases you can see.">
                {card.cases.map((x) => (
                  <tr key={x.id}>
                    <Td className="text-label-lg">{x.publicCode}</Td><Td>{x.subject}</Td>
                    <Td><Pill tone={CLOSED.has(x.stage) ? "neutral" : "blue"}>{STAGE_LABEL[x.stage] ?? x.stage}</Pill></Td>
                    <Td>{fmtShort(x.createdAt)}</Td>
                    <Td className="text-right"><SBtn size="sm" onClick={() => router.push(`${casesPath}?case=${x.id}`)}>Open</SBtn></Td>
                  </tr>
                ))}
              </STable>
            </section>
          </div>
        )}
        {modal.node}
      </>
    );
  }

  const masked = (found ?? []).some((f) => f.contactMasked);
  return (
    <>
      <StaffPageHeader
        title="Customers"
        sub={`Find a renter or owner to see their bookings, payments and support history.${masked ? " Phone and email are partly hidden for your role." : ""}`}
      />
      <SCard className="mb-4 p-4">
        <Field label="Search by name, email or phone">
          <SInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. Priya, 0142…" autoComplete="off" />
        </Field>
      </SCard>
      {found === null ? <EmptyNote>Loading customers…</EmptyNote> : (
        <STable head={["Name", "Email", "Phone", "Member since", "Verified", "Open cases", ""]} empty={term.trim() ? `No customers match “${term.trim()}”.` : "No customers yet."}>
          {found.map((f) => (
            <tr key={f.id}>
              <Td>
                <span className="text-label-lg">{f.name ?? "Customer"}</span>
                {f.status !== "active" ? <Pill tone="red" className="ml-1.5">{f.status}</Pill> : null}
              </Td>
              <Td>{f.email ?? "—"}</Td><Td>{f.phone ?? "—"}</Td><Td>{fmtSince(f.joinedAt)}</Td>
              <Td>{f.verified.length ? f.verified.join(", ") : "—"}</Td>
              <Td className="tabular-nums">{f.openCases || "—"}</Td>
              <Td className="text-right"><SBtn size="sm" aria-label={`Open ${f.name ?? "customer"}`} onClick={() => go(f.id)}>Open</SBtn></Td>
            </tr>
          ))}
        </STable>
      )}
    </>
  );
}
