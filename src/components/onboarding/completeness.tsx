import { Circle, CircleCheck } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export type Check = { id: string; label: string; done: boolean; optional?: boolean };

/** Profile completeness checklist (screen 00b right rail). Done = icon + text, not colour alone. */
export function CompletenessList({ checks }: { checks: Check[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {checks.map((c) => (
        <li key={c.id} className="flex items-center gap-3">
          {c.done ? (
            <CircleCheck
              aria-hidden="true"
              className="size-6 shrink-0 fill-primary text-primary-foreground"
            />
          ) : (
            <Circle aria-hidden="true" className="size-6 shrink-0 text-warning" />
          )}
          <span className="flex-1 text-body-lg text-foreground">{c.label}</span>
          <span
            className={cn("text-label-md", c.done ? "text-success-foreground" : "text-warning-foreground")}
          >
            {c.done ? "Done" : c.optional ? "Optional" : "Pending"}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function percentDone(checks: Check[]): number {
  return Math.round((checks.filter((c) => c.done).length / Math.max(checks.length, 1)) * 100);
}
