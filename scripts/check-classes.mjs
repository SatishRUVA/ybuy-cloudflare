#!/usr/bin/env node
// Quality gate: no arbitrary Tailwind *values* (w-[13px], text-[#123], p-[calc(…)]) and no raw hex
// colours in components. Arbitrary *variants* (data-[state=on]:, [&_svg]:) are allowed.
// Exceptions need a token or @utility in src/app/globals.css instead.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../src", import.meta.url));
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx|ts)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
  }
})(ROOT);

/** Last segment after variant colons, ignoring colons inside [...] */
function utilityOf(token) {
  let depth = 0;
  let last = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) last = i + 1;
  }
  return token.slice(last);
}

const problems = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const strings = src.match(/"[^"\n]*"|`[^`]*`/g) ?? [];
  for (const raw of strings) {
    for (const token of raw.slice(1, -1).split(/\s+/)) {
      if (!token.includes("[")) continue;
      const util = utilityOf(token);
      if (/^[a-z0-9!-]+-\[[^\]]+\]$/.test(util) || /^\[[a-z-]+:[^\]]+\]$/.test(util)) {
        problems.push(`${file.replace(ROOT, "src")}: arbitrary value "${token}"`);
      }
    }
  }
  const hex = src.match(/#[0-9a-fA-F]{6}\b/g);
  if (hex && !file.endsWith("layout.tsx") && !file.replaceAll("\\", "/").includes("/dev/ui/")) {
    problems.push(`${file.replace(ROOT, "src")}: raw hex colour ${hex.join(", ")}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} class problem(s). Use design tokens or an @utility.`);
  process.exit(1);
}
console.log(`check-classes: ${files.length} files clean`);
