"use client";

import { Tabs as TabsPrimitive } from "radix-ui";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { cn } from "@/lib/utils/cn";

export const Tabs = TabsPrimitive.Root;

export function TabsList({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn("no-scrollbar flex gap-1 overflow-x-auto border-b border-border", className)}
      {...props}
    />
  );
}

/** Selected tab: primary text + 2px underline (not colour alone). */
export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof TabsPrimitive.Trigger>) {
  const ready = useHydrated();
  return (
    <TabsPrimitive.Trigger
      data-ready={ready ? "true" : undefined}
      className={cn(
        "relative inline-flex min-h-11 shrink-0 items-center gap-1.5 px-3 text-label-lg whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
        "after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors after:duration-200",
        "data-[state=active]:text-primary data-[state=active]:after:bg-primary",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn("pt-4", className)} {...props} />;
}
