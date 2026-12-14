"use client";

import { CircleCheck } from "lucide-react";
import type { AccountMode } from "@/lib/api/schemas/profile";
import { CountBadge } from "@/components/ui/count-badge";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { useDashboardBadges } from "@/lib/queries/use-dashboard-badges";
import { MODE_HOME, useSwitchAccountMode } from "@/lib/queries/use-account-mode";
import { useViewer } from "@/lib/queries/use-viewer";
import { cn } from "@/lib/utils/cn";

const modes: { id: AccountMode; label: string }[] = [
  { id: "renting", label: "Renting" },
  { id: "owning", label: "Owning" },
];

/**
 * One account, two modes (screens 08/09), backed by profiles.active_mode. The current mode shows
 * sage tint + 2px border + check icon + aria-current. Links work without JS; with JS the mode is
 * saved before navigating.
 */
export function ModeSwitch({ className }: { className?: string }) {
  const { data: viewer } = useViewer();
  const hydrated = useHydrated();
  const switchMode = useSwitchAccountMode();
  const current = hydrated && viewer?.status === "signed-in" ? viewer.mode : null;
  const badges = useDashboardBadges(current !== null).data;

  return (
    <nav
      aria-label="Account mode"
      className={cn("inline-flex gap-1 rounded-full bg-surface-low p-1", className)}
    >
      {modes.map((m) => {
        const active = m.id === current;
        const count = hydrated && badges ? (m.id === "renting" ? badges.renting : badges.owning) : 0;
        const countLabel =
          count > 0 ? (m.id === "renting" ? `${count} upcoming` : `${count} in the next 7 days`) : null;
        return (
          <a
            key={m.id}
            href={MODE_HOME[m.id]}
            aria-current={active ? "page" : undefined}
            aria-label={countLabel ? `${m.label}, ${countLabel}` : undefined}
            aria-disabled={switchMode.isPending || undefined}
            onClick={(e) => {
              if (current === null) return; // signed-out: plain link (middleware sends to sign-in)
              e.preventDefault();
              if (!active) switchMode.mutate(m.id);
            }}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-label-lg transition-colors",
              active
                ? "border-2 border-primary bg-selected text-selected-foreground"
                : "border-2 border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? <CircleCheck aria-hidden="true" className="size-5" /> : null}
            {m.label}
            <CountBadge count={count} />
          </a>
        );
      })}
    </nav>
  );
}
