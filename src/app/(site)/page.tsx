import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeView } from "@/components/home/home-view";

export const metadata: Metadata = {
  title: "YBuy: rent almost anything from your neighbours",
  description: "Find tools, gear and party supplies near you, for a day or a week.",
};

// Static shell; every section loads from /api/search in the browser. Suspense is needed because
// the wishlist hook reads the current URL for the sign-in return path.
export default function HomePage() {
  return (
    <Suspense fallback={null}>
      <HomeView />
    </Suspense>
  );
}
