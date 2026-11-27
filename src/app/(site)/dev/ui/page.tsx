import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isDevUiEnabled } from "@/lib/env";
import { Gallery } from "./gallery";

export const metadata: Metadata = {
  title: "Component gallery",
  robots: { index: false, follow: false },
};

/** Dev-only gallery of tokens and base components (also hosts screen 14's states). */
export default function DevUiPage() {
  if (!isDevUiEnabled) notFound();
  return <Gallery />;
}
