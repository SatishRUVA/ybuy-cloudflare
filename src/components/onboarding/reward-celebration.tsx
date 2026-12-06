"use client";

import { Coins } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import type { SignupGrant } from "@/lib/api/rewards";
import { formatCents } from "@/lib/search/format";
import { useAnimatedNumber, useReducedMotion } from "@/lib/ui/use-animated-number";

type ParticleStyle = CSSProperties & { "--reward-x": string; "--reward-y": string; "--reward-rotate": string };

export function RewardCelebration({ grant, onContinue }: { grant: SignupGrant; onContinue: () => void }) {
  const reduced = useReducedMotion();
  const counter = useAnimatedNumber(grant.points, true);
  const [confetti, setConfetti] = useState(!reduced);
  const continueRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { continueRef.current?.focus(); }, []);
  useEffect(() => {
    if (reduced) { setConfetti(false); return; }
    const timer = window.setTimeout(() => setConfetti(false), 1400);
    return () => window.clearTimeout(timer);
  }, [reduced]);
  const dollars = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(grant.creditCents / 100);
  return (
    <div data-reward-celebration className="reward-celebration relative isolate overflow-hidden rounded-xl border border-primary/20 bg-success-container p-6 text-center">
      {confetti && !reduced ? (
        <div data-reward-confetti aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          {Array.from({ length: 16 }, (_, index) => {
            const angle = index * Math.PI / 8;
            const style: ParticleStyle = {
              "--reward-x": `${Math.cos(angle) * 120}px`,
              "--reward-y": `${Math.sin(angle) * 80 + 40}px`,
              "--reward-rotate": `${index * 75}deg`,
              animationDelay: `${index * 10}ms`,
            };
            return <span key={index} style={style} className="reward-confetti-particle" />;
          })}
        </div>
      ) : null}
      <span className="reward-coin mx-auto grid size-16 place-items-center rounded-full bg-warning-container text-warning-foreground">
        <Coins aria-hidden="true" className="size-9" />
      </span>
      <p aria-hidden="true" className="mt-3 text-display-lg font-semibold tabular-nums text-primary">+{counter.value}</p>
      <p aria-hidden="true" className="text-title-lg">points added</p>
      <p className="mt-2 text-body-lg">{formatCents(grant.creditCents).replace(/\.00$/, "")} rental credit, ready on your next booking</p>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {grant.points} points added. {dollars} dollars rental credit.
      </p>
      <Button ref={continueRef} className="mt-5" onClick={onContinue}>Continue</Button>
    </div>
  );
}
