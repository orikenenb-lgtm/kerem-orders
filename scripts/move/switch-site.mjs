// Points the site at another Supabase project: every file that names the old
// one, in one go. The way back is the same command with the old values, and not
// `git revert`: the site then takes the sessions back as well.
//
//   node scripts/move/switch-site.mjs <ref> <publishable key> <region> [--sql-key <key>] [--write]
//   node scripts/move/switch-site.mjs abcdefghijklmnopqrst sb_publishable_... eu-central-1
//
// Without --write it only shows what it would change. All values are public.
// --sql-key: the key inside the SQL files that call the edge functions, when it
// is not the publishable one (the same key that move.copy_schema() got).
// Run the checks of landing/ afterwards. Runbook: docs/performance/MOVE-TO-FRANKFURT.md

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const write = args.includes("--write");
const at = args.indexOf("--sql-key");
const sqlKeyArg = at >= 0 ? args.splice(at, 2)[1] : undefined;
const [ref, key, region] = args.filter((a) => a !== "--write");
const enumName = (r) => r.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(""); // eu-central-1 -> EuCentral1, as in FunctionRegion
if (!/^[a-z]{20}$/.test(ref ?? "") || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key ?? "") || !/^[a-z]+-[a-z]+-\d$/.test(region ?? "")) {
  console.error("usage: node scripts/move/switch-site.mjs <ref> <publishable key> <region> [--sql-key <key>] [--write]");
  process.exit(2);
}

const everything = [];
function walk(dir) {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", "out", "pimg", ".pimg-cache", "test-results"].includes(f.name)) continue;
    const p = join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(tsx?|mjs|js|json|css|html|txt|ya?ml|md|example)$/.test(f.name)) everything.push(p);
  }
}
walk(join(root, "landing"));
walk(join(root, ".github/workflows"));
// Re-applied by hand one day, these must not call the closed project.
const sqlFiles = ["supabase/2026-09-orient-cron.sql", "supabase/2026-12-inventory-server-sync.sql", "supabase/2026-12-quotes.sql"].map((f) => join(root, f));
everything.push(...sqlFiles, join(root, "supabase/config.toml"), join(root, "scripts/diagnose-images.mjs"));

const texts = new Map(everything.map((p) => [p, readFileSync(p, "utf8")]));

// What the site uses now. Two different answers would mean that somebody
// already changed one place and forgot another.
const site = [...texts].filter(([p]) => /^landing[\\/](lib|app)[\\/]/.test(relative(root, p))).map(([, text]) => text).join("\n");
const only = (pattern, what) => {
  const found = [...new Set([...site.matchAll(pattern)].map((m) => m[1]))];
  if (found.length !== 1) throw new Error(`${what}: expected one in landing/lib and landing/app, found ${found.length} (${found.join(", ")}). Do it by hand.`);
  return found[0];
};
const oldRef = only(/https:\/\/([a-z]{20})\.supabase\.co/g, "the project");
const oldKey = only(/(sb_publishable_[A-Za-z0-9_-]+)/g, "the public key");
if (oldRef === ref) throw new Error("the site points there already");
const enums = [...new Set([...site.matchAll(/FunctionRegion\.([A-Z][A-Za-z0-9]+)/g)].map((m) => m[1]))]; // the old way to write it
const oldRegion = enums.length === 1 ? enums[0].replace(/([a-z])([A-Z])/g, "$1-$2").replace(/([a-z])(\d)$/, "$1-$2").toLowerCase() : only(/"([a-z]{2}-[a-z]+-\d)"/g, "the region of the quotes function");
const address = join(root, "landing/lib/supabaseUrl.ts"), FORMER = /(\bFORMER_REF\b[^=\n]*=\s*)(null|"[a-z]{20}")/;
if (!FORMER.test(texts.get(address) ?? "")) throw new Error("landing/lib/supabaseUrl.ts has no FORMER_REF (docs/performance/ROCKET.md, section 16): everybody would have to sign in again");

const JWT = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
let changed = 0;
for (const [p, before] of texts) {
  let after = before.replaceAll(oldRef, ref).replaceAll(oldKey, key).replaceAll(`FunctionRegion.${enumName(oldRegion)}`, `FunctionRegion.${enumName(region)}`).replaceAll(`"${oldRegion}"`, `"${region}"`);
  if (sqlFiles.includes(p)) after = after.replace(JWT, sqlKeyArg ?? key).replace(/sb_publishable_[A-Za-z0-9_-]+/g, sqlKeyArg ?? key);
  // The name of the project is also in the name of the stored session: the site
  // looks for one of the former project, so nobody has to sign in again.
  if (p === address) after = after.replace(FORMER, `$1"${oldRef}"`);
  if (after === before) continue;
  changed++;
  const lines = after.split("\n").filter((l, i) => l !== before.split("\n")[i]).length;
  console.log(`${write ? "changed" : "would change"}  ${relative(root, p)}  (${lines} line${lines === 1 ? "" : "s"})`);
  if (write) writeFileSync(p, after);
}
console.log(`${oldRef} (${oldRegion}) -> ${ref} (${region}): ${changed} files${write ? "" : ". Nothing was written: add --write"}`);
