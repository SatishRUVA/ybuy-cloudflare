import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "supabase/tests/**/*.test.ts"],
    css: false,
    hookTimeout: 60_000,
    // Concurrent PGlite suites overload Windows and cause unrelated UI test timeouts.
    ...(process.platform === "win32" ? { maxWorkers: 2 } : {}),
  },
});
