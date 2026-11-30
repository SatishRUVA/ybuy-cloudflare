"use client";

import { useEffect, useState } from "react";
import { NumberInput } from "@/components/ui/number-input";
import { Choice } from "@/components/owner/choice";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { Card, CardTitle, ErrorText, Field, Hint } from "@/components/owner/wizard-ui";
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
      title="A couple of details"
      description="These help renters find your item and keep it protected."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      {tried && problems.title ? <ErrorText className="mb-4">{problems.title}</ErrorText> : null}
      <Card>
        <CardTitle>What kind of item is it?</CardTitle>
        <Hint>Pick the closest match.</Hint>
        <Choice
          variant="tile"
          label="Category"
          value={categoryId}
          onChange={setCategoryId}
          options={config.categories.map((cat) => ({ value: cat.id, label: cat.name }))}
        />
        {(tried ? problems.category : undefined) ?? fieldError(error, ["invalid_category"]) ? (
          <ErrorText>{(tried ? problems.category : undefined) ?? error?.message}</ErrorText>
        ) : null}
      </Card>
      <Card>
        <Field
          className="mt-0 [&>div:last-of-type]:max-w-60"
          hintAbove
          label={<span className="text-title-lg tracking-normal">What&apos;s it worth today?</span>}
          hint={
            data.locks.itemValueLocked
              ? "The value is locked while this listing has upcoming bookings."
              : "Roughly what it would cost to replace. Renters don't see this."
          }
          required
          error={
            (tried ? problems.value : undefined) ??
            fieldError(error, ["invalid_value", "value_too_high", "locked_item_value"])
          }
        >
          {(c) => (
            <NumberInput
              {...c}
              kind="money"
              prefix="$"
              value={value}
              disabled={data.locks.itemValueLocked}
              onValueChange={setValue}
            />
          )}
        </Field>
      </Card>
    </StepShell>
  );
}
