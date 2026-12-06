"use client";

import {
  Camera,
  CookingPot,
  Dumbbell,
  Music,
  PartyPopper,
  Sprout,
  Tag,
  Tent,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { Skeleton } from "@/components/ui/skeleton";
import { useSearchOptions } from "@/lib/queries/use-search";

/**
 * One tile per real category (never a fixed list): category photos and fallback icons are
 * presentation only; the name and slug come from the search options the server decides.
 */
const ICONS: Record<string, LucideIcon> = {
  tools: Wrench,
  outdoors: Tent,
  party: PartyPopper,
  "photo-video": Camera,
  kitchen: CookingPot,
  sports: Dumbbell,
  garden: Sprout,
  music: Music,
};

/**
 * Self-hosted Unsplash photos (https://unsplash.com/license), sized at 600x360 WebP.
 * The comment above each entry links to the photo's page and photographer.
 */
const IMAGES: Record<string, string> = {
  // https://unsplash.com/photos/a-couple-of-tools-that-are-sitting-on-a-table-EJU7A__krX0
  tools: "/home/categories/tools.webp",
  // https://unsplash.com/photos/a-tent-set-up-in-a-mountain-landscape-at-sunset-EO7PMXqJJs0
  outdoors: "/home/categories/outdoors.webp",
  // https://unsplash.com/photos/string-lights-and-bunting-flags-decorate-an-outdoor-party-setting-N6b_6A0azv8
  party: "/home/categories/party.webp",
  // https://unsplash.com/photos/a-camera-on-a-tripod-with-a-blurred-background-qnysj9sfelE
  "photo-video": "/home/categories/photo-video.webp",
  // https://unsplash.com/photos/green-stand-mixer-TpDFsRWfNsw
  kitchen: "/home/categories/kitchen.webp",
  // https://unsplash.com/photos/woman-on-kayak-in-the-middle-of-body-of-water-w58KovW_d0A
  sports: "/home/categories/fitness.webp",
  // https://unsplash.com/photos/black-and-yellow-push-lawn-mower-on-green-grass-during-daytime-zfwyrIA6bFw
  garden: "/home/categories/garden.webp",
  // https://unsplash.com/photos/a-microphone-on-a-stand-against-a-yellow-background-DjGSoA8ubzo
  music: "/home/categories/music.webp",
};

export function CategoryTiles() {
  const options = useSearchOptions();
  if (options.isError) return null;
  return (
    <section aria-labelledby="home-categories-heading" className="flex flex-col gap-4">
      <h2 id="home-categories-heading" className="text-headline-md text-foreground">
        Browse by what you&apos;re doing
      </h2>
      <nav aria-label="Browse by category">
        <ul
          data-testid="category-chips"
          className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8"
        >
          {options.data
            ? options.data.categories.map((c) => {
                const Icon = ICONS[c.slug] ?? Tag;
                const image = IMAGES[c.slug];
                return (
                  <li key={c.slug}>
                    <Link
                      href={`/search?cat=${encodeURIComponent(c.slug)}`}
                      className="group relative isolate flex min-h-24 flex-col justify-end gap-2 overflow-hidden rounded-lg border border-border bg-primary-strong p-3 text-left text-white transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {image ? (
                        <ImageWithFallback
                          src={image}
                          alt=""
                          fill
                          sizes="(min-width: 80rem) 12.5vw, (min-width: 64rem) 16.7vw, (min-width: 48rem) 25vw, (min-width: 40rem) 33.3vw, 50vw"
                          className="object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none"
                        />
                      ) : (
                        <Icon aria-hidden="true" className="relative z-10 size-7 text-white" />
                      )}
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 bg-linear-to-t from-black/80 via-black/10 to-transparent"
                      />
                      <span className="relative z-10 text-label-lg font-semibold">{c.name}</span>
                    </Link>
                  </li>
                );
              })
            : Array.from({ length: 8 }, (_, i) => (
                <li key={i}>
                  <Skeleton className="h-24 w-full rounded-lg" />
                </li>
              ))}
        </ul>
      </nav>
    </section>
  );
}
