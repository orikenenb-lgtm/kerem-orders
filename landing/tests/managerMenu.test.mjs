// "גבייה" and "דוחות" in the menu of a manager (lib/config.ts MONEY_PAGES): shown when both pages exist, and only then.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { loadTs } from "./parity/load-ts.mjs";

const { MONEY_PAGES } = await loadTs("config");
const there = ["collect", "reports"].map((x) => existsSync(new URL(`../app/admin/${x}/page.tsx`, import.meta.url)));
assert.equal(MONEY_PAGES, there.every(Boolean), `MONEY_PAGES is ${MONEY_PAGES}, and the pages collect and reports: ${there}`);
console.log("✓ the menu shows the money pages exactly when they are there");
