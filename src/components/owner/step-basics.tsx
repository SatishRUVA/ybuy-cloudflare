"use client";

import { useState } from "react";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents } from "@/components/owner/wizard-client";
import { formatCents } from "@/lib/search/format";

const tierRange = (t: { minValueCents: number; maxValueCents: number | null }) =>
  t.maxValueCents == null
    ? `${formatCents(t.minValueCents)} and up`
    : `${formatCents(t.minValueCents)}–${formatCents(t.maxValueCents - 1)}`;

/** Step 1 (07 / 07a): title, description, category, estimated value. */
export function StepBasics({ data, config, error, saving, save }: StepProps) {
  const [title, setTitle] = useState(data.title);
  const [description, setDescription] = useState(data.description);
  const [categoryId, setCategoryId] = useState(data.categoryId ?? "");
  const [value, setValue] = useState(data.itemValueCents ? centsToDollars(data.itemValueCents) : "");
  const [local, setLocal] = useState<Record<string, string>>({});

  const cents = dollarsToCents(value);
  const tier = cents == null ? null : config.valueTiers.find(
    (t) => cents >= t.minValueCents && (t.maxValueCents == null || cents < t.maxValueCents),
  );

  function submit() {
    const next: Record<string, string> = {};
    if (title.trim().length < 3) next.title = "Add a title of at least 3 characters.";
    if (!categoryId) next.category = "Choose a category.";
    if (cents == null || cents < 100) next.value = "Enter the item's value in dollars.";
    setLocal(next);
    if (Object.keys(next).length > 0 || cents == null) return;
    void save("basics", {
      title,
      description,
      categoryId,
      itemValueCents: cents,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  return (
    <StepShell
      title="Item details"
      description="Tell renters what you're listing."
      error={error}
      saving={saving}
      onSubmit={submit}
    >
      <FormField label="Title" required error={local.title ?? fieldError(error, ["invalid_title"])}>
        {(c) => (
          <Input {...c} value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
        )}
      </FormField>
      <FormField
        label="Description"
        optional
        error={fieldError(error, ["invalid_description"])}
        hint="What's included, condition, anything renters should know."
      >
        {(c) => (
          <Textarea
            {...c}
            rows={5}
            value={description}
            maxLength={4000}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </FormField>
      <FormField
        label="Category"
        required
        error={local.category ?? fieldError(error, ["invalid_category"])}
      >
        {(c) => (
          <select
            {...c}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="min-h-12 w-full rounded-md border border-input bg-card px-3.5 text-body-lg text-foreground"
          >
            <option value="">Choose a category</option>
            {config.categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <FormField
        label="Estimated item value ($)"
        required
        hint={config.valueTiers.map((t) => `${tierRange(t)}: ${t.label.toLowerCase()}`).join(" · ")}
        error={
          local.value ??
          fieldError(error, ["invalid_value", "value_too_high", "locked_item_value"])
        }
        success={tier && tier.outcome !== "reject" ? tier.label : undefined}
        warning={tier?.outcome === "reject" ? "This value is above what we allow." : undefined}
      >
        {(c) => (
          <Input
            {...c}
            inputMode="decimal"
            value={value}
            disabled={data.locks.itemValueLocked}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </FormField>
      {data.locks.itemValueLocked ? (
        <p className="text-body-md text-muted-foreground">
          The value is locked while this listing has upcoming bookings.
        </p>
      ) : null}
    </StepShell>
  );
}
