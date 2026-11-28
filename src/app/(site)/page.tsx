import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeView } from "@/components/home/home-view";
import { HOME_SECTION_SIZE, sectionFilters, type HomeSectionId } from "@/lib/home/sections";
import { searchListings, type SearchResponse } from "@/lib/search/service";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

export const metadata: Metadata = {
  title: "YBuy: rent almost anything from your neighbours",
  description: "Find tools, gear and party supplies near you, for a day or a week.",
};

// ISR: the first screen (the sections for the default city) is rendered on the server and cached
// for five minutes, so LCP no longer waits for hydration plus an API call. A visitor with a profile
// ZIP or a shared location still loads their own sections in the browser.
export const revalidate = 300;

const SECTIONS: HomeSectionId[] = ["near", "popular", "bidding"];

async function prefetch(): Promise<Partial<Record<HomeSectionId, SearchResponse>>> {
  // The e2e build turns this off so its tests can drive the browser-side loading and error states.
  if (process.env.NEXT_PUBLIC_DISABLE_HOME_PREFETCH === "1") return {};
  const db = getSupabaseAnonClient();
  if (!db) return {};
  const entries = await Promise.all(
    SECTIONS.map(async (id) => {
      try {
        const page = await searchListings(db, { ...sectionFilters(id, { source: "default" }) });
        return [id, { ...page, results: page.results.slice(0, HOME_SECTION_SIZE) }] as const;
      } catch (err) {
        // A failed section stays empty here and loads (or shows its error state) in the browser.
        console.error("[home] prefetch failed", { id, err });
        return null;
      }
    }),
  );
  return Object.fromEntries(entries.filter((e) => e !== null));
}

export default async function HomePage() {
  const initial = await prefetch();
  // Suspense is needed because the wishlist hook reads the current URL for the sign-in return path.
  return (
    <Suspense fallback={null}>
      <HomeView initial={initial} />
    </Suspense>
  );
}
