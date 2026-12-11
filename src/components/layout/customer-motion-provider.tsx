"use client";

import type { ReactNode } from "react";
import { CustomerMotionContext } from "@/lib/ui/motion";

export function CustomerMotionProvider({ children }: { children: ReactNode }) {
  return (
    <CustomerMotionContext.Provider value>
      <div data-customer-site className="flex min-h-dvh flex-1 flex-col">
        {children}
      </div>
    </CustomerMotionContext.Provider>
  );
}
