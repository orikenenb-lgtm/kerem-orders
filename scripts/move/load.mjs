// Prints one SQL statement that fetches files of scripts/move from GitHub into
// a database and runs them there. So nobody copies 80 KB by hand, and the
// checksum proves that the database got the text that was tested.
//
//   node scripts/move/load.mjs move.sql answers.sql      (then give the output to the SQL tool)
//
// The commit must be pushed. The database needs the extension http.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const uncommitted = process.argv.includes("--uncommitted"); // for the tests
const files = process.argv.slice(2).filter((a) => a !== "--uncommitted");
if (!files.length || !files.every((f) => /^[a-z-]+\.sql$/.test(f))) {
  console.error("usage: node scripts/move/load.mjs <file.sql> ...");
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { cwd: here, encoding: "utf8", maxBuffer: 1e8 });
const commit = uncommitted ? "0".repeat(40) : git("rev-parse", "HEAD").trim();
const rows = files.map((f) => {
  const onDisk = readFileSync(join(here, f), "utf8");
  if (!uncommitted && git("show", `HEAD:./${f}`) !== onDisk) throw new Error(`${f} is not committed as it is on the disk`);
  return `('${f}', '${createHash("sha256").update(onDisk).digest("hex")}')`;
});

console.log(`do $load$
declare f record; v text; v_http text;
begin
  select n.nspname into v_http from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'http';
  for f in select * from (values ${rows.join(", ")}) x(name, sum) loop
    execute format('select content from %I.http_get(%L)', coalesce(v_http, 'extensions'), 'https://raw.githubusercontent.com/orikenenb-lgtm/kerem-orders/${commit}/scripts/move/' || f.name) into v;
    if encode(sha256(convert_to(v, 'UTF8')), 'hex') <> f.sum then raise exception '% is not the file that was tested: %', f.name, left(v, 100); end if;
    execute v;
  end loop;
end $load$;`);
