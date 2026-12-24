// Does the search on the phone (lib/trgm.ts, lib/catalogQuery.ts) give what the
// database gives? Compares them bit for bit: which products, their rank, their
// order, the total, and the "similar results" note.
//
// 1. Against a local Postgres with made-up names. The database must be new and empty:
//      createdb kt_parity
//      node tests/parity/prove.mjs --db "host=/var/run/postgresql user=postgres dbname=kt_parity"
//    --golden also writes golden.json, which `npm test` checks without a database.
//
// 2. With the real names, before publishing. Read-only, three steps:
//      node tests/parity/prove.mjs --rows-sql                     run it, save the answer as rows.json
//      node tests/parity/prove.mjs --rows rows.json --ask-sql     run it, save the answer as answers.json
//      node tests/parity/prove.mjs --rows rows.json --answers answers.json
//    Do not commit those two files: the list of products with codes is not public.
//
// One difference is a stop: do not publish the local search.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTs } from "./load-ts.mjs";
import { PRODUCTS, QUERIES, queriesFor } from "./names.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1] ?? ""; };
const { ranked, runQuery } = await loadTs("catalogQuery");
const { orderExactFirst, sanitizeQuery } = await loadTs("searchRank");
const PAGE = 48;

const bytes = new DataView(new ArrayBuffer(4));
const bits = (x) => { bytes.setFloat32(0, x); return bytes.getUint32(0).toString(16).padStart(8, "0"); };
const md5 = (s) => createHash("md5").update(s).digest("hex");
/** A whole answer in one word: every id with its exact rank, in order. */
const fingerprint = (list) => md5(list.map(([r, rank]) => r.id + bits(rank)).join(","));

const quote = (s) => `'${s.replace(/'/g, "''")}'`;
const values = (qs) => qs.map((q) => `(${quote(q)})`).join(", ");
const clean = (qs) => [...new Set(qs.map(sanitizeQuery))].filter((q) => [...q].length >= 2);

if (process.argv.includes("--rows-sql")) {
  console.log("select json_agg(json_build_object('id', id, 'name', name, 'sku', sku, 'barcode', barcode, 'category', category, 'price', price) order by name, id) from public.products where is_active;");
} else if (arg("rows")) {
  const rows = JSON.parse(readFileSync(arg("rows"), "utf8")).map((r) => ({ ...r, price: Number(r.price) }));
  const queries = clean(queriesFor(rows, 200));
  if (process.argv.includes("--ask-sql")) {
    console.log(`select json_object_agg(q.s, (select md5(coalesce(string_agg(t.id || encode(float4send(t.rank), 'hex'), ',' order by t.rank desc, t.name, t.id), ''))\n  from public.search_products(q.s, 100000, 0) t)) from (values ${values(queries)}) q(s);`);
  } else {
    const answers = JSON.parse(readFileSync(arg("answers"), "utf8"));
    const missing = queries.filter((q) => !(q in answers));
    const wrong = queries.filter((q) => q in answers && answers[q] !== fingerprint(ranked(rows, q, true)));
    console.log(`${rows.length} products, ${queries.length - missing.length} searches compared, ${wrong.length} different`, wrong.slice(0, 20));
    if (missing.length) console.log(`${missing.length} searches have no answer: was answers.json made with this rows.json?`);
    process.exitCode = wrong.length || missing.length ? 1 : 0;
  }
} else if (arg("db")) {
  local(arg("db"));
} else {
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("\nimport")[0]);
}

