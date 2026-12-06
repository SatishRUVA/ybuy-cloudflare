"use client";

import { useState } from "react";
import { PickupWindowPicker } from "@/components/booking/pickup-window-picker";
import { formatWindow } from "@/components/booking/format";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDeliverySlots } from "@/lib/queries/use-booking";
import { usePickupSlots } from "@/lib/queries/use-handoff";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";
import { errorMessage } from "./report-form";

export type WindowChoice = { slotStart: string } | { deliverySlotId: string };

/** Today in the browser as YYYY-MM-DD; the server rejects past or closed windows regardless. */
const today = () => new Date().toISOString().slice(0, 10);

function Body({
  listingId,
  mode,
  initialDate,
  submitLabel,
  pending,
  error,
  onSubmit,
}: {
  listingId: string;
  mode: "self" | "delivery";
  initialDate: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (choice: WindowChoice) => void;
}) {
  const [date, setDate] = useState(initialDate < today() ? today() : initialDate);
  const [self, setSelf] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<string | null>(null);
  const viewerTz = useViewerTimeZone();
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const selfQ = usePickupSlots(listingId, date, mode === "self" && validDate);
  const deliveryQ = useDeliverySlots(listingId, date, date, mode === "delivery" && validDate);
  const ready = mode === "self" ? self !== null : delivery !== null;
  const shown = errorMessage(error);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === "self" && self) onSubmit({ slotStart: self });
        if (mode === "delivery" && delivery) onSubmit({ deliverySlotId: delivery });
      }}
    >
      <FormField label="Day">
        {(c) => (
          <Input
            {...c}
            type="date"
            min={today()}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setSelf(null);
              setDelivery(null);
            }}
          />
        )}
      </FormField>
      {mode === "self" ? (
        <PickupWindowPicker label="Window" query={selfQ} value={self} onChange={setSelf} />
      ) : deliveryQ.isPending ? (
        <Skeleton className="h-20 w-full" />
      ) : (deliveryQ.data ?? []).length === 0 ? (
        <p className="text-body-md text-muted-foreground">No delivery windows are open that day.</p>
      ) : (
        <RadioCardGroup aria-label="Window" value={delivery ?? ""} onValueChange={setDelivery} className="grid-cols-2">
          {(deliveryQ.data ?? []).map((s) => (
            <RadioCard
              key={s.id}
              value={s.id}
              title={formatWindow(s.windowStart, s.windowEnd, { tz: s.timezone, viewerTz, date: s.date })}
              disabled={s.full}
              unavailableLabel="Full"
              className="p-3"
            />
          ))}
        </RadioCardGroup>
      )}
      {shown ? <Banner tone="error" title={shown} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={pending} disabled={!ready}>
          {submitLabel}
        </Button>
        <DialogClose asChild>
          <Button variant="secondary" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
      </div>
    </form>
  );
}

/** Pick one open window on a day: used for reschedules, early returns and a new return window. */
export function WindowDialog({
  open,
  onOpenChange,
  title,
  description,
  ...body
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  listingId: string;
  mode: "self" | "delivery";
  initialDate: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (choice: WindowChoice) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !body.pending && onOpenChange(o)}>
      <DialogContent title={title} description={description}>
        {open ? <Body {...body} /> : null}
      </DialogContent>
    </Dialog>
  );
}
