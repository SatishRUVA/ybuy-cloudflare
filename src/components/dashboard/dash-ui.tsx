import { ChevronLeft, ChevronRight } from "lucide-react";
import { ReadyLink as Link } from "@/components/ui/ready-link";
import { ModeSwitch } from "@/components/layout/mode-switch";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { cn } from "@/lib/utils/cn";
import { pageCount } from "@/lib/dashboard/format";
import { PAGE_SIZE } from "@/lib/dashboard/schema";

export function DashHeader({ title, intro, showMode = true }: { title: string; intro?: string; showMode?: boolean }) {
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-headline-lg text-foreground">{title}</h1>
        {intro ? <p className="text-body-md text-muted-foreground">{intro}</p> : null}
      </div>
      {showMode ? <ModeSwitch className="self-start" /> : null}
    </div>
  );
}

export function Thumb({ path, alt = "", className }: { path: string | null; alt?: string; className?: string }) {
  return (
    <div className={cn("relative size-20 shrink-0 overflow-hidden rounded-md bg-surface-high sm:size-24", className)}>
      <ImageWithFallback src={path} alt={alt} fill sizes="96px" className="object-cover" />
    </div>
  );
}

/** Previous / next links with "Page x of y". Renders nothing for a single page. */
export function Pager({
  page,
  total,
  hrefFor,
}: {
  page: number;
  total: number;
  hrefFor: (page: number) => string;
}) {
  const pages = pageCount(total, PAGE_SIZE);
  if (pages <= 1) return null;
  const link = "inline-flex min-h-11 items-center gap-1 rounded-md px-3 text-label-lg";
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3 pt-2">
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} rel="prev" className={cn(link, "border border-border hover:border-primary")}>
          <ChevronLeft aria-hidden="true" className="size-5" />
          Previous
        </Link>
      ) : (
        <span />
      )}
      <span className="text-body-md text-muted-foreground">
        Page {page} of {pages}
      </span>
      {page < pages ? (
        <Link href={hrefFor(page + 1)} rel="next" className={cn(link, "border border-border hover:border-primary")}>
          Next
          <ChevronRight aria-hidden="true" className="size-5" />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

export const cardClass = "flex gap-4 rounded-lg border border-border bg-card p-4 shadow-card";
