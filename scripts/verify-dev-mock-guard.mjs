#!/usr/bin/env node
// Proves the dev-only mock session cannot be enabled in a production build: builds with
// NEXT_PUBLIC_DEV_MOCK_SESSION=1 into a separate dist dir, then fails if the mock's marker string
// appears anywhere in the output (client chunks, server bundles or middleware).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const MARKER = "ybuy-dev-mock-session-do-not-ship";
const DIST = ".next-guard";

rmSync(DIST, { recursive: true, force: true });
const build = spawnSync("pnpm", ["exec", "next", "build"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: {
    ...process.env,
    NODE_ENV: "production",
    NEXT_PUBLIC_DEV_MOCK_SESSION: "1",
    NEXT_DIST_DIR: DIST,
    NEXT_TELEMETRY_DISABLED: "1",
  },
});
if (build.error || build.status !== 0) {
  console.error(
    `✗ verify-dev-mock-guard: production build failed (${build.error?.message ?? `exit ${build.status}`}).`,
  );
  process.exit(build.status || 1);
}

const hits = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "cache") walk(p);
    } else if (
      /\.(js|mjs|cjs|json|html|rsc|body)$/.test(name) &&
      readFileSync(p, "utf8").includes(MARKER)
    ) {
      hits.push(p);
    }
  }
})(DIST);

if (!existsSync(DIST)) {
  console.error("verify-dev-mock-guard: build output missing");
  process.exit(1);
}
rmSync(DIST, { recursive: true, force: true });
if (hits.length) {
  console.error(`✗ Dev mock session leaked into the production build:\n  ${hits.join("\n  ")}`);
  process.exit(1);
}
console.log("✓ Production build with NEXT_PUBLIC_DEV_MOCK_SESSION=1 contains no dev mock session.");
