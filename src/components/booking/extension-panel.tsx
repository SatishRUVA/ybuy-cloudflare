"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatDateSpan } from "@/components/booking/format";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import {
  ExtensionCheckoutResponseSchema,
  ExtensionQuoteSchema,
  ExtensionSubmissionSchema,
  PendingExtensionResponseSchema,
  type ExtensionQuote,
  type PendingExtensionResponse,
} from "@/lib/booking/extension-schema";
import { formatSlotRange } from "@/lib/handoff/format";
import { formatCents } from "@/lib/search/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "message" in body && typeof body.message === "string"
      ? body.message : "Something went wrong. Try again.";
    throw new Error(message);
  }
  return body;
}

export function ExtensionPanel({ bookingId, role }: { bookingId: string; role: "renter" | "owner" }) {
  const router = useRouter();
  const viewerTz = useViewerTimeZone();
  const [pending, setPending] = useState<PendingExtensionResponse | null>(null);
  const [loadingPending, setLoadingPending] = useState(true);
  const [open, setOpen] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [quote, setQuote] = useState<ExtensionQuote | null>(null);
  const [windowStart, setWindowStart] = useState("");
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decision, setDecision] = useState<"approve" | "decline" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmationTimedOut, setConfirmationTimedOut] = useState(false);

  const loadPending = useCallback(async (): Promise<PendingExtensionResponse | null | undefined> => {
    try {
      const body = await readResponse(await fetch(`/api/bookings/${bookingId}/extension`, { cache: "no-store" }));
      const next = body === null ? null : PendingExtensionResponseSchema.parse(body);
      setPending(next);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the extension. Try again.");
      return undefined;
    } finally {
      setLoadingPending(false);
    }
  }, [bookingId]);

  useEffect(() => { void loadPending(); }, [loadPending]);

  useEffect(() => {
    setConfirming(new URLSearchParams(window.location.search).get("extension") === "confirming");
  }, []);

  useEffect(() => {
    if (!confirming) return;
    let active = true;
    let checking = false;
    const expiresAt = Date.now() + 30000;
    const timer = window.setInterval(() => {
      if (checking || Date.now() >= expiresAt) return;
      checking = true;
      void loadPending().then((next) => {
        if (!active) return;
        router.refresh();
        if (next === null) {
          setConfirming(false);
        }
      }).finally(() => {
        checking = false;
      });
    }, 2000);
    const deadline = window.setTimeout(() => {
      active = false;
      setConfirming(false);
      setConfirmationTimedOut(true);
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearTimeout(deadline);
    };
  }, [confirming, loadPending, router]);

  useEffect(() => {
    if (confirming || !pending?.approvalRequired || pending.approved) return;
    const timer = window.setInterval(() => { void loadPending(); }, 2000);
    return () => window.clearInterval(timer);
  }, [confirming, loadPending, pending?.approved, pending?.approvalRequired]);

  useEffect(() => {
    if (!open || !endDate) return;
    const controller = new AbortController();
    const loadQuote = async () => {
      setLoadingQuote(true);
      setQuote(null);
      setWindowStart("");
      setError(null);
      try {
        const body = await readResponse(await fetch(
          `/api/bookings/${bookingId}/extension/quote?${new URLSearchParams({ end: endDate })}`,
          { cache: "no-store", signal: controller.signal },
        ));
        const next = ExtensionQuoteSchema.parse(body);
        setQuote(next);
        setWindowStart(next.windows.find((window) => window.sameTime && !window.full)?.start ?? "");
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Couldn't load the quote. Try again.");
      } finally {
        if (!controller.signal.aborted) setLoadingQuote(false);
      }
    };
    void loadQuote();
    return () => controller.abort();
  }, [bookingId, endDate, open]);

  const submit = async () => {
    const selected = quote?.windows.find((window) => window.start === windowStart && !window.full);
    if (!quote || !selected) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/bookings/${bookingId}/extension`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          newEndDate: quote.newEndDate,
          pickupSlot: selected.deliverySlotId ? null : selected.start,
          deliverySlotId: selected.deliverySlotId,
          expectedTotalCents: quote.totalCents,
        }),
      });
      const created = ExtensionSubmissionSchema.parse(await readResponse(response));
      if (quote.chargeClass === "charge" && !quote.approvalRequired) {
        setOpen(false);
        setNotice(null);
        await loadPending();
        const payment = ExtensionCheckoutResponseSchema.parse(await readResponse(await fetch(
          `/api/bookings/${bookingId}/extension/checkout`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ extensionId: created.id }),
          },
        )));
        window.location.assign(payment.url);
        return;
      }
      setOpen(false);
      setNotice(quote.approvalRequired ? "Your request was sent to the owner." : "Your return date has been updated.");
      await loadPending();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't extend the booking. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const payExtension = async (extensionId: string) => {
    setBusy(true);
    setError(null);
    try {
      const payment = ExtensionCheckoutResponseSchema.parse(await readResponse(await fetch(
        `/api/bookings/${bookingId}/extension/checkout`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ extensionId }),
        },
      )));
      window.location.assign(payment.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open payment. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const respond = async (approve: boolean) => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await readResponse(await fetch(`/api/bookings/${bookingId}/extension/respond`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ extensionId: pending.id, approve }),
      }));
      setPending(null);
      setDecision(null);
      setNotice(approve ? "The extension was approved." : "The extension was declined.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't respond. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Rental extension" className="flex flex-col items-start gap-3">
      {confirming ? <div role="status"><Banner tone="warning" title="Confirming payment…" /></div> : null}
      {confirmationTimedOut ? (
        <Banner tone="warning" title="Payment is still being confirmed."
          description="Check this booking again later or contact Support if it doesn't update." />
      ) : null}
      {notice ? <Banner tone="success" title={notice} /> : null}
      {error && !open ? <Banner tone="error" title={error} /> : null}
      {pending ? (
        <div className="w-full rounded-lg border border-border bg-card p-4">
          <h2 className="text-title-md">Extension request</h2>
          <p className="text-body-md">Return on {formatDateSpan(pending.newEndDate, pending.newEndDate)}.</p>
          <p className="text-body-md text-muted-foreground"><LocalTime iso={pending.expiresAt} prefix="Respond by " /></p>
          {role === "owner" && pending.approvalRequired && !pending.approved ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="accent" onClick={() => setDecision("approve")}>Approve extension</Button>
              <Button variant="secondary" onClick={() => setDecision("decline")}>Decline extension</Button>
            </div>
          ) : role === "renter" && pending.chargeClass === "charge" ? (
            <div className="mt-2 flex flex-col items-start gap-2">
              <p className="text-body-md">
                <LocalTime iso={pending.expiresAt} prefix={pending.approved ? "Pay by " : "Request expires "} />
              </p>
              {pending.approved ? (
                <Button variant="accent" onClick={() => void payExtension(pending.id)} loading={busy}
                  disabled={busy} className="min-w-[11rem]">
                  {busy ? "Opening payment…" : `Pay ${formatCents(pending.totalCents)}`}
                </Button>
              ) : <p className="text-body-md">Waiting for the owner to respond.</p>}
            </div>
          ) : role === "renter" ? (
            <p className="text-body-md">Waiting for the owner to respond.</p>
          ) : pending.approvalRequired && pending.approved ? (
            <p className="text-body-md">The renter is completing payment.</p>
          ) : null}
        </div>
      ) : role === "renter" && !loadingPending ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <Button variant="secondary" onClick={() => { setError(null); setOpen(true); }}>Extend rental</Button>
          <DialogContent
            title="Extend your rental"
            description="Choose a new return date and window."
            footer={
              <>
                <DialogClose asChild><Button variant="ghost">Keep current dates</Button></DialogClose>
                <Button variant="accent" onClick={() => void submit()} loading={busy}
                  disabled={!quote || quote.newEndDate !== endDate || !windowStart || loadingQuote}
                  className="min-w-[11rem]">
                  {busy && quote?.chargeClass === "charge" && !quote.approvalRequired
                    ? "Opening payment…"
                    : quote?.approvalRequired
                      ? "Request extension"
                      : quote?.chargeClass === "charge"
                        ? `Pay ${formatCents(quote.chargeCents)}`
                        : "Confirm extension"}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4">
              <FormField label="New return date" required>
                {(control) => <Input {...control} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />}
              </FormField>
              {loadingQuote ? <p role="status" className="text-body-md">Checking availability and price...</p> : null}
              {error ? <Banner tone="error" title={error} /> : null}
              {quote ? (
                <>
                  <div>
                    <p id="extension-window-label" className="text-label-md">Return window</p>
                    {quote.windows.length ? (
                      <RadioCardGroup aria-labelledby="extension-window-label" value={windowStart}
                        onValueChange={setWindowStart} className="mt-2 grid-cols-2">
                        {quote.windows.map((window) => (
                          <RadioCard key={window.start} value={window.start} disabled={window.full}
                            title={formatSlotRange(window.start, window.end, quote.timezone, viewerTz)}
                            unavailableLabel="Full" className="p-3" />
                        ))}
                      </RadioCardGroup>
                    ) : <p className="text-body-md">No return windows are available. Choose another date.</p>}
                  </div>
                  <dl className="space-y-1 text-body-md motion-safe:animate-enter">
                    <div className="flex justify-between gap-3"><dt>Extra days</dt><dd>{quote.extraDays}</dd></div>
                    <div className="flex justify-between gap-3"><dt>Rental after discount re-pricing</dt><dd>{formatCents(quote.rentalCents)}</dd></div>
                    <div className="flex justify-between gap-3"><dt>Service fee</dt><dd>{formatCents(quote.serviceFeeCents)}</dd></div>
                    <div className="flex justify-between gap-3 border-t border-border pt-2 text-label-lg"><dt>Due now</dt><dd>{formatCents(quote.chargeCents)}</dd></div>
                  </dl>
                  {quote.chargeClass === "waived" ? <p className="text-body-md">The {formatCents(quote.waivedCents)} total is waived.</p> : null}
                  {!windowStart && quote.windows.some((window) => !window.full) ? (
                    <p className="text-body-md">Choose a return window to continue.</p>
                  ) : null}
                  <div>
                    <h3 className="text-title-md">What happens</h3>
                    <ul className="list-disc pl-5 text-body-md">
                      <li>{quote.approvalRequired ? "The owner can approve or decline your request." : "Your return date changes when you confirm."}</li>
                      <li>{quote.approvalRequired ? "Your current return window stays in place until the owner approves." : "Your new return window replaces the current window."}</li>
                      <li>{quote.chargeClass === "waived" ? "You won't be charged; YBuy covers this extension." : "The amount due is shown above."}</li>
                    </ul>
                  </div>
                </>
              ) : null}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      <Dialog open={decision !== null} onOpenChange={(value) => { if (!value) setDecision(null); }}>
        <DialogContent title={decision === "approve" ? "Approve this extension?" : "Decline this extension?"}
          description="Review what happens before you decide."
          footer={<>
            <DialogClose asChild><Button variant="ghost">Go back</Button></DialogClose>
            <Button variant={decision === "approve" ? "accent" : "destructive"}
              onClick={() => void respond(decision === "approve")} loading={busy}>
              {decision === "approve" ? "Approve extension" : "Decline extension"}
            </Button>
          </>}>
          <h3 className="text-title-md">What happens</h3>
          <ul className="list-disc pl-5 text-body-md">
            <li>{decision === "approve" ? "The new return date and window replace the current ones." : "The current return date and window stay the same."}</li>
            <li>The renter is notified.</li>
          </ul>
          {error ? <Banner tone="error" title={error} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
