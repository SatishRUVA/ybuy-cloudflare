"use client";

import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { cn } from "@/lib/utils/cn";

export type FieldControlProps = {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
  "aria-required": true | undefined;
  "data-status": "success" | "warning" | undefined;
};

type FormFieldProps = {
  label: React.ReactNode;
  /** Helper text under the label. */
  hint?: React.ReactNode;
  /** Validation message; marks the control invalid and is read with it. */
  error?: string | undefined;
  /** Non-blocking caution, e.g. "Only 1 slot left in this window". */
  warning?: string | undefined;
  /** Positive confirmation, e.g. "Inside the delivery area". */
  success?: string | undefined;
  required?: boolean;
  /** Shows "Optional" next to the label (house style: mark optional fields, not required ones). */
  optional?: boolean;
  className?: string;
  /** Render the control with the wiring props (id, aria-describedby, aria-invalid). */
  children: (control: FieldControlProps) => React.ReactNode;
};

export function FormField({
  label,
  hint,
  error,
  warning,
  success,
  required,
  optional,
  className,
  children,
}: FormFieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const message = error ?? warning ?? success;
  const tone = error ? "error" : warning ? "warning" : success ? "success" : undefined;
  const errorId = message ? `${id}-message` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-label-md text-foreground">
        {label}
        {optional ? (
          <span className="ml-1 font-normal text-muted-foreground">(optional)</span>
        ) : null}
      </label>
      {hint ? (
        <p id={hintId} className="text-body-md text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {children({
        id,
        "aria-describedby": describedBy,
        "aria-invalid": error ? true : undefined,
        "aria-required": required ? true : undefined,
        "data-status": tone === "success" || tone === "warning" ? tone : undefined,
      })}
      {message && tone ? (
        <p
          id={errorId}
          className={cn(
            "flex items-start gap-1.5 text-body-md",
            tone === "error" && "text-destructive-foreground",
            tone === "warning" && "text-warning-foreground",
            tone === "success" && "text-success-foreground",
          )}
        >
          {tone === "error" ? (
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          ) : tone === "warning" ? (
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          ) : (
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          )}
          <span>
            {tone !== "success" ? (
              <>
                <span className="sr-only">{tone === "error" ? "Error:" : "Warning:"}</span>{" "}
              </>
            ) : null}
            {message}
          </span>
        </p>
      ) : null}
    </div>
  );
}
