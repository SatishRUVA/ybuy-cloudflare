// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Phase 11a: no server secret can reach a browser bundle. Walks the import graph (value imports
 * only; `import type` is erased) from every "use client" file and fails if it reaches a module that
 * is server-only: it imports "server-only", or reads a secret environment variable.
 */
const SRC = resolve(__dirname, "..", "..");
const SECRETS = /process\.env\.(SUPABASE_SERVICE_ROLE_KEY|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|STRIPE_CONNECT_WEBHOOK_SECRET|RESEND_API_KEY|CRON_SECRET)\b/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "fixtures" ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const all = files(SRC);
const source = new Map(all.map((f) => [f, readFileSync(f, "utf8")]));

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (source.has(c)) return c;
  }
  return null;
}

function valueImports(file: string): string[] {
  const text = source.get(file) ?? "";
  const out: string[] = [];
  const re = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s+["']([^"']+)["']/g;
  for (const m of text.matchAll(re)) {
    if (m[1]) continue;
    const spec = m[2] ?? m[3] ?? m[4];
    const r = spec ? resolveImport(file, spec) : null;
    if (r) out.push(r);
  }
  return out;
}

const isClient = (f: string) => /^\s*["']use client["']/.test(source.get(f) ?? "");
const isServerOnly = (f: string) => /import\s+["']server-only["']/.test(source.get(f) ?? "") || SECRETS.test(source.get(f) ?? "");

describe("client bundles", () => {
  it("never reach a server-only module", () => {
    // Guard against a vacuous pass: the scan must actually see both kinds of file.
    expect(all.filter(isClient).length).toBeGreaterThan(20);
    expect(all.filter(isServerOnly).length).toBeGreaterThan(5);
    const offenders: string[] = [];
    for (const entry of all.filter(isClient)) {
      const seen = new Set<string>([entry]);
      const queue: [string, string[]][] = [[entry, [entry]]];
      while (queue.length) {
        const [file, path] = queue.shift()!;
        if (file !== entry && isServerOnly(file)) {
          offenders.push(path.map((p) => relative(SRC, p)).join(" -> "));
          continue;
        }
        for (const next of valueImports(file)) {
          if (seen.has(next)) continue;
          seen.add(next);
          queue.push([next, [...path, next]]);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("secret environment variables are read only in server-only files", () => {
    const leaks = all.filter((f) => SECRETS.test(source.get(f) ?? "") && !/server-only/.test(source.get(f) ?? "") && !/env\.server\.ts$/.test(f));
    expect(leaks.map((f) => relative(SRC, f))).toEqual([]);
  });

  it("NEXT_PUBLIC variables never carry a secret name", () => {
    const bad = all.filter((f) => /NEXT_PUBLIC_[A-Z_]*(SECRET|SERVICE_ROLE|PRIVATE)/.test(source.get(f) ?? ""));
    expect(bad.map((f) => relative(SRC, f))).toEqual([]);
  });
});
