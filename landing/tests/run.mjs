// `npm test`: every tests/*.test.mjs in its own node, one after the other. Stops at the first one that fails.
//   node tests/run.mjs [part of a name]
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith(".test.mjs") && f.includes(process.argv[2] ?? "")).sort();
if (!files.length) {
  console.error(`no test file has "${process.argv[2]}" in its name`);
  process.exit(1);
}
for (const f of files) {
  const { status, signal } = spawnSync(process.execPath, [join(here, f)], { stdio: "inherit" });
  if (status !== 0) {
    console.error(`\n✗ tests/${f} failed${signal ? ` (${signal})` : ""}`);
    process.exit(1);
  }
}
console.log(`\n${files.length} test files passed`);
