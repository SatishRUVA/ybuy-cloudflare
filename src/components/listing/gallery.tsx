"use client";

import { useState } from "react";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { cn } from "@/lib/utils/cn";

type Photo = { path: string; alt: string | null };

/**
 * Listing gallery (up to 4 photos; the server caps it at platform_config.max_listing_photos):
 * main photo plus thumbnail buttons. No photos → placeholder.
 */
export function ListingGallery({ title, photos }: { title: string; photos: Photo[] }) {
  const [index, setIndex] = useState(0);
  const total = photos.length;
  const altFor = (p: Photo, i: number) => p.alt ?? `${title}, photo ${i + 1} of ${total}`;
  const current = photos[index];

  return (
    <section aria-label="Photos" className="flex flex-col gap-3">
      <div className="relative aspect-4/3 w-full overflow-hidden rounded-lg bg-surface-high lg:aspect-16/10">
        <ImageWithFallback
          src={current?.path}
          alt={current ? altFor(current, index) : `${title}, no photos yet`}
          fill
          priority
          sizes="(min-width: 64rem) 760px, 100vw"
          className="object-cover"
        />
        {total > 1 ? (
          <p className="absolute right-3 bottom-3 rounded-full bg-foreground/75 px-2.5 py-1 text-label-sm text-background">
            {index + 1} / {total}
          </p>
        ) : null}
      </div>
      {total > 1 ? (
        <ul className="grid grid-cols-4 gap-2">
          {photos.map((p, i) => (
            <li key={p.path}>
              <button
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Show photo ${i + 1} of ${total}`}
                aria-pressed={i === index}
                className={cn(
                  "relative block aspect-square w-full overflow-hidden rounded-md bg-surface-high ring-inset",
                  i === index ? "ring-2 ring-primary" : "ring-1 ring-border hover:ring-primary",
                )}
              >
                <ImageWithFallback src={p.path} alt="" fill sizes="96px" className="object-cover" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
