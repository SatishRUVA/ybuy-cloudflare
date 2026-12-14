"use client";

import { useEffect, useRef } from "react";

const COLORS = ["primary", "accent", "secondary", "selected", "warning-container", "accent-fill"];
const MS = 3200;

/** A short burst of confetti from both sides. Draws nothing when the visitor prefers reduced motion. */
export function Confetti() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = canvas.current;
    if (!c || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const styles = getComputedStyle(c);
    const colors = COLORS.map((color) => styles.getPropertyValue(`--color-${color}`).trim());
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.scale(dpr, dpr);
    const parts = Array.from({ length: 160 }, (_, i) => {
      const left = i % 2 === 0;
      return {
        x: left ? -10 : w + 10,
        y: h * 0.55 + Math.random() * 80,
        vx: (left ? 1 : -1) * (6 + Math.random() * 8),
        vy: -(10 + Math.random() * 9),
        w: 6 + Math.random() * 6,
        h: 8 + Math.random() * 8,
        r: Math.random() * 6,
        vr: (Math.random() - 0.5) * 0.35,
        color: colors[i % colors.length]!,
      };
    });
    const t0 = performance.now();
    let raf = 0;
    const frame = (t: number) => {
      const age = t - t0;
      ctx.clearRect(0, 0, w, h);
      for (const p of parts) {
        p.vy += 0.32;
        p.vx *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - age / MS);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
        ctx.restore();
      }
      if (age < MS) raf = requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, w, h);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvas} aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 size-full" />;
}
