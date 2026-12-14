import { CreditCard, Lock, MailCheck, ShieldCheck, Star } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

const STEPS = [
  {
    title: "Book the dates you need",
    body: "Pick the days that work. You see the full price, fees included, before you pay.",
  },
  {
    title: "Meet and swap PINs",
    body: "Choose a pickup time or delivery window. A PIN in the app confirms the handoff for both of you.",
  },
  {
    title: "Return it and review",
    body: "Hand it back the same way. Your security hold is released and you both leave a review.",
  },
];

const VISITOR_STEPS = [
  { title: "Find it nearby", body: "Browse rentals and choose the item and dates you need." },
  { title: "Book and pay on YBuy", body: "Review your booking and pay by card at checkout." },
  { title: "Pick up with a PIN", body: "Check the item and use your handoff PIN to confirm pickup." },
];

/** How renting works: three steps, no numbers that the database owns. */
export function HowItWorks({ signedOut = false }: { signedOut?: boolean }) {
  return (
    <section aria-labelledby="home-how-heading" className="flex flex-col gap-6">
      <h2 id="home-how-heading" className="text-headline-lg text-foreground">
        How renting works
      </h2>
      <ol className={signedOut ? "grid list-none grid-cols-1 gap-4 sm:grid-cols-3" : "grid list-none grid-cols-1 gap-7 sm:grid-cols-2 lg:grid-cols-3"}>
        {(signedOut ? VISITOR_STEPS : STEPS).map((step, i) => (
          <li key={step.title} className={signedOut ? "flex flex-col gap-2 rounded-xl border border-border bg-card p-5" : "flex flex-col gap-2.5 border-t-2 border-primary pt-4"}>
            <span className={signedOut ? "grid size-8 place-items-center rounded-full bg-accent-light text-label-lg font-bold text-accent-fill" : "text-label-lg font-bold text-primary"}>{i + 1}</span>
            <strong className="text-title-lg text-foreground">{step.title}</strong>
            <p className="text-label-lg font-normal text-muted-foreground">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

const EXAMPLE_ROWS = [
  { label: "Cordless drill at $12/day", value: "4 weekends" },
  { label: "Rented 2 days each time", value: "8 days" },
];

/**
 * Owner band: the "list an item" pitch. The example month is illustrative marketing copy
 * (same wording as the listing prototype), not a price the app reads.
 */
export function OwnerBand() {
  return (
    <section aria-labelledby="home-owner-heading">
      <div className="grid items-center gap-9 rounded-3xl bg-hero px-6 py-10 text-white lg:grid-cols-2 lg:px-11 lg:py-11">
        <div className="flex flex-col gap-4">
          <h2 id="home-owner-heading" className="text-display-lg font-extrabold text-white">
            Got a drill in the garage?
          </h2>
          <p className="max-w-[44ch] text-title-md text-hero-muted">
            Add a few photos and we&apos;ll write the listing for you. Publish in about five
            minutes, and get paid after every rental.
          </p>
          <div className="mt-1.5 flex flex-wrap gap-3">
            <Button
              asChild
              size="lg"
              className="rounded-full bg-white text-primary hover:bg-surface-low hover:text-primary-strong"
            >
              <Link href="/owner/listings/new">List an item</Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="secondary"
              className="rounded-full border-white/40 bg-transparent text-white hover:border-white hover:bg-white/10 hover:text-white"
            >
              <Link href="/help">How earning works</Link>
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-3.5 rounded-xl bg-primary-strong p-6">
          <span className="text-label-md text-hero-subtle">Example month</span>
          {EXAMPLE_ROWS.map((row) => (
            <div key={row.label} className="flex justify-between gap-4 text-title-md text-white">
              <span>{row.label}</span>
              <span>{row.value}</span>
            </div>
          ))}
          <div className="h-px bg-white/15" />
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-title-md text-white">You&apos;d get</span>
            <strong className="text-display-sm text-white">$96</strong>
          </div>
          <span className="text-label-sm text-hero-subtle">
            Renters pay the service fee on top. You keep your full price.
          </span>
        </div>
      </div>
    </section>
  );
}

const TRUST = [
  {
    icon: ShieldCheck,
    title: "Damage protection",
    body: "Add it at checkout and accidents are covered past a small deductible.",
  },
  {
    icon: Lock,
    title: "PIN handoffs",
    body: "Every pickup and return is confirmed in the app, with photos of the item.",
  },
  {
    icon: CreditCard,
    title: "Secure card payments",
    body: "Paid through Stripe. Owners never see your card details.",
  },
  {
    icon: Star,
    title: "Reviews both ways",
    body: "Renters and owners review each other. Reviews show once both are in.",
  },
];

const VISITOR_TRUST = [
  { icon: MailCheck, title: "Email verification", body: "Confirm your email when setting up your account." },
  { icon: CreditCard, title: "Card payments at checkout", body: "Owners receive payouts through Stripe." },
  { icon: ShieldCheck, title: "Optional damage protection", body: "See protection details in your quote when available." },
];

/** Why it's safe: four reassurances under the owner band. */
export function TrustRow({ signedOut = false }: { signedOut?: boolean }) {
  return (
    <section
      aria-label="Why it's safe"
      className={`grid grid-cols-1 gap-6 sm:grid-cols-2 ${signedOut ? "lg:grid-cols-3" : "lg:grid-cols-4"}`}
    >
      {(signedOut ? VISITOR_TRUST : TRUST).map(({ icon: Icon, title, body }) => (
        <div key={title} className="flex items-start gap-3.5">
          <span className="grid size-11 shrink-0 place-items-center rounded-md bg-selected text-primary">
            <Icon aria-hidden="true" className="size-5" />
          </span>
          <div>
            <strong className="text-title-md text-foreground">{title}</strong>
            <p className="mt-1 text-body-md text-muted-foreground">{body}</p>
          </div>
        </div>
      ))}
    </section>
  );
}
