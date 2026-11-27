"use client";

import { ImageOff } from "lucide-react";
import Image, { type ImageProps } from "next/image";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils/cn";

type ImageWithFallbackProps = Omit<ImageProps, "src" | "alt"> & {
  /** Storage key, static path or absolute URL. Null/empty renders the fallback. */
  src: string | null | undefined;
  /** Required: describe the photo, or "" if purely decorative. */
  alt: string;
  fallbackClassName?: string;
};

/**
 * next/image with a graceful placeholder for missing or broken photos. Uses the custom loader in
 * next.config.ts (pre-sized variants; no runtime optimizer on Workers).
 */
export function ImageWithFallback({
  src,
  alt,
  className,
  fallbackClassName,
  fill,
  ...props
}: ImageWithFallbackProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const broken = !src || failedSrc === src;

  // A static page's <img> can fail before React hydrates, so onError never fires.
  // Re-check once mounted: a completed image with no pixels is broken.
  useEffect(() => {
    const img = imgRef.current;
    if (src && img?.complete && img.naturalWidth === 0) setFailedSrc(src);
  }, [src]);

  if (broken) {
    return (
      <div
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        className={cn(
          "flex items-center justify-center bg-surface-high text-muted-foreground",
          fill && "absolute inset-0",
          className,
          fallbackClassName,
        )}
      >
        <ImageOff aria-hidden="true" className="size-8" />
      </div>
    );
  }

  return (
    <Image
      ref={imgRef}
      src={src}
      alt={alt}
      fill={fill}
      className={className}
      onError={() => setFailedSrc(src)}
      {...props}
    />
  );
}
