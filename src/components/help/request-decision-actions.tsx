"use client";

import { Star } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

const ERROR_TEXT: Record<string, string> = {
  already_rated: "You've already rated this request.",
  appeal_unavailable: "This decision can no longer be appealed.",
  invalid_rating: "Choose a rating from 1 to 5 stars.",
  invalid_response: "We couldn't save that. Try again.",
  not_found: "This request isn't available.",
  not_resolved: "You can rate this request after it's resolved.",
  reason_required: "Tell us why you're appealing.",
  reviewer_unavailable: "An appeal reviewer isn't available right now. Try again later.",
};

function responseCode(data: unknown): string | null {
  if (!data || typeof data !== "object") return "invalid_response";
  const result = data as { ok?: unknown; code?: unknown };
  if (result.ok === true) return null;
  return result.ok === false && typeof result.code === "string" ? result.code : "invalid_response";
}

export function RequestDecisionActions({
  id,
  canAppeal,
  canRate,
  hasRated,
}: {
  id: string;
  canAppeal: boolean;
  canRate: boolean;
  hasRated: boolean;
}) {
  const router = useRouter();
  const [appealOpen, setAppealOpen] = useState(false);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(action: "appeal" | "rate") {
    const client = getSupabaseBrowserClient();
    if (!client) {
      setError("Support is unavailable. Try again.");
      toast.error("Support is unavailable. Try again.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { data, error: rpcError } = action === "appeal"
        ? await client.rpc("my_support_appeal", { p_ticket: id, p_reason: reason.trim() })
        : await client.rpc("my_support_rate", { p_ticket: id, p_score: score, p_comment: comment.trim() || null });
      if (rpcError) throw rpcError;
      const code = responseCode(data);
      if (code) throw new Error(code);
      if (action === "appeal") {
        setAppealOpen(false);
        setReason("");
        toast.success("Your appeal was sent for review.");
      } else {
        setRatingOpen(false);
        toast.success("Thanks for rating your support experience.");
      }
      router.refresh();
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      const message = ERROR_TEXT[code] ?? "We couldn't save that. Try again.";
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {canAppeal ? (
        <Dialog open={appealOpen} onOpenChange={(open) => { setAppealOpen(open); if (!open) setError(null); }}>
          <DialogTrigger asChild>
            <Button variant="secondary" className="self-start">Appeal this decision</Button>
          </DialogTrigger>
          <DialogContent
            title="Appeal this decision?"
            description="Tell us why you think this decision should be reviewed."
            footer={(
              <>
                <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
                <Button disabled={pending || !reason.trim()} loading={pending} onClick={() => void submit("appeal")}>
                  Send appeal
                </Button>
              </>
            )}
          >
            <div className="flex flex-col gap-3">
              <p className="text-label-lg text-foreground">What happens</p>
              <ul className="list-disc space-y-1 pl-5 text-body-md text-muted-foreground">
                <li>A support supervisor who didn’t make the original decision reviews it.</li>
                <li>Your case moves to appeal review.</li>
              </ul>
              {error ? <Banner tone="error" title={error} /> : null}
              <Textarea
                aria-label="Why are you appealing?"
                rows={4}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Explain what you think we should review"
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {canRate ? (
        <Dialog open={ratingOpen} onOpenChange={(open) => { setRatingOpen(open); if (!open) setError(null); }}>
          <DialogTrigger asChild>
            <Button variant="secondary" className="self-start">Rate your support experience</Button>
          </DialogTrigger>
          <DialogContent
            title="How was your support experience?"
            description="Your rating is optional and can be sent once."
            footer={(
              <>
                <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
                <Button disabled={pending || score < 1} loading={pending} onClick={() => void submit("rate")}>
                  Send rating
                </Button>
              </>
            )}
          >
            <div className="flex flex-col gap-3">
              <p className="text-label-lg text-foreground">What happens</p>
              <ul className="list-disc space-y-1 pl-5 text-body-md text-muted-foreground">
                <li>Your 1–5 star rating is saved with this request.</li>
                <li>Your comment is optional.</li>
              </ul>
              {error ? <Banner tone="error" title={error} /> : null}
              <fieldset>
                <legend className="mb-2 text-label-lg text-foreground">Rating</legend>
                <div className="flex gap-2" role="group" aria-label="Choose a rating from 1 to 5 stars">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={`${value} ${value === 1 ? "star" : "stars"}`}
                      aria-pressed={score === value}
                      className="inline-flex size-11 items-center justify-center rounded-md text-warning hover:bg-surface-low focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => setScore(value)}
                    >
                      <Star aria-hidden="true" className={`size-5 ${score >= value ? "fill-current" : ""}`} />
                    </button>
                  ))}
                </div>
              </fieldset>
              <Textarea
                aria-label="Comment (optional)"
                rows={3}
                maxLength={1000}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                placeholder="Add a comment (optional)"
              />
              {hasRated ? <p className="text-body-sm text-muted-foreground">You’ve already rated this request.</p> : null}
            </div>
          </DialogContent>
        </Dialog>
      ) : hasRated ? (
        <p role="status" className="text-body-sm text-muted-foreground">Thanks for rating your support experience.</p>
      ) : null}
    </div>
  );
}
