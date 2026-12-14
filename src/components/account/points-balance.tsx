"use client";

import { Coins } from "lucide-react";
import { useSignupRewardStatus } from "@/lib/queries/use-rewards";
import { useAnimatedNumber } from "@/lib/ui/use-animated-number";

export function PointsBalance({ userId, compact = false }: { userId: string; compact?: boolean }) {
  const { data, isError } = useSignupRewardStatus(userId);
  const counter = useAnimatedNumber(data?.balancePoints);
  if (isError) return <span className="text-body-sm text-destructive-foreground">Points unavailable</span>;
  if (!data) return <span aria-busy="true" className="text-body-sm text-muted-foreground">Points...</span>;
  return (
    <span className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-label-md text-primary ${counter.animating ? "points-balance-highlight" : ""}`}>
      <Coins aria-hidden="true" className="size-4 shrink-0" />
      <span aria-hidden="true" className="tabular-nums">{counter.value}<span className={compact ? "hidden sm:inline" : ""}> points</span></span>
      <span className="sr-only">{data.balancePoints} reward points</span>
    </span>
  );
}
