import { cn } from "@/lib/utils/cn";

/**
 * Mobile sticky CTA bar (Book, Continue to payment, Place bid…). Below lg it is fixed to the
 * bottom with the upward sheet shadow; from lg it renders inline (pages put it in the right rail).
 * Routes using it hide the bottom nav (nav-config HIDE_BOTTOM_NAV).
 */
export function StickyActionBar({
  children,
  className,
  label = "Actions",
}: {
  children: React.ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <>
      <div aria-hidden="true" className="h-24 lg:hidden" />
      <section
        aria-label={label}
        className={cn(
          "fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card px-4 pt-3 pb-safe-3 shadow-sheet",
          "lg:static lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none",
          className,
        )}
      >
        {children}
      </section>
    </>
  );
}
