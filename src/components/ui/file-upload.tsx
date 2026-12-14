"use client";

import { ArrowLeft, ArrowRight, ImagePlus, X } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "@/lib/utils/cn";

export type UploadItem = {
  id: string;
  name: string;
  /** Object/remote URL for the thumbnail. */
  previewUrl?: string;
  /** 0–100 while uploading. */
  progress?: number;
  error?: string;
};

type FileUploadProps = {
  items: UploadItem[];
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
  onReorder?: (from: number, to: number) => void;
  accept?: string;
  multiple?: boolean;
  label?: string;
  hint?: string;
  disabled?: boolean;
  className?: string;
};

/** Drag-and-drop zone (also click/keyboard) with thumbnails, remove, reorder and progress. */
export function FileUpload({
  items,
  onAdd,
  onRemove,
  onReorder,
  accept = "image/jpeg,image/png,image/webp",
  multiple = true,
  label = "Add photos",
  hint,
  disabled,
  className,
}: FileUploadProps) {
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const iconBtn =
    "inline-flex size-8 items-center justify-center rounded-full bg-card/95 text-foreground shadow-card transition-colors hover:text-primary disabled:opacity-40";

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) onAdd(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          "flex min-h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-input bg-surface-low px-4 py-6 text-center transition-colors duration-200 hover:border-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
          dragging && "border-primary bg-selected",
          disabled && "pointer-events-none opacity-60",
        )}
      >
        <ImagePlus aria-hidden="true" className="size-7 text-primary" />
        <span className="text-label-lg text-foreground">{label}</span>
        <span className="text-body-md text-muted-foreground">
          {hint ?? "Drag and drop, or tap to browse"}
        </span>
        <input
          id={inputId}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) onAdd(Array.from(e.target.files));
            e.target.value = "";
          }}
        />
      </label>
      {items.length > 0 ? (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {items.map((it, i) => (
            <li
              key={it.id}
              className="relative aspect-square overflow-hidden rounded-md border border-border bg-surface-high"
            >
              {it.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- blob/remote preview
                <img src={it.previewUrl} alt={it.name} className="size-full object-cover" />
              ) : null}
              {it.progress !== undefined && it.progress < 100 ? (
                <progress
                  aria-label={`Uploading ${it.name}`}
                  max={100}
                  value={it.progress}
                  className="absolute inset-x-0 bottom-0 h-1.5 w-full appearance-none overflow-hidden bg-surface-high [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-high [&::-webkit-progress-value]:bg-primary [&::-webkit-progress-value]:transition-[width]"
                />
              ) : null}
              {it.error ? (
                <p className="absolute inset-x-0 bottom-0 bg-destructive-container px-1.5 py-1 text-label-sm text-destructive-foreground">
                  {it.error}
                </p>
              ) : null}
              <button
                type="button"
                aria-label={`Remove ${it.name}`}
                onClick={() => onRemove(it.id)}
                className={cn(iconBtn, "absolute top-1.5 right-1.5")}
              >
                <X aria-hidden="true" className="size-4" />
              </button>
              {onReorder ? (
                <div className="absolute bottom-1.5 left-1.5 flex gap-1">
                  <button
                    type="button"
                    aria-label={`Move ${it.name} earlier`}
                    disabled={i === 0}
                    onClick={() => onReorder(i, i - 1)}
                    className={iconBtn}
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${it.name} later`}
                    disabled={i === items.length - 1}
                    onClick={() => onReorder(i, i + 1)}
                    className={iconBtn}
                  >
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
