import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder grid shown while the first page loads. */
export function ResultsSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div
      data-testid="results-skeleton"
      aria-busy="true"
      aria-label="Loading results"
      role="status"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="overflow-hidden rounded-lg border border-border bg-card">
          <Skeleton className="aspect-4/3 w-full rounded-none" />
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="mt-3 h-5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
