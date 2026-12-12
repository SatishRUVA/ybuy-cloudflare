"use client";

import { motion } from "motion/react";
import { useReducedMotionPreference } from "@/lib/ui/motion";

export function SuccessCheck({ className }: { className?: string }) {
  const reducedMotion = useReducedMotionPreference();
  return (
    <motion.svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <circle cx="12" cy="12" r="10" />
      <motion.path
        d="m8 12 2.5 2.5L16 9"
        initial={reducedMotion ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.15 }}
      />
    </motion.svg>
  );
}
