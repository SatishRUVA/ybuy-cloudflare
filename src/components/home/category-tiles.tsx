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
import { Skeleton } from "@/components/ui/skeleton";
import { useSearchOptions } from "@/lib/queries/use-search";

/**
 * One tile per real category (never a fixed list): the icon is presentation only, the name and
 * slug come from the search options the server decides.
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
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-8"
        >
          {options.data
            ? options.data.categories.map((c) => {
                const Icon = ICONS[c.slug] ?? Tag;
                return (
                  <li key={c.slug}>
                    <Link
                      href={`/search?cat=${encodeURIComponent(c.slug)}`}
                      className="flex min-h-27 flex-col justify-between gap-3 rounded-lg border border-border bg-card p-4 text-foreground transition-colors hover:border-primary hover:bg-selected"
                    >
                      <Icon aria-hidden="true" className="size-7 text-primary" />
                      <span className="text-label-lg font-semibold">{c.name}</span>
                    </Link>
                  </li>
                );
              })
            : Array.from({ length: 8 }, (_, i) => (
                <li key={i}>
                  <Skeleton className="h-27 w-full rounded-lg" />
                </li>
              ))}
        </ul>
      </nav>
    </section>
  );
}
