"use client";

import { CalendarClock, CircleCheck, CircleX, Clock, MapPinCheck, Navigation } from "lucide-react";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { StatusPill } from "@/components/ui/status-pill";
import { formatSlotFull } from "@/lib/handoff/format";
import { formatTime } from "@/lib/time/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";
import type { HandoffLeg, HandoffState, LegAction } from "@/lib/handoff/types";
import { useHandoffAction } from "@/lib/queries/use-handoff";
import { EnterPin, ShowPin } from "./pin-panel";
import { PhotoField } from "./photo-field";
import { ReportForm, errorMessage } from "./report-form";
import { usePhotos } from "./use-photos";
import { WindowDialog } from "./window-dialog";

const has = (leg: HandoffLeg, a: LegAction) => leg.actions.includes(a);

function title(leg: HandoffLeg): string {
  if (leg.mode === "delivery") return leg.leg === "pickup" ? "Delivery to the renter" : "Return pickup by the owner";
  return leg.leg === "pickup" ? "Pickup" : "Return";
}

function pill(leg: HandoffLeg) {
  switch (leg.status) {
    case "completed":
      return { tone: "success", icon: CircleCheck, label: "Done" } as const;
    case "missed":
      return { tone: "error", icon: CircleX, label: "Missed" } as const;
    case "arrived":
      return { tone: "info", icon: MapPinCheck, label: "Arrived" } as const;
    case "en_route":
      return { tone: "info", icon: Navigation, label: "On the way" } as const;
    default:
      return { tone: "neutral", icon: Clock, label: "Scheduled" } as const;
  }
}

/** What reporting a no-show means for the person reporting (the database applies the money). */
function noShowCopy(state: HandoffState, leg: HandoffLeg) {
  if (state.role === "renter") {
    return leg.leg === "return"
      ? "The owner didn't come for the return. You keep the item and are never charged extra days. You'll choose a new return window, and any return delivery fee is refunded."
      : "The owner didn't show up. You get a full refund and your security hold is released.";
  }
  return "The renter didn't show up. You keep the rental and service fee (and any delivery you attempted). Protection, installation and the unused return leg are refunded to the renter, and the security hold is released.";
}

