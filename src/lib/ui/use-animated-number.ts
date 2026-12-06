"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";
function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => true);
}

export function useAnimatedNumber(value: number | undefined, fromZero = false) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(fromZero && !reduced ? 0 : value);
  const [animating, setAnimating] = useState(false);
  const current = useRef(display);
  const previous = useRef<number | undefined>(fromZero ? 0 : undefined);
  useEffect(() => {
    if (value === undefined) return;
    const last = previous.current;
    previous.current = value;
    if (reduced || last === undefined) {
      current.current = value;
      setDisplay(value);
      setAnimating(false);
      return;
    }
    if (last === value) return;
    const target = value;
    const from = current.current ?? last;
    const start = performance.now();
    let frame = 0;
    setAnimating(true);
    function tick(now: number) {
      const progress = Math.min((now - start) / 800, 1);
      current.current = Math.round(from + (target - from) * progress);
      setDisplay(current.current);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else setAnimating(false);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);
  return { value: display, animating };
}
