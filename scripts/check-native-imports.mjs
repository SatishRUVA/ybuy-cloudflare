// Fails if anything under src/ imports a native-only package (cannot be bundled into the Worker).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BANNED = ["sharp", "canvas", "better-sqlite3", "bcrypt", "argon2", "node-gyp", "@napi-rs/canvas", "libsql"];
const names = BANNED.map((b) => b.replace(/[/@.-]/g, (c) => "\\" + c)).join("|");
const re = new RegExp(String.raw`(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'](?:${names})(?:/[^"']*)?["']`);

const hits = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name)) {
      readFileSync(p, "utf8").split("\n").forEach((line, i) => {
        if (re.test(line)) hits.push(`${p}:${i + 1}: ${line.trim()}`);
      });
    }
  }
};
walk("src");
if (hits.length) {
  console.error("Native-only packages must not be imported from src/ (move to scripts/):\n" + hits.join("\n"));
  process.exit(1);
}
console.log("check-native-imports: ok");
