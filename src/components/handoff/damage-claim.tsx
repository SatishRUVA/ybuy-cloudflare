"use client";

import { Clock, ExternalLink, FileText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Countdown } from "@/components/auction/countdown";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input, fieldClasses } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { BookingCharge, ClaimLimits, DamageClaim, HandoffState } from "@/lib/handoff/types";
import { useHandoffAction } from "@/lib/queries/use-handoff";
import { formatCents } from "@/lib/search/format";
import { ReportForm, errorMessage } from "./report-form";
import { usePhotos } from "./use-photos";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";

/** Dollars typed by the owner → integer cents (the server checks every limit). */
export function parseDollars(text: string): number | null {
  const m = /^\s*\$?\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

/** Owner's damage claim: amount (max from the server), description, photos; loss kind for large claims. */
export function DamageClaimForm({
  bookingId,
  limits,
  photoLimits,
  onDone,
  onCancel,
}: {
  bookingId: string;
  limits: ClaimLimits;
  photoLimits: { min: number; max: number };
  onDone: () => void;
  onCancel: () => void;
}) {
  const action = useHandoffAction(bookingId);
  const [amount, setAmount] = useState("");
  const [lossKind, setLossKind] = useState<"" | "repair" | "replacement">("");
  const cents = parseDollars(amount);
  const large = cents !== null && cents > limits.autoMaxCents;
  return (
    <ReportForm
      bookingId={bookingId}
      limits={photoLimits}
      minPhotos={Math.max(photoLimits.min, 1)}
      noteRequired
      noteLabel="What's damaged?"
      tone="destructive"
      submitLabel="File damage claim"
      pending={action.isPending}
      error={action.error}
      validate={() => {
        if (cents === null) return "Enter the amount in dollars.";
        if (cents < limits.minCents) return `The smallest claim is ${formatCents(limits.minCents)}.`;
        if (cents > limits.maxCents) return `You can claim up to ${formatCents(limits.maxCents)} for this booking.`;
        if (large && !lossKind) return "Say whether it needs a repair or a replacement.";
        return null;
      }}
      onSubmit={(b) =>
        action.mutate(
          {
            scope: "claim",
            target: bookingId,
            action: "file",
            body: {
              amountCents: cents,
              description: b.note ?? "",
              photos: b.photos,
              ...(large && lossKind ? { lossKind } : {}),
            },
          },
          { onSuccess: onDone },
        )
      }
      onCancel={onCancel}
    >
      <FormField
        label="Amount to claim"
        hint={`Up to ${formatCents(limits.maxCents)}. ${
          limits.protected
            ? `The renter has damage protection: they pay up to ${formatCents(limits.deductibleCents ?? 0)}, and we cover the rest up to the limit.`
            : `The declared item value (${formatCents(limits.itemValueCents)}) is a ceiling, not an automatic amount.`
        } The renter has ${limits.responseHours} hours to accept or dispute.`}
      >
        {(c) => (
          <Input {...c} inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </FormField>
      {large ? (
        <FormField
          label="Repair or replacement?"
          hint={`Claims above ${formatCents(limits.autoMaxCents)} are reviewed by our team. Add a repair quote or invoice, or for a destroyed or lost item a receipt or comparable listings, after filing.`}
        >
          {(c) => (
            <select
              {...c}
              className={`${fieldClasses} min-h-12`}
              value={lossKind}
              onChange={(e) => setLossKind(e.target.value as typeof lossKind)}
            >
              <option value="">Choose one</option>
              <option value="repair">It can be repaired</option>
              <option value="replacement">It&apos;s destroyed or lost</option>
            </select>
          )}
        </FormField>
      ) : null}
    </ReportForm>
  );
}

const STATUS_TEXT: Record<DamageClaim["status"], string> = {
  open: "Waiting for the renter",
  accepted: "Accepted",
  disputed: "Disputed",
  expired: "Accepted (no response)",
  manual_review: "Being reviewed by our team",
  withdrawn: "Withdrawn",
  resolved: "Resolved",
};

const EVIDENCE_LABEL: Record<string, string> = {
  repair_quote: "Repair quote",
  invoice: "Invoice",
  receipt: "Receipt",
  comparable_listing: "Comparable listing",
};

function EvidenceForm({ bookingId, lossKind }: { bookingId: string; lossKind: DamageClaim["lossKind"] }) {
  const action = useHandoffAction(bookingId);
  const files = usePhotos(bookingId, 1, "claim-evidence");
  const [kind, setKind] = useState(lossKind === "replacement" ? "receipt" : "repair_quote");
  const [url, setUrl] = useState("");
  const [amount, setAmount] = useState("");
  const link = kind === "comparable_listing";
  const cents = amount.trim() ? parseDollars(amount) : null;
  const send = () =>
    action.mutate(
      {
        scope: "claim",
        target: bookingId,
        action: "evidence",
        body: {
          kind,
          ...(link ? { url: url.trim() } : { path: files.photos[0]?.path }),
          ...(cents !== null ? { amountCents: cents } : {}),
        },
      },
      { onSuccess: () => (setUrl(""), setAmount(""), files.reset()) },
    );
  return (
    <div className="flex flex-col gap-3" data-testid="claim-evidence-form">
      <FormField label="Evidence">
        {(c) => (
          <select {...c} className={`${fieldClasses} min-h-12`} value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(EVIDENCE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
      </FormField>
      {link ? (
        <FormField label="Link to the listing" hint="Starts with https://">
          {(c) => <Input {...c} type="url" value={url} onChange={(e) => setUrl(e.target.value)} />}
        </FormField>
      ) : (
        <FormField label="Photo of the document" error={files.problem ?? undefined}>
          {(c) => (
            <Input {...c} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void files.add(e.target.files ? Array.from(e.target.files) : null)} />
          )}
        </FormField>
      )}
      <FormField label="Amount on it" optional>
        {(c) => <Input {...c} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
      </FormField>
      {errorMessage(action.error) ? <Banner tone="error" title={errorMessage(action.error)} /> : null}
      <Button
        className="self-start"
        variant="secondary"
        loading={action.isPending || files.busy}
        disabled={link ? !url.trim().startsWith("https://") : files.photos.length === 0}
        onClick={send}
      >
        Add evidence
      </Button>
    </div>
  );
}

/** The claim for both parties: amount, the renter's part ("you pay up to"), countdown and actions. */
export function DamageClaimCard({ state, offsetMs }: { state: HandoffState; offsetMs: number }) {
  const claim = state.damageClaim;
  const action = useHandoffAction(state.bookingId);
  const [note, setNote] = useState("");
  if (!claim) return null;
  const renter = state.role === "renter";
  const can = (a: DamageClaim["actions"][number]) => claim.actions.includes(a);
  const post = (name: string, body?: Record<string, unknown>) =>
    action.mutate({ scope: "claim", target: state.bookingId, action: name, body });
  const settledShare = claim.payableCents !== null;
  return (
    <section className={card} aria-labelledby="damage-claim" data-testid="damage-claim">
      <h3 id="damage-claim" className="text-title-md text-foreground">
        Damage claim · {STATUS_TEXT[claim.status]}
      </h3>
      <p className="text-body-md text-foreground">{claim.description}</p>
      <dl className="grid grid-cols-label-value gap-x-4 gap-y-1 text-body-md">
        <dt className="text-muted-foreground">Claimed</dt>
        <dd data-testid="claim-amount">{formatCents(claim.amountCents)}</dd>
        <dt className="text-muted-foreground">{renter ? "You pay" : "Renter pays"}</dt>
        <dd data-testid="claim-renter-part">
          {settledShare ? formatCents(claim.renterCents) : `up to ${formatCents(claim.renterCents)}`}
          {claim.protected ? " (damage protection deductible)" : ""}
        </dd>
        {claim.protected && claim.waiverCents > 0 ? (
          <>
            <dt className="text-muted-foreground">Covered by protection</dt>
            <dd>{formatCents(claim.waiverCents)}</dd>
          </>
        ) : null}
      </dl>
      {claim.status === "open" ? (
        <p className="flex items-center gap-2 text-body-md text-muted-foreground">
          <Clock aria-hidden="true" className="size-4" />
          {renter ? "Respond within" : "The renter can respond for"}{" "}
          <Countdown targetIso={claim.respondBy} offsetMs={offsetMs} className="font-mono text-foreground" />. With no answer it
          counts as accepted.
        </p>
      ) : null}
      {claim.needsEvidence && claim.status !== "resolved" ? (
        <p className="text-body-md text-muted-foreground">
          This claim is above the automatic limit, so our team reviews it with the evidence. The amount paid is the lower of the
          documented loss and the declared item value.
        </p>
      ) : null}
      {claim.evidence.length > 0 ? (
        <ul className="flex flex-col gap-1 text-body-md" aria-label="Evidence">
          {claim.evidence.map((e) => (
            <li key={e.id} className="flex items-center gap-2">
              {e.url ? <ExternalLink aria-hidden="true" className="size-4" /> : <FileText aria-hidden="true" className="size-4" />}
              {e.url ? (
                <a href={e.url} target="_blank" rel="noreferrer noopener" className="underline">
                  {EVIDENCE_LABEL[e.kind]}
                </a>
              ) : (
                <span>{EVIDENCE_LABEL[e.kind]}</span>
              )}
              {e.amountCents !== null ? <span className="text-muted-foreground">{formatCents(e.amountCents)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {errorMessage(action.error) ? <Banner tone="error" title={errorMessage(action.error)} /> : null}
      {can("respond") ? (
        <div className="flex flex-col gap-3">
          <FormField label="Note" optional>
            {(c) => <Textarea {...c} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button loading={action.isPending} onClick={() => post("respond", { response: "accept", ...(note.trim() ? { note } : {}) })}>
              Accept
            </Button>
            <Button
              variant="secondary"
              loading={action.isPending}
              onClick={() => post("respond", { response: "dispute", ...(note.trim() ? { note } : {}) })}
            >
              Dispute
            </Button>
          </div>
        </div>
      ) : null}
      {can("add_note") ? (
        <div className="flex flex-col gap-2">
          <FormField label="Add a note for our team">
            {(c) => <Textarea {...c} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </FormField>
          <Button className="self-start" variant="secondary" disabled={!note.trim()} onClick={() => post("note", { note })}>
            Send note
          </Button>
        </div>
      ) : null}
      {can("add_evidence") ? <EvidenceForm bookingId={state.bookingId} lossKind={claim.lossKind} /> : null}
      {can("withdraw") ? (
        <Button className="self-start" variant="secondary" loading={action.isPending} onClick={() => post("withdraw")}>
          Withdraw claim
        </Button>
      ) : null}
    </section>
  );
}

const CHARGE_LABEL: Record<BookingCharge["kind"], string> = { late_fee: "Late fee", damage: "Damage" };

/** Late fee and damage charges (server amounts); a link when the bank wants the renter to confirm. */
export function ChargesNote({ state }: { state: HandoffState }) {
  const list = state.charges ?? [];
  if (list.length === 0) return null;
  return (
    <section className={card} aria-labelledby="booking-charges" data-testid="booking-charges">
      <h3 id="booking-charges" className="text-title-md text-foreground">
        Charges after the return
      </h3>
      <ul className="flex flex-col gap-2 text-body-md">
        {list.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2">
            <span className="text-foreground">
              {CHARGE_LABEL[c.kind]}
              {c.lateDays ? ` (${c.lateDays} day${c.lateDays === 1 ? "" : "s"} late)` : ""}: {formatCents(c.amountCents)}
            </span>
            <span className="text-muted-foreground">
              {c.status === "pending"
                ? c.fromHoldCents + c.cardCents === 0
                  ? "taken from the security hold when the review ends"
                  : "being collected"
                : c.status === "captured" || c.status === "succeeded"
                  ? "paid"
                  : c.status === "requires_action"
                    ? "your bank needs a confirmation"
                    : c.status === "moved_to_balance"
                      ? "unpaid"
                      : "retrying"}
            </span>
            {c.needsAction ? (
              <Link className="underline" href={`/bookings/${state.bookingId}/confirm/fee?charge=${c.id}`}>
                Confirm payment
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
