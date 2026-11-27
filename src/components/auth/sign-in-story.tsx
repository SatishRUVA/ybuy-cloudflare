import { BookOpen, CalendarClock, MapPin, ShieldCheck, type LucideIcon } from "lucide-react";
import { StatusPill } from "@/components/ui/status-pill";

const points: { icon: LucideIcon; step: string; title: string; body: string }[] = [
  {
    icon: MapPin,
    step: "1. Borrow nearby",
    title: "Blocks away",
    body: "Furniture, cameras, tools and party gear from verified neighbors.",
  },
  {
    icon: CalendarClock,
    step: "2. Book a 3-hour slot",
    title: "Guaranteed windows",
    body: "Pick a pickup window or both-ways delivery at checkout.",
  },
  {
    icon: ShieldCheck,
    step: "3. PIN-verified handoff",
    title: "Safe exchanges",
    body: "Single-use PINs, condition photos and a refundable hold.",
  },
];

/** Left/bottom "YBuy story" panel of screen 00. Marketing copy only; no prices or live data. */
export function SignInStory() {
  return (
    <section aria-labelledby="story-title" className="flex flex-col gap-6">
      <StatusPill tone="info" icon={BookOpen} className="self-start">
        The YBuy story · Omaha, NE
      </StatusPill>
      <div className="flex flex-col gap-3">
        <h2 id="story-title" className="text-display-sm text-foreground lg:text-display-lg">
          Why buy what you only need for a weekend?
        </h2>
        <p className="max-w-xl text-body-lg text-muted-foreground">
          YBuy turns idle gear in Omaha garages and living rooms into a trusted neighborhood
          library. Rent what you need for a day, or earn from what you already own.
        </p>
      </div>
      <ul className="grid gap-3 md:grid-cols-3">
        {points.map(({ icon: Icon, step, title, body }) => (
          <li
            key={step}
            className="flex gap-4 rounded-xl border border-border bg-card p-4 md:flex-col md:gap-3"
          >
            <span className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-selected text-primary md:size-12">
              <Icon aria-hidden="true" className="size-6" />
            </span>
            <div className="flex flex-col gap-0.5">
              <p className="text-label-md text-primary">{step}</p>
              <h3 className="text-title-md text-foreground">{title}</h3>
              <p className="text-body-md text-muted-foreground">{body}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
