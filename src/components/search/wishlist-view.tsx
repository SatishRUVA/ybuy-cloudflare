"use client";

import { Heart } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useWishlist } from "@/lib/queries/use-wishlist";
import type { SearchResult } from "@/lib/search/service";
import { ListingCard } from "./listing-card";

/** Saved listings. A removed heart stays on the page until reload so it can be undone. */
export function WishlistView({ cards }: { cards: SearchResult[] }) {
  const wishlist = useWishlist();
  if (cards.length === 0) {
    return (
      <EmptyState
        icon={Heart}
        title="Nothing saved yet"
        description="Tap the heart on a listing to keep it here."
        action={
          <Button asChild>
            <Link href="/search">Browse listings</Link>
          </Button>
        }
      />
    );
  }
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="wishlist">
      {cards.map((c) => (
        <li key={c.id}>
          <ListingCard listing={c} saved={wishlist.isSaved(c.id)} onToggleSaved={() => wishlist.toggleSaved(c.id)} />
        </li>
      ))}
    </ul>
  );
}
