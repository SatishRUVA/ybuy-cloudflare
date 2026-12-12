"use client";

import { motion } from "motion/react";
import { usePathname } from "next/navigation";
import { soft, useReducedMotionPreference } from "@/lib/ui/motion";

export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const reducedMotion = useReducedMotionPreference();

  return (
    <motion.div
      key={pathname}
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={reducedMotion ? { duration: 0 } : soft}
      className="min-w-0"
    >
      {children}
    </motion.div>
  );
}
