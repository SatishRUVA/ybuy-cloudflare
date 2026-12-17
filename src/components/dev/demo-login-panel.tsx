// Marker proven absent from production builds by scripts/verify-dev-mock-guard.mjs.
export const DEMO_PANEL_MARKER = "ybuy-demo-login-do-not-ship";

/** Dev-only "Demo login" panel: plain links, no client code. */
export function DemoLoginPanel() {
  return (
    <details
      data-demo-marker={DEMO_PANEL_MARKER}
      className="fixed bottom-3 left-3 z-50 rounded-lg border border-border bg-card p-2 text-sm shadow-lg"
    >
      <summary className="cursor-pointer font-medium">Demo login</summary>
      <nav aria-label="Demo login" className="mt-2 flex flex-col gap-1">
        {/* Route handler, not a page: a plain anchor avoids client-side prefetching. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="rounded px-2 py-1 hover:bg-muted" href="/dev/demo-login?as=renter">
          Sign in as renter
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="rounded px-2 py-1 hover:bg-muted" href="/dev/demo-login?as=owner">
          Sign in as owner
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="rounded px-2 py-1 hover:bg-muted" href="/dev/demo-login?as=agent">
          Support agent
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="rounded px-2 py-1 hover:bg-muted" href="/dev/demo-login?as=supervisor">
          Support supervisor
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="rounded px-2 py-1 hover:bg-muted" href="/dev/demo-login?as=admin">
          Admin
        </a>
      </nav>
    </details>
  );
}
