"use client";

import { ChevronDown, MapPin, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useId, useRef } from "react";
import { LocationPicker } from "@/components/location/location-picker";
import { Button } from "@/components/ui/button";
import { useLocation } from "@/lib/location/location-context";
import { placeName } from "@/lib/location/places";

/**
 * "Where should we look?" — shown once after the browser location request is denied. Results for
 * the fallback place are already loaded behind it. Desktop: centred card; under 600px: bottom sheet.
 * See public/ybuy-location-declined-prototype.html.
 */
export function LocationPrompt({ open, onClose }: { open: boolean; onClose: () => void }) {
  const uid = useId();
  const { place, apply, chipRef } = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = `${uid}-title`;
  const textId = `${uid}-text`;
  // Without a fallback place there is nothing to keep, so the popup stays until a place is chosen.
  const required = !place;

  async function confirm() {
    if (!place) return;
    const result = await apply(place, "confirm");
    if (result.ok) onClose();
  }

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !required) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=closed]:motion-safe:animate-exit data-[state=open]:motion-safe:animate-enter" />
        <DialogPrimitive.Content
          aria-labelledby={titleId}
          aria-describedby={textId}
          data-testid="location-popup"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (!chipRef.current) return;
            e.preventDefault();
            chipRef.current.focus();
          }}
          onEscapeKeyDown={(e) => {
            // Esc first closes an open suggestion list.
            const active = document.activeElement;
            if (
              required ||
              (active instanceof HTMLElement && active.getAttribute("aria-expanded") === "true")
            )
              e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (required) e.preventDefault();
          }}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[92vh] flex-col overflow-y-auto rounded-t-[22px] bg-card px-5 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-foreground shadow-sheet outline-none data-[state=closed]:motion-safe:animate-sheet-down data-[state=open]:motion-safe:animate-sheet-up min-[600px]:inset-auto min-[600px]:top-1/2 min-[600px]:left-1/2 min-[600px]:max-h-[min(720px,calc(100vh-48px))] min-[600px]:w-[calc(100%-2rem)] min-[600px]:max-w-[440px] min-[600px]:-translate-x-1/2 min-[600px]:-translate-y-1/2 min-[600px]:rounded-[22px] min-[600px]:px-6 min-[600px]:pt-6.5 min-[600px]:pb-6 min-[600px]:shadow-[0_24px_60px_-20px_rgb(20_32_27/0.35),0_2px_8px_rgb(20_32_27/0.08)] min-[600px]:data-[state=closed]:motion-safe:animate-exit min-[600px]:data-[state=open]:motion-safe:animate-enter"
        >
          <div
            aria-hidden="true"
            data-testid="location-popup-handle"
            className="mx-auto mt-0.5 mb-1.5 h-1 w-10 shrink-0 rounded-full bg-border min-[600px]:hidden"
          />
          {required ? null : (
            <DialogPrimitive.Close
              aria-label="Close"
              className="group absolute top-1.5 right-1.5 inline-flex size-11 items-center justify-center rounded-full focus-visible:outline-none min-[600px]:top-2.5 min-[600px]:right-2.5"
            >
              <span className="inline-flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors group-hover:bg-surface-low group-hover:text-foreground group-focus-visible:ring-2 group-focus-visible:ring-ring">
                <X aria-hidden="true" className="size-5" />
              </span>
            </DialogPrimitive.Close>
          )}

          <span className="mb-4 inline-flex size-12 shrink-0 items-center justify-center rounded-[14px] bg-selected text-selected-foreground">
            <MapPin aria-hidden="true" className="size-6" />
          </span>
          <DialogPrimitive.Title
            id={titleId}
            className="mb-2 pr-12 text-[1.25rem] leading-[1.2] font-[650] tracking-[-0.02em] text-foreground min-[600px]:text-[1.3125rem]"
          >
            Where should we look?
          </DialogPrimitive.Title>
          <DialogPrimitive.Description
            id={textId}
            className="mb-5 text-[0.9375rem] leading-[1.45] text-muted-foreground"
          >
            {place ? (
              <>
                Location is off, so we&apos;re showing rentals near{" "}
                <strong className="font-semibold text-foreground">{placeName(place)}</strong>. Is
                that right?
              </>
            ) : (
              "Type a city or ZIP to see rentals near you."
            )}
          </DialogPrimitive.Description>

          {place ? (
            <>
              <Button size="lg" className="w-full" onClick={() => void confirm()}>
                Yes, looks right
              </Button>
              <p className="mt-5 mb-4 flex items-center gap-3 text-label-md text-muted-foreground">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                or pick another place
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </p>
            </>
          ) : null}

          <LocationPicker inputRef={inputRef} onApplied={onClose} />

          <details className="group mt-5 border-t border-border pt-3.5">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-body-md font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
              How to turn location back on
              <ChevronDown
                aria-hidden="true"
                className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <div className="flex flex-col gap-2.5 pt-1 text-body-md text-muted-foreground">
              <p>
                <b className="font-semibold text-foreground">Chrome / Edge:</b> click the padlock by
                the address bar, set Location to Allow, then reload.
              </p>
              <p>
                <b className="font-semibold text-foreground">Safari (Mac):</b> Safari → Settings →
                Websites → Location, then allow this site.
              </p>
              <p>
                <b className="font-semibold text-foreground">iPhone:</b> Settings → Privacy &amp;
                Security → Location Services → Safari, then allow this site.
              </p>
            </div>
          </details>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
