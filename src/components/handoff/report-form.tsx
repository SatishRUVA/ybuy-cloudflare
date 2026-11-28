"use client";

import { useState, type ReactNode } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Textarea } from "@/components/ui/textarea";
import { HandoffRejected } from "@/lib/queries/use-handoff";
import { PhotoField } from "./photo-field";
import { usePhotos } from "./use-photos";

export function errorMessage(error: unknown, fallback = "That didn't go through. Try again."): string | null {
  if (!error) return null;
  return error instanceof HandoffRejected ? error.message : fallback;
}

/**
 * Note plus photos, used for every report in the handoff: condition, flag, damage, overdue and the
 * no-PIN fallback. The server enforces the photo counts; `minPhotos` only avoids a wasted trip.
 */
export function ReportForm({
  bookingId,
  limits,
  minPhotos = 0,
  noteRequired = false,
  noteLabel = "Notes",
  noteHint,
  photoLabel = "Photos",
  photoHint,
  submitLabel,
  tone = "primary",
  pending,
  error,
  onSubmit,
  onCancel,
  children,
  validate,
}: {
  bookingId: string;
  limits: { min: number; max: number };
  minPhotos?: number;
  noteRequired?: boolean;
  noteLabel?: string;
  noteHint?: string;
  photoLabel?: string;
  photoHint?: string;
  submitLabel: string;
  tone?: "primary" | "destructive";
  pending: boolean;
  error: unknown;
  onSubmit: (body: { note?: string; photos: string[] }) => void;
  onCancel?: () => void;
  /** Extra fields above the note (e.g. the claim amount). */
  children?: ReactNode;
  /** Extra check before submitting; returns a message to show, or null. */
  validate?: () => string | null;
}) {
  const { photos, busy, problem, add, remove } = usePhotos(bookingId, limits.max);
  const [note, setNote] = useState("");
  const [local, setLocal] = useState<string | null>(null);

  function submit() {
    const extra = validate?.() ?? null;
    if (extra) return setLocal(extra);
    if (noteRequired && note.trim().length === 0) return setLocal("Describe what happened.");
    if (photos.length < minPhotos) return setLocal(`Add at least ${minPhotos} photo${minPhotos === 1 ? "" : "s"}.`);
    setLocal(null);
    onSubmit({ ...(note.trim() ? { note: note.trim() } : {}), photos: photos.map((p) => p.path) });
  }
  const shown = local ?? errorMessage(error);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {children}
      <FormField label={noteLabel} hint={noteHint} optional={!noteRequired}>
        {(c) => <Textarea {...c} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
      </FormField>
      <PhotoField
        label={photoLabel}
        hint={photoHint ?? (minPhotos > 0 ? `Add ${minPhotos}–${limits.max} photos.` : `Up to ${limits.max} photos.`)}
        photos={photos}
        busy={busy}
        problem={problem}
        max={limits.max}
        onAdd={(f) => void add(f)}
        onRemove={remove}
      />
      {shown ? <Banner tone="error" title={shown} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={tone === "destructive" ? "destructive" : "primary"} loading={pending} disabled={busy}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
