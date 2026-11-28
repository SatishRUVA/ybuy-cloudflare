"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PayNowLink } from "@/components/payments/pay-now-link";
import { formatCents } from "@/lib/search/format";

type Info = { status: string | null; amountCents: number | null; needsAction: boolean; label: string };

const KIND_LABEL: Record<string, string> = { late_fee: "late fee", damage: "damage charge" };

/** Shows what the bank wants confirmed (server amounts) and sends the renter to Stripe's page. */
export function BankConfirmView({
  bookingId,
  kind,
  chargeId,
  returned,
}: {
  bookingId: string;
  kind: "hold" | "fee";
  chargeId: string | null;
  returned: boolean;
}) {
  const base = kind === "hold" ? `/api/bookings/${bookingId}/hold` : `/api/bookings/${bookingId}/charges/${chargeId}`;
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: "no-store" });
    if (!res.ok) {
      setError(res.status === 404 ? "We couldn't find this payment." : "We couldn't load this payment. Try again.");
      return null;
    }
    const d = (await res.json()) as Record<string, unknown>;
    const next: Info =
      kind === "hold"
        ? {
            status: (d.status as string | null) ?? null,
            amountCents: (d.amountCents as number | null) ?? null,
            needsAction: d.status === "requires_action",
            label: "security hold",
          }
        : {
            status: (d.status as string) ?? null,
            amountCents: (d.amountCents as number) ?? null,
            needsAction: d.needsAction === true,
            label: KIND_LABEL[String(d.kind)] ?? "charge",
          };
    setInfo(next);
    return next;
  }, [base, kind]);

  useEffect(() => {
    let stop = false;
    let tries = 0;
    const tick = async () => {
      const r = await load();
      // Back from the bank: the webhook records the result shortly; poll for a minute.
      if (!stop && returned && r?.needsAction && tries++ < 20) setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [load, returned]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(base, { method: "POST" });
      const d = (await res.json()) as { done?: boolean; redirectUrl?: string | null; message?: string };
      if (!res.ok) throw new Error(d.message ?? "That didn't go through. Try again.");
      if (d.redirectUrl) {
        window.location.assign(d.redirectUrl);
        return;
      }
      await load();
      if (!d.done) setError("Your bank didn't ask for anything. Try again, or use another card in your account.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't go through. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!info && !error) return <Skeleton className="h-40 w-full" />;
  const done = info && !info.needsAction;
  return (
    <section className="mx-auto flex max-w-lg flex-col gap-4" data-testid="bank-confirm">
      <h1 className="text-headline-sm text-foreground">Confirm with your bank</h1>
      {info?.amountCents != null ? (
        <p className="text-body-lg text-foreground">
          Your bank wants you to confirm the {formatCents(info.amountCents)} {info.label}.
        </p>
      ) : null}
      {done && info.status === "moved_to_balance" ? (
        <Banner
          tone="warning"
          title="The time to confirm has passed"
          description="This charge is now an unpaid balance. Pay it to keep booking and bidding."
          action={<PayNowLink />}
        />
      ) : done ? (
        <Banner tone="success" title="Nothing to confirm" description="This payment doesn't need anything from you now." />
      ) : null}
      {error ? <Banner tone="error" title={error} /> : null}
      {info?.needsAction ? (
        <Button className="self-start" loading={busy} onClick={() => void confirm()}>
          {returned ? "Try again" : "Confirm with my bank"}
        </Button>
      ) : null}
      <Link className="text-body-md underline" href={`/bookings/${bookingId}`}>
        Back to the booking
      </Link>
    </section>
  );
}
