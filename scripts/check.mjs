// Summary-only quality runner. Full output goes to .logs/<step>.log.
// Usage: node scripts/check.mjs [e2e]
import { spawn } from "node:child_process";
import { mkdirSync, createWriteStream, readFileSync } from "node:fs";

const mode = process.argv[2] === "e2e" ? "e2e" : "default";
const MAX_LINES = 20;

const steps =
  mode === "e2e"
    ? [
        { name: "build", args: ["build:e2e"], errors: /error|failed/i },
        { name: "e2e", args: ["q:e2e"], counts: true },
      ]
    : [
        { name: "types", args: ["q:types"], errors: /error TS/ },
        { name: "lint", args: ["q:lint"], errors: /error/ },
        { name: "unit", args: ["q:unit"], counts: true },
        { name: "guard", args: ["test:guard"] },
        { name: "classes", args: ["lint:classes"] },
      ];

mkdirSync(".logs", { recursive: true });

function run(step) {
  return new Promise((resolve) => {
    const log = createWriteStream(`.logs/${step.name}.log`);
    const child = spawn(`pnpm ${step.args.join(" ")}`, {
      shell: true,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: "1" },
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on("error", (e) => {
      log.end(String(e));
      resolve(1);
    });
    child.on("close", (code) => log.end(() => resolve(code ?? 1)));
  });
}

// Pull a failure excerpt: first MAX_LINES lines starting at the first error-like line.
function excerpt(step) {
  const lines = readFileSync(`.logs/${step.name}.log`, "utf8")
    .split(/\r?\n/)
    .filter((l) => !/\[WebServer\]/.test(l));
  if (step.name === "e2e") {
    // Playwright: failing test titles are lines like "  1) [desktop] › file:69:1 › title",
    // each followed by its error block.
    const out = [];
    lines.forEach((l, idx) => {
      if (!/^\s*\d+\)\s+\[?.*›/.test(l)) return;
      out.push(l.trim());
      let n = 0;
      for (let j = idx + 1; j < lines.length && n < 4; j++) {
        if (/^\s*\d+\)\s+\[?.*›/.test(lines[j])) break;
        if (lines[j].trim()) {
          out.push(`    ${lines[j].trim()}`);
          n++;
        }
      }
    });
    if (out.length) return out.slice(0, MAX_LINES * 2);
  }
  const re = step.errors ?? /error|fail|✗|×|FAIL/i;
  let i = lines.findIndex((l) => re.test(l));
  if (i < 0) i = 0;
  return lines.slice(i, i + MAX_LINES).filter((l) => l.trim());
}

function counts(step) {
  const text = readFileSync(`.logs/${step.name}.log`, "utf8");
  const pick = (re) => text.match(re)?.[1];
  const passed = pick(/(\d+)\s+passed/);
  const failed = pick(/(\d+)\s+failed/);
  if (!passed && !failed) return "";
  return ` (${passed ?? 0} passed, ${failed ?? 0} failed)`;
}

let failed = false;
for (const step of steps) {
  const t0 = Date.now();
  const code = await run(step);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const extra = step.counts ? counts(step) : "";
  if (code === 0) {
    console.log(`PASS ${step.name}${extra} ${secs}s`);
  } else {
    failed = true;
    console.log(`FAIL ${step.name}${extra} ${secs}s -> .logs/${step.name}.log`);
    for (const l of excerpt(step)) console.log(`  ${l}`);
    // e2e build failure makes the test step meaningless
    if (step.name === "build") break;
  }
}
process.exit(failed ? 1 : 0);
