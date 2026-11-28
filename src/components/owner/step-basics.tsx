"use client";

import { useEffect, useState } from "react";
import { Combobox } from "@/components/ui/combobox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents, takeCarriedText } from "@/components/owner/wizard-client";

const TOO_HIGH = "This item's value is above what we can list right now.";

/** Step 2 (07 / 07a): title and description (drafted on the photos step), category, item value. */
export function StepBasics({ data, config, error, saving, save }: StepProps) {
  const [title, setTitle] = useState(data.title);
  const [description, setDescription] = useState(data.description);
  const [categoryId, setCategoryId] = useState(data.categoryId ?? "");
  const [value, setValue] = useState(data.itemValueCents ? centsToDollars(data.itemValueCents) : "");
  const [local, setLocal] = useState<Record<string, string>>({});

  // Text from the photos step (AI draft or typed) fills whatever the saved listing doesn't have yet.
  useEffect(() => {
    const carried = takeCarriedText(data.id);
    if (!carried) return;
    if (!data.title) setTitle((t) => t || carried.title);
    if (!data.description) setDescription((d) => d || carried.description);
    if (!data.categoryId && carried.categoryId) setCategoryId((c) => c || carried.categoryId!);
  }, [data.id, data.title, data.description, data.categoryId]);

  const cents = dollarsToCents(value);
  const tier = cents == null ? null : config.valueTiers.find(
    (t) => cents >= t.minValueCents && (t.maxValueCents == null || cents < t.maxValueCents),
  );

  function submit() {
    const next: Record<string, string> = {};
    if (title.trim().length < 3) next.title = "Add a title of at least 3 characters.";
    if (!categoryId) next.category = "Choose a category.";
    if (cents == null || cents < 100) next.value = "Enter the item's value in dollars.";
    else if (tier?.outcome === "reject") next.value = TOO_HIGH;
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
          <Combobox
            {...c}
            value={categoryId}
            onValueChange={setCategoryId}
            placeholder="Choose a category"
            searchPlaceholder="Search categories"
            options={config.categories.map((cat) => ({ value: cat.id, label: cat.name }))}
          />
        )}
      </FormField>
      <FormField
        label="Item value ($)"
        required
        error={
          local.value ??
          fieldError(error, ["invalid_value", "value_too_high", "locked_item_value"])
        }
        warning={tier?.outcome === "reject" ? TOO_HIGH : undefined}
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
