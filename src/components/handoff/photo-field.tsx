"use client";

import { Camera, X } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";
import type { HandoffPhoto } from "./use-photos";

/** Thumbnails plus a camera/gallery picker. State lives in usePhotos. */
export function PhotoField({
  label,
  hint,
  photos,
  busy,
  problem,
  max,
  onAdd,
  onRemove,
  className,
}: {
  label: string;
  hint?: string;
  photos: HandoffPhoto[];
  busy: boolean;
  problem: string | null;
  max: number;
  onAdd: (files: File[] | null) => void;
  onRemove: (path: string) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <p id={id} className="text-label-md text-foreground">
        {label}
      </p>
      {hint ? <p className="text-body-md text-muted-foreground">{hint}</p> : null}
      {photos.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-labelledby={id}>
          {photos.map((p, i) => (
            <li key={p.path} className="relative aspect-square overflow-hidden rounded-lg border border-border">
              {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
              <img src={p.preview} alt={`Photo ${i + 1}`} className="size-full object-cover" />
              <button
                type="button"
                onClick={() => onRemove(p.path)}
                aria-label={`Remove photo ${i + 1}`}
                className="absolute top-1 right-1 inline-flex size-11 items-center justify-center rounded-full bg-scrim text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {photos.length < max ? (
        <label className="inline-flex">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            multiple
            className="peer sr-only"
            data-testid="photo-input"
            aria-labelledby={id}
            disabled={busy}
            onChange={(e) => {
              // Copy first: a FileList is live and is emptied by the value reset below.
              onAdd(e.target.files ? Array.from(e.target.files) : null);
              e.target.value = "";
            }}
          />
          <Button
            asChild
            variant="secondary"
            className="min-h-11 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2"
          >
            <span>
              <Camera aria-hidden="true" className="size-5" /> {busy ? "Uploading…" : photos.length === 0 ? "Add photos" : "Add more"}
            </span>
          </Button>
        </label>
      ) : null}
      {problem ? (
        <p role="alert" className="text-body-md text-destructive-foreground">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
