import { Star } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import type { ReviewList } from "@/lib/reviews/schema";

export function RatingSummary({ average, count }: { average: number | null; count: number }) {
  if (average === null || count === 0) {
    return (
      <span className="inline-flex items-center gap-1">
        <Star aria-hidden="true" className="size-4" />
        No reviews yet
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Star aria-hidden="true" className="size-4 fill-primary text-primary" />
      {average.toFixed(1)} · {count} review{count === 1 ? "" : "s"}
    </span>
  );
}

/** Revealed reviews only (the database never returns hidden ones). */
export function ReviewItems({ reviews }: { reviews: ReviewList }) {
  if (reviews.items.length === 0) {
    return (
      <EmptyState icon={Star} title="No reviews yet" description="Reviews appear here after completed rentals." />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-title-md text-foreground">
        <RatingSummary average={reviews.average} count={reviews.count} />
      </p>
      <ul className="flex flex-col gap-3">
        {reviews.items.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4">
            <p className="flex flex-wrap items-center gap-x-2 text-label-lg text-foreground">
              <span role="img" aria-label={`${r.rating} out of 5 stars`} className="inline-flex">
                {Array.from({ length: 5 }, (_, i) => (
                  <Star
                    key={i}
                    aria-hidden="true"
                    className={i < r.rating ? "size-4 fill-primary text-primary" : "size-4 text-muted-foreground"}
                  />
                ))}
              </span>
              <span>{r.authorName}</span>
              <span className="text-muted-foreground">
                · {r.role === "renter" ? "Renter" : "Owner"} · <LocalTime iso={r.createdAt} variant="date" year />
              </span>
            </p>
            {r.listingTitle ? <p className="text-label-md text-muted-foreground">{r.listingTitle}</p> : null}
            {r.body ? <p className="text-body-md whitespace-pre-line text-foreground">{r.body}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
