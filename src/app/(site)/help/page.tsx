import type { Metadata } from "next";
import Link from "next/link";
import { ContactForm } from "@/components/help/contact-form";
import { DisputeFlow } from "@/components/help/dispute-flow";
import { HelpHeader } from "@/components/help/help-header";
import { YourRequests } from "@/components/help/your-requests";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { PageContainer } from "@/components/layout/page-container";
import { FAQ } from "@/lib/help/faq";
import { loadCustomerHelp } from "@/lib/help/requests";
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
  const { data: booking } = user && bookingId && db
    ? await db.from("bookings").select("public_code").eq("id", bookingId).maybeSingle()
    : { data: null };
  const bookingCode = typeof booking?.public_code === "string" ? booking.public_code : null;
  const help = user && db ? await loadCustomerHelp(db) : null;
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <HelpHeader />
      <Link href="/safety" className="flex min-h-16 items-center gap-4 rounded-lg border border-border bg-card p-4 text-foreground hover:bg-surface-low">
        <ShieldCheck aria-hidden="true" className="size-6 text-primary" />
        <span className="flex-1"><span className="block text-title-md">Safety center</span><span className="text-body-sm text-muted-foreground">Meeting safely, protection, reporting and blocking</span></span>
        <ChevronRight aria-hidden="true" className="size-5" />
      </Link>
      {help ? <YourRequests requests={help.tickets} /> : null}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section id="dispute" aria-labelledby="dispute-h" className="scroll-mt-24 rounded-lg border border-border bg-card p-4">
          <h2 id="dispute-h" className="mb-3 text-title-lg text-foreground">Booking problems and disputes</h2>
          <DisputeFlow bookingId={bookingId} bookingCode={bookingCode} signedIn={Boolean(user)} />
        </section>
        <section id="contact" aria-labelledby="contact-h" className="flex scroll-mt-24 flex-col gap-3 rounded-lg border border-border bg-card p-4">
          <h2 id="contact-h" className="text-title-lg text-foreground">{bookingId ? "Report a problem" : "New request"}</h2>
          {typeof supportEmail === "string" && supportEmail ? (
            <p className="text-body-md text-muted-foreground">
              Email us at <a href={`mailto:${supportEmail}`} className="text-primary hover:underline">{supportEmail}</a> or use the form.
            </p>
          ) : null}
          <ContactForm bookingId={user ? bookingId : undefined} signedOut={!user} />
        </section>
      </div>
      <nav aria-label="Help topics" className="flex flex-wrap gap-2">
        {FAQ.map((s) => (
          <Link key={s.id} href={`#${s.id}`} className="inline-flex min-h-11 min-w-11 items-center rounded-full border border-border px-3 py-2 text-label-lg hover:border-primary">
            {s.title}
          </Link>
        ))}
        <Link href="#dispute" className="inline-flex min-h-11 min-w-11 items-center rounded-full border border-border px-3 py-2 text-label-lg hover:border-primary">
          My cases
        </Link>
        <Link href="#contact" className="inline-flex min-h-11 min-w-11 items-center rounded-full border border-border px-3 py-2 text-label-lg hover:border-primary">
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
    </PageContainer>
  );
}
