"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Countdown } from "@/components/auction/countdown";
import { formatDateSpan } from "@/components/booking/format";
import { LocalTime } from "@/components/ui/local-time";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { OwnerBookingRequests } from "@/lib/dashboard/schema";
import { apiCall, errorText } from "@/lib/api/call";
import { formatCents } from "@/lib/search/format";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";

export function BookingRequests({ data }: { data: OwnerBookingRequests }) {
  const router = useRouter();
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offsetMs = Date.parse(data.serverNow) - Date.now();

  async function act(bookingId: string, action: "accept" | "decline", declineReason?: string) {
    setBusy(bookingId);
    setError(null);
    try {
      await apiCall(`/api/owner/booking-requests/${bookingId}/${action}`, {
        method: "POST",
        body: action === "decline" ? { reason: declineReason || undefined } : {},
      });
      setDeclining(null);
      setReason("");
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="booking-requests-title" className="flex flex-col gap-3">
      <div>
        <h2 id="booking-requests-title" className="text-title-lg text-foreground">Booking requests</h2>
        <p className="text-body-md text-muted-foreground">Accept or decline before the reply deadline.</p>
      </div>
      {error ? <Banner tone="error" title={error} /> : null}
      {data.items.length === 0 ? (
        <p className="rounded-lg border border-border bg-card p-4 text-body-md text-muted-foreground">
          No booking requests waiting for a reply.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((r) => (
            <li key={r.bookingId} className={card}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-title-md text-foreground">{r.renterFirstName}</h3>
                <p className="text-label-md text-muted-foreground">
                  {r.renterRatingAverage === null
                    ? "New renter"
                    : `★ ${r.renterRatingAverage.toFixed(1)} · ${r.renterRatingCount} rating${r.renterRatingCount === 1 ? "" : "s"}`}
                </p>
              </div>
              <p className="text-body-md text-foreground">
                {r.listingTitle} · {formatDateSpan(r.startDate, r.endDate)} · {r.quantity}{" "}
                {r.quantity === 1 ? "unit" : "units"} · {formatCents(r.totalCents)}
              </p>
              <p className="text-label-md text-muted-foreground">
                Reply by <LocalTime iso={r.replyBy} /> ·{" "}
                <Countdown
                  targetIso={r.replyBy}
                  offsetMs={offsetMs}
                  onElapsed={() => router.refresh()}
                />
              </p>
              {declining === r.bookingId ? (
                <div className="flex flex-col gap-2 border-t border-border pt-3">
                  <label htmlFor={`decline-reason-${r.bookingId}`} className="text-label-md text-foreground">
                    Reason (optional)
                  </label>
                  <Textarea
                    id={`decline-reason-${r.bookingId}`}
                    value={reason}
                    maxLength={500}
                    rows={2}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      disabled={busy === r.bookingId}
                      onClick={() => void act(r.bookingId, "decline", reason.trim())}
                    >
                      {busy === r.bookingId ? "Declining…" : "Confirm decline"}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy === r.bookingId}
                      onClick={() => {
                        setDeclining(null);
                        setReason("");
                      }}
                    >
                      Keep request
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy === r.bookingId} onClick={() => void act(r.bookingId, "accept")}>
                    {busy === r.bookingId ? "Accepting…" : "Accept"}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy === r.bookingId}
                    onClick={() => setDeclining(r.bookingId)}
                  >
                    Decline
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
