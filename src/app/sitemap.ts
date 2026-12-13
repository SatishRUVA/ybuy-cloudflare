import type { MetadataRoute } from "next";
import { notFound } from "next/navigation";
import { LEGAL_DOCS } from "@/lib/legal/content";

export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  if (process.env.ALLOW_INDEXING !== "1") notFound();
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site) throw new Error("NEXT_PUBLIC_SITE_URL is required when indexing is enabled");
  return ["/", "/search", "/safety", "/help", ...LEGAL_DOCS.map((doc) => `/legal/${doc}`)]
    .map((path) => ({ url: new URL(path, site).toString() }));
}
