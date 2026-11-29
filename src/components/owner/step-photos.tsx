"use client";

import { ArrowLeft, ArrowRight, ImagePlus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { StepShell, type StepProps } from "@/components/owner/step-shell";
import { carryText, requestAiDraft, takeCarriedText } from "@/components/owner/wizard-client";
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

/**
 * Step 1: photos are compressed to WebP variants in the browser, uploaded, then committed. Once a
 * photo is up, the server drafts a title and description from them (AI); the owner edits freely,
 * can regenerate, or type everything themselves if the draft fails.
 */
export function StepPhotos({ data, config, error, saving, save, back }: StepProps) {
  const [items, setItems] = useState<Item[]>(data.photos);
  const [busy, setBusy] = useState(false);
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
      // A first draft writes itself; once the owner has typed, only Regenerate replaces their text.
      if (added.length > 0 && !edited.current) void draft([...items, ...added].map((i) => i.path));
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
    if (title.trim().length < 3) {
      setProblem("Add a title of at least 3 characters.");
      return;
    }
    carryText(data.id, { title, description, categoryId });
    void save("photos", { paths: items.map((i) => i.path), expectedUpdatedAt: data.updatedAt });
  }

  return (
    <StepShell
      title="Add photos"
      description={`Add ${limits.min}–${limits.max} photos. The first one is the cover. We'll draft a title and description from them.`}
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
            aria-label="Choose photos"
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
      {items.length > 0 ? (
        <section aria-labelledby="draft-heading" className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h3 id="draft-heading" className="text-title-md text-foreground">
                Title and description
              </h3>
              {aiDrafted ? (
                <p className="inline-flex items-center gap-1.5 text-label-md text-primary">
                  <Sparkles aria-hidden="true" className="size-4" />
                  AI draft - please review
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={drafting}
              disabled={busy}
              onClick={() => void draft(items.map((i) => i.path))}
            >
              <RefreshCw aria-hidden="true" />
              {aiDrafted ? "Regenerate" : "Draft with AI"}
            </Button>
          </div>
          {drafting ? (
            <p className="flex items-center gap-2 text-body-md text-muted-foreground">
              <Spinner label="Writing a draft" />
              Writing a draft from your photos…
            </p>
          ) : null}
          {aiProblem ? (
            <p role="status" className="text-body-md text-muted-foreground">
              {aiProblem}
            </p>
          ) : null}
          <FormField label="Title" required>
            {(c) => (
              <Input
                {...c}
                value={title}
                maxLength={100}
                onChange={(e) => {
                  edited.current = true;
                  setTitle(e.target.value);
                }}
              />
            )}
          </FormField>
          <FormField label="Description" optional>
            {(c) => (
              <Textarea
                {...c}
                rows={5}
                value={description}
                maxLength={4000}
                onChange={(e) => {
                  edited.current = true;
                  setDescription(e.target.value);
                }}
              />
            )}
          </FormField>
        </section>
      ) : null}
    </StepShell>
  );
}
