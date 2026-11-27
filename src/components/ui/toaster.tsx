"use client";

import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Toaster as Sonner } from "sonner";

/** App-wide toast host (screen 14 §3). Trigger with `toast.success(…)` from "sonner". */
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      offset={{ bottom: 88, right: 16 }}
      mobileOffset={{ bottom: 88 }}
      icons={{
        success: <CircleCheck aria-hidden="true" className="size-5" />,
        warning: <TriangleAlert aria-hidden="true" className="size-5" />,
        error: <CircleAlert aria-hidden="true" className="size-5" />,
        info: <Info aria-hidden="true" className="size-5" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-full items-center gap-3 rounded-lg bg-foreground px-4 py-3 text-white shadow-raised md:w-96",
          title: "text-title-md",
          description: "text-body-md text-surface-highest",
          actionButton:
            "ml-auto inline-flex min-h-11 items-center rounded-md px-3 text-label-md text-white underline-offset-4 hover:underline",
          closeButton: "text-white",
        },
      }}
    />
  );
}