function PickupChecklist({
  bookingId,
  leg,
  photoMax,
  issuePin,
}: {
  bookingId: string;
  leg: HandoffLeg;
  photoMax: { min: number; max: number };
  issuePin: boolean;
}) {
  const [itemWorks, setItemWorks] = useState(false);
  const [photosSkipped, setPhotosSkipped] = useState(false);
  const photos = usePhotos(bookingId, photoMax.max);
  const photosComplete = photos.photos.length > 0 || photosSkipped;

  return (
    <section aria-labelledby={`pickup-checklist-${leg.id}`} className="flex flex-col gap-3 rounded-lg border border-border bg-surface-low p-3" data-testid="pickup-checklist">
      <h4 id={`pickup-checklist-${leg.id}`} className="text-label-lg text-foreground">
        Before you show your PIN
      </h4>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-body-md text-foreground">
        <input type="checkbox" checked={itemWorks} onChange={(event) => setItemWorks(event.target.checked)} />
        <span>1. Check the item works</span>
      </label>
      <div className="flex flex-col gap-2">
        <PhotoField
          label="2. Add photos of its condition"
          hint="Photos are optional, but can help document the handoff."
          photos={photos.photos}
          busy={photos.busy}
          problem={photos.problem}
          max={photoMax.max}
          onAdd={photos.add}
          onRemove={photos.remove}
        />
        {photosComplete ? (
          <p role="status" className="text-body-sm text-muted-foreground">
            {photos.photos.length > 0 ? "Photos added" : "Photos skipped"}
          </p>
        ) : (
          <Button variant="link" className="min-h-11 self-start" onClick={() => setPhotosSkipped(true)}>
            Skip photos
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-label-lg text-foreground">3. Give your PIN</p>
        {itemWorks && photosComplete ? (
          issuePin ? (
            <ShowPin bookingId={bookingId} leg={leg} />
          ) : (
            <p role="status" className="text-body-md text-muted-foreground">
              Once you&apos;ve arrived, you can show your PIN.
            </p>
          )
        ) : (
          <p role="status" className="text-body-md text-muted-foreground">
            Complete steps 1 and 2 to show your PIN.
          </p>
        )}
      </div>
    </section>
  );
}

export function LegCard({
  bookingId,
  listingId,
  state,
  leg,
  startDate,
  photoMax,
}: {
  bookingId: string;
  listingId: string;
  state: HandoffState;
  leg: HandoffLeg;
  startDate: string;
  photoMax: { min: number; max: number };
}) {
  const action = useHandoffAction(bookingId);
  const [dialog, setDialog] = useState<"reschedule" | "no-show" | "fallback" | "return-window" | null>(null);
  const close = () => setDialog(null);
  const run = (a: string, body?: Record<string, unknown>, then?: () => void) =>
    action.mutate({ scope: "legs", target: leg.id, action: a, body }, { onSuccess: then });
  const p = pill(leg);
  const tz = state.timezone;
  const viewerTz = useViewerTimeZone();
  // Windows stay in the listing's zone; events and deadlines are shown in the viewer's.
  const when = leg.windowStart && leg.windowEnd ? formatSlotFull(leg.windowStart, leg.windowEnd, tz, viewerTz) : "No window chosen yet";
  const at = (iso: string) => formatTime(iso, { tz: viewerTz ?? tz });
  const done = leg.status === "completed";
  const renterPickup = state.role === "renter" && leg.leg === "pickup" && !done;
  const error = dialog ? null : errorMessage(action.error);
  const initialDate = (leg.windowStart ?? new Date().toISOString()).slice(0, 10);
  const r = leg.reschedule;

  return (
    <section
      aria-label={title(leg)}
      data-testid={`leg-${leg.leg}`}
      className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h3 className="text-title-md text-foreground">{title(leg)}</h3>
          <p className="text-body-md text-foreground" data-testid={`leg-${leg.leg}-window`}>
            <CalendarClock aria-hidden="true" className="mr-1.5 inline size-4 align-text-bottom" />
            {when}
          </p>
        </div>
        <StatusPill tone={p.tone} icon={p.icon}>
          {p.label}
        </StatusPill>
      </div>

      <p className="text-body-md text-muted-foreground">
        {leg.youGive ? "You hand over the item." : leg.youReceive ? "You receive the item." : ""}
        {leg.youTravel ? " You travel to the other person." : ""}
        {leg.onMyWayAt && !leg.youTravel ? " The other person is on their way." : ""}
        {leg.otherArrivedAt && !done ? " The other person has arrived." : ""}
      </p>

      {done ? (
        <p className="text-body-md text-foreground" data-testid={`leg-${leg.leg}-done`}>
          Handed over{leg.completedAt ? ` at ${at(leg.completedAt)}` : ""}
          {leg.completedVia === "fallback" ? " (confirmed without a PIN)." : leg.completedVia === "pin" ? " with the PIN." : "."}
        </p>
      ) : null}

      {leg.status === "missed" && !r ? (
        <Banner
          tone="warning"
          title="This window was missed"
          description="Propose a new time, or report it if the other person didn't come."
        />
      ) : null}

      {r ? (
        <div className="flex flex-col gap-2 rounded-lg bg-surface-low p-3" data-testid="reschedule-proposal">
          <p className="text-label-lg text-foreground">
            {r.proposedByYou ? "You proposed a new time" : "The other person proposed a new time"}
          </p>
          {r.windowStart && r.windowEnd ? (
            <p className="text-body-md text-foreground">{formatSlotFull(r.windowStart, r.windowEnd, tz, viewerTz)}</p>
          ) : null}
          <p className="text-body-sm text-muted-foreground">
            {r.proposedByYou ? "Waiting for an answer" : "Answer"} by {at(r.respondBy)}. If there&apos;s no answer, the
            original time stands.
          </p>
          {!r.proposedByYou ? (
            <div className="flex flex-wrap gap-2">
              <Button
                loading={action.isPending}
                onClick={() =>
                  action.mutate({ scope: "handoff", target: bookingId, action: "respond-reschedule", body: { proposalId: r.id, accept: true } })
                }
              >
                Accept new time
              </Button>
              <Button
                variant="secondary"
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({ scope: "handoff", target: bookingId, action: "respond-reschedule", body: { proposalId: r.id, accept: false } })
                }
              >
                Keep the original
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        {has(leg, "on_my_way") ? (
          <Button onClick={() => run("on-my-way")} loading={action.isPending} className="self-start">
            <Navigation aria-hidden="true" className="size-5" /> On my way
          </Button>
        ) : null}
        {has(leg, "arrived") ? (
          <Button onClick={() => run("arrived")} loading={action.isPending} className="self-start">
            <MapPinCheck aria-hidden="true" className="size-5" /> I&apos;ve arrived
          </Button>
        ) : null}
        {renterPickup ? (
          <PickupChecklist bookingId={bookingId} leg={leg} photoMax={photoMax} issuePin={has(leg, "issue_pin")} />
        ) : has(leg, "issue_pin") ? (
          <ShowPin bookingId={bookingId} leg={leg} />
        ) : null}
        {has(leg, "verify_pin") ? <EnterPin bookingId={bookingId} leg={leg} /> : null}
        {has(leg, "fallback") ? (
          <Button variant="link" onClick={() => setDialog("fallback")} className="self-start">
            Can&apos;t use the PIN? Confirm without it
          </Button>
        ) : null}
        {leg.youArrivedAt && !leg.otherArrivedAt && !done && !has(leg, "report_no_show") ? (
          <p className="text-body-sm text-muted-foreground">
            You checked in at {at(leg.youArrivedAt)}. If the other person doesn&apos;t arrive, you can report it after
            the window and grace period.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {has(leg, "report_no_show") ? (
            <Button variant="destructive" onClick={() => setDialog("no-show")}>
              {state.role === "owner" ? "Renter didn't show" : "Owner didn't show"}
            </Button>
          ) : null}
          {has(leg, "choose_return_window") ? <Button onClick={() => setDialog("return-window")}>Choose a new return window</Button> : null}
          {has(leg, "propose_reschedule") ? (
            <Button variant="secondary" onClick={() => setDialog("reschedule")}>
              Propose a new time
            </Button>
          ) : null}
        </div>
        {error ? <Banner tone="error" title={error} /> : null}
      </div>

      <Dialog open={dialog === "no-show"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent
          title={state.role === "owner" ? "Report that the renter didn't show?" : "Report that the owner didn't show?"}
          description={noShowCopy(state, leg)}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={action.isPending}>
                  Not yet
                </Button>
              </DialogClose>
              <Button variant="destructive" loading={action.isPending} onClick={() => run("no-show", {}, close)}>
                Report no-show
              </Button>
            </>
          }
        >
          {errorMessage(action.error) ? <Banner tone="error" title={errorMessage(action.error)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "fallback"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent
          title="Confirm the handoff without a PIN"
          description="Both of you need to confirm. Add a note or photos of the handoff so there's a record."
        >
          {dialog === "fallback" ? (
            <ReportForm
              bookingId={bookingId}
              limits={photoMax}
              submitLabel="Confirm handoff"
              pending={action.isPending}
              error={action.error}
              onSubmit={(b) => run("fallback", b, close)}
              onCancel={close}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <WindowDialog
        open={dialog === "reschedule"}
        onOpenChange={(o) => !o && close()}
        title="Propose a new time"
        description="The other person has to accept. If they don't answer in time, the original window stands."
        listingId={listingId}
        mode={leg.mode}
        initialDate={initialDate || startDate}
        submitLabel="Send proposal"
        pending={action.isPending}
        error={action.error}
        onSubmit={(c) => run("reschedule", c, close)}
      />
      <WindowDialog
        open={dialog === "return-window"}
        onOpenChange={(o) => !o && close()}
        title="Choose a new return window"
        description="You keep the item until then and are not charged extra days."
        listingId={listingId}
        mode="self"
        initialDate={initialDate || startDate}
        submitLabel="Choose this window"
        pending={action.isPending}
        error={action.error}
        onSubmit={(c) =>
          "slotStart" in c
            ? action.mutate({ scope: "handoff", target: bookingId, action: "windows", body: { returnSlot: c.slotStart } }, { onSuccess: close })
            : undefined
        }
      />
    </section>
  );
}
