import Link from "next/link";
import { cn } from "@/lib/utils/cn";

/** YBuy mark + wordmark (from the Stitch header SVG). */
export function Logo({ className }: { className?: string }) {
  return (
    <Link
      href="/"
      aria-label="YBuy home"
      className={cn("group inline-flex min-h-11 shrink-0 items-center gap-2 pr-1", className)}
    >
      <svg
        viewBox="0 0 32 32"
        aria-hidden="true"
        className="size-8 shrink-0 text-primary transition-transform group-hover:scale-105"
      >
        <rect width="32" height="32" rx="10" fill="currentColor" />
        <path
          d="M9.5 10L16 17.5L22.5 10M16 17.5V23"
          className="stroke-background"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </svg>
      <span className="text-title-lg tracking-tight text-foreground">YBuy</span>
    </Link>
  );
}