function local(db) {
  const dir = mkdtempSync(join(tmpdir(), "kt-parity-"));
  const psql = (sql) => {
    writeFileSync(join(dir, "q.sql"), sql);
    return execFileSync("psql", [db, "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-f", join(dir, "q.sql")], { maxBuffer: 1 << 30 }).toString();
  };
  const ask = (sql) => JSON.parse(psql(sql));

  // ---- the shop: 689 visible products among 7,574, and the live functions ---
  const live = readFileSync(new URL("../../../supabase/catalog-live.sql", import.meta.url), "utf8");
  const body = live.match(/CREATE OR REPLACE FUNCTION public\.catalog_public\([\s\S]*?\n\$function\$;/)[0];
  const text = (s) => (s === null ? "null" : quote(s));
  psql(`set client_min_messages = warning; set check_function_bodies = off;
    create extension pg_trgm schema public;
    create table products(id uuid primary key default gen_random_uuid(), name text not null, price numeric not null default 0, sku text default '', barcode text default '', category text default '', group_id int,
      picture_link text default '', rotation_override smallint, stock_quantity int default 0, is_active boolean not null default true, unit_name text, display_qty int, display_name text, carton_qty int, min_order_qty int, order_step int, sell_by text);
    create table price_overrides(product_id uuid, user_id uuid, price numeric);
    insert into products(id, name, price, sku, barcode, category, group_id) values ${PRODUCTS.map((p) => `(${text(p.id)},${text(p.name)},${p.price},${text(p.sku)},${text(p.barcode)},${text(p.category)},${p.group_id})`).join(",\n")};
    insert into products(name, price, sku, category, group_id, is_active) select 'מוצר מוסתר ' || g, g, 'H' || g, 'קטגוריה ' || (1 + g % 20), 100 + g % 20, false from generate_series(1, 6885) g;
    ${live}
    -- To read a whole list in one go: the same body without the cap of 60.
    ${body.replace("public.catalog_public(", "public.catalog_public_all(").replace("greatest(1, least(coalesce(lim, 24), 60))", "100000")}
    analyze;`);
  const rows = ask("select json_agg(p order by ord) from (select row_number() over (order by name, id) ord, id, name, price, sku, barcode, category from products where is_active) p");
  const categories = [...new Set(rows.map((r) => r.category))].sort();
  const queries = clean(QUERIES);
  const anyLength = [...new Set(QUERIES.map(sanitizeQuery))].filter(Boolean);

  const report = {};
  const bad = [];
  const check = (what, same, info) => {
    const r = (report[what] ??= { checked: 0, different: 0 });
    r.checked++;
    if (!same) { r.different++; if (bad.length < 10) bad.push([what, ...info]); }
  };

  // ---- 1. whole lists, every rank bit for bit --------------------------------
  const lists = (fn, qs) => ask(`with q(i, s, c) as (values ${qs.map(([s, c], i) => `(${i},${quote(s)},${quote(c)})`).join(",")})
    select json_agg(json_build_object('i', q.i, 'n', x.n, 'f', x.f) order by q.i) from q cross join lateral
      (select count(*) n, md5(coalesce(string_agg(t.id || encode(float4send(t.rank), 'hex'), ',' order by t.rank desc, t.name, t.id), '')) f from ${fn} t) x`);
  const golden = {};
  const whole = (what, fn, qs, member) => {
    golden[what] = [];
    for (const { i, n, f } of lists(fn, qs)) {
      const [s, c] = qs[i];
      const mine = ranked(c === "all" ? rows : rows.filter((r) => r.category === c), s, member);
      check(`whole list, ${what}`, f === fingerprint(mine) && n === mine.length, [s, c, n, mine.length]);
      golden[what].push([s, c, n, f.slice(0, 8)]);
    }
  };
  whole("search_products", "search_products(q.s, 100000, 0)", queries.map((s) => [s, "all"]), true);
  whole("catalog_public", "catalog_public_all(q.s, q.c, 0, 0)", anyLength.map((s) => [s, "all"]), false);
  whole("catalog_public in a category", "catalog_public_all(q.s, q.c, 0, 0)", anyLength.slice(0, 300).map((s, i) => [s, categories[i % categories.length]]), false);

  // ---- 2. what a person saw: page after page, "exact first" in each one ------
  // Products of equal rank and equal name may change places between two pages.
  const same = (a, b, key) => a.length === b.length && a.every((x, i) => key(x) === key(b[i])) && a.map((x) => x.id).sort().join() === b.map((x) => x.id).sort().join();
  const pages = (what, fn, qs, rules) => {
    const got = ask(`with q(i, s, c) as (values ${qs.map(([s, c], i) => `(${i},${quote(s)},${quote(c)})`).join(",")})
      select json_agg(json_build_object('i', q.i, 'o', o, 'r', x.r) order by q.i, o) from q cross join generate_series(0, 672, ${PAGE}) o cross join lateral
        (select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'rank', t.rank, 'total', t.total) order by t.ord), '[]') r from (select f.*, row_number() over () ord from ${fn} f) t) x`);
    const seen = new Map();
    for (const { i, r } of got) {
      const g = seen.get(i) ?? { rows: [], first: r, total: Number(r[0]?.total ?? 0) };
      g.rows.push(...orderExactFirst(r, qs[i][0]));
      seen.set(i, g);
    }
    for (const [i, g] of seen) {
      const [s, c] = qs[i];
      const mine = runQuery({ rows }, { text: s, category: c, sort: "name" }, rules);
      const fuzzy = s.length >= 2 && g.first.length > 0 && !g.first.some((r) => (r.rank ?? 0) >= 0.55);
      check(what, same(g.rows, mine.rows, (x) => x.name) && g.total === mine.rows.length && fuzzy === mine.fuzzy, [s, c, g.total, mine.rows.length, fuzzy, mine.fuzzy]);
    }
  };
  const some = anyLength.filter((_, i) => i % 5 === 0 || i > anyLength.length - 50);
  pages("a customer searches", `search_products(q.s, ${PAGE}, o)`, some.filter((s) => s.length >= 2).map((s) => [s, "all"]), "member");
  pages("a guest searches", `catalog_public(q.s, q.c, ${PAGE}, o)`, some.map((s, i) => [s, i % 3 ? "all" : categories[i % categories.length]]), "public");
  pages("a guest searches the price list", `catalog_public_prices(q.s, q.c, ${PAGE}, o)`, some.slice(0, 60).map((s) => [s, "all"]), "public");
  pages("a guest browses", `catalog_public(nullif(q.s, ''), q.c, ${PAGE}, o)`, ["all", ...categories].map((c) => ["", c]), "public");

  // ---- 3. a customer browses: category, price, sort, one letter --------------
  const BUCKETS = [[], [undefined, 5], [5, 10], [10, 20], [20, 50], [50, 100], [100]];
  const cases = [];
  for (const category of ["all", categories[0], categories[7]]) for (const [lo, hi] of BUCKETS) for (const sort of ["name", "price_asc", "price_desc"]) for (const text of ["", "ב", "7", "L"]) cases.push({ category, lo, hi, sort, text });
  const answers = ask(`select json_agg(x order by i) from (${cases.map((q, i) => `select ${i} i, (select coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'price', p.price) order by ord), '[]') from (
    select *, row_number() over (order by ${q.sort === "name" ? "" : `price ${q.sort === "price_asc" ? "asc" : "desc"},`} name) ord from products where is_active
      ${q.category === "all" ? "" : `and category = ${quote(q.category)}`} ${q.lo === undefined ? "" : `and price >= ${q.lo}`} ${q.hi === undefined ? "" : `and price < ${q.hi}`}
      ${q.text ? `and (name ilike '%${q.text}%' or sku ilike '%${q.text}%' or barcode ilike '%${q.text}%')` : ""}) p) r`).join(" union all ")}) x`);
  for (const { i, r } of answers) {
    const mine = runQuery({ rows }, cases[i], "member");
    check("a customer browses", same(r, mine.rows, (x) => `${x.name}|${cases[i].sort === "name" ? "" : x.price}`) && !mine.fuzzy, [JSON.stringify(cases[i]), r.length, mine.rows.length]);
  }

  console.table(report);
  if (bad.length) { console.log("the first differences:", bad); process.exitCode = 1; }
  else if (process.argv.includes("--golden")) {
    const order = rows.map((r) => PRODUCTS.findIndex((p) => p.id === r.id));
    const version = psql("select split_part(version(), ' ', 2) || ', pg_trgm ' || extversion from pg_extension where extname = 'pg_trgm'").trim();
    writeFileSync(new URL("./golden.json", import.meta.url), JSON.stringify({ made: `Postgres ${version}`, order, ...golden }).replace(/\],\[/g, "],\n["));
    console.log("golden.json written");
  }
}
