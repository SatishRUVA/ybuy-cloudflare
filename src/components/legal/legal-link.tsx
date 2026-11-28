"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { LEGAL, LEGAL_DOCS, type LegalDoc } from "@/lib/legal/content";
import { cn } from "@/lib/utils/cn";
import { LegalSections } from "./legal-sections";

function docFromHref(href: string): LegalDoc | null {
  const m = /^\/legal\/([a-z]+)\/?$/.exec(href);
  const name = m?.[1];
  return name && (LEGAL_DOCS as readonly string[]).includes(name) ? (name as LegalDoc) : null;
}

/**
 * Link to a legal document. Opens the text in a popup (Close button, Esc) with an "Open in new tab"
 * action. A configured external URL, or an unknown path, stays a normal link.
 */
export function LegalLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const doc = docFromHref(href);
  const style = cn("underline underline-offset-2 hover:text-primary", className);
  if (!doc) {
    return (
      <Link href={href} className={style}>
        {children}
      </Link>
    );
  }
  return (
    <>
      <a
        href={href}
        className={style}
        onClick={(e) => {
          // Let ctrl/cmd/shift/middle clicks open the page normally.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={LEGAL[doc].title}
          className="md:max-w-2xl"
          footer={
            <>
              <Button asChild variant="secondary">
                <a href={href} target="_blank" rel="noopener noreferrer">
                  Open in new tab
                  <ExternalLink aria-hidden="true" className="size-4" />
                </a>
              </Button>
              <DialogClose asChild>
                <Button>Close</Button>
              </DialogClose>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <LegalSections doc={doc} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
