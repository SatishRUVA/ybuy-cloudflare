"use client";

import { Clock, ShieldCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Countdown } from "@/components/auction/countdown";
import { PickupWindowPicker, windowMissing } from "@/components/booking/pickup-window-picker";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTime } from "@/lib/time/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";
import type { HandoffState } from "@/lib/handoff/types";
import { useHandoffAction, useHandoffState, usePickupSlots } from "@/lib/queries/use-handoff";
import { formatCents } from "@/lib/search/format";
import { ConditionGallery } from "./condition-gallery";
import { ChargesNote, DamageClaimCard, DamageClaimForm } from "./damage-claim";
import { LegCard } from "./leg-card";
import { ReportForm, errorMessage } from "./report-form";
import { RunningLate } from "./running-late";
import { WindowDialog } from "./window-dialog";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";

type Props = { bookingId: string; listingId: string; startDate: string; endDate: string };

/** The windows the renter still has to choose (existing bookings, and listings that set hours later). */
function ChooseWindows({ bookingId, listingId, startDate, endDate, state }: Props & { state: HandoffState }) {
  const action = useHandoffAction(bookingId);
  const needsPickup = state.legs.some((l) => l.leg === "pickup" && l.mode === "self" && !l.windowStart);
  const needsReturn = state.legs.some((l) => l.leg === "return" && l.mode === "self" && !l.windowStart);
  const [pickup, setPickup] = useState<string | null>(null);
  const [ret, setRet] = useState<string | null>(null);
  const pickupQ = usePickupSlots(listingId, startDate, needsPickup);
  const returnQ = usePickupSlots(listingId, endDate, needsReturn);
  const incomplete =
    (needsPickup && (pickupQ.isPending || windowMissing(pickupQ.data, pickup))) ||
    (needsReturn && (returnQ.isPending || windowMissing(returnQ.data, ret)));
  const none = (needsPickup ? pickupQ.data?.configured === false : true) && (needsReturn ? returnQ.data?.configured === false : true);
  return (
    <section aria-labelledby="choose-windows" className={card} data-testid="needs-windows">
      <h2 id="choose-windows" className="text-title-md text-foreground">
        Choose your pickup and return windows
      </h2>
      <p className="text-body-md text-muted-foreground">
        The owner set pickup hours after you booked. Pick the times that suit you; if you don&apos;t, we&apos;ll assign the first open
        windows closer to the start date.
      </p>
      {needsPickup ? <PickupWindowPicker label="Pickup window" query={pickupQ} value={pickup} onChange={setPickup} /> : null}
      {needsReturn ? (
        <PickupWindowPicker
          label="Return window"
          query={returnQ}
          value={ret}
          onChange={setRet}
          after={startDate === endDate ? pickup : null}
        />
      ) : null}
      {errorMessage(action.error) ? <Banner tone="error" title={errorMessage(action.error)} /> : null}
      <Button
        className="self-start"
        loading={action.isPending}
        disabled={incomplete || none || (!pickup && !ret)}
        onClick={() =>
          action.mutate({
            scope: "handoff",
            target: bookingId,
            action: "windows",
            body: { ...(pickup ? { pickupSlot: pickup } : {}), ...(ret ? { returnSlot: ret } : {}) },
          })
        }
      >
        Save windows
      </Button>
    </section>
  );
}

