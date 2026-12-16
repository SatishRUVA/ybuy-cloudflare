"use client";

import { Button } from "@/components/ui/button";
import { isSupportOpen } from "@/lib/help/support-hours";
import { useAppConfig } from "@/lib/queries/use-app-config";

export function HelpHeader() {
  const schedule = useAppConfig().data?.support.schedule;
  const days = [
    ["Mon", "monday"], ["Tue", "tuesday"], ["Wed", "wednesday"], ["Thu", "thursday"],
    ["Fri", "friday"], ["Sat", "saturday"], ["Sun", "sunday"],
  ] as const;
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-headline-lg text-foreground">Help and support</h1>
        {schedule ? (
          <p className="text-body-md text-muted-foreground">
            Support hours ({schedule.timezone}): {days.flatMap(([label, day]) => {
              const hours = schedule.hours[day];
              return hours ? [`${label} ${hours.open}–${hours.close}`] : [];
            }).join(", ")}. {isSupportOpen(new Date(), schedule) ? "Open now." : "Closed now."}
          </p>
        ) : null}
      </div>
      <Button type="button" onClick={() => window.dispatchEvent(new Event("ybuy:open-help"))}>Ask a question</Button>
    </header>
  );
}
