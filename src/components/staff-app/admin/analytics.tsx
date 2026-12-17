"use client";

import { useEffect, useState } from "react";
import { Bar, money0 } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, SCard, SCardHeader } from "@/components/staff-app/ui";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Period = { gmvCents: number; revenueCents: number; bookings: number; newCustomers: number; renters: number; repeatRenters: number; activeListings: number };
type Analytics = {
  days: number; now: Period; before: Period;
  funnel: { started: number; booked: number; completed: number };
  categories: Array<{ name: string; cents: number }>;
};

const pctChange = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
const repeat = (p: Period) => (p.renters > 0 ? Math.round((p.repeatRenters / p.renters) * 100) : 0);

function Delta({ text, up }: { text: string | null; up: boolean }) {
  return <div className={cn("mt-0.5 text-label-sm", text === null ? "text-muted-foreground" : up ? "text-success" : "text-destructive")}>{text ?? "No earlier data"}</div>;
}

/** Analytics (D2, prototype vAnalytics): the last 30 days next to the 30 days before. */
export function AdminAnalytics() {
  const rpc = useStaffRpc();
  const [a, setA] = useState<Analytics | null>(null);
  useEffect(() => { void rpc<Analytics>("staff_admin_analytics", { p_days: 30 }).then(setA); }, [rpc]);

  const kpis = a ? ([
    ["Rental value (GMV)", money0(a.now.gmvCents), pctChange(a.now.gmvCents, a.before.gmvCents)],
    ["YBuy revenue", money0(a.now.revenueCents), pctChange(a.now.revenueCents, a.before.revenueCents)],
    ["Bookings", a.now.bookings.toLocaleString("en-US"), pctChange(a.now.bookings, a.before.bookings)],
    ["Active listings", a.now.activeListings.toLocaleString("en-US"), pctChange(a.now.activeListings, a.before.activeListings)],
    ["New customers", a.now.newCustomers.toLocaleString("en-US"), pctChange(a.now.newCustomers, a.before.newCustomers)],
    ["Repeat renters", `${repeat(a.now)}%`, a.before.renters > 0 ? repeat(a.now) - repeat(a.before) : null],
  ] as const) : [];
  const f = a?.funnel;
  const steps = f ? [["Started checkout", f.started], ["Booked and paid", f.booked], ["Completed", f.completed]] as const : [];
  const drop = f && f.started > 0 ? (f.started - f.booked) / f.started : 0;
  const mostCents = Math.max(1, ...(a?.categories.map((c) => c.cents) ?? []));

  return (
    <>
      <StaffPageHeader title="Analytics" sub={`Last ${a?.days ?? 30} days compared with the ${a?.days ?? 30} days before.`} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {a ? kpis.map(([label, value, change], i) => (
          <div key={label} className="rounded-staff-card border border-border bg-card p-4 shadow-staff">
            <div className="text-label-md text-muted-foreground">{label}</div>
            <div className="mt-1 text-headline-md tabular-nums">{value}</div>
            <Delta up={(change ?? 0) >= 0} text={change === null ? null : `${change >= 0 ? "+" : ""}${change}${i === 5 ? " pts" : "%"}`} />
          </div>
        )) : <div className="col-span-full"><EmptyNote>Loading…</EmptyNote></div>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SCard>
          <SCardHeader title="Booking funnel" aside={<span className="text-label-sm text-muted-foreground">Share of bookings started</span>} />
          <div className="px-4 py-2">
            {steps.map(([name, n]) => (
              <div key={name} className="flex items-center gap-2.5 py-1.5 text-body-md">
                <span className="w-32 shrink-0">{name}</span>
                <Bar value={n} max={f?.started ?? 1} label={`${name}: ${n}`} />
                <b className="w-12 text-right tabular-nums">{f && f.started ? `${((n / f.started) * 100).toFixed(n === f.started ? 0 : 1)}%` : "—"}</b>
                <span className="w-14 text-right text-label-sm text-muted-foreground tabular-nums">{n.toLocaleString("en-US")}</span>
              </div>
            ))}
            <p className="mt-2 text-label-sm text-muted-foreground">
              {f && f.started > 0 ? `${Math.round(drop * 100)}% of started bookings aren’t paid yet. Usually the card, the dates or the price.` : "No bookings started in this period."}
            </p>
          </div>
        </SCard>
        <SCard>
          <SCardHeader title="Rental value by category" />
          <div className="px-4 py-2">
            {a?.categories.length ? a.categories.map((c) => (
              <div key={c.name} className="flex items-center gap-2.5 py-1.5 text-body-md">
                <span className="w-32 shrink-0 truncate">{c.name}</span>
                <Bar value={c.cents} max={mostCents} label={`${c.name}: ${money0(c.cents)}`} />
                <b className="w-16 text-right tabular-nums">{c.cents >= 100000 ? `$${(c.cents / 100000).toFixed(1)}k` : money0(c.cents)}</b>
              </div>
            )) : <EmptyNote>No bookings in this period.</EmptyNote>}
          </div>
        </SCard>
      </div>
    </>
  );
}
