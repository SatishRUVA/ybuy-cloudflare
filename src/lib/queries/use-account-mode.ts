"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setActiveMode } from "@/lib/api/profile";
import type { AccountMode } from "@/lib/api/schemas/profile";
import type { Viewer } from "@/lib/api/schemas/viewer";
import { queryKeys } from "./keys";

export const MODE_HOME: Record<AccountMode, string> = { renting: "/activity", owning: "/owner" };

/**
 * Renting/Owning switch backed by profiles.active_mode. Updates the cached viewer optimistically,
 * persists, then navigates to that mode's dashboard. Reverts and explains on failure.
 */
export function useSwitchAccountMode() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (mode: AccountMode) => setActiveMode(mode),
    onMutate: async (mode) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.viewer });
      const previous = queryClient.getQueryData<Viewer>(queryKeys.viewer);
      if (previous?.status === "signed-in") {
        const optimistic: Viewer = { ...previous, mode };
        queryClient.setQueryData(queryKeys.viewer, optimistic);
      }
      return { previous };
    },
    onError: (_err, _mode, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(queryKeys.viewer, ctx.previous);
      toast.error("We couldn't switch modes. Please try again.");
    },
    onSuccess: (_profile, mode) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.myProfile });
      router.push(MODE_HOME[mode]);
    },
  });
}
