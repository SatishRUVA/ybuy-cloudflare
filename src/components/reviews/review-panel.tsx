"use client";

import { Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { LocalTime } from "@/components/ui/local-time";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";
import type { BookingReview } from "@/lib/reviews/schema";

function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${value} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} aria-hidden="true" className={i < value ? "size-4 fill-primary text-primary" : "size-4 text-muted-foreground"} />
      ))}
    </span>
  );
}

function StarInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Rating" className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} star${n === 1 ? "" : "s"}`}
          onClick={() => onChange(n)}
          className="inline-flex size-11 items-center justify-center rounded-md hover:bg-surface-high"
        >
          <Star aria-hidden="true" className={n <= value ? "size-6 fill-primary text-primary" : "size-6 text-muted-foreground"} />
        </button>
      ))}
    </div>
  );
}

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";

/**
 * Review for a completed booking. Both reviews are revealed together (or when the window closes),
 * so the panel never shows the other side's review early; the database decides what is visible.
 */
export function ReviewPanel({ bookingId }: { bookingId: string }) {
  const [state, setState] = useState<BookingReview | null>(null);
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await apiCall<BookingReview>(`/api/bookings/${bookingId}/review`));
    } catch {
      setState(null);
    }
  }, [bookingId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!state) return null;
  const subject = state.subjectRole === "owner" ? "the owner" : "the renter";
  const ends = state.windowEndsAt ? <LocalTime iso={state.windowEndsAt} variant="date" year /> : null;

  async function submit() {
    setPending(true);
    setError(null);
    try {
      setState(await apiCall<BookingReview>(`/api/bookings/${bookingId}/review`, { body: { rating, body: body || undefined } }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="review-title" className={card} data-testid="review-panel">
      <h2 id="review-title" className="text-title-md text-foreground">
        Review {subject}
      </h2>
      {state.mine ? (
        <>
          <p className="flex items-center gap-2 text-body-md text-foreground">
            Your review: <Stars value={state.mine.rating} />
          </p>
          {state.mine.body ? <p className="text-body-md text-muted-foreground">{state.mine.body}</p> : null}
          {state.theirs ? (
            <div className="flex flex-col gap-1 border-t border-border pt-3">
              <p className="flex items-center gap-2 text-body-md text-foreground">
                Their review of you: <Stars value={state.theirs.rating} />
              </p>
              {state.theirs.body ? <p className="text-body-md text-muted-foreground">{state.theirs.body}</p> : null}
            </div>
          ) : (
            <p className="text-body-md text-muted-foreground">
              Reviews are shown together. Yours is published when {state.otherSubmitted ? "this page reloads" : "they write theirs"}
              {ends ? <> or on {ends}</> : null}.
            </p>
          )}
        </>
      ) : state.open ? (
        <>
          <p className="text-body-md text-muted-foreground">
            Reviews are shown together once you have both written one{ends ? <>, or on {ends}</> : null}.
          </p>
          {error ? <Banner tone="error" title={error} /> : null}
          <StarInput value={rating} onChange={setRating} />
          <FormField label="Comment" optional>
            {(c) => (
              <Textarea {...c} value={body} maxLength={state.maxChars} onChange={(e) => setBody(e.target.value)} />
            )}
          </FormField>
          <Button className="self-start" disabled={rating === 0 || pending} onClick={() => void submit()}>
            {pending ? "Sending…" : "Submit review"}
          </Button>
        </>
      ) : (
        <p className="text-body-md text-muted-foreground">The review window has closed.</p>
      )}
    </section>
  );
}
