// When a list of Rivhit is not believed (supabase/functions/rivhit-sync/guard.ts), and that the sync asks before it writes.
import { readFileSync } from "node:fs";
import { SHORT_LIST, shortList } from "../../supabase/functions/rivhit-sync/guard.ts";
let n = 0;
const ok = (name, yes) => { if (!yes) { console.error(`✗ ${name}`); process.exit(1); } n++; console.log(`✓ ${name}`); };
const ids = (from, to) => Array.from({ length: to - from }, (_, i) => from + i), set = (...lists) => new Set(lists.flat());
const shop = ids(0, 726);

ok("the whole list", shortList("מוצרים", shop, set(shop, ids(1000, 9000)), set(shop)) === null);
ok("a day of moves to ניגמרים: they are in the list, under another group", shortList("מוצרים", shop, set(shop), set(ids(0, 500))) === null);
ok("twenty deleted by hand", shortList("מוצרים", shop, set(ids(20, 726)), set(ids(20, 726))) === null);
const bad = shortList("מוצרים", shop, set(ids(0, 150)), set(ids(0, 150)));
ok("a part of the list, in words and with its code", bad?.startsWith(`${SHORT_LIST}: `) && bad.includes("726") && bad.includes("150") && bad.includes("לא שונה כלום"));
ok("other products than ours", !!shortList("מוצרים", shop, set(ids(5000, 6000)), set(ids(5000, 6000))));
ok("everything there, but nearly nothing for sale (prices of 0, groups lost)", !!shortList("מוצרים", shop, set(shop), set(ids(0, 100))));
ok("a tenth and one more", shortList("לקוחות", ids(0, 566), set(ids(56, 566)), set(ids(56, 566))) === null && !!shortList("לקוחות", ids(0, 566), set(ids(57, 566)), set(ids(57, 566))));
ok("no customers at all", !!shortList("לקוחות", ids(0, 566), set(), set()));
ok("a new shop with nothing in it", shortList("מוצרים", [], set(shop), set(shop)) === null);
ok("a small shop may change", shortList("מוצרים", ids(0, 15), set(), set()) === null);

const src = readFileSync(new URL("../../supabase/functions/rivhit-sync/index.ts", import.meta.url), "utf8");
const at = (s) => { const i = src.indexOf(s); if (i < 0) { console.error(`✗ not in the sync: ${s}`); process.exit(1); } return i; };
ok("asked before products are written", at("shortList('מוצרים'") < at("await upsertAll('products'"));
ok("asked before customers are written", at("shortList('לקוחות'") < at("await upsertAll('customers'"));
ok("only a manager can accept, not the scheduler's key", /role === 'manager'\) \{ allowed = true; accept = body\.accept === true \}/.test(src) && src.match(/accept = /g).length === 2);
console.log(`\n${n} rivhit-sync tests passed`);
