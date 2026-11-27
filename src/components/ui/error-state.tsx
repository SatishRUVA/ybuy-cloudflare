"use client";

import { CloudAlert, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { Button } from "./button";

type ErrorStateProps = {
  title?: React.ReactNode;
  description?: React.ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
};

/** Data-load failure with a retry action. Announced via role="alert". */
export function ErrorState({
  title = "Something went wrong",
  description = "We couldn't load this. Check your connection and try again.",
  onRetry,
  retrying = false,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-destructive/30 bg-card px-6 py-10 text-center",
        className,
      )}
    >
      <span className="flex size-12 items-center justify-center rounded-full bg-destructive-container text-destructive-foreground">
        <CloudAlert aria-hidden="true" className="size-6" />
      </span>
      <h2 className="text-title-lg text-foreground">{title}</h2>
      <p className="max-w-md text-body-md text-muted-foreground">{description}</p>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry} loading={retrying} className="mt-2">
          {retrying ? null : <RotateCw aria-hidden="true" />}
          Try again
        </Button>
      ) : null}
    </div>
  );
}
