import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  // Separate output dir for scripts/verify-dev-mock-guard.mjs so it never clobbers .next.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    // Cloudflare Workers: no Next image optimizer at runtime. Photos are pre-sized at upload
    // (browser compression, see docs/phase-0-audit.md §4.2) and served through a custom loader.
    loader: "custom",
    loaderFile: "./src/lib/images/loader.ts",
  },
  // sharp is a native addon (scripts only); keep it and its binaries out of the server trace/Worker bundle.
  serverExternalPackages: ["sharp"],
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**/*", "node_modules/@img/**/*", "node_modules/.pnpm/sharp@*/**/*", "node_modules/.pnpm/@img+*/**/*"],
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "radix-ui"],
  },
};

export default nextConfig;

// Gives `next dev` access to Cloudflare bindings (wrangler.jsonc) during local development.
void initOpenNextCloudflareForDev();
