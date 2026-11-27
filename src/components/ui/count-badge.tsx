import { cn } from "@/lib/utils/cn";

type CountBadgeProps = { count: number; max?: number; className?: string };

/**
 * Numeric badge (unread counts). Decorative: the owning control must carry the count in its
 * accessible name, e.g. aria-label="Messages, 2 unread".
 */
export function CountBadge({ count, max = 99, className }: CountBadgeProps) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-label-sm text-primary-foreground tabular-nums",
        className,
      )}
    >
      {count > max ? `${max}+` : count}
    </span>
  );
}
