import Link from "next/link";
import { Check } from "lucide-react";
import { PageContainer } from "@/components/layout/page-container";
import type { HomeLocation } from "@/lib/home/sections";
import { HeroSearch } from "./hero-search";
import { HeroStories } from "./hero-stories";

/** Example searches offered under the hero form (copy, not inventory). */
const QUICK_SEARCHES = ["Pressure washer", "Folding tables", "Carpet cleaner"];

/**
 * Homepage hero (YBuy homepage redesign): deep green field, location badge, the search panel and
 * a reel of past rentals on the right.
 */
export function HomeHero({
  badge,
  location,
  radiusMiles,
  onRadiusChange,
  signedOut = false,
}: {
  badge: string;
  location: HomeLocation;
  radiusMiles: number;
  onRadiusChange: (miles: number) => void;
  signedOut?: boolean;
}) {
  return (
    <section aria-labelledby="home-hero-heading" className="pt-4">
      <PageContainer>
        <div className="relative grid items-center gap-6 overflow-hidden rounded-3xl bg-hero px-6 py-10 text-white lg:grid-cols-2 lg:gap-8 lg:px-14 lg:py-14">
          <svg
            aria-hidden="true"
            viewBox="0 0 1400 700"
            preserveAspectRatio="xMidYMid slice"
            className="pointer-events-none absolute inset-0 size-full"
          >
            <circle cx="1060" cy="350" r="330" className="fill-primary/60" />
            <circle
              cx="1060"
              cy="350"
              r="230"
              fill="none"
              strokeWidth="1"
              strokeDasharray="3 9"
              className="stroke-secondary/50"
            />
            <circle
              cx="1060"
              cy="350"
              r="130"
              fill="none"
              strokeWidth="1"
              strokeDasharray="3 9"
              className="stroke-secondary/50"
            />
          </svg>

          <div className="relative z-2 flex min-w-0 flex-col gap-5">
            <span className="inline-flex items-center gap-2 self-start rounded-full border border-white/15 bg-white/10 px-3.5 py-1.5 text-label-md font-semibold text-hero-muted">
              <span aria-hidden="true" className="size-2 rounded-full bg-hero-accent" />
              <span className="first-letter:uppercase">{badge}</span>
            </span>
            <h1
              id="home-hero-heading"
              className="max-w-[11ch] text-display-xl text-white max-split:text-display-lg"
            >
              Someone on your street already owns it.
            </h1>
            <p className="max-w-md text-body-lg text-hero-muted">
              Rent tools, camping gear and party supplies from neighbors. Book in a minute, pick it
              up this afternoon, hand it back when you&apos;re done.
            </p>
            <HeroSearch
              location={location}
              radiusMiles={radiusMiles}
              onRadiusChange={onRadiusChange}
            />
            {signedOut ? (
              <ul className="grid gap-2.5">
                {["Email verification", "Card payments at checkout", "Optional damage protection"].map((item) => (
                  <li key={item} className="flex items-center gap-2.5 text-label-lg text-hero-muted">
                    <Check aria-hidden="true" className="size-6 shrink-0 rounded-full bg-success-container p-1 text-success-foreground" />
                    {item}
                  </li>
                ))}
              </ul>
            ) : <ul className="flex flex-wrap gap-2">
              {QUICK_SEARCHES.map((term) => (
                <li key={term}>
                  <Link
                    href={`/search?q=${encodeURIComponent(term)}`}
                    className="inline-flex min-h-11 items-center rounded-full border border-white/20 bg-white/10 px-3.5 text-label-lg font-medium text-white transition-colors hover:border-white/40 hover:bg-white/15"
                  >
                    {term}
                  </Link>
                </li>
              ))}
            </ul>}
          </div>

          <div className="relative z-2 min-w-0">
            <HeroStories />
          </div>
        </div>
      </PageContainer>
    </section>
  );
}
