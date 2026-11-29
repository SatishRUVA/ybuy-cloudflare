"use client";

import { useEffect, useState } from "react";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/owner/choice";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents, takeCarriedText } from "@/components/owner/wizard-client";

/** Step 2: category and item value. Title and description live on the Photos step (AI draft) and are saved here with them. */
export function StepBasics({ data, config, error, saving, save, back, preview }: StepProps) {
  const [title, setTitle] = useState(data.title);
  const [description, setDescription] = useState(data.description);
  const [categoryId, setCategoryId] = useState(data.categoryId ?? "");
  const [value, setValue] = useState(data.itemValueCents ? centsToDollars(data.itemValueCents) : "");
  const [tried, setTried] = useState(false);

  // The photos step is the only place the text is edited; its latest text wins over what was saved.
  useEffect(() => {
    const carried = takeCarriedText(data.id);
    if (!carried) return;
    if (carried.title) setTitle(carried.title);
    if (carried.description || carried.title) setDescription(carried.description);
    if (!data.categoryId && carried.categoryId) setCategoryId((c) => c || carried.categoryId!);
  }, [data.id, data.categoryId]);

  const cents = dollarsToCents(value);
  const problems: Record<string, string> = {};
  if (title.trim().length < 3) problems.title = "Go back to Photos and add a title.";
  if (!categoryId) problems.category = "Pick a category.";
  if (cents == null || cents < 100) problems.value = "Enter roughly what it's worth.";
  const why = Object.values(problems)[0]?.replace(/\.$/, "");

  useEffect(() => {
    preview({
      title: title.trim(),
      categoryName: config.categories.find((c) => c.id === categoryId)?.name ?? null,
    });
  }, [title, categoryId, config.categories, preview]);

  function submit() {
    setTried(true);
    if (why || cents == null) return;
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
      title="About your item"
      description="Pick a category and tell us roughly what it's worth."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      {tried && problems.title ? (
        <p role="alert" className="text-body-md text-destructive">
          {problems.title}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <h3 className="text-title-md text-foreground">Category</h3>
        <Choice
          variant="card"
          label="Category"
          value={categoryId}
          onChange={setCategoryId}
          options={config.categories.map((cat) => ({ value: cat.id, label: cat.name }))}
        />
        {(tried ? problems.category : undefined) ?? fieldError(error, ["invalid_category"]) ? (
          <p role="alert" className="text-body-md text-destructive">
            {(tried ? problems.category : undefined) ?? error?.message}
          </p>
        ) : null}
      </div>
      <FormField
        label="What's it worth? ($)"
        required
        hint="Renters don't see this."
        error={
          (tried ? problems.value : undefined) ??
          fieldError(error, ["invalid_value", "value_too_high", "locked_item_value"])
        }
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