function HoldNote({ state }: { state: HandoffState }) {
  const tz = useViewerTimeZone() ?? state.timezone;
  const h = state.hold;
  if (!h) return null;
  const text =
    h.status === "authorized"
      ? "A refundable security hold is in place. It isn't a charge."
      : h.status === "requires_action"
        ? state.role === "renter"
          ? `Your bank needs you to confirm the ${formatCents(h.amountCents)} security hold${h.actionDeadline ? ` by ${formatTime(h.actionDeadline, { tz })}` : ""}. Without it there's no PIN and the pickup can't happen.`
          : "The renter's bank still has to confirm the security hold. The PIN works once it's in place."
        : h.status === "failed"
          ? "The security hold couldn't be placed. We'll try again; the renter may need to update their card."
          : h.status === "released"
            ? "The security hold has been released."
            : "The security hold is placed shortly before pickup.";
  const warn = h.status === "requires_action" || h.status === "failed" || Boolean(h.renewalFailedAt);
  return (
    <p className={`flex gap-2 text-body-md ${warn ? "text-foreground" : "text-muted-foreground"}`} data-testid="hold-status">
      {warn ? <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" /> : <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />}
      <span>
        {text}
        {h.renewalFailedAt ? " Renewing the hold failed, so either of you can ask for an early return." : ""}
        {h.status === "requires_action" && state.role === "renter" ? (
          <>
            {" "}
            <Link className="underline" href={`/bookings/${state.bookingId}/confirm/hold`}>
              Confirm the hold
            </Link>
          </>
        ) : null}
      </span>
    </p>
  );
}

function StatusBanner({ state }: { state: HandoffState }) {
  switch (state.status) {
    case "unresolved":
      return (
        <Banner
          tone="warning"
          title="This handoff wasn't resolved"
          description="Nobody reported or rescheduled the missed handoff, so the security hold was released and no money has moved. Our team will contact you both."
        />
      );
    case "no_show":
      return (
        <Banner
          tone="info"
          title={state.noShowParty === "owner" ? "The owner didn't show up" : "The renter didn't show up"}
          description={
            state.noShowParty === "owner"
              ? "This booking was cancelled and refunded in full."
              : "This booking was closed. The rental and service fee are kept; protection, installation and the unused return leg are refunded."
          }
        />
      );
    case "overdue":
      return (
        <Banner
          tone="error"
          title={state.role === "renter" ? "Your return is overdue" : "The renter hasn't returned the item"}
          description={
            state.role === "renter"
              ? "Return the item as soon as you can. Use the return window below, or propose a new time."
              : "You can report the late return below. A late fee is worked out when the item comes back."
          }
        />
      );
    case "completed":
      return <Banner tone="success" title="This rental is complete" />;
    case "owner_review":
      return state.damageReportedAt ? (
        <Banner tone="warning" title="A damage claim is open" description="The security hold stays in place until the claim is settled." />
      ) : state.role === "owner" ? (
        <Banner tone="info" title="Check the item" description="Mark it OK, or report damage before the review window closes." />
      ) : (
        <Banner tone="info" title="Waiting for the owner's check" description="The owner reviews the item after the return." />
      );
    default:
      return null;
  }
}

export function HandoffPanel(props: Props) {
  const { bookingId, listingId, startDate } = props;
  const q = useHandoffState(bookingId);
  const action = useHandoffAction(bookingId);
  const [dialog, setDialog] = useState<"flag" | "damage" | "overdue" | "early" | "return-photos" | null>(null);
  const state = q.data;
  const offsetMs = useMemo(
    () => (state?.clock ? Date.parse(state.clock.serverNow) - q.dataUpdatedAt : 0),
    [state?.clock, q.dataUpdatedAt],
  );

  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  if (q.isError || !state) {
    return (
      <ErrorState
        title="Couldn't load the handoff"
        description="Check your connection and try again."
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
      />
    );
  }
  const limits = state.photoLimits ?? { min: 1, max: 6 };
  const can = (a: HandoffState["actions"][number]) => state.actions.includes(a);
  const close = () => setDialog(null);
  const post = (name: string, body: Record<string, unknown> | undefined, then?: () => void) =>
    action.mutate({ scope: "handoff", target: bookingId, action: name, body }, { onSuccess: then });
  const returnLeg = state.legs.find((l) => l.leg === "return");
  const error = dialog ? null : errorMessage(action.error);
  const live = !["no_show", "completed", "cancelled", "unresolved"].includes(state.status);

  return (
    <div className="flex flex-col gap-4" data-testid="handoff-panel" aria-live="polite">
      <h2 className="text-title-lg text-foreground">Handoff</h2>
      <StatusBanner state={state} />
      {state.needsWindows && can("choose_windows") ? <ChooseWindows {...props} state={state} /> : null}
      {state.needsWindows && !can("choose_windows") ? (
        <Banner
          tone="info"
          title="Waiting for pickup windows"
          description="The renter hasn't chosen their windows yet. We'll assign the first open ones before the start date."
        />
      ) : null}
      {live ? <HoldNote state={state} /> : null}
      {live ? <RunningLate bookingId={bookingId} /> : null}

      {can("pickup_condition") ? (
        <section className={card} aria-labelledby="pickup-condition" data-testid="pickup-condition">
          <h3 id="pickup-condition" className="text-title-md text-foreground">
            Record the item&apos;s condition
          </h3>
          <p className="text-body-md text-muted-foreground">
            Take photos before the handoff. The renter can accept the condition or flag a problem right after.
          </p>
          <ReportForm
            bookingId={bookingId}
            limits={limits}
            minPhotos={limits.min}
            submitLabel="Save condition photos"
            pending={action.isPending}
            error={action.error}
            onSubmit={(b) => post("condition", { kind: "pickup_condition", ...b })}
          />
        </section>
      ) : null}

      {state.legs.map((leg) => (
        <LegCard key={leg.id} bookingId={bookingId} listingId={listingId} state={state} leg={leg} startDate={startDate} photoMax={limits} />
      ))}

      {can("respond_condition") ? (
        <section className={card} aria-labelledby="respond-condition" data-testid="respond-condition">
          <h3 id="respond-condition" className="text-title-md text-foreground">
            Does the item look right?
          </h3>
          {state.conditionFlagEndsAt ? (
            <p className="flex items-center gap-2 text-body-md text-muted-foreground">
              <Clock aria-hidden="true" className="size-4" /> Flag a problem within{" "}
              <Countdown targetIso={state.conditionFlagEndsAt} offsetMs={offsetMs} className="font-mono text-foreground" />. After that
              it counts as accepted.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button loading={action.isPending} onClick={() => post("respond-condition", { accept: true })}>
              Looks good
            </Button>
            <Button variant="secondary" onClick={() => setDialog("flag")}>
              Flag a problem
            </Button>
          </div>
        </section>
      ) : null}

      {can("confirm_installation") ? (
        <section className={card} aria-labelledby="install" data-testid="confirm-installation">
          <h3 id="install" className="text-title-md text-foreground">
            Is it set up and working?
          </h3>
          <p className="text-body-md text-muted-foreground">
            The owner installed the item. Confirm when it works, or flag a problem above. If you do nothing, it&apos;s confirmed
            automatically.
          </p>
          <Button className="self-start" loading={action.isPending} onClick={() => post("installation", undefined)}>
            Set up and working
          </Button>
        </section>
      ) : null}

      {can("complete_review") || can("report_damage") ? (
        <section className={card} aria-labelledby="owner-review" data-testid="owner-review">
          <h3 id="owner-review" className="text-title-md text-foreground">
            Check the returned item
          </h3>
          {state.reviewEndsAt ? (
            <p className="text-body-md text-muted-foreground">
              Review window closes in <Countdown targetIso={state.reviewEndsAt} offsetMs={offsetMs} className="font-mono text-foreground" />.
              With no claim, the rental completes and the hold is released (less any late fee).
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {can("complete_review") ? (
              <Button loading={action.isPending} onClick={() => post("complete-review", undefined)}>
                Item is fine
              </Button>
            ) : null}
            {can("return_review") ? (
              <Button variant="secondary" onClick={() => setDialog("return-photos")}>
                Add return photos
              </Button>
            ) : null}
            {can("report_damage") && state.claimLimits ? (
              <Button variant="destructive" onClick={() => setDialog("damage")}>
                File a damage claim
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      <DamageClaimCard state={state} offsetMs={offsetMs} />
      <ChargesNote state={state} />

      <div className="flex flex-wrap gap-2">
        {can("report_overdue") ? (
          <Button variant="secondary" onClick={() => setDialog("overdue")}>
            Report a late return
          </Button>
        ) : null}
        {can("request_early_return") && returnLeg ? (
          <Button variant="secondary" onClick={() => setDialog("early")}>
            {state.role === "renter" ? "Return early" : "Ask for an early return"}
          </Button>
        ) : null}
      </div>
      {error ? <Banner tone="error" title={error} /> : null}

      <ConditionGallery bookingId={bookingId} refreshKey={`${state.status}:${state.damageReportedAt ?? ""}:${state.legs.map((l) => l.status).join()}`} />

      <Dialog open={dialog === "flag"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent title="Flag a problem" description="Describe it and add photos so the owner and we can see what you see.">
          {dialog === "flag" ? (
            <ReportForm
              bookingId={bookingId}
              limits={limits}
              minPhotos={Math.max(limits.min, 1)}
              noteRequired
              submitLabel="Send flag"
              pending={action.isPending}
              error={action.error}
              onSubmit={(b) => post("respond-condition", { accept: false, ...b }, close)}
              onCancel={close}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === "damage"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent title="File a damage claim" description="The security hold stays in place while the claim is open.">
          {dialog === "damage" && state.claimLimits ? (
            <DamageClaimForm bookingId={bookingId} limits={state.claimLimits} photoLimits={limits} onDone={close} onCancel={close} />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === "return-photos"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent title="Return condition" description="Photos of the item as it came back.">
          {dialog === "return-photos" ? (
            <ReportForm
              bookingId={bookingId}
              limits={limits}
              minPhotos={limits.min}
              submitLabel="Save photos"
              pending={action.isPending}
              error={action.error}
              onSubmit={(b) => post("condition", { kind: "return_review", ...b }, close)}
              onCancel={close}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === "overdue"} onOpenChange={(o) => !o && !action.isPending && close()}>
        <DialogContent title="Report a late return" description="The renter is reminded. The late fee is worked out when the item comes back.">
          {dialog === "overdue" ? (
            <ReportForm
              bookingId={bookingId}
              limits={limits}
              noteLabel="What happened?"
              submitLabel="Send report"
              pending={action.isPending}
              error={action.error}
              onSubmit={(b) => post("overdue", b, close)}
              onCancel={close}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {returnLeg ? (
        <WindowDialog
          open={dialog === "early"}
          onOpenChange={(o) => !o && close()}
          title={state.role === "renter" ? "Return early" : "Ask for an early return"}
          description="Choose an earlier return window. The other person has to accept. Unused days aren't refunded."
          listingId={listingId}
          mode={returnLeg.mode}
          initialDate={(returnLeg.windowStart ?? new Date().toISOString()).slice(0, 10)}
          submitLabel="Send request"
          pending={action.isPending}
          error={action.error}
          onSubmit={(c) => post("early-return", c, close)}
        />
      ) : null}
    </div>
  );
}
