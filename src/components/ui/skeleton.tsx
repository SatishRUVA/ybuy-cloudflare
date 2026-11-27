import { cn } from "@/lib/utils/cn";

/** Loading placeholder. Decorative: pair with an aria-busy region or a Spinner label. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("animate-pulse rounded-md bg-surface-high", className)} />
  );
}
