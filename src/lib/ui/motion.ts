"use client";

import { createContext, useContext } from "react";
import { useReducedMotion as useMotionReducedMotion } from "motion/react";

export const CustomerMotionContext = createContext(false);

export const snappy = { type: "spring", stiffness: 420, damping: 34 } as const;
export const soft = { type: "spring", stiffness: 220, damping: 24 } as const;

export function useCustomerMotion() {
  return useContext(CustomerMotionContext);
}

export function useReducedMotionPreference() {
  return useMotionReducedMotion() !== false;
}
