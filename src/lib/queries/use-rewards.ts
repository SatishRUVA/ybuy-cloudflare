"use client";

import { useQuery } from "@tanstack/react-query";
import { getSignupRewardStatus } from "@/lib/api/rewards";
import { queryKeys } from "./keys";

export function useSignupRewardStatus(userId: string) {
  return useQuery({
    queryKey: queryKeys.signupReward(userId),
    queryFn: async () => {
      const receipt = await getSignupRewardStatus();
      if (receipt.userId !== userId) throw new Error("Your account changed. Refresh this page to view your points.");
      return receipt;
    },
    retry: 1,
  });
}
