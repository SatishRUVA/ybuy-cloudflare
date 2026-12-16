"use client";

import { ChevronDown, MapPin } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { LocationPicker } from "@/components/location/location-picker";
import { useLocation } from "@/lib/location/location-context";
import { placeName } from "@/lib/location/places";

/** Header location chip: shows the search area and opens a card to change it. */
export function LocationChip() {
  const { place, ready, chipRef } = useLocation();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const label = place ? placeName(place) : "Set location";

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          ref={chipRef}
          type="button"
          data-testid="location-chip"
          aria-label={`Location: ${label}. Change location`}
          title={label}
          className={`${pathname === "/search" ? "hidden sm:inline-flex" : "inline-flex"} min-h-11 min-w-0 max-w-36 items-center gap-1.5 rounded-full bg-surface-low px-3 text-label-lg text-foreground transition-colors hover:bg-surface-high data-[state=open]:bg-selected sm:max-w-44`}
        >
          <MapPin aria-hidden="true" className="size-4 shrink-0 text-primary" />
          <span className="truncate sm:hidden" aria-hidden="true">
            {ready ? place?.city ?? label : "…"}
          </span>
          <span className="hidden truncate sm:inline" aria-hidden="true">
            {ready ? label : "…"}
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={8}
          aria-label="Change location"
          onEscapeKeyDown={(e) => {
            // Esc first closes an open suggestion list.
            const active = document.activeElement;
            if (active instanceof HTMLElement && active.getAttribute("aria-expanded") === "true") e.preventDefault();
          }}
          className="z-50 w-[24rem] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-card p-4 shadow-raised data-[state=open]:motion-safe:animate-enter"
        >
          <p className="mb-3 text-body-md text-muted-foreground">
            Showing rentals near{" "}
            <strong className="font-semibold text-foreground">{place ? placeName(place) : "you"}</strong>
          </p>
          <LocationPicker onApplied={() => setOpen(false)} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
