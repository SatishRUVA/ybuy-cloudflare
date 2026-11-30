/** Hidden until keyboard focus; focus-visible (not focus:) keeps it hidden on mouse clicks and
 * route changes. It sits above the header without taking layout space when revealed. */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only z-50 rounded-full bg-primary text-label-md text-primary-foreground shadow-raised focus-visible:not-sr-only focus-visible:fixed focus-visible:top-3 focus-visible:left-3 focus-visible:px-4 focus-visible:py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
    >
      Skip to main content
    </a>
  );
}
