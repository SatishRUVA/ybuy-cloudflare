"use client";

import { Heart } from "lucide-react";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { cn } from "@/lib/utils/cn";

/** Wishlist heart. State is shown by fill AND aria-pressed, not by colour alone. */
export function HeartButton({
  title,
  saved,
  onToggle,
  className,
}: {
  title: string;
  saved: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const ready = useHydrated();
  return (
    <button
      type="button"
      data-ready={ready ? "true" : undefined}
      aria-pressed={saved}
      aria-label={`Save ${title}`}
      onClick={onToggle}
      className={cn(
        "inline-flex size-11 items-center justify-center rounded-full bg-card/95 text-foreground shadow-card transition-colors hover:text-primary",
        className,
      )}
    >
      <Heart aria-hidden="true" className={cn("size-5", saved && "fill-primary text-primary")} />
    </button>
  );
}
