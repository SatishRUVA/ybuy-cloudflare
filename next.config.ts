import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Separate output dir for scripts/verify-dev-mock-guard.mjs so it never clobbers .next.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    // Photos are pre-sized at upload (browser compression, see docs/phase-0-audit.md §4.2) and served
    // through a custom loader, so Vercel's image optimizer (and its Hobby quota) is not used.
    loader: "custom",
    loaderFile: "./src/lib/images/loader.ts",
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "radix-ui"],
  },
};

export default nextConfig;
