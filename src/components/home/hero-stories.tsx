"use client";

import {
  Check,
  Drill,
  Pause,
  Play,
  Projector,
  SprayCan,
  Star,
  Tent,
  TrendingUp,
  Truck,
  type LucideIcon,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils/cn";

/** One card floating on a story photo. `badge` replaces the icon with big text (a PIN, an amount). */
type StoryCard = {
  icon?: LucideIcon;
  badge?: string;
  title: string;
  sub: string;
  tone?: "sage" | "sand";
};

type Story = {
  /** Tab label. */
  label: string;
  image: string;
  alt: string;
  /** Where the photo is anchored, so faces and products stay in frame. */
  position: string;
  /** Which corner the floating cards sit in. */
  side: "left" | "right";
  cards: StoryCard[];
  caption: string;
};

/** Rotates at the same speed as --animate-story-progress in globals.css. */
const STORY_MS = 6000;

const STORIES: Story[] = [
  {
    label: "Deck day",
    image: "/home/717c95bb42147d0af427d2c67d372a81.jpg",
    alt: "A man in a rain jacket power-washing the siding of a house",
    position: "object-[25%_30%]",
    side: "right",
    cards: [
      {
        icon: SprayCan,
        tone: "sand",
        title: "Pressure washer, Saturday",
        sub: "Dre W. · 0.8 mi · $28 / day",
      },
      { badge: "4821", title: "Picked up", sub: "PIN confirmed 10:04 AM" },
    ],
    caption: "Maya washed the whole house for $28, instead of buying a washer she'd use once.",
  },
  {
    label: "Backyard birthday",
    image: "/home/6cf70452feb7cfa9b8276e4efaaea4ca.jpg",
    alt: "Kids jumping in a yellow bounce house",
    position: "object-[50%_35%]",
    side: "right",
    cards: [
      { icon: Truck, title: "Delivered 9:40 AM", sub: "Bounce house, canopy, karaoke" },
      { icon: Check, title: "Picked up Sunday", sub: "One fee for both trips" },
    ],
    caption: "Priya's birthday party arrived at her door at 9:40 AM and left again the next morning.",
  },
  {
    label: "First campout",
    image: "/home/395ae0e106f6408fdbc8fbf79f63f572.jpg",
    alt: "Canvas bell tents in a desert campsite at dusk",
    position: "object-[50%_55%]",
    side: "left",
    cards: [
      { icon: Tent, title: "Tent and camp stove", sub: "Fri – Sun · $46 total" },
      { icon: Star, title: "Loved by four neighbors", sub: "5.0 from 12 rentals nearby" },
    ],
    caption: "The Hansens tried a weekend under canvas before spending a dollar on gear.",
  },
  {
    label: "Movie night",
    image: "/home/52e17158078b37ea2ee8a0b23f65dc8e.jpg",
    alt: "A backyard movie night under palm trees with a projector screen",
    position: "object-[50%_62%]",
    side: "left",
    cards: [
      { icon: TrendingUp, tone: "sand", title: "Top bid $32 / day", sub: "You're winning · closes Dec 23" },
      { icon: Projector, tone: "sand", title: "Outdoor projector", sub: "Dec 24 – 26 · pickup only" },
    ],
    caption: "Four neighbors wanted the projector for Christmas Eve. Jordan won it at $32 a day.",
  },
  {
    label: "Garage to income",
    image: "/home/c77ff906016ab661df82cecdb7d14840.jpg",
    alt: "A red cordless drill in a workshop",
    position: "object-[60%_50%]",
    side: "left",
    cards: [
      { icon: Drill, title: "Your listing is live", sub: "We wrote it from your photos" },
      { badge: "$96", title: "Paid out", sub: "This month, 8 rental days" },
    ],
    caption: "Sofia's drill used to sit in the garage. Now it pays for her weekend coffee.",
  },
];

function usePrefersReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduce(mq.matches);
    const onChange = () => setReduce(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduce;
}

const toneClasses = {
  sage: "bg-selected text-primary",
  sand: "bg-warning-container text-warning-foreground",
};

/**
 * "Real rentals from neighbors": photos of past rentals with the handoff details on top.
 * Auto-advances like a story reel; pausing (button, hover or reduced motion) stops it.
 */
export function HeroStories() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const reduce = usePrefersReducedMotion();
  // STORIES is a non-empty literal list; the index is always in range.
  const story = STORIES[index] ?? STORIES[0]!;

  useEffect(() => {
    if (paused || hovered || reduce) return;
    const timer = window.setTimeout(() => setIndex((i) => (i + 1) % STORIES.length), STORY_MS);
    return () => window.clearTimeout(timer);
  }, [index, paused, hovered, reduce]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (index + (e.key === "ArrowRight" ? 1 : -1) + STORIES.length) % STORIES.length;
    setIndex(next);
    document.getElementById(`home-story-tab-${next}`)?.focus();
  }

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <div className="flex items-center gap-2">
        <div role="tablist" aria-label="Neighbor stories" className="flex flex-1 gap-2">
          {STORIES.map((s, i) => (
            <button
              key={s.label}
              id={`home-story-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-controls="home-story-panel"
              tabIndex={i === index ? 0 : -1}
              onClick={() => setIndex(i)}
              onKeyDown={onKeyDown}
              className="min-h-11 min-w-0 flex-1 cursor-pointer border-0 bg-transparent px-0 pt-1.5 pb-1 text-left text-white"
            >
              <span className="block h-1 overflow-hidden rounded-full bg-white/20">
                <span
                  key={`${i}-${index}`}
                  className={cn(
                    "block h-full origin-left rounded-full bg-white",
                    i < index && "w-full",
                    i === index && "animate-story-progress",
                    i > index && "w-0",
                  )}
                />
              </span>
              <span
                className={cn(
                  "mt-2 block truncate text-label-md font-semibold",
                  i === index ? "opacity-100" : "opacity-60",
                )}
              >
                {s.label}
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full border border-white/25 text-white transition-colors hover:bg-white/10"
        >
          {paused ? <Play aria-hidden="true" className="size-4" /> : <Pause aria-hidden="true" className="size-4" />}
          <span className="sr-only">{paused ? "Play stories" : "Pause stories"}</span>
        </button>
      </div>

      <div
        id="home-story-panel"
        role="tabpanel"
        aria-labelledby={`home-story-tab-${index}`}
        tabIndex={0}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="relative h-[420px] overflow-hidden rounded-2xl shadow-story sm:h-[480px] lg:h-[560px]"
      >
        <div key={story.label} className="absolute inset-0">
          <Image
            src={story.image}
            alt={story.alt}
            fill
            sizes="(min-width: 1024px) 40vw, 100vw"
            priority={index === 0}
            unoptimized
            className={cn("animate-story-in object-cover", story.position)}
          />
          <div className="absolute inset-0 bg-linear-to-b from-foreground/10 via-transparent via-30% to-foreground/65" />

          <div
            className={cn(
              "absolute top-6 flex flex-col gap-3",
              story.side === "right" ? "right-6 items-end" : "left-6 items-start",
            )}
          >
            {story.cards.map((card, i) => (
              <div
                key={card.title}
                className={cn(
                  "hidden animate-float-in items-center gap-3 rounded-xl bg-card/95 px-3.5 py-3 shadow-float sm:flex",
                  i === 1 && "[animation-delay:350ms]",
                )}
              >
                {card.badge ? (
                  <span className="rounded-md bg-selected px-2.5 py-1.5 text-title-lg font-extrabold tracking-[0.14em] text-primary">
                    {card.badge}
                  </span>
                ) : card.icon ? (
                  <span
                    className={cn(
                      "grid size-10 shrink-0 place-items-center rounded-md",
                      toneClasses[card.tone ?? "sage"],
                    )}
                  >
                    <card.icon aria-hidden="true" className="size-5" />
                  </span>
                ) : null}
                <span className="text-label-md text-muted-foreground">
                  <strong className="block text-label-lg text-foreground">{card.title}</strong>
                  {card.sub}
                </span>
              </div>
            ))}
          </div>

          <p className="absolute inset-x-7 bottom-7 m-0 max-w-[26ch] text-headline-md font-bold text-white">
            {story.caption}
          </p>
        </div>
      </div>
    </div>
  );
}
