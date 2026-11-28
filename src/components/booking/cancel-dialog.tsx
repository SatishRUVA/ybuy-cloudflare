"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { LocalTime } from "@/components/ui/local-time";
import type { CancelQuote, CancelTier } from "@/lib/payments/cancellations";
import { formatCents } from "@/lib/search/format";

const TIER: Record<CancelTier, string> = {
  full: "Full refund",
  partial: "Partial refund",
  late: "Late cancellation",
  owner: "Owner cancellation",
};

const PART_LABEL: Record<keyof CancelQuote["parts"], string> = {
  rental: "Rental",
  service_fee: "Service fee",
  delivery: "Delivery",
  installation: "Setup & installation",
  protection: "Damage protection",
  tax: "Tax",
};

type ApiError = { error?: string; message?: string };

/**
 * Cancel a paid booking. Every amount, the tier and the owner fee come from
 * GET /api/bookings/:id/cancel-quote; confirming sends the tier shown so the server can refuse
 * with tier_changed if it moved on.
 */
export function CancelBookingDialog({ bookingId, role }: { bookingId: string; role: "renter" | "owner" }) {
  const router = useRouter();
  const ready = useHydrated();
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState<CancelQuote | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    const res = await fetch(`/api/bookings/${bookingId}/cancel-quote`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as CancelQuote & ApiError;
    if (!res.ok) {
      setQuote(null);
      setLoadError(body.message ?? "We couldn't load the refund. Try again.");
      return;
    }
    setQuote(body);
  }, [bookingId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const confirm = async () => {
    if (!quote) return;
    setPending(true);
    setError(null);
    const url = role === "owner" ? `/api/owner/bookings/${bookingId}/cancel` : `/api/bookings/${bookingId}/cancel`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedTier: quote.tier, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
    });
    const body = (await res.json().catch(() => ({}))) as ApiError;
    setPending(false);
    if (res.ok) {
      setOpen(false);
      router.refresh();
      return;
    }
    setError(body.message ?? "We couldn't cancel this booking. Try again.");
    if (body.error === "tier_changed") await load();
  };

  const reasonMissing = role === "owner" && reason.trim().length < 3;
  const parts = quote
    ? (Object.keys(PART_LABEL) as (keyof CancelQuote["parts"])[]).filter((k) => quote.parts[k] > 0)
    : [];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="secondary" size="sm" className="self-start" onClick={() => setOpen(true)} data-testid="cancel-open" data-ready={ready ? "true" : undefined}>
        Cancel booking
      </Button>
      <DialogContent
        title="Cancel this booking?"
        description={
          role === "owner"
            ? "The renter gets a full refund. Cancelling often pauses your listings."
            : "Here's what you'd get back if you cancel now."
        }
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="ghost">Keep booking</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={confirm}
              disabled={!quote || pending || reasonMissing}
              data-testid="cancel-confirm"
            >
              Cancel booking
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4" aria-live="polite">
          {loadError ? <Banner tone="error" title={loadError} /> : null}
          {!quote && !loadError ? <Skeleton className="h-32 w-full" /> : null}
          {quote ? (
            <>
              <p className="text-title-md text-foreground" data-testid="cancel-tier">
                {TIER[quote.tier]}
              </p>
              <dl className="flex flex-col gap-1 text-body-md">
                {parts.map((k) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{PART_LABEL[k]}</dt>
                    <dd className="tabular-nums text-foreground">{formatCents(quote.parts[k])}</dd>
                  </div>
                ))}
                <div className="flex justify-between gap-3 border-t border-border pt-2">
                  <dt className="text-title-md text-foreground">Refund</dt>
                  <dd className="text-price-md tabular-nums text-foreground" data-testid="cancel-refund">
                    {formatCents(quote.refundCents)}
                  </dd>
                </div>
              </dl>
              {quote.nextTierAt ? (
                <p className="text-body-md text-muted-foreground" data-testid="cancel-next-tier">
                  The refund drops at <LocalTime iso={quote.nextTierAt} />.
                </p>
              ) : null}
              {role === "owner" && quote.ownerFeeCents !== undefined ? (
                <Banner
                  tone="warning"
                  title={
                    quote.ownerFeePending
                      ? "A cancellation fee (the card processing fee) will be taken from your next payout."
                      : `${formatCents(quote.ownerFeeCents)} cancellation fee, taken from your next payout`
                  }
                  description={
                    quote.cancellationsLeft === 0
                      ? "This cancellation pauses your listings for review."
                      : `${quote.cancellationsLeft} more cancellation${quote.cancellationsLeft === 1 ? "" : "s"} in ${quote.policy.ownerCancelWindowDays} days pauses your listings.`
                  }
                />
              ) : null}
              <FormField label="Reason" optional={role !== "owner"} required={role === "owner"}>
                {(control) => (
                  <Textarea
                    {...control}
                    rows={3}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                )}
              </FormField>
            </>
          ) : null}
          {error ? <Banner tone="error" title={error} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
