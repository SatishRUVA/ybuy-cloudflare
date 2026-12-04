"use client";

import {
  Bike,
  Camera,
  CookingPot,
  Leaf,
  Music,
  Pencil,
  PartyPopper,
  RefreshCw,
  Sparkles,
  Tag,
  Tent,
  Video,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { Card, ErrorText, Field, ghostButton } from "@/components/owner/wizard-ui";
import { centsToDollars, dollarsToCents, requestAiDraft } from "@/components/owner/wizard-client";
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
const DESCRIPTION_MIN = 10;

/** Line icon per category, matched on the category name; anything else gets a tag. */
const CATEGORY_ICONS: [RegExp, LucideIcon][] = [
  [/tool/i, Wrench],
  [/outdoor|camp/i, Tent],
  [/party|event/i, PartyPopper],
  [/photo|video|camera/i, Video],
  [/kitchen|cook/i, CookingPot],
  [/sport|fitness|bike/i, Bike],
  [/garden|yard|lawn/i, Leaf],
  [/music|audio/i, Music],
];
export const categoryIcon = (name: string | undefined): LucideIcon =>
  CATEGORY_ICONS.find(([re]) => re.test(name ?? ""))?.[1] ?? Tag;

const Count = ({ n, max }: { n: number; max: number }) => (
  <span className="text-label-md font-normal text-muted-foreground tabular-nums">
    {n}/{max}
  </span>
);

/**
 * Screen 1 (Item): photos, the AI-written title, description and category, and the item's value.
 * Photos are compressed to WebP variants in the browser and uploaded. After the first upload the
 * server drafts the text from the photos; the owner sees it as a read-only card with Edit and
 * Regenerate. Submitting hands over two saves: photos, then basics.
 */
export function StepItem({ data, config, error, saving, save, preview }: StepProps) {
  const { photos: limits } = config;
  const [items, setItems] = useState<Item[]>(data.photos);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState(data.title);
  const [description, setDescription] = useState(data.description);
  const [categoryId, setCategoryId] = useState<string>(data.categoryId ?? "");
  const [value, setValue] = useState(data.itemValueCents ? centsToDollars(data.itemValueCents) : "");
  const hasText = Boolean(data.title || data.description);
  const [ai, setAi] = useState<"idle" | "run" | "done" | "fail">(hasText ? "done" : "idle");
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [fromAi, setFromAi] = useState(false);
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(window.matchMedia?.("(pointer: coarse)").matches ?? false), []);
  const [tried, setTried] = useState(false);

  const category = config.categories.find((c) => c.id === categoryId);
  const cents = dollarsToCents(value);

  useEffect(() => {
    preview({
      coverUrl: items[0]?.url ?? null,
      title: ai === "run" ? "" : title.trim(),
      categoryName: category?.name ?? null,
    });
  }, [items, title, ai, category, preview]);

  async function draft(paths: string[]) {
    if (paths.length === 0) return;
    setAi("run");
    setAiNote(null);
    const res = await requestAiDraft(data.id, paths);
    if (!res.ok) {
      setAi("fail");
      setAiNote(res.error.message);
      setEditing(true);
      return;
    }
    setTitle(res.value.title);
    setDescription(res.value.description);
    if (res.value.categoryId) setCategoryId(res.value.categoryId);
    setAi("done");
    setFromAi(true);
    setEditing(false);
  }

  async function add(list: FileList | null) {
    if (!list || list.length === 0) return;
    setProblem(null);
    setBusy(true);
    const first = items.length === 0;
    try {
      const supabase = await loadSupabaseBrowserClient();
      if (!supabase) throw new ImagePrepError("unreadable");
      const room = limits.max - items.length;
      const added: Item[] = [];
      for (const file of Array.from(list).slice(0, Math.max(room, 0))) {
        const key = `${config.ownerId}/${data.id}/${crypto.randomUUID()}`;
        let local: string | null = null;
        for (const width of IMAGE_VARIANT_WIDTHS) {
          const blob = await prepareListingPhoto(file, limits, width);
          if (width === IMAGE_VARIANT_WIDTHS[1] || (!local && width === IMAGE_VARIANT_WIDTHS[0]))
            local = URL.createObjectURL(blob);
          const { error: upErr } = await supabase.storage.from("listing-photos").upload(`${key}/w${width}.webp`, blob, {
            contentType: blob.type,
            cacheControl: "31536000",
            upsert: false,
          });
          if (upErr) throw new Error("upload");
        }
        added.push({ path: key, url: local });
      }
      const all = [...items, ...added];
      setItems(all);
      // The first photo starts a draft automatically; after that only Regenerate replaces the text.
      if (added.length > 0 && first && !title && !description) void draft(all.map((i) => i.path));
      if (list.length > room) setProblem(`You can add up to ${limits.max} photos.`);
    } catch (err) {
      setProblem(PROBLEMS[err instanceof ImagePrepError ? err.problem : "upload"]);
    } finally {
      setBusy(false);
      if (files.current) files.current.value = "";
      if (camera.current) camera.current.value = "";
    }
  }

  const makeCover = (i: number) =>
    setItems((cur) => {
      const next = [...cur];
      const [x] = next.splice(i, 1);
      return x ? [x, ...next] : cur;
    });

  const problems: Record<string, string> = {};
  if (items.length < limits.min) problems.photos = `Add at least ${limits.min} photo${limits.min === 1 ? "" : "s"}`;
  if (title.trim().length < 3) problems.title = "Add a title of at least a few words";
  if (description.trim().length < DESCRIPTION_MIN) problems.description = "Add a short description";
  if (!categoryId) problems.category = "Choose a category";
  if (cents == null || cents < 100) problems.value = "Enter roughly what it would cost to replace";
  const why = ai === "run" ? "Writing your listing…" : Object.values(problems)[0];

  function submit() {
    setTried(true);
    if (ai === "run") return;
    if (problems.title || problems.description || problems.category) setEditing(true);
    if (Object.keys(problems).length > 0 || cents == null) return;
    void save("photos", { paths: items.map((i) => i.path), expectedUpdatedAt: data.updatedAt });
    void save("basics", {
      title: title.trim(),
      description: description.trim(),
      categoryId,
      itemValueCents: cents,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  const e = (k: string) => (tried ? problems[k] : undefined);
  const full = items.length >= limits.max;
  const pick = () => !busy && !full && files.current?.click();
  const CatIcon = categoryIcon(category?.name);

  return (
    <StepShell title="Item" error={error} saving={saving} onSubmit={submit} why={why} saves={2}>
      {/* Photos */}
      <Card>
        <div className="mb-3 flex items-center gap-2.5">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-sm bg-selected text-primary">
            <Camera className="size-4.5" />
          </span>
          <h2 className="text-title-lg tracking-normal text-foreground">Photos</h2>
          <span className="ml-auto text-body-md text-muted-foreground">
            {items.length ? `${items.length} of ${limits.max}` : `Up to ${limits.max}`}
          </span>
        </div>
        <div
          className="grid aspect-video grid-cols-3 grid-rows-3 gap-2.5 max-xs:aspect-3/2"
          onDragOver={(ev) => {
            ev.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(ev) => {
            ev.preventDefault();
            setOver(false);
            void add(ev.dataTransfer.files);
          }}
        >
          {Array.from({ length: limits.max }, (_, i) => {
            const item = items[i];
            const cover = i === 0;
            const span = cover ? "col-span-2 row-span-3" : "";
            if (item) {
              return (
                <div key={item.path} className={cn("group relative overflow-hidden rounded-md bg-surface-high", span)}>
                  {item.url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- signed or blob URL
                    <img src={item.url} alt={`Photo ${i + 1}${cover ? ", cover" : ""}`} className="block size-full object-cover" />
                  ) : null}
                  {cover ? (
                    <span className="absolute top-2 left-2 rounded-full bg-card px-2.5 py-0.5 text-label-sm font-semibold text-foreground">
                      Cover
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => makeCover(i)}
                      className="absolute bottom-1.5 left-1.5 cursor-pointer rounded-full bg-card/95 px-2 py-0.5 text-label-sm whitespace-nowrap text-foreground opacity-100 transition-opacity split:opacity-0 split:group-focus-within:opacity-100 split:group-hover:opacity-100"
                    >
                      Set as cover
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove photo ${i + 1}`}
                    onClick={() => setItems((cur) => cur.filter((_, j) => j !== i))}
                    className="absolute top-1.5 right-1.5 grid size-8 cursor-pointer place-items-center rounded-full bg-foreground/65 text-white opacity-100 transition-opacity split:opacity-0 split:group-focus-within:opacity-100 split:group-hover:opacity-100"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              );
            }
            if (i === items.length) {
              if (cover) {
                return (
                  <div
                    key="add"
                    className={cn(
                      "grid place-items-center rounded-md border-2 border-dashed border-input/50 bg-surface-low p-4 text-center transition-colors",
                      over && "border-primary bg-selected",
                      span,
                    )}
                  >
                    <div className="flex flex-col items-center gap-2">
                      {busy ? <Spinner label="Uploading" /> : <Camera aria-hidden="true" className="size-9 text-muted-foreground" strokeWidth={1.5} />}
                      <p className="text-label-lg text-foreground">Add photos</p>
                      <p className="text-body-md text-muted-foreground">
                        {touch ? "Take a picture or choose from your photos" : "Drop them here or choose files"}
                      </p>
                      <div className="mt-1 flex flex-wrap justify-center gap-2">
                        {touch ? (
                          <button type="button" className={ghostButton} disabled={busy} onClick={() => camera.current?.click()}>
                            Take photo
                          </button>
                        ) : null}
                        <button type="button" className={ghostButton} disabled={busy} onClick={pick}>
                          Choose photos
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }
              return (
                <button
                  key="add"
                  type="button"
                  aria-label="Add a photo"
                  onClick={pick}
                  disabled={busy}
                  className={cn(
                    "grid cursor-pointer place-items-center rounded-md border border-dashed border-input/50 bg-surface-low text-headline-md font-normal text-muted-foreground/70 hover:border-primary",
                    over && "border-primary bg-selected",
                  )}
                >
                  {busy ? <Spinner label="Uploading" /> : <span aria-hidden="true">+</span>}
                </button>
              );
            }
            return <div key={`empty-${i}`} aria-hidden="true" className={cn("rounded-md bg-surface-low/70", span)} />;
          })}
        </div>
        <input
          ref={files}
          aria-label="Choose photos"
          type="file"
          multiple
          accept={limits.acceptedTypes.join(",")}
          className="sr-only"
          tabIndex={-1}
          onChange={(ev) => void add(ev.target.files)}
        />
        <input
          ref={camera}
          aria-label="Take a photo"
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          tabIndex={-1}
          onChange={(ev) => void add(ev.target.files)}
        />
        {problem ? <ErrorText>{problem}</ErrorText> : e("photos") ? <ErrorText>{e("photos")}.</ErrorText> : null}
      </Card>

      {/* Listing details: AI draft card, or the fields while editing */}
      <Card>
        <div className="mb-3 flex items-center gap-2.5">
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-sm bg-selected text-primary">
            <Sparkles className="size-4.5" />
          </span>
          <h2 className="text-title-lg tracking-normal text-foreground">Listing details</h2>
        </div>
        <div aria-live="polite">
          {items.length === 0 && ai === "idle" && !editing ? (
            <p className="flex items-center gap-3 rounded-md bg-surface-low px-4 py-4 text-body-md text-muted-foreground">
              <Sparkles aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />
              Add a photo and we&apos;ll write the title and description.
            </p>
          ) : ai === "run" ? (
            <div aria-busy="true" className="rounded-md border border-border p-4">
              <p className="mb-3 flex items-center gap-2 text-label-md text-primary">
                <Spinner label="Reading your photo" />
                <span aria-hidden="true">Reading your photo…</span>
              </p>
              <div className="h-5 w-2/3 animate-pulse rounded-sm bg-surface-high" />
              <div className="mt-3 h-3.5 w-full animate-pulse rounded-sm bg-surface-high" />
              <div className="mt-2 h-3.5 w-5/6 animate-pulse rounded-sm bg-surface-high" />
              <div className="mt-4 h-7 w-28 animate-pulse rounded-full bg-surface-high" />
            </div>
          ) : !editing ? (
            <div className="overflow-hidden rounded-md border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-low px-4 py-2">
                <span className="flex items-center gap-1.5 text-label-md text-primary">
                  <Sparkles aria-hidden="true" className="size-3.5" />
                  {fromAi ? "Draft by AI" : "Your listing"}
                </span>
                <span className="flex gap-1">
                  <button type="button" className={cn(ghostButton, "border-0 bg-transparent text-foreground")} onClick={() => setEditing(true)}>
                    <Pencil aria-hidden="true" className="size-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    className={cn(ghostButton, "border-0 bg-transparent text-foreground")}
                    disabled={busy || items.length === 0}
                    onClick={() => void draft(items.map((i) => i.path))}
                  >
                    <RefreshCw aria-hidden="true" className="size-3.5" /> Regenerate
                  </button>
                </span>
              </div>
              <dl className="m-0">
                <div className="flex flex-col gap-1 px-4 py-3.5 split:flex-row split:gap-3.5">
                  <dt className="shrink-0 text-label-md font-normal text-muted-foreground split:w-26 split:pt-0.5">Title</dt>
                  <dd className="m-0 text-title-md text-foreground">{title || "—"}</dd>
                </div>
                <div className="flex flex-col gap-1 border-t border-border px-4 py-3.5 split:flex-row split:gap-3.5">
                  <dt className="shrink-0 text-label-md font-normal text-muted-foreground split:w-26 split:pt-0.5">Description</dt>
                  <dd className="m-0 text-body-md whitespace-pre-line text-foreground">{description || "—"}</dd>
                </div>
                <div className="flex flex-col gap-1 border-t border-border px-4 py-3.5 split:flex-row split:gap-3.5">
                  <dt className="shrink-0 text-label-md font-normal text-muted-foreground split:w-26 split:pt-0.5">Category</dt>
                  <dd className="m-0">
                    {category ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-low px-3 py-1 text-label-md text-foreground">
                        <CatIcon aria-hidden="true" className="size-4 text-primary" strokeWidth={1.75} />
                        {category.name}
                      </span>
                    ) : (
                      <span className="text-label-md text-destructive">Not set</span>
                    )}
                  </dd>
                </div>
              </dl>
            </div>
          ) : (
            <div>
              {ai === "fail" ? (
                <p role="status" className="mb-2 rounded-md bg-warning-container px-4 py-3 text-body-md text-warning-foreground">
                  {aiNote ?? "We couldn't read this photo."} Add the details below or try again.
                </p>
              ) : null}
              <Field
                className="mt-0"
                label="Title"
                required
                aside={<Count n={title.length} max={TITLE_MAX} />}
                error={e("title") ?? fieldError(error, ["invalid_title"])}
              >
                {(c) => <Input {...c} value={title} maxLength={TITLE_MAX} onChange={(ev) => setTitle(ev.target.value)} />}
              </Field>
              <Field
                label="Description"
                required
                aside={<Count n={description.length} max={DESCRIPTION_MAX} />}
                error={e("description") ?? fieldError(error, ["invalid_description"])}
              >
                {(c) => (
                  <Textarea
                    {...c}
                    value={description}
                    maxLength={DESCRIPTION_MAX}
                    hideCount
                    className="min-h-28 resize-y"
                    onChange={(ev) => setDescription(ev.target.value)}
                  />
                )}
              </Field>
              <div className="mt-4" role="radiogroup" aria-label="Category">
                <span className="text-label-lg text-foreground">Category</span>
                <div className="mt-1.5 grid grid-cols-2 gap-2 xs:grid-cols-4">
                  {config.categories.map((c) => {
                    const Icon = categoryIcon(c.name);
                    const on = c.id === categoryId;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => setCategoryId(c.id)}
                        className={cn(
                          "flex min-h-19 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2 py-3 text-center text-label-md text-foreground hover:border-input",
                          on && "border-primary bg-selected ring-1 ring-primary ring-inset",
                        )}
                      >
                        <Icon aria-hidden="true" className={cn("size-6", on ? "text-primary" : "text-muted-foreground")} strokeWidth={1.6} />
                        {c.name}
                      </button>
                    );
                  })}
                </div>
                {e("category") ?? fieldError(error, ["invalid_category"]) ? (
                  <ErrorText>{e("category") ?? error?.message}.</ErrorText>
                ) : null}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {title.trim().length >= 3 && description.trim().length >= DESCRIPTION_MIN && categoryId ? (
                  <button type="button" className={cn(ghostButton, "border-foreground bg-foreground text-background")} onClick={() => setEditing(false)}>
                    Done
                  </button>
                ) : null}
                {items.length > 0 ? (
                  <button type="button" className={ghostButton} disabled={busy} onClick={() => void draft(items.map((i) => i.path))}>
                    <RefreshCw aria-hidden="true" className="size-3.5" /> Regenerate
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Value */}
      <Card>
        <Field
          className="mt-0 [&>div:last-of-type]:max-w-60"
          label="Replacement value"
          aside={<span className="text-label-md font-normal text-muted-foreground">Private</span>}
          hint={data.locks.itemValueLocked ? "The value is locked while this listing has upcoming bookings." : undefined}
          required
          error={e("value") ?? fieldError(error, ["invalid_value", "value_too_high", "locked_item_value"])}
        >
          {(c) => (
            <NumberInput {...c} kind="money" prefix="$" value={value} disabled={data.locks.itemValueLocked} onValueChange={setValue} />
          )}
        </Field>
      </Card>
    </StepShell>
  );
}
