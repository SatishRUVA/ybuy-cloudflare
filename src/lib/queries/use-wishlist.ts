"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { getSavedListingIds, saveListing, unsaveListing } from "@/lib/api/saved-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { queryKeys } from "./keys";
import { useViewer } from "./use-viewer";

/**
 * Wishlist state for heart buttons. Saved ids are only fetched for signed-in users; a signed-out
 * tap goes to sign-in and returns to this exact page (path + query).
 */
export function useWishlist() {
  const viewer = useViewer();
  const userId = viewer.data?.status === "signed-in" ? viewer.data.user.id : null;
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();

  const saved = useQuery({
    queryKey: queryKeys.savedListings,
    queryFn: getSavedListingIds,
    enabled: userId !== null,
    staleTime: 60_000,
  });

  const toggle = useMutation({
    mutationFn: async ({ listingId, save }: { listingId: string; save: boolean }) => {
      if (!userId) throw new Error("not signed in");
      await (save ? saveListing(userId, listingId) : unsaveListing(userId, listingId));
    },
    onMutate: async ({ listingId, save }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.savedListings });
      const previous = queryClient.getQueryData<string[]>(queryKeys.savedListings) ?? [];
      queryClient.setQueryData<string[]>(
        queryKeys.savedListings,
        save ? [...new Set([...previous, listingId])] : previous.filter((id) => id !== listingId),
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      queryClient.setQueryData(queryKeys.savedListings, context?.previous ?? []);
      toast.error("Couldn't update your saved items. Try again.");
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.savedListings }),
  });

  const savedIds = new Set(saved.data ?? []);

  function toggleSaved(listingId: string) {
    if (viewer.isPending) return;
    if (!userId) {
      router.push(signInUrl(search ? `${pathname}?${search}` : pathname));
      return;
    }
    toggle.mutate({ listingId, save: !savedIds.has(listingId) });
  }

  return { isSaved: (id: string) => savedIds.has(id), savedCount: savedIds.size, toggleSaved };
}
