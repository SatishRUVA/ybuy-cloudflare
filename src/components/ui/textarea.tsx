import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils/cn";
import { fieldClasses } from "./input";

export function Textarea({ className, rows = 4, ...props }: ComponentPropsWithRef<"textarea">) {
  return <textarea rows={rows} className={cn(fieldClasses, "py-3", className)} {...props} />;
}
