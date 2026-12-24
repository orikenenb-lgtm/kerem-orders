// Runs docs/performance/MOVE-TO-FRANKFURT.md word for word on the two local
// clusters: every SQL line of parts 4 and 5, then the table of the way back.
// So a call that was renamed, or a step that is in the wrong place, is found
// here. Started by run.sh, which made the clusters and installed move.sql.
//
// Every line says on which side it runs: `statement;   -- NEW, some words`.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PORT = { OLD: process.env.OLD_PORT, NEW: process.env.NEW_PORT };
const sql = (side, text) => {
  try {
    return execFileSync(process.env.BIN + "/psql", ["-h", process.env.MOVE_TEST_DIR, "-p", PORT[side], "-U", "postgres", "-d", "postgres", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-c", text], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    return `${e.stdout}${e.stderr}`.trim();
  }
};

const doc = readFileSync(join(root, "docs/performance/MOVE-TO-FRANKFURT.md"), "utf8");
const steps = [];
let step = "", inSql = false, part = 0;
for (const line of doc.split("\n")) {
  if (/^## \d/.test(line)) part = Number(line.match(/\d+/)[0]);
  if (/^### [RC]\d/.test(line)) step = line.match(/[RC]\d+/)[0];
  if (/^\s*```/.test(line)) { inSql = /```sql/.test(line); continue; }
  if (inSql && (part === 4 || part === 5)) {
    const m = line.match(/^\s*(.+;)\s+-- (OLD and NEW|OLD|NEW)\b/);
    if (!m) throw new Error(`${step}: this line does not say on which side it runs: ${line}`);
    for (const side of m[2].split(" and ")) steps.push([step, side, m[1]]);
  }
  const way = line.match(/^\s*\| (W\d) \| main, (OLD|NEW) \| (.+) \| .+ \|$/);
  if (way) for (const [, code] of way[3].matchAll(/`(select [^`]+;)`/g)) steps.push([way[1], /on OLD/.test(way[3]) && /copy_data/.test(code) ? "OLD" : way[2], code]);
}
if (new Set(steps.map(([s]) => s)).size < 15) throw new Error("the runbook could not be read");

let verifier = "", bad = 0;
const local = (side, text) => text
  .replace("<verifier>", verifier).replaceAll("<KEY>", "sb_publishable_test-NEW_key").replaceAll("<PUB>", "sb_publishable_test-NEW_key").replace(/<public key of OLD>/g, "sb_publishable_test-OLD_key")
  .replace(/set_peer\('db\.(\w+)\.supabase\.co'\)/, () => `set_peer('127.0.0.1', ${PORT[side === "NEW" ? "OLD" : "NEW"]})`)
  .replace("move.freeze()", "move.freeze(p_wait => '0')");
// What must be in the answer; without an entry it only must not be an error.
const WANT = {
  "move.preflight()": (a) => a.split("\n").every((l) => l.split("|")[1] === "t") && a.split("\n").length === 9,
  "move.not_supported()": (a) => a === "", "move.guard()": (a) => a === "", "move.drain()": /^drained/, "move.freeze(": /^FROZEN/,
  "move.copy_schema(": /definitions copied/, "move.copy_data()": /\(all\)\|done/, "move.take_over()": /\nLIVE\|$/, "move.resume_sending()": /Quotes sending: t/,
  "move.check()": (a) => a.split("\n").every((l) => l.split("|")[1] === "t") && a.split("\n").length === 7, "move.probe_order()": /^ok: /,
  "move.probe('": (a) => a.split("\n").length === 22 && a.split("\n").every((l) => l.split("|")[1] === "t"),
};
let answers = {};
for (const [name, side, text] of steps) {
  if (/^create extension if not exists (http|pg_cron)/.test(text)) continue; // the stand-ins are there already
  if (/move\.http\('GET'/.test(text)) sql(side, "insert into extensions.http_answers (path, status, answer) values ('%/v1/move-files', 200, '{}')");
  if (/move\.probe\('/.test(text)) sql(side, readFileSync(join(root, "scripts/move/test/web-answers.sql"), "utf8"));
  if (/move\.check\(\)/.test(text)) { // what a person does between the steps, see R12 and R11
    sql(side, "select move.accept('extension intarray')");
    execFileSync(process.env.BIN + "/psql", ["-h", process.env.MOVE_TEST_DIR, "-p", PORT[side], "-U", "supabase_admin", "-d", "postgres", "-X", "-q", "-c",
      "insert into storage.objects (bucket_id, name, metadata) select 'product-photos', product_id || '/1795700000000.jpg', jsonb_build_object('size', 100000 + p.rivhit_id) from public.product_photos f join public.products p on p.id = f.product_id on conflict do nothing"]);
  }
  const answer = sql(side, local(side, text));
  if (/move\.new_password/.test(text)) verifier = answer;
  const [, want] = Object.entries(WANT).find(([k]) => local(side, text).includes(k)) ?? [];
  let ok = !/(^|\n)(psql: |)(ERROR|FATAL|error)/.test(answer) && (!want || (typeof want === "function" ? want(answer) : want.test(answer)));
  if (/from move\.answers\(\) a/.test(text)) { answers[side] = answer; ok &&= !answers.OLD || !answers.NEW || answers.OLD === answers.NEW; }
  if (!ok) { bad++; console.log(`${name} on ${side}: ${text}\n   ${answer.slice(0, 500)}`); }
}
const sides = sql("OLD", "select string_agg(what || '=' || here || '/' || there, ', ') from move.sides() where what in ('accepts writes', 'cron jobs on', 'has the Rivhit token')");
if (sides !== "accepts writes=true/false, cron jobs on=8/0, has the Rivhit token=true/false") { bad++; console.log("at the end: " + sides); }
console.log(bad ? `${bad} of ${steps.length} calls went wrong` : `runbook: all ${steps.length} calls work`);
