"use client";

import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { StepShell, type StepProps } from "@/components/owner/step-shell";
import { IMAGE_VARIANT_WIDTHS } from "@/lib/images/variants";
import { ImagePrepError, prepareListingPhoto, type ImageProblem } from "@/lib/images/compress";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

type Item = { path: string; url: string | null };

const PROBLEMS: Record<ImageProblem | "upload", string> = {
  type: "Use a JPG, PNG or WebP photo.",
  too_large: "That photo is too big even after compressing. Try a smaller one.",
  too_small: "That photo is too small.",
  unreadable: "We couldn't read that photo. Try another one.",
  upload: "The upload didn't finish. Check your connection and try again.",
};

/** Step 2: photos are compressed to WebP variants in the browser, uploaded, then committed. */
export function StepPhotos({ data, config, error, saving, save, back }: StepProps) {
  const [items, setItems] = useState<Item[]>(data.photos);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { photos: limits } = config;

  async function add(files: FileList | null) {
    if (!files || files.length === 0) return;
    setProblem(null);
    setBusy(true);
    try {
      const supabase = await loadSupabaseBrowserClient();
      if (!supabase) throw new ImagePrepError("unreadable");
      const room = limits.max - items.length;
      const added: Item[] = [];
      for (const file of Array.from(files).slice(0, Math.max(room, 0))) {
        const key = `${config.ownerId}/${data.id}/${crypto.randomUUID()}`;
        let preview: string | null = null;
        for (const width of IMAGE_VARIANT_WIDTHS) {
          const blob = await prepareListingPhoto(file, limits, width);
          if (width === IMAGE_VARIANT_WIDTHS[0]) preview = URL.createObjectURL(blob);
          const { error: upErr } = await supabase.storage
            .from("listing-photos")
            .upload(`${key}/w${width}.webp`, blob, {
              contentType: blob.type,
              cacheControl: "31536000",
              upsert: false,
            });
          if (upErr) throw new Error("upload");
        }
        added.push({ path: key, url: preview });
      }
      setItems((cur) => [...cur, ...added]);
      if (files.length > room) setProblem(`You can add up to ${limits.max} photos.`);
    } catch (err) {
      setProblem(PROBLEMS[err instanceof ImagePrepError ? err.problem : "upload"]);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  const move = (i: number, by: -1 | 1) =>
    setItems((cur) => {
      const next = [...cur];
      const [x] = next.splice(i, 1);
      if (x) next.splice(i + by, 0, x);
      return next;
    });

  function submit() {
    if (items.length < limits.min) {
      setProblem(`Add at least ${limits.min} photo${limits.min === 1 ? "" : "s"}.`);
      return;
    }
    void save("photos", { paths: items.map((i) => i.path), expectedUpdatedAt: data.updatedAt });
  }

  return (
    <StepShell
      title="Photos"
      description={`Add ${limits.min}–${limits.max} photos. The first one is the cover.`}
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
    >
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map((item, i) => (
          <li key={item.path} className="flex flex-col gap-2">
            <div className="relative aspect-square overflow-hidden rounded-lg border border-border bg-surface-low">
              {item.url ? (
                // eslint-disable-next-line @next/next/no-img-element -- signed or blob URL
                <img src={item.url} alt={`Photo ${i + 1}`} className="size-full object-cover" />
              ) : null}
              {i === 0 ? (
                <span className="absolute top-2 left-2 rounded-full bg-card px-2 py-0.5 text-label-md text-foreground">
                  Cover
                </span>
              ) : null}
            </div>
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Move photo ${i + 1} earlier`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowLeft aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => setItems((cur) => cur.filter((_, j) => j !== i))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Move photo ${i + 1} later`}
                disabled={i === items.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {items.length < limits.max ? (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void add(e.dataTransfer.files);
          }}
          className="flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-input bg-surface-low px-4 py-6 text-center transition-colors duration-200 hover:border-primary"
        >
          <p className="text-body-md text-muted-foreground">Drag and drop photos here, or</p>
          <input
            ref={input}
            id="photo-input"
            type="file"
            multiple
            accept={limits.acceptedTypes.join(",")}
            className="sr-only"
            onChange={(e) => void add(e.target.files)}
          />
          <Button
            type="button"
            variant="secondary"
            loading={busy}
            onClick={() => input.current?.click()}
          >
            <ImagePlus aria-hidden="true" />
            {items.length === 0 ? "Add photos" : `Add photo (${items.length} / ${limits.max})`}
          </Button>
        </div>
      ) : null}
      <p role={problem ? "alert" : undefined} className="min-h-5 text-body-md text-destructive">
        {problem}
      </p>
    </StepShell>
  );
}
