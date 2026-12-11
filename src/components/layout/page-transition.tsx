"use client";

import { AnimatePresence, motion, stagger, useAnimate } from "motion/react";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useReducedMotionPreference } from "@/lib/ui/motion";

export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const reducedMotion = useReducedMotionPreference();
  const [scope, animate] = useAnimate();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    if (reducedMotion) return;
    const frame = window.requestAnimationFrame(() => {
      const pageContent = scope.current?.firstElementChild;
      const elements = pageContent ? Array.from(pageContent.children) : [];
      if (elements.length > 0) {
        void animate(
          elements,
          { opacity: [0, 1], y: [10, 0] },
          { duration: 0.22, delay: stagger(0.04), ease: "easeOut" },
        );
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [animate, pathname, reducedMotion, scope]);

  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.div
        ref={scope}
        key={pathname}
        initial={reducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: "easeOut" }}
        className="min-w-0"
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
