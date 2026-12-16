"use client";

import { LogOut, Menu, Shield, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DetailPanel } from "./detail-panel";
import { GlobalSearch } from "./global-search";
import { PORTAL_NAV, portalHome, portalLabel, portalSubtitle, type PortalId, type PortalNavItem } from "./portal-nav";
import { hasRole, roleLabel } from "@/lib/staff/roles";
import type { StaffSession } from "@/lib/api/staff-auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils/cn";

type PortalShellProps = {
  portal: PortalId;
  session: StaffSession | null;
  children: ReactNode;
};

/** Shared shell for /admin and /control: sidebar, global search, account menu and states. */
export function PortalShell({ portal, session, children }: PortalShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileNav, setMobileNav] = useState(false);
  const [pending, setPending] = useState<PortalNavItem | null>(null);
  const other = portal === "admin" ? "control" : "admin";

  async function signOut() {
    const supabase = getSupabaseBrowserClient();
    if (supabase) await supabase.auth.signOut();
    router.replace(`/${portal}/sign-in`);
  }

  function navList(onNavigate?: () => void) {
    let section: string | undefined;
    return PORTAL_NAV[portal].filter((item) => hasRole(session?.role, item.minRole)).map((item) => {
      const heading = item.section && item.section !== section ? item.section : null;
      section = item.section ?? section;
      const active = item.href ? pathname === item.href : false;
      const content = (
        <>
          <item.icon aria-hidden="true" className="size-5 shrink-0" />
          <span className="truncate">{item.label}</span>
        </>
      );
      return (
        <div key={item.key}>
          {heading ? (
            <p className="mb-2 mt-6 px-3 text-label-sm uppercase tracking-wide text-muted-foreground">
              {heading}
            </p>
          ) : null}
          {item.href ? (
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-md px-3 text-label-md text-muted-foreground hover:bg-surface-low hover:text-foreground",
                active && "bg-selected text-selected-foreground",
              )}
            >
              {content}
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => {
                onNavigate?.();
                setPending(item);
              }}
              className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-label-md text-muted-foreground hover:bg-surface-low hover:text-foreground"
            >
              {content}
            </button>
          )}
        </div>
      );
    });
  }

  return (
    <div
      data-portal={portal}
      className="flex min-h-dvh flex-col bg-background text-foreground"
    >
      <div className="flex flex-1">
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-border bg-card px-4 py-6 lg:flex">
          <Link href={portalHome(portal, session?.role)} className="mb-6 flex items-center gap-2 px-3">
            {portal === "control" ? (
              <ShieldCheck aria-hidden="true" className="size-6 text-primary" />
            ) : (
              <Shield aria-hidden="true" className="size-6 text-primary" />
            )}
            <span>
              <span className="block text-label-lg text-foreground">{portalLabel(portal)}</span>
              <span className="block text-body-sm text-muted-foreground">{portalSubtitle(portal)}</span>
            </span>
          </Link>
          <nav aria-label={`${portalLabel(portal)} sections`} className="flex-1 overflow-y-auto">
            {navList()}
          </nav>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b border-border bg-card/95 px-4 py-3 backdrop-blur md:px-6">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileNav(true)}
              className="inline-flex size-11 items-center justify-center rounded-md text-foreground hover:bg-surface-low lg:hidden"
            >
              <Menu aria-hidden="true" className="size-5" />
            </button>
            <div className="order-3 w-full md:order-none md:w-auto md:flex-1">
              <GlobalSearch compact />
            </div>
            {portal === "admin" && session?.role !== "super_admin" ? null : (
              <Link
                href={`/${other}`}
                className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-label-md hover:border-primary hover:text-primary"
              >
                {other === "control" ? "Control center" : "Admin portal"}
              </Link>
            )}
            {session ? (
              <div className="flex items-center gap-2">
                <span className="hidden text-right sm:block">
                  <span className="block text-label-md">{session.email ?? "Staff member"}</span>
                  <span className="block text-body-sm text-muted-foreground">
                    {roleLabel(session.role)}
                  </span>
                </span>
                <Button variant="ghost" size="sm" onClick={() => void signOut()} aria-label="Sign out">
                  <LogOut aria-hidden="true" className="size-5" />
                </Button>
              </div>
            ) : null}
          </header>
          <main className="flex-1 p-4 md:p-6 lg:p-8">{children}</main>
        </div>
      </div>

      {mobileNav ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => setMobileNav(false)}
            className="absolute inset-0 bg-foreground/30"
          />
          <nav
            aria-label={`${portalLabel(portal)} sections`}
            className="relative flex h-full w-72 flex-col overflow-y-auto border-r border-border bg-card px-4 py-6"
          >
            <button
              type="button"
              onClick={() => setMobileNav(false)}
              aria-label="Close navigation"
              className="mb-4 inline-flex size-11 items-center justify-center self-end rounded-md hover:bg-surface-low"
            >
              <X aria-hidden="true" className="size-5" />
            </button>
            {navList(() => setMobileNav(false))}
          </nav>
        </div>
      ) : null}

      <DetailPanel
        open={pending !== null}
        title={pending?.label ?? ""}
        subtitle="Module preview"
        onClose={() => setPending(null)}
        actions={<Button onClick={() => setPending(null)}>Close</Button>}
      >
        <p className="text-body-md text-muted-foreground">
          This section is part of the staff portal roadmap. Records and actions appear here when
          their sub-phase is enabled.
        </p>
      </DetailPanel>
    </div>
  );
}
