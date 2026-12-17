"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { StaffPageHeader, useFrame } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, SBtn, SCard, SInput } from "@/components/staff-app/ui";
import { fmtDate, money } from "@/lib/staff/format";
import { CASES_PATH } from "@/lib/staff/apps";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Found = { id: string };

type Card = {
  booking: {
    id: string; publicCode: string | null; title: string | null; startDate: string; endDate: string;
    renterId: string; renterName: string | null; ownerId: string; ownerName: string | null;
  };
  money: {
    rentalCents: number; protectionCents: number; totalCents: number; holdCents: number; paymentStatus: string | null;
    refundedCents: number; ownerShareCents: number | null;
  };
  timeline: Array<{ kind: string; at: string }>;
  cases: Array<{ id: string }>;
};

const MAX_CARDS = 10;
const label = (s: string) => s.replace(/[_:]/g, " ").replace(/^./, (x) => x.toUpperCase());

/** Bookings and payments (X3): a read-only lookup, one card per match. */
export function BookingsLookup() {
  const { app } = useFrame();
  const rpc = useStaffRpc();
  const router = useRouter();
  const casesPath = CASES_PATH[app] ?? "/support/cases";
  const [term, setTerm] = useState("");
  const [cards, setCards] = useState<Card[] | null>(null);
  const q = term.trim();

  useEffect(() => {
    if (!q) { setCards(null); return; }
    let stale = false;
    const timer = window.setTimeout(async () => {
      const r = await rpc<{ items: Found[] }>("staff_bookings_lookup", { p_term: q }, { quiet: true });
      const full = await Promise.all((r?.items ?? []).slice(0, MAX_CARDS).map((b) => rpc<Card>("staff_booking_card", { p_booking: b.id }, { quiet: true })));
      if (!stale) setCards(full.filter((c): c is Card => c !== null));
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [rpc, q]);

  return (
    <>
      <StaffPageHeader title="Bookings and payments" sub="Read-only lookup. Changes to money happen inside a case so there’s always a record." />
      <SCard className="mb-4 p-4">
        <Field label="Booking code, item or customer name">
          <SInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. BK-55210 or drill" autoComplete="off" />
        </Field>
        <p className="mt-1.5 text-label-sm text-muted-foreground">Try “BK-55210”, “drill” or “Priya”.</p>
      </SCard>
      {!q ? null : cards === null ? <EmptyNote>Looking up bookings…</EmptyNote> : cards.length === 0 ? (
        <SCard className="p-4"><p className="text-body-md text-muted-foreground">No booking matches “{q}”.</p></SCard>
      ) : (
        <ul aria-label="Bookings" className="space-y-3">
          {cards.map((c) => {
            const b = c.booking;
            const m = c.money;
            const rows: Array<[string, string]> = [
              ["Renter paid", money(m.totalCents)],
              ["Rental", money(m.rentalCents)],
              ["Owner gets", money(m.ownerShareCents)],
              ["Damage waiver", m.protectionCents ? "Yes" : "No"],
              ["Deposit hold", money(m.holdCents)],
              ["Payment", m.paymentStatus ? label(m.paymentStatus) : "Not paid"],
              ...(m.refundedCents ? [["Refunded", money(m.refundedCents)] as [string, string]] : []),
            ];
            return (
              <li key={b.id}>
                <SCard className="p-4">
                  <div className="flex flex-wrap justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-label-md text-muted-foreground">{b.publicCode}</p>
                      <h2 className="text-title-md">{b.title ?? "Booking"}</h2>
                      <p className="text-body-md text-muted-foreground">{fmtDate(b.startDate)} – {fmtDate(b.endDate)} · renter {b.renterName ?? "—"} · owner {b.ownerName ?? "—"}</p>
                    </div>
                    <div className="flex flex-wrap gap-2 self-start">
                      <SBtn disabled={!c.cases.length} onClick={() => router.push(`${casesPath}?case=${c.cases[0]!.id}`)}>Open related case</SBtn>
                      <SBtn onClick={() => router.push(`/${app}/customers?customer=${b.renterId}`)}>Renter</SBtn>
                      <SBtn onClick={() => router.push(`/${app}/customers?customer=${b.ownerId}`)}>Owner</SBtn>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-4 lg:grid-cols-2">
                    <div>
                      <h3 className="mb-1 text-label-lg">Money</h3>
                      <dl>
                        {rows.map(([k, v]) => (
                          <div key={k} className="flex justify-between gap-3 border-t border-border py-1.5 text-body-md">
                            <dt className="text-muted-foreground">{k}</dt><dd className="tabular-nums">{v}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                    <div>
                      <h3 className="mb-1 text-label-lg">Timeline</h3>
                      {c.timeline.length ? (
                        <ol className="list-decimal space-y-1 pl-5 text-body-md">{c.timeline.map((e, i) => <li key={i}>{label(e.kind)}</li>)}</ol>
                      ) : <p className="text-body-md text-muted-foreground">Nothing has happened yet.</p>}
                    </div>
                  </div>
                </SCard>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
