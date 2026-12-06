#!/usr/bin/env node
// `pnpm demo`: e2e mock Supabase (+ mock Stripe) on 55321 and `next dev` on 3100, seeded with demo
// data. Works in Windows PowerShell. Ctrl+C stops both. Demo only; see docs/demo.md.
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { seed } from "./demo/seed.mjs";

const PORT = 3100;
const MOCK_PORT = 55321;
const APP = `http://localhost:${PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const children = [];

function stop() {
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    } else c.kill("SIGTERM");
  }
}
process.on("SIGINT", () => (stop(), process.exit(0)));
process.on("SIGTERM", () => (stop(), process.exit(0)));
process.on("exit", stop);

const common = { NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
const run = (name, args, env) => {
  const c = spawn(process.execPath, args, {
    stdio: "inherit",
    env: { ...process.env, ...common, ...env },
  });
  c.on("exit", (code) => {
    if (code) console.error(`demo: ${name} exited with code ${code}`);
    stop();
    process.exit(code ?? 0);
  });
  children.push(c);
};

run("mock supabase", ["e2e/mock-supabase/server.mjs"], {
  MOCK_SUPABASE_PORT: String(MOCK_PORT),
  MOCK_SERVICE_ROLE_KEY: "mock-service-role-key",
  MOCK_APP_URL: APP,
  MOCK_STRIPE_WEBHOOK_SECRET: "whsec_mock",
});

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${MOCK}/__mock/health`)).ok) break;
  } catch {
    // not up yet
  }
  if (i > 50) {
    console.error("demo: mock did not start");
    stop();
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 200));
}
await seed();

run("next dev", [nextBin, "dev", "-p", String(PORT)], {
  NEXT_PUBLIC_SUPABASE_URL: MOCK,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "mock-anon-key",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  NEXT_PUBLIC_SITE_URL: APP,
  NEXT_PUBLIC_DEMO_MODE: "1",
  NEXT_PUBLIC_DISABLE_HOME_PREFETCH: "1",
  SUPABASE_SERVICE_ROLE_KEY: "mock-service-role-key",
  STRIPE_SECRET_KEY: "sk_test_mock",
  STRIPE_WEBHOOK_SECRET: "whsec_mock",
  STRIPE_API_BASE: MOCK,
});
console.log(`\nYBuy demo: ${APP}  (mock Supabase + Stripe on ${MOCK}). Press Ctrl+C to stop.\n`);
