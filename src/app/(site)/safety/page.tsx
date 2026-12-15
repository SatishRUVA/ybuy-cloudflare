import type { Metadata } from "next";
import Link from "next/link";
import { PageContainer } from "@/components/layout/page-container";
import { SAFETY } from "@/lib/help/safety";

export const metadata: Metadata = {
  title: "Safety",
  description: "Guidance for safer rentals and help when something goes wrong.",
};

export default function SafetyPage() {
  return (
    <PageContainer className="flex max-w-3xl flex-col gap-8 py-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-headline-lg text-foreground">Safety on YBuy</h1>
        <p className="text-body-lg text-muted-foreground">Practical steps for a safer rental.</p>
      </header>
      {SAFETY.map((section) => (
        <section key={section.id} aria-labelledby={`${section.id}-heading`} className="flex flex-col gap-3">
          <h2 id={`${section.id}-heading`} className="text-title-lg text-foreground">{section.title}</h2>
          {section.items.map((item) => (
            <div key={item.id} className="rounded-lg border border-border bg-card p-4">
              <h3 className="text-title-md text-foreground">{item.q}</h3>
              <p className="mt-2 text-body-md text-muted-foreground">{item.a}</p>
            </div>
          ))}
          {section.id === "something-wrong" ? (
            <Link href="/help#contact" className="inline-flex min-h-11 items-center self-start text-primary hover:underline">
              Contact support
            </Link>
          ) : null}
          {section.id === "report-block" ? (
            <Link href="/account?section=blocked" className="inline-flex min-h-11 items-center self-start text-primary hover:underline">
              Blocked people
            </Link>
          ) : null}
        </section>
      ))}
    </PageContainer>
  );
}
