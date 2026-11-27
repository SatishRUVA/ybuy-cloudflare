"use client";

import { Avatar as AvatarPrimitive } from "radix-ui";
import { cn } from "@/lib/utils/cn";

type AvatarProps = {
  name: string;
  src: string | null;
  size?: "sm" | "md" | "lg";
  /** Hide from assistive tech when the surrounding control already names the person. */
  decorative?: boolean;
  className?: string;
};

const sizes = {
  sm: "size-8 text-label-sm",
  md: "size-10 text-label-md",
  lg: "size-16 text-title-lg",
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (
    (parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")
  ).toUpperCase();
}

/** User photo with an initials fallback for missing or broken images. */
export function Avatar({ name, src, size = "sm", decorative = false, className }: AvatarProps) {
  return (
    <AvatarPrimitive.Root
      aria-hidden={decorative || undefined}
      className={cn(
        "inline-flex shrink-0 overflow-hidden rounded-full bg-selected",
        sizes[size],
        className,
      )}
    >
      {src ? (
        <AvatarPrimitive.Image
          src={src}
          alt={decorative ? "" : name}
          className="size-full object-cover"
        />
      ) : null}
      <AvatarPrimitive.Fallback
        delayMs={src ? 400 : 0}
        className="flex size-full items-center justify-center text-selected-foreground"
      >
        <span aria-hidden="true">{initials(name)}</span>
        {decorative ? null : <span className="sr-only">{name}</span>}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}
