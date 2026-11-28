import type { Metadata } from "next";
import Link from "next/link";
import { ContactForm } from "@/components/help/contact-form";
import { PageContainer } from "@/components/layout/page-container";
import { FAQ } from "@/lib/help/faq";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Help center",
  description: "Answers about renting, owning, payouts, safety and your account.",
};
export const dynamic = "force-dynamic";

/** FAQ plus the contact form. `?booking=<id>` opens it as "Report a problem" for that booking. */
export default async function HelpPage({ searchParams }: { searchParams: Promise<{ booking?: string }> }) {
  const sp = await searchParams;
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  const { data: supportEmail } = db ? await db.rpc("get_support_email") : { data: null };
  const bookingId = sp.booking && /^[0-9a-f-]{36}$/i.test(sp.booking) ? sp.booking : undefined;
  return (
    <PageContainer className="flex flex-col gap-10 py-8">
      <header>
        <h1 className="text-headline-lg text-foreground">Help center</h1>
        <p className="text-body-lg text-muted-foreground">Quick answers, and a way to reach us.</p>
      </header>
      <nav aria-label="Help topics" className="flex flex-wrap gap-2">
        {FAQ.map((s) => (
          <Link key={s.id} href={`#${s.id}`} className="rounded-full border border-border px-3 py-2 text-label-lg hover:border-primary">
            {s.title}
          </Link>
        ))}
        <Link href="#contact" className="rounded-full border border-border px-3 py-2 text-label-lg hover:border-primary">
          Contact us
        </Link>
      </nav>
      {FAQ.map((s) => (
        <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="flex scroll-mt-24 flex-col gap-3">
          <h2 id={`${s.id}-h`} className="text-title-lg text-foreground">
            {s.title}
          </h2>
          <div className="flex flex-col gap-2">
            {s.items.map((i) => (
              <details key={i.q} className="rounded-lg border border-border bg-card p-4">
                <summary className="min-h-6 cursor-pointer text-title-md text-foreground">{i.q}</summary>
                <p className="pt-2 text-body-md text-muted-foreground">{i.a}</p>
              </details>
            ))}
          </div>
        </section>
      ))}
      <section id="contact" aria-labelledby="contact-h" className="flex scroll-mt-24 flex-col gap-3">
        <h2 id="contact-h" className="text-title-lg text-foreground">
          {bookingId ? "Report a problem" : "Contact us"}
        </h2>
        {typeof supportEmail === "string" && supportEmail ? (
          <p className="text-body-md text-muted-foreground">
            Email us at{" "}
            <a href={`mailto:${supportEmail}`} className="text-primary hover:underline">
              {supportEmail}
            </a>{" "}
            or use the form.
          </p>
        ) : null}
        <ContactForm bookingId={user ? bookingId : undefined} signedOut={!user} />
      </section>
    </PageContainer>
  );
}
