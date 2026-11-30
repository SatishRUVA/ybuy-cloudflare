"use client";

import { Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { StepShell, type StepProps } from "@/components/owner/step-shell";
import { Card, CardTitle, ErrorText, Field, Hint, ghostButton } from "@/components/owner/wizard-ui";
import { carryText, requestAiDraft, takeCarriedText } from "@/components/owner/wizard-client";
import { IMAGE_VARIANT_WIDTHS } from "@/lib/images/variants";
import { ImagePrepError, prepareListingPhoto, type ImageProblem } from "@/lib/images/compress";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { cn } from "@/lib/utils/cn";

type Item = { path: string; url: string | null };

const PROBLEMS: Record<ImageProblem | "upload", string> = {
  type: "Use a JPG, PNG or WebP photo.",
  too_large: "That photo is too big even after compressing. Try a smaller one.",
  too_small: "That photo is too small.",
  unreadable: "We couldn't read that photo. Try another one.",
  upload: "The upload didn't finish. Check your connection and try again.",
};

const TITLE_MAX = 100;
const DESCRIPTION_MAX = 4000;

const Count = ({ n, max }: { n: number; max: number }) => (
  <span className="text-label-md font-normal text-muted-foreground tabular-nums">
    {n}/{max}
  </span>
);

/** "image/jpeg, image/png, image/webp" → "JPG, PNG or WebP". */
function typesText(types: string[]): string {
  const names = types.map((t) => {
    const sub = (t.split("/")[1] ?? t).toLowerCase();
    return sub === "jpeg" ? "JPG" : sub === "webp" ? "WebP" : sub.toUpperCase();
  });
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : (names[0] ?? "");
}

/**
 * Step 1: photos are compressed to WebP variants in the browser, uploaded, then committed. Once a
 * photo is up, the server drafts a title and description from them (AI); the owner edits freely,
 * can ask for another draft, or type everything themselves if the draft fails.
 */
export function StepPhotos({ data, config, error, saving, save }: StepProps) {
  const [items, setItems] = useState<Item[]>(data.photos);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { photos: limits } = config;
  const [title, setTitle] = useState(data.title);
  const [description, setDescription] = useState(data.description);
  const [categoryId, setCategoryId] = useState<string | null>(data.categoryId);
  const [aiDrafted, setAiDrafted] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [aiProblem, setAiProblem] = useState<string | null>(null);
  // A saved title or description is never overwritten by an automatic first draft.
  const edited = useRef(Boolean(data.title || data.description));

  // Text typed on this step before a reload or a Back from the next step.
  useEffect(() => {
    const carried = takeCarriedText(data.id);
    if (!carried || (data.title && data.description)) return;
    setTitle((t) => t || carried.title);
    setDescription((d) => d || carried.description);
    setCategoryId((c) => c ?? carried.categoryId);
    if (carried.title || carried.description) edited.current = true;
  }, [data.id, data.title, data.description]);

  async function draft(paths: string[]) {
    if (paths.length === 0) return;
    setDrafting(true);
    setAiProblem(null);
    const res = await requestAiDraft(data.id, paths);
    setDrafting(false);
    if (!res.ok) {
      setAiProblem(res.error.message);
      return;
    }
    setTitle(res.value.title);
    setDescription(res.value.description);
    if (res.value.categoryId) setCategoryId(res.value.categoryId);
    setAiDrafted(true);
    edited.current = false;
  }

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
      // A first draft writes itself; once the owner has typed, only "Write another draft" replaces their text.
      if (added.length > 0 && !edited.current) void draft([...items, ...added].map((i) => i.path));
      if (files.length > room) setProblem(`You can add up to ${limits.max} photos.`);
    } catch (err) {
      setProblem(PROBLEMS[err instanceof ImagePrepError ? err.problem : "upload"]);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  // "Make cover" moves a photo to the front; the first photo is the cover.
  const makeCover = (i: number) =>
    setItems((cur) => {
      const next = [...cur];
      const [x] = next.splice(i, 1);
      return x ? [x, ...next] : cur;
    });
  const full = items.length >= limits.max;
  // A saved title or description counts as a draft: the owner came back to a listing that already has text.
  const drafted = aiDrafted || Boolean(data.title || data.description);
  const pick = () => {
    if (!busy && !full) input.current?.click();
  };

  function submit() {
    if (items.length < limits.min) {
      setProblem(`Add at least ${limits.min} photo${limits.min === 1 ? "" : "s"}.`);
      return;
    }
    if (title.trim().length < 3) {
      setProblem("Add a title of at least 3 characters.");
      return;
    }
    carryText(data.id, { title, description, categoryId });
    void save("photos", { paths: items.map((i) => i.path), expectedUpdatedAt: data.updatedAt });
  }

  const why =
    items.length < limits.min
      ? `Add at least ${limits.min} photo${limits.min === 1 ? "" : "s"}`
      : drafting
        ? "Writing your draft…"
        : title.trim().length < 3
          ? "Add a title of at least a few words"
          : undefined;

  return (
    <StepShell
      title="Start with photos"
      description={`Add up to ${limits.max}. We'll use them to write a title and description you can edit.`}
      error={error}
      saving={saving}
      onSubmit={submit}
      why={why}
    >
      <div
        role="button"
        tabIndex={0}
        aria-describedby="drop-hint"
        aria-disabled={full || busy || undefined}
        onClick={pick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            pick();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void add(e.dataTransfer.files);
        }}
        className={cn(
          "cursor-pointer rounded-lg border-2 border-dashed border-input/50 bg-card px-5 py-7 text-center transition-colors hover:border-primary hover:bg-selected",
          over && "border-primary bg-selected",
          full && "opacity-60",
        )}
      >
        <div aria-hidden="true" className="mx-auto grid size-12 place-items-center rounded-full bg-selected text-primary">
          {busy ? <Spinner label="Uploading" /> : <Upload className="size-6" />}
        </div>
        <p className="mt-2 mb-0.5 text-title-lg tracking-normal text-foreground">
          {full
            ? `That's ${limits.max} photos, the most you can add`
            : items.length
              ? `Add more photos (${items.length} of ${limits.max})`
              : "Drop photos here or tap to choose"}
        </p>
        <Hint id="drop-hint">
          {typesText(limits.acceptedTypes)}, up to {Math.round(limits.maxBytes / (1024 * 1024))} MB each
        </Hint>
      </div>
      <input
        ref={input}
        id="photo-input"
        aria-label="Choose photos"
        type="file"
        multiple
        accept={limits.acceptedTypes.join(",")}
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => void add(e.target.files)}
      />
      {problem ? <ErrorText>{problem}</ErrorText> : null}

      {items.length > 0 ? (
        <ul className="mt-3.5 grid grid-cols-2 gap-2.5 split:grid-cols-4">
          {Array.from({ length: limits.max }, (_, i) => {
            const item = items[i];
            if (!item) {
              return (
                <li key={`empty-${i}`} className="aspect-square">
                  <button
                    type="button"
                    aria-label="Add a photo"
                    onClick={pick}
                    className="grid size-full cursor-pointer place-items-center rounded-md border border-dashed border-border text-headline-lg font-normal text-muted-foreground/60"
                  >
                    <span aria-hidden="true">+</span>
                  </button>
                </li>
              );
            }
            return (
              <li
                key={item.path}
                className="relative aspect-square overflow-hidden rounded-md border border-border bg-surface-high"
              >
                {item.url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed or blob URL
                  <img src={item.url} alt={`Photo ${i + 1}`} className="block size-full object-cover" />
                ) : null}
                {i === 0 ? (
                  <span className="absolute bottom-1.5 left-1.5 rounded-full bg-card px-2 py-0.5 text-label-sm font-semibold text-primary">
                    Cover
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Make photo ${i + 1} the cover`}
                    onClick={() => makeCover(i)}
                    className="absolute bottom-1.5 left-1.5 cursor-pointer rounded-full bg-card/90 px-2 py-0.75 text-label-sm whitespace-nowrap text-foreground"
                  >
                    Make cover
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => setItems((cur) => cur.filter((_, j) => j !== i))}
                  className="absolute top-1.5 right-1.5 grid size-8 cursor-pointer place-items-center rounded-full bg-foreground/70 text-white"
                >
                  <X aria-hidden="true" className="size-4.5" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {items.length > 0 ? (
        <Card className="mt-4">
          <section aria-labelledby="draft-heading" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="grid size-7 place-items-center rounded-sm bg-selected text-label-lg text-primary"
                >
                  ✦
                </span>
                <CardTitle id="draft-heading" className="mb-0">
                  Your draft
                </CardTitle>
              </div>
              <button
                type="button"
                className={ghostButton}
                disabled={busy || drafting}
                onClick={() => void draft(items.map((i) => i.path))}
              >
                {drafted ? "Write another draft" : "Write a draft"}
              </button>
            </div>
            {drafting ? (
              <div className="flex items-center gap-3 pt-4 pb-1 text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="size-5 animate-spin rounded-full border-3 border-surface-high border-t-primary"
                />
                <span role="status">Looking at your photos…</span>
              </div>
            ) : aiProblem ? (
              <Hint role="status" className="mt-2">
                {aiProblem}
              </Hint>
            ) : aiDrafted ? (
              <Hint className="mt-2">Written from your photos. Change anything that isn&apos;t right.</Hint>
            ) : null}
            <div className={drafting ? "hidden" : undefined}>
              <Field label="Title" required aside={<Count n={title.length} max={TITLE_MAX} />}>
                {(c) => (
                  <Input
                    {...c}
                    value={title}
                    maxLength={TITLE_MAX}
                    onChange={(e) => {
                      edited.current = true;
                      setTitle(e.target.value);
                    }}
                  />
                )}
              </Field>
              <Field label="Description" aside={<Count n={description.length} max={DESCRIPTION_MAX} />}>
                {(c) => (
                  <Textarea
                    {...c}
                    value={description}
                    maxLength={DESCRIPTION_MAX}
                    hideCount
                    className="min-h-28 resize-y"
                    onChange={(e) => {
                      edited.current = true;
                      setDescription(e.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
          </section>
        </Card>
      ) : null}
    </StepShell>
  );
}
