import Link from "next/link";
import { isProtectedPath } from "@/lib/auth/routes";
import { Logo } from "./logo";
import { PageContainer } from "./page-container";

/**
 * Minimal footer. NOT IN STITCH (audit I9/L): designed from the system tokens for review.
 * Legal pages are a content gap (docs/api-gaps.md#content); Facebook Login review needs a privacy URL.
 */
const groups = [
  {
    heading: "Marketplace",
    links: [
      { href: "/search", label: "Browse rentals" },
      { href: "/bids", label: "Live bids" },
      { href: "/requests", label: "Request an item" },
      { href: "/owner/listings/new", label: "List an item" },
    ],
  },
  {
    heading: "Support",
    links: [
      { href: "/help", label: "Help center" },
      { href: "/safety", label: "Safety" },
      { href: "/help#security", label: "Security" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { href: "/legal/terms", label: "Terms" },
      { href: "/legal/privacy", label: "Privacy" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer data-site-footer className="mt-16 border-t border-border bg-surface-low">
      <PageContainer className="flex flex-col gap-8 py-10 md:flex-row md:justify-between">
        <div className="flex max-w-xs flex-col gap-2">
          <Logo />
          <p className="text-body-md text-muted-foreground">
            Rent what you need from verified neighbors. Transparent prices, refundable holds.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-8 sm:grid-cols-3">
          {groups.map((group) => (
            <nav key={group.heading} aria-label={group.heading}>
              <h2 className="text-label-md text-foreground">{group.heading}</h2>
              <ul className="mt-2 flex flex-col">
                {group.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      prefetch={isProtectedPath(link.href) ? false : undefined}
                      className="inline-flex min-h-11 min-w-11 items-center text-body-md text-muted-foreground hover:text-primary hover:underline"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </PageContainer>
      <PageContainer className="border-t border-border py-4">
        <p className="text-label-sm text-muted-foreground">© {new Date().getFullYear()} YBuy</p>
      </PageContainer>
    </footer>
  );
}
